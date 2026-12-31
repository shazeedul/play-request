//! Account administration over HTTP: the `/api/admin` routes.

// Requests here carry a session, so the shared POST helpers go partly unused.
#[allow(dead_code)]
mod common;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use common::{PUBLIC_URL, post, server};
use play_request_server::accounts::invite;
use play_request_server::tokens;
use serde_json::{Value, json};
use sqlx::MySqlPool;
use tower::ServiceExt;

const ADMIN: &str = "ann@x.test";
const BOB: &str = "bob@x.test";
const PASSWORD: &str = "correct horse battery";

/// A signed-in account.
struct Person {
    id: u64,
    token: String,
}

async fn person(db: &MySqlPool, email: &str, is_admin: bool) -> Person {
    invite(db, email, is_admin).await.unwrap();
    let id = sqlx::query_scalar("SELECT id FROM users WHERE email = ?")
        .bind(email)
        .fetch_one(db)
        .await
        .unwrap();
    let (token, hash) = tokens::new();
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, last_used_at) VALUES (?, ?, UTC_TIMESTAMP())",
    )
    .bind(hash)
    .bind(id)
    .execute(db)
    .await
    .unwrap();
    Person { id, token }
}

/// The answer's status and body; a body that isn't JSON reads as `null`.
async fn call(
    db: &MySqlPool,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    if body.is_some() {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
    let response = server(db)
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn error(message: &str) -> Value {
    json!({ "error": message })
}

/// The token of the link in an answer, which must be of this kind.
fn token_in(answer: &Value, kind: &str) -> String {
    let link = answer["link"].as_str().unwrap_or_default();
    link.strip_prefix(&format!("{PUBLIC_URL}/#{kind}="))
        .unwrap_or_else(|| panic!("not a {kind} link: {answer}"))
        .to_string()
}

async fn set_password(db: &MySqlPool, token: &str) {
    let path = format!("/api/links/{token}");
    let (status, body) = post(db, &path, json!({ "password": PASSWORD })).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}

async fn sign_in(db: &MySqlPool, email: &str) -> StatusCode {
    let body = json!({ "email": email, "password": PASSWORD });
    post(db, "/api/login", body).await.0
}

#[sqlx::test]
async fn only_an_admin_reaches_people(db: MySqlPool) {
    let admin = person(&db, ADMIN, true).await;
    let bob = person(&db, BOB, false).await;
    let one = format!("/api/admin/users/{}", admin.id);
    let reset = format!("{one}/reset");
    let routes = [
        ("GET", "/api/admin/users", None),
        (
            "POST",
            "/api/admin/users",
            Some(json!({ "email": "new@x.test" })),
        ),
        ("POST", reset.as_str(), None),
        ("PATCH", one.as_str(), Some(json!({ "disabled": true }))),
    ];

    for (method, path, body) in routes {
        let (status, answer) = call(&db, Some(&bob.token), method, path, body.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {path}");
        assert_eq!(answer, error("You are not allowed to do that."));
        let (status, _) = call(&db, None, method, path, body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
    // None of it happened.
    let (status, people) = call(&db, Some(&admin.token), "GET", "/api/admin/users", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        people,
        json!([
            { "id": admin.id, "email": ADMIN, "isAdmin": true, "disabled": false, "invited": true },
            { "id": bob.id, "email": BOB, "isAdmin": false, "disabled": false, "invited": true },
        ])
    );
}

#[sqlx::test]
async fn an_invite_link_from_the_app_sets_a_password(db: MySqlPool) {
    let admin = person(&db, ADMIN, true).await;
    let token = Some(admin.token.as_str());
    let new = json!({ "email": " Bob@X.test " });

    let (status, answer) = call(&db, token, "POST", "/api/admin/users", Some(new.clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    set_password(&db, &token_in(&answer, "invite")).await;
    assert_eq!(sign_in(&db, BOB).await, StatusCode::OK);

    let (_, people) = call(&db, token, "GET", "/api/admin/users", None).await;
    let bob = &people[1];
    assert_eq!(
        (&bob["email"], &bob["isAdmin"], &bob["invited"]),
        (&json!(BOB), &json!(false), &json!(false))
    );

    let (status, answer) = call(&db, token, "POST", "/api/admin/users", Some(new)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(answer, error("An account with this email already exists."));

    let path = format!("/api/admin/users/{}/reset", bob["id"]);
    let (status, answer) = call(&db, token, "POST", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    set_password(&db, &token_in(&answer, "reset")).await;

    let (status, answer) = call(&db, token, "POST", "/api/admin/users/999999/reset", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(answer, error("Not found."));
}

#[sqlx::test]
async fn disabling_ends_the_session_at_once(db: MySqlPool) {
    let admin = person(&db, ADMIN, true).await;
    let bob = person(&db, BOB, false).await;
    let token = Some(admin.token.as_str());
    let path = format!("/api/admin/users/{}", bob.id);

    let disable = Some(json!({ "disabled": true }));
    let (status, _) = call(&db, token, "PATCH", &path, disable.clone()).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = call(&db, Some(&bob.token), "GET", "/api/me", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (_, people) = call(&db, token, "GET", "/api/admin/users", None).await;
    assert_eq!(people[1]["disabled"], json!(true));

    let enable = Some(json!({ "disabled": false }));
    let (status, _) = call(&db, token, "PATCH", &path, enable).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // Enabling brings no session back.
    let (status, _) = call(&db, Some(&bob.token), "GET", "/api/me", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, answer) = call(&db, token, "PATCH", "/api/admin/users/999999", disable).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(answer, error("Not found."));
}

#[sqlx::test]
async fn an_admin_cannot_disable_themself(db: MySqlPool) {
    let admin = person(&db, ADMIN, true).await;
    let token = Some(admin.token.as_str());
    let path = format!("/api/admin/users/{}", admin.id);

    let (status, answer) = call(
        &db,
        token,
        "PATCH",
        &path,
        Some(json!({ "disabled": true })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(answer, error("You can't disable yourself."));
    let (status, _) = call(&db, token, "GET", "/api/me", None).await;
    assert_eq!(status, StatusCode::OK);
}
