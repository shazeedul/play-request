mod common;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use common::{post, server};
use play_request_server::accounts::{invite, set_disabled};
use play_request_server::tokens;
use serde_json::{Value, json};
use sqlx::MySqlPool;
use tokio::task::JoinSet;
use tower::ServiceExt;

const PASSWORD: &str = "correct horse battery";
const WRONG: &str = "wrong horse battery";
const EMAIL: &str = "a@x.test";

/// A request with a session token, or none.
async fn signed(
    db: &MySqlPool,
    method: &str,
    path: &str,
    token: Option<&str>,
) -> (StatusCode, Value) {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let request = request.body(Body::empty()).unwrap();
    let response = server(db).oneshot(request).await.unwrap();

    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

async fn me(db: &MySqlPool, token: &str) -> (StatusCode, Value) {
    signed(db, "GET", "/api/me", Some(token)).await
}

/// An invited account that has set its password.
async fn account(db: &MySqlPool, email: &str) {
    let link = invite(db, email, false).await.unwrap();
    let (status, _) = post(
        db,
        &format!("/api/links/{link}"),
        json!({ "password": PASSWORD }),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

async fn login(db: &MySqlPool, email: &str, password: &str) -> (StatusCode, Value) {
    post(
        db,
        "/api/login",
        json!({ "email": email, "password": password }),
    )
    .await
}

async fn token(db: &MySqlPool) -> String {
    let (status, body) = login(db, EMAIL, PASSWORD).await;
    assert_eq!(status, StatusCode::OK);
    body["token"].as_str().unwrap().to_string()
}

async fn run(db: &MySqlPool, sql: &'static str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

async fn count(db: &MySqlPool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(db).await.unwrap()
}

fn error(message: &str) -> Value {
    json!({ "error": message })
}

fn wrong() -> (StatusCode, Value) {
    (StatusCode::UNAUTHORIZED, error("Wrong email or password."))
}

fn locked() -> (StatusCode, Value) {
    (
        StatusCode::TOO_MANY_REQUESTS,
        error("Too many attempts. Try again in 15 minutes."),
    )
}

fn signed_out() -> (StatusCode, Value) {
    (StatusCode::UNAUTHORIZED, error("You are signed out."))
}

#[sqlx::test]
async fn signing_in_gives_a_token_that_works_until_sign_out(db: MySqlPool) {
    account(&db, EMAIL).await;

    let (status, body) = login(&db, EMAIL, PASSWORD).await;

    assert_eq!(status, StatusCode::OK);
    let token = body["token"].as_str().unwrap().to_string();
    let id = body["user"]["id"].as_u64().unwrap();
    let user = json!({ "id": id, "email": EMAIL, "isAdmin": false });
    assert_eq!(body, json!({ "token": token, "user": user }));
    // Only the hash is stored.
    let stored: String = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(stored, tokens::hash(&token));

    let other = self::token(&db).await;
    let (status, body) = me(&db, &token).await;
    assert_eq!((status, &body["user"]), (StatusCode::OK, &user));

    let out = signed(&db, "POST", "/api/logout", Some(&token)).await;
    assert_eq!(out, (StatusCode::NO_CONTENT, Value::Null));
    assert_eq!(me(&db, &token).await, signed_out());
    // Signing out ends that session only.
    assert_eq!(me(&db, &other).await.0, StatusCode::OK);
}

#[sqlx::test]
async fn no_token_or_an_unknown_one_is_signed_out(db: MySqlPool) {
    let unknown = tokens::new().0;
    for token in [None, Some(unknown.as_str()), Some("")] {
        assert_eq!(signed(&db, "GET", "/api/me", token).await, signed_out());
        assert_eq!(
            signed(&db, "POST", "/api/logout", token).await,
            signed_out()
        );
    }
}

#[sqlx::test]
async fn wrong_password_and_unknown_email_answer_alike(db: MySqlPool) {
    account(&db, EMAIL).await;
    invite(&db, "invited@x.test", false).await.unwrap();
    account(&db, "off@x.test").await;
    set_disabled(&db, "off@x.test", true).await.unwrap();

    assert_eq!(login(&db, EMAIL, WRONG).await, wrong());
    assert_eq!(login(&db, "nobody@x.test", PASSWORD).await, wrong());
    assert_eq!(login(&db, "not an email", PASSWORD).await, wrong());
    // No password set yet, and a disabled account.
    assert_eq!(login(&db, "invited@x.test", PASSWORD).await, wrong());
    assert_eq!(login(&db, "off@x.test", PASSWORD).await, wrong());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM sessions").await, 0);
}

#[sqlx::test]
async fn five_wrong_passwords_lock_for_a_while(db: MySqlPool) {
    account(&db, EMAIL).await;

    for _ in 0..5 {
        assert_eq!(login(&db, EMAIL, WRONG).await, wrong());
    }
    assert_eq!(login(&db, EMAIL, PASSWORD).await, locked());
    let minutes = count(
        &db,
        "SELECT CAST(TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), locked_until) AS SIGNED) FROM users",
    )
    .await;
    assert!((14..=15).contains(&minutes), "{minutes} minutes");

    run(
        &db,
        "UPDATE users SET locked_until = UTC_TIMESTAMP() - INTERVAL 1 SECOND",
    )
    .await;
    // The count starts over: one more wrong password does not lock again.
    assert_eq!(login(&db, EMAIL, WRONG).await, wrong());
    assert_eq!(login(&db, EMAIL, PASSWORD).await.0, StatusCode::OK);
}

#[sqlx::test]
async fn signing_in_starts_the_count_over(db: MySqlPool) {
    account(&db, EMAIL).await;

    for _ in 0..2 {
        for _ in 0..4 {
            assert_eq!(login(&db, EMAIL, WRONG).await, wrong());
        }
        assert_eq!(login(&db, EMAIL, PASSWORD).await.0, StatusCode::OK);
    }
}

#[sqlx::test]
async fn a_burst_of_wrong_passwords_gets_only_five_guesses(db: MySqlPool) {
    account(&db, EMAIL).await;

    let mut burst = JoinSet::new();
    for _ in 0..20 {
        let db = db.clone();
        burst.spawn(async move { login(&db, EMAIL, WRONG).await });
    }
    let answers = burst.join_all().await;

    let guesses = answers.iter().filter(|&answer| *answer == wrong()).count();
    let refused = answers.iter().filter(|&answer| *answer == locked()).count();
    assert_eq!((guesses, refused), (5, 15));
    assert_eq!(login(&db, EMAIL, PASSWORD).await, locked());
}

/// Signs in with the right password, and makes a change while it is being checked.
async fn changed_while_signing_in(db: &MySqlPool, change: &'static str) -> (StatusCode, Value) {
    account(db, EMAIL).await;
    let pool = db.clone();
    let signing_in = tokio::spawn(async move { login(&pool, EMAIL, PASSWORD).await });
    // The attempt is counted before the password is checked.
    while count(db, "SELECT CAST(failed_logins AS SIGNED) FROM users").await == 0 {
        assert!(!signing_in.is_finished(), "the attempt was never counted");
        tokio::task::yield_now().await;
    }
    run(db, change).await;
    signing_in.await.unwrap()
}

#[sqlx::test]
async fn disabling_during_a_sign_in_leaves_no_session(db: MySqlPool) {
    let answer = changed_while_signing_in(&db, "UPDATE users SET disabled = TRUE").await;

    assert_eq!(answer, wrong());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM sessions").await, 0);
}

#[sqlx::test]
async fn a_new_password_during_a_sign_in_leaves_no_session(db: MySqlPool) {
    let answer = changed_while_signing_in(&db, "UPDATE users SET password_hash = 'new'").await;

    assert_eq!(answer, wrong());
    assert_eq!(count(&db, "SELECT COUNT(*) FROM sessions").await, 0);
}

#[sqlx::test]
async fn a_disabled_user_loses_the_open_session(db: MySqlPool) {
    account(&db, EMAIL).await;
    let token = token(&db).await;

    // The flag alone, with the session row left in place, is enough.
    run(&db, "UPDATE users SET disabled = TRUE").await;

    assert_eq!(me(&db, &token).await, signed_out());
}

#[sqlx::test]
async fn an_unused_session_expires_after_30_days(db: MySqlPool) {
    account(&db, EMAIL).await;
    let token = token(&db).await;

    run(
        &db,
        "UPDATE sessions SET last_used_at = UTC_TIMESTAMP() - INTERVAL 29 DAY",
    )
    .await;
    assert_eq!(me(&db, &token).await.0, StatusCode::OK);
    // Using it starts the 30 days over.
    let idle = count(
        &db,
        "SELECT CAST(TIMESTAMPDIFF(MINUTE, last_used_at, UTC_TIMESTAMP()) AS SIGNED) FROM sessions",
    )
    .await;
    assert!((0..=1).contains(&idle), "{idle} minutes");

    run(
        &db,
        "UPDATE sessions SET last_used_at = UTC_TIMESTAMP() - INTERVAL 30 DAY",
    )
    .await;
    assert_eq!(me(&db, &token).await, signed_out());
}

#[sqlx::test]
async fn capitals_and_spaces_in_the_email_sign_in(db: MySqlPool) {
    account(&db, EMAIL).await;

    let (status, body) = login(&db, "  A@X.Test ", PASSWORD).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["user"]["email"], EMAIL);
}

#[sqlx::test]
async fn me_lists_the_personal_team_as_owner(db: MySqlPool) {
    account(&db, EMAIL).await;
    account(&db, "b@x.test").await;
    let token = token(&db).await;

    let (status, body) = me(&db, &token).await;

    assert_eq!(status, StatusCode::OK);
    let user = body["user"]["id"].as_u64().unwrap();
    let team = body["teams"][0]["id"].as_u64().unwrap();
    assert_eq!(
        body,
        json!({
            "user": { "id": user, "email": EMAIL, "isAdmin": false },
            "teams": [{ "id": team, "name": "Personal", "role": "owner", "personal": true }],
        })
    );
}
