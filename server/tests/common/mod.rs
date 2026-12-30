//! What the server's tests share: the app over a test database, and one request to it.

use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use play_request_server::config::Config;
use play_request_server::{AppState, app};
use serde_json::Value;
use sqlx::MySqlPool;
use tower::ServiceExt;

pub const PUBLIC_URL: &str = "http://localhost:8787";

pub fn server(db: &MySqlPool) -> Router {
    let config = Config {
        listen: "127.0.0.1:8787".parse().unwrap(),
        public_url: PUBLIC_URL.into(),
        public_url_is_default: false,
        web_dir: None,
        allowed_origins: Vec::new(),
    };
    app(AppState {
        db: db.clone(),
        config: Arc::new(config),
    })
}

/// The answer's status and body; a body that isn't JSON reads as `null`.
pub async fn post(db: &MySqlPool, path: &str, body: Value) -> (StatusCode, Value) {
    send(db, path, Some("application/json"), body.to_string()).await
}

/// Like `post`, with any body and content type.
pub async fn send(
    db: &MySqlPool,
    path: &str,
    content_type: Option<&str>,
    body: String,
) -> (StatusCode, Value) {
    let mut request = Request::post(path);
    if let Some(content_type) = content_type {
        request = request.header(header::CONTENT_TYPE, content_type);
    }
    let request = request.body(Body::from(body)).unwrap();
    let response = server(db).oneshot(request).await.unwrap();

    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}
