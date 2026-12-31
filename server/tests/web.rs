//! The built web app served by the server, and which other origins a browser lets call the API.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use play_request_server::config::Config;
use play_request_server::{AppState, app};
use sqlx::MySqlPool;
use tower::ServiceExt;

const LISTED: &str = "https://web.example.com";

/// A build of the web app, small enough to write here.
fn web_build(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<title>app</title>").unwrap();
    std::fs::write(dir.join("sw.js"), "// worker").unwrap();
    std::fs::write(dir.join("assets/main.js"), "// code").unwrap();
    dir
}

async fn ask(
    db: &MySqlPool,
    web_dir: Option<PathBuf>,
    allowed: &[&str],
    request: Request<Body>,
) -> (StatusCode, HeaderMap, String) {
    let config = Config {
        listen: "127.0.0.1:8787".parse().unwrap(),
        public_url: "http://localhost:8787".into(),
        public_url_is_default: false,
        web_dir,
        allowed_origins: allowed.iter().map(|origin| origin.to_string()).collect(),
    };
    let server = app(AppState {
        db: db.clone(),
        config: Arc::new(config),
    });
    let response = server.oneshot(request).await.unwrap();

    let status = response.status();
    let headers = response.headers().clone();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, headers, String::from_utf8_lossy(&body).into_owned())
}

fn request(method: Method, path: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .body(Body::empty())
        .unwrap()
}

#[sqlx::test]
async fn the_web_app_is_served_with_its_fallback(db: MySqlPool) {
    let dir = web_build("served");

    for (path, content_type, body) in [
        ("/", "text/html", "<title>app</title>"),
        ("/assets/main.js", "text/javascript", "// code"),
        ("/sw.js", "text/javascript", "// worker"),
        ("/some/page", "text/html", "<title>app</title>"),
    ] {
        let (status, headers, got) =
            ask(&db, Some(dir.clone()), &[], request(Method::GET, path)).await;
        assert_eq!((status, got.as_str()), (StatusCode::OK, body), "{path}");
        let sent = headers[header::CONTENT_TYPE].to_str().unwrap();
        assert!(sent.starts_with(content_type), "{path}: {sent}");
    }

    // The API still answers beside it.
    let (status, _, body) = ask(&db, Some(dir), &[], request(Method::GET, "/api/health")).await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, r#"{"ok":true}"#));
}

#[sqlx::test]
async fn an_encoded_dot_dot_cannot_read_outside_the_web_app(db: MySqlPool) {
    let dir = web_build("traversal/web");
    let outside = dir.parent().unwrap().to_path_buf();
    std::fs::write(outside.join("secret.txt"), "outside the web app").unwrap();

    // The file is there to be read, by a server whose folder holds it.
    let (_, _, body) = ask(&db, Some(outside), &[], request(Method::GET, "/secret.txt")).await;
    assert_eq!(body, "outside the web app");

    for path in [
        "/%2e%2e/secret.txt",
        "/%2E%2E%2Fsecret.txt",
        "/..%2fsecret.txt",
        "/..%5csecret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/assets/..%2f..%2fsecret.txt",
    ] {
        let (_, _, body) = ask(&db, Some(dir.clone()), &[], request(Method::GET, path)).await;
        assert!(!body.contains("outside the web app"), "{path}");
    }
}

#[sqlx::test]
async fn an_unknown_api_path_is_404(db: MySqlPool) {
    let dir = web_build("unknown_api");

    for web_dir in [Some(dir), None] {
        for path in [
            "/api",
            "/api/",
            "/api/nothing",
            "/api/links/",
            "/api/me/more",
        ] {
            for method in [Method::GET, Method::POST] {
                let (status, _, body) =
                    ask(&db, web_dir.clone(), &[], request(method.clone(), path)).await;
                assert_eq!(status, StatusCode::NOT_FOUND, "{method} {path}");
                assert_eq!(body, r#"{"error":"Not found."}"#, "{method} {path}");
            }
        }
    }
}

#[sqlx::test]
async fn only_listed_origins_get_cors_headers(db: MySqlPool) {
    let from = |method: Method, origin: &str| {
        Request::builder()
            .method(method)
            .uri("/api/health")
            .header(header::ORIGIN, origin)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "authorization,content-type",
            )
            .body(Body::empty())
            .unwrap()
    };

    for origin in ["http://tauri.localhost", "tauri://localhost", LISTED] {
        for method in [Method::GET, Method::OPTIONS] {
            let (status, headers, _) =
                ask(&db, None, &[LISTED], from(method.clone(), origin)).await;
            assert_eq!(status, StatusCode::OK, "{method} {origin}");
            assert_eq!(
                headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
                origin,
                "{method} {origin}"
            );
        }
        let (_, headers, _) = ask(&db, None, &[LISTED], from(Method::OPTIONS, origin)).await;
        let allowed = headers[header::ACCESS_CONTROL_ALLOW_HEADERS]
            .to_str()
            .unwrap();
        assert_eq!(allowed, "authorization,content-type");
    }

    // `*` in the list is not every origin, and does not stop the server.
    for origin in ["https://evil.example.com", "http://localhost:1420", "null"] {
        for method in [Method::GET, Method::OPTIONS] {
            let (_, headers, _) =
                ask(&db, None, &[LISTED, "*"], from(method.clone(), origin)).await;
            assert!(
                !headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN),
                "{method} {origin}"
            );
        }
    }
}

#[sqlx::test]
async fn preflight_allows_the_new_methods(db: MySqlPool) {
    for method in ["PUT", "PATCH", "DELETE"] {
        let preflight = Request::builder()
            .method(Method::OPTIONS)
            .uri("/api/admin/users/1")
            .header(header::ORIGIN, "http://tauri.localhost")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, method)
            .body(Body::empty())
            .unwrap();
        let (status, headers, _) = ask(&db, None, &[], preflight).await;
        assert_eq!(status, StatusCode::OK, "{method}");
        let allowed = headers[header::ACCESS_CONTROL_ALLOW_METHODS]
            .to_str()
            .unwrap();
        assert!(
            allowed.split(',').any(|one| one == method),
            "{method}: {allowed}"
        );
    }
}
