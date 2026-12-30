//! Signing in and out, and who is asking. A session ends after 30 days without use.
//! Lockout and expiry are worked out by the database, in UTC.

use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode, header};
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::AppState;
use crate::accounts::{normalize_email, password_work};
use crate::error::{ApiError, ApiJson};
use crate::tokens;

/// Who a request's session token signs in. Taking it as an argument is what protects a route.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: u64,
    pub email: String,
    pub is_admin: bool,
}

impl FromRequestParts<AppState> for User {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let hash = session_hash(&parts.headers).ok_or_else(signed_out)?;
        let (id, email, is_admin): (u64, String, bool) = sqlx::query_as(
            "SELECT u.id, u.email, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id \
             WHERE s.token_hash = ? AND s.last_used_at > UTC_TIMESTAMP() - INTERVAL 30 DAY \
             AND NOT u.disabled",
        )
        .bind(&hash)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(signed_out)?;
        sqlx::query("UPDATE sessions SET last_used_at = UTC_TIMESTAMP() WHERE token_hash = ?")
            .bind(&hash)
            .execute(&state.db)
            .await?;
        Ok(Self {
            id,
            email,
            is_admin,
        })
    }
}

/// The stored form of the request's `Authorization: Bearer <token>`.
fn session_hash(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    value.strip_prefix("Bearer ").map(tokens::hash)
}

#[derive(Deserialize)]
pub(crate) struct Credentials {
    email: String,
    password: String,
}

#[derive(Serialize)]
pub(crate) struct SignedIn {
    token: String,
    user: User,
}

/// `POST /api/login`
pub(crate) async fn login(
    State(state): State<AppState>,
    ApiJson(body): ApiJson<Credentials>,
) -> Result<Json<SignedIn>, ApiError> {
    // What is not an email is nobody's, and is answered like any unknown one.
    let account: Option<(u64, String, bool, Option<String>)> = match normalize_email(&body.email) {
        Ok(email) => {
            sqlx::query_as("SELECT id, email, is_admin, password_hash FROM users WHERE email = ?")
                .bind(email)
                .fetch_optional(&state.db)
                .await?
        }
        Err(_) => None,
    };
    if let Some((id, ..)) = &account {
        count_attempt(&state.db, *id).await?;
    }

    // With no password to check, a dummy is checked, so the time taken tells nothing.
    let stored = account.as_ref().and_then(|account| account.3.clone());
    let checked = stored.clone().unwrap_or_else(|| DUMMY_HASH.to_string());
    let matches = password_work(move || verify(&body.password, &checked)).await?;
    let (Some((id, email, is_admin, _)), Some(stored), true) = (account, stored, matches) else {
        return Err(refused());
    };

    let token = open_session(&state.db, id, &stored).await?;
    Ok(Json(SignedIn {
        token,
        user: User {
            id,
            email,
            is_admin,
        },
    }))
}

/// Counts a password attempt before the password is checked, so that attempts made at once
/// cannot all be checked. The fifth locks the account for 15 minutes; signing in starts over.
async fn count_attempt(db: &MySqlPool, user: u64) -> Result<(), ApiError> {
    // One statement, so no attempt is lost. The second assignment sees the new count.
    let counted = sqlx::query(
        "UPDATE users SET \
         failed_logins = IF(locked_until IS NULL, failed_logins + 1, 1), \
         locked_until = IF(failed_logins >= 5, UTC_TIMESTAMP() + INTERVAL 15 MINUTE, NULL) \
         WHERE id = ? AND (locked_until IS NULL OR locked_until <= UTC_TIMESTAMP())",
    )
    .bind(user)
    .execute(db)
    .await?
    .rows_affected();
    if counted == 1 {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many attempts. Try again in 15 minutes.",
        ))
    }
}

/// Starts a session, unless the account was disabled or given a new password while the old
/// one was being checked.
async fn open_session(db: &MySqlPool, user: u64, password_hash: &str) -> Result<String, ApiError> {
    let mut tx = db.begin().await?;
    // The lock makes disabling and a new password wait, and then end this session too.
    sqlx::query(
        "SELECT id FROM users WHERE id = ? AND password_hash = ? AND NOT disabled FOR UPDATE",
    )
    .bind(user)
    .bind(password_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(refused)?;
    sqlx::query("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let (token, hash) = tokens::new();
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, last_used_at) VALUES (?, ?, UTC_TIMESTAMP())",
    )
    .bind(hash)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(token)
}

/// A hash of no password, with the same cost as a stored one.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$\
     c29tZXNhbHRzb21lc2FsdA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

fn verify(password: &str, stored: &str) -> bool {
    PasswordHash::new(stored).is_ok_and(|hash| {
        Argon2::default()
            .verify_password(password.as_bytes(), &hash)
            .is_ok()
    })
}

/// `POST /api/logout`: ends the session of the token sent, and no other.
pub(crate) async fn logout(
    _user: User,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
        .bind(session_hash(&headers))
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
pub(crate) struct Team {
    id: u64,
    name: String,
    role: String,
    personal: bool,
}

#[derive(Serialize)]
pub(crate) struct Me {
    user: User,
    teams: Vec<Team>,
}

/// `GET /api/me`
pub(crate) async fn me(user: User, State(state): State<AppState>) -> Result<Json<Me>, ApiError> {
    let teams = sqlx::query_as(
        "SELECT t.id, t.name, CAST(m.role AS CHAR) AS role, \
         t.personal_user_id IS NOT NULL AS personal \
         FROM members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? \
         ORDER BY personal DESC, t.name, t.id",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Me { user, teams }))
}

/// The same answer for every sign-in that fails, so it names no account.
fn refused() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "Wrong email or password.")
}

fn signed_out() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "You are signed out.")
}

#[cfg(test)]
mod tests {
    use argon2::Params;

    use super::*;

    #[test]
    fn the_dummy_hash_costs_what_a_stored_one_does() {
        let hash = PasswordHash::new(DUMMY_HASH).expect("the dummy hash is readable");
        assert_eq!(hash.algorithm.as_str(), "argon2id");
        assert_eq!(hash.version, Some(19));
        let params = Params::try_from(&hash).unwrap();
        let ours = Params::default();
        assert_eq!(
            (params.m_cost(), params.t_cost(), params.p_cost()),
            (ours.m_cost(), ours.t_cost(), ours.p_cost())
        );
        // A salt and an output, or nothing would be computed.
        assert!(hash.salt.is_some() && hash.hash.is_some());
    }
}
