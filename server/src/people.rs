//! Accounts over HTTP, for admins: the `/api/admin` routes. They do what the `admin`
//! commands do, and hand back the same links.

use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::AppState;
use crate::admin;
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::sessions::User;
use crate::teams::{forbidden, not_found};

/// A signed-in admin. Taking it as an argument is what keeps a route to admins.
pub(crate) struct Admin(User);

impl FromRequestParts<AppState> for Admin {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let user = User::from_request_parts(parts, state).await?;
        if user.is_admin {
            Ok(Self(user))
        } else {
            Err(forbidden())
        }
    }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    id: u64,
    email: String,
    is_admin: bool,
    disabled: bool,
    /// No password yet.
    invited: bool,
}

#[derive(Serialize)]
pub(crate) struct Link {
    link: String,
}

#[derive(Deserialize)]
pub(crate) struct NewAccount {
    email: String,
}

#[derive(Deserialize)]
pub(crate) struct Change {
    disabled: bool,
}

/// `GET /api/admin/users`
pub(crate) async fn list(
    _admin: Admin,
    State(state): State<AppState>,
) -> Result<Json<Vec<Account>>, ApiError> {
    let accounts = sqlx::query_as(
        "SELECT id, email, is_admin, disabled, password_hash IS NULL AS invited \
         FROM users ORDER BY email",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(accounts))
}

/// `POST /api/admin/users`: a new account, and the link that sets its first password.
pub(crate) async fn invite(
    _admin: Admin,
    State(state): State<AppState>,
    ApiJson(body): ApiJson<NewAccount>,
) -> Result<(StatusCode, Json<Link>), ApiError> {
    let link = run(&state, "invite", &body.email).await?;
    Ok((StatusCode::CREATED, Json(link)))
}

/// `POST /api/admin/users/{id}/reset`
pub(crate) async fn reset(
    _admin: Admin,
    State(state): State<AppState>,
    ApiPath(user): ApiPath<u64>,
) -> Result<Json<Link>, ApiError> {
    let email = email_of(&state.db, user).await?;
    Ok(Json(run(&state, "reset", &email).await?))
}

/// `PATCH /api/admin/users/{id}`: disables or enables an account.
pub(crate) async fn change(
    Admin(admin): Admin,
    State(state): State<AppState>,
    ApiPath(user): ApiPath<u64>,
    ApiJson(body): ApiJson<Change>,
) -> Result<StatusCode, ApiError> {
    if body.disabled && user == admin.id {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "You can't disable yourself.",
        ));
    }
    let email = email_of(&state.db, user).await?;
    let command = if body.disabled { "disable" } else { "enable" };
    admin::run(&state.db, &state.config.public_url, command, &email).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The commands look an account up by its email, and a path names it by its number.
async fn email_of(db: &MySqlPool, user: u64) -> Result<String, ApiError> {
    sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
        .bind(user)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)
}

/// Runs an `admin` command that makes a link, so both say the same.
async fn run(state: &AppState, command: &str, email: &str) -> Result<Link, ApiError> {
    let link = admin::run(&state.db, &state.config.public_url, command, email)
        .await?
        .ok_or_else(|| ApiError::internal("an admin command made no link"))?;
    Ok(Link { link })
}
