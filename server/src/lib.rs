pub mod accounts;
pub mod admin;
pub mod config;
pub mod error;
pub mod people;
pub mod sessions;
pub mod teams;
pub mod tokens;
pub mod workspaces;

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::routing::{any, delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::MySqlPool;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

use crate::config::Config;
use crate::error::ApiError;

/// The database schema, built into the program.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!();

#[derive(Clone)]
pub struct AppState {
    pub db: MySqlPool,
    pub config: Arc<Config>,
}

/// Every request of this API is small.
const BODY_LIMIT: usize = 4 * 1024;

/// The origins of the desktop app's page: the first on Windows, the second elsewhere.
const APP_ORIGINS: [&str; 2] = ["http://tauri.localhost", "tauri://localhost"];

/// The server's routes, and the web app when `web_dir` holds its build.
pub fn app(state: AppState) -> Router {
    let cors = cors(&state.config.allowed_origins);
    let web_dir = state.config.web_dir.clone();
    let mut routes = Router::new()
        .route("/api/health", get(health))
        .route("/api/links/{token}", post(accounts::use_link))
        .route("/api/login", post(sessions::login))
        .route("/api/logout", post(sessions::logout))
        .route("/api/me", get(sessions::me))
        .route("/api/teams", post(teams::create_team))
        .route(
            "/api/teams/{id}",
            get(teams::read_team)
                .patch(teams::rename_team)
                .delete(teams::delete_team),
        )
        .route("/api/teams/{id}/members", put(teams::put_team_member))
        .route(
            "/api/teams/{id}/members/{user}",
            delete(teams::remove_team_member),
        )
        .route("/api/teams/{id}/workspaces", post(workspaces::create))
        .route(
            "/api/workspaces/{id}",
            patch(workspaces::rename).delete(workspaces::delete),
        )
        .route(
            "/api/workspaces/{id}/members",
            put(workspaces::put_workspace_member),
        )
        .route(
            "/api/workspaces/{id}/members/{user}",
            delete(workspaces::remove_workspace_member),
        )
        .route("/api/admin/users", get(people::list).post(people::invite))
        .route("/api/admin/users/{id}", patch(people::change))
        .route("/api/admin/users/{id}/reset", post(people::reset))
        // Or the web app's page would answer for an API path that does not exist.
        .route("/api", any(unknown))
        .route("/api/", any(unknown))
        .route("/api/{*path}", any(unknown));
    if let Some(dir) = web_dir {
        let index = ServeFile::new(dir.join("index.html"));
        routes = routes.fallback_service(ServeDir::new(dir).fallback(index));
    }
    routes
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        // Outermost: it answers a browser's preflight itself, whatever the path.
        .layer(cors)
        .with_state(state)
}

/// Lets the desktop app's page and the configured origins call the API from a browser.
/// The web app this server serves is on the same origin, and needs none of it.
fn cors(allowed: &[String]) -> CorsLayer {
    let origins = APP_ORIGINS
        .into_iter()
        .chain(allowed.iter().map(String::as_str))
        // `*` is not an origin, and the list refuses it by stopping the program.
        .filter(|origin| *origin != "*")
        .filter_map(|origin| HeaderValue::from_str(origin).ok());
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::PUT,
            Method::DELETE,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
}

async fn unknown() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Not found.")
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true }))
}
