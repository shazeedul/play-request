//! The `admin` commands, run on the server.

use axum::http::StatusCode;
use sqlx::MySqlPool;

use crate::accounts;
use crate::error::ApiError;

pub const USAGE: &str =
    "usage: play-request-server admin <create|invite|reset|disable|enable> <email>";

/// Runs one command. For those that make a link, returns the address to pass on.
pub async fn run(
    db: &MySqlPool,
    public_url: &str,
    command: &str,
    email: &str,
) -> Result<Option<String>, ApiError> {
    let (kind, token) = match command {
        "create" => ("invite", accounts::invite(db, email, true).await?),
        "invite" => ("invite", accounts::invite(db, email, false).await?),
        "reset" => ("reset", accounts::reset(db, email).await?),
        "disable" | "enable" => {
            accounts::set_disabled(db, email, command == "disable").await?;
            return Ok(None);
        }
        _ => return Err(ApiError::new(StatusCode::BAD_REQUEST, USAGE)),
    };
    // After `#`, so the token is never sent to a web server or written to its log.
    Ok(Some(format!("{public_url}/#{kind}={token}")))
}
