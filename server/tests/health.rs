use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use play_request_server::config::Config;
use play_request_server::{AppState, app};
use sqlx::MySqlPool;
use tower::ServiceExt;

#[sqlx::test]
async fn health_answers_ok(db: MySqlPool) {
    let config = Config {
        listen: "127.0.0.1:8787".parse().unwrap(),
        public_url: "http://localhost:8787".into(),
        public_url_is_default: false,
        web_dir: None,
        allowed_origins: Vec::new(),
    };
    let app = app(AppState {
        db,
        config: Arc::new(config),
    });

    let request = Request::get("/api/health").body(Body::empty()).unwrap();
    let response = app.oneshot(request).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(&body[..], br#"{"ok":true}"#);
}
