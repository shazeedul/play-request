//! Accounts, and the one-time links that set their passwords.
//! Expiry is worked out by the database, in UTC.

use argon2::{Argon2, PasswordHasher};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::Deserialize;
use sqlx::{MySql, MySqlPool, Transaction};
use tokio::sync::Semaphore;

use crate::AppState;
use crate::error::{ApiError, ApiJson};
use crate::tokens;

/// The one spelling of an email: how it is stored, and how it is looked up.
pub fn normalize_email(email: &str) -> Result<String, ApiError> {
    let email = email.trim().to_lowercase();
    let shaped = email.split_once('@').is_some_and(|(name, domain)| {
        !name.is_empty() && !domain.is_empty() && !domain.contains('@')
    });
    let fits = email.chars().count() <= 254;
    let plain = !email.chars().any(|c| c.is_whitespace() || c.is_control());

    if shaped && fits && plain {
        Ok(email)
    } else {
        Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "That is not an email address.",
        ))
    }
}

/// Creates a user and their personal team, and returns the token of their invite link.
pub async fn invite(db: &MySqlPool, email: &str, is_admin: bool) -> Result<String, ApiError> {
    let email = normalize_email(email)?;
    let mut tx = db.begin().await?;

    let user = sqlx::query("INSERT INTO users (email, is_admin) VALUES (?, ?)")
        .bind(&email)
        .bind(is_admin)
        .execute(&mut *tx)
        .await
        .map_err(|error| match error.as_database_error() {
            Some(cause) if cause.is_unique_violation() => ApiError::new(
                StatusCode::CONFLICT,
                "An account with this email already exists.",
            ),
            _ => error.into(),
        })?
        .last_insert_id();
    let team = sqlx::query("INSERT INTO teams (name, personal_user_id) VALUES ('Personal', ?)")
        .bind(user)
        .execute(&mut *tx)
        .await?
        .last_insert_id();
    sqlx::query("INSERT INTO members (team_id, user_id, role) VALUES (?, ?, 'owner')")
        .bind(team)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let token = add_link(&mut tx, user, "invite").await?;

    tx.commit().await?;
    Ok(token)
}

/// Returns the token of a link that sets a new password for an existing account.
pub async fn reset(db: &MySqlPool, email: &str) -> Result<String, ApiError> {
    let user = user_id(db, email).await?;
    let mut tx = db.begin().await?;
    let token = add_link(&mut tx, user, "reset").await?;
    tx.commit().await?;
    Ok(token)
}

/// Disabling an account also ends its sessions and spends its unused links, so enabling it brings
/// none back.
pub async fn set_disabled(db: &MySqlPool, email: &str, disabled: bool) -> Result<(), ApiError> {
    let user = user_id(db, email).await?;
    let mut tx = db.begin().await?;
    sqlx::query("UPDATE users SET disabled = ? WHERE id = ?")
        .bind(disabled)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    if disabled {
        spend_links(&mut tx, user).await?;
        end_sessions(&mut tx, user).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn user_id(db: &MySqlPool, email: &str) -> Result<u64, ApiError> {
    sqlx::query_scalar("SELECT id FROM users WHERE email = ?")
        .bind(normalize_email(email)?)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No account has this email."))
}

async fn add_link(
    tx: &mut Transaction<'_, MySql>,
    user: u64,
    kind: &str,
) -> Result<String, ApiError> {
    let (token, hash) = tokens::new();
    sqlx::query(
        "INSERT INTO links (token_hash, user_id, kind, expires_at) \
         VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL 7 DAY)",
    )
    .bind(hash)
    .bind(user)
    .bind(kind)
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

async fn spend_links(tx: &mut Transaction<'_, MySql>, user: u64) -> Result<(), ApiError> {
    sqlx::query("UPDATE links SET used_at = UTC_TIMESTAMP() WHERE user_id = ? AND used_at IS NULL")
        .bind(user)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn end_sessions(tx: &mut Transaction<'_, MySql>, user: u64) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM sessions WHERE user_id = ?")
        .bind(user)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct NewPassword {
    password: String,
}

/// `POST /api/links/{token}`: sets the password of the link's account.
pub(crate) async fn use_link(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ApiJson(body): ApiJson<NewPassword>,
) -> Result<StatusCode, ApiError> {
    let token_hash = tokens::hash(&token);

    // A dead link is reported before anything else, and costs no password hashing.
    let link: Option<(u64, bool)> = sqlx::query_as(
        "SELECT user_id, used_at IS NULL AND expires_at > UTC_TIMESTAMP() \
         FROM links WHERE token_hash = ?",
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await?;
    let user = match link {
        None => {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "This link is not valid.",
            ));
        }
        Some((_, false)) => return Err(spent()),
        Some((user, true)) => user,
    };
    let password_hash = hash_password(body.password).await?;

    let mut tx = state.db.begin().await?;
    // One link of an account at a time, so two of them cannot deadlock.
    sqlx::query("SELECT id FROM users WHERE id = ? FOR UPDATE")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    // Claiming is a single update: of two requests at once, only one finds the link unused.
    let claimed = sqlx::query(
        "UPDATE links SET used_at = UTC_TIMESTAMP() \
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()",
    )
    .bind(&token_hash)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if claimed != 1 {
        return Err(spent());
    }
    sqlx::query(
        "UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL \
         WHERE id = ?",
    )
    .bind(password_hash)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    // A new password leaves nothing from before it: no other link, no open session.
    spend_links(&mut tx, user).await?;
    end_sessions(&mut tx, user).await?;
    tx.commit().await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Password hashes worked on at once: each takes a core and about 19 MiB.
pub(crate) const PASSWORD_JOBS: usize = 2;
static PASSWORD_SLOTS: Semaphore = Semaphore::const_new(PASSWORD_JOBS);

/// Runs argon2 work off the threads that answer requests, a few jobs at a time.
/// Sign-in shares this limit.
pub(crate) async fn password_work<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    let slot = PASSWORD_SLOTS.acquire().await.map_err(ApiError::internal)?;
    // The job keeps its slot to the end, even if the request is dropped.
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(ApiError::internal)
}

fn spent() -> ApiError {
    ApiError::new(
        StatusCode::GONE,
        "This link was already used or has expired.",
    )
}

/// argon2id, off the threads that answer requests: it is slow on purpose.
async fn hash_password(password: String) -> Result<String, ApiError> {
    if !(12..=128).contains(&password.chars().count()) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Use a password of 12 to 128 characters.",
        ));
    }
    password_work(move || {
        Argon2::default()
            .hash_password(password.as_bytes())
            .map(|hash| hash.to_string())
    })
    .await?
    .map_err(ApiError::internal)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn only_a_few_passwords_are_worked_on_at_once() {
        static RUNNING: AtomicUsize = AtomicUsize::new(0);
        static MOST: AtomicUsize = AtomicUsize::new(0);

        let jobs: Vec<_> = (0..8)
            .map(|_| {
                tokio::spawn(password_work(|| {
                    MOST.fetch_max(RUNNING.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(50));
                    RUNNING.fetch_sub(1, Ordering::SeqCst);
                }))
            })
            .collect();
        for job in jobs {
            job.await.unwrap().unwrap();
        }

        assert_eq!(MOST.load(Ordering::SeqCst), PASSWORD_JOBS);
    }
}
