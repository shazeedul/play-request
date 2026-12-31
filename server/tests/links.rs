mod common;

use axum::http::StatusCode;
use common::{PUBLIC_URL, post, send};
use play_request_server::accounts::{invite, normalize_email, reset, set_disabled};
use play_request_server::{admin, tokens};
use serde_json::{Value, json};
use sqlx::MySqlPool;

const PASSWORD: &str = "correct horse battery";

async fn use_link(db: &MySqlPool, token: &str, password: &str) -> (StatusCode, Value) {
    let path = format!("/api/links/{token}");
    post(db, &path, json!({ "password": password })).await
}

async fn password_hash(db: &MySqlPool, email: &str) -> Option<String> {
    sqlx::query_scalar("SELECT password_hash FROM users WHERE email = ?")
        .bind(email)
        .fetch_one(db)
        .await
        .unwrap()
}

/// A session row, as signing in will make one.
async fn open_session(db: &MySqlPool, email: &str) {
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, last_used_at) \
         SELECT ?, id, UTC_TIMESTAMP() FROM users WHERE email = ?",
    )
    .bind(tokens::new().1)
    .bind(email)
    .execute(db)
    .await
    .unwrap();
}

async fn sessions(db: &MySqlPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM sessions")
        .fetch_one(db)
        .await
        .unwrap()
}

fn error(message: &str) -> Value {
    json!({ "error": message })
}

const SPENT: &str = "This link was already used or has expired.";

#[test]
fn tokens_are_url_safe_and_stored_as_sha_256() {
    let (token, hash) = tokens::new();
    // 32 bytes in base64url without padding.
    assert_eq!(token.len(), 43);
    assert!(
        token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    );
    assert_eq!(hash, tokens::hash(&token));
    assert_ne!(tokens::new().0, token);
    assert_eq!(
        tokens::hash("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
fn what_is_not_an_email_is_refused() {
    for typed in ["", "   ", "a", "@x.test", "a@", "a b@x.test", "a@b@x.test"] {
        assert!(normalize_email(typed).is_err(), "{typed:?}");
    }
    let long = format!("{}@x.test", "a".repeat(248));
    assert!(normalize_email(&long).is_err());
    assert_eq!(normalize_email("\t JOSÉ@X.test \n").unwrap(), "josé@x.test");
}

#[sqlx::test]
async fn an_invite_makes_a_user_with_a_personal_team(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();

    let (role, personal, is_admin): (String, bool, bool) = sqlx::query_as(
        "SELECT CAST(m.role AS CHAR), t.personal_user_id = u.id, u.is_admin \
         FROM users u JOIN members m ON m.user_id = u.id JOIN teams t ON t.id = m.team_id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!((role.as_str(), personal, is_admin), ("owner", true, false));

    let (stored, days): (String, i64) = sqlx::query_as(
        "SELECT token_hash, CAST(TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), expires_at) AS SIGNED) \
         FROM links",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(stored, tokens::hash(&token));
    assert!((167..=168).contains(&days), "{days} hours");
}

#[sqlx::test]
async fn a_link_sets_the_password_once(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();

    let (status, _) = use_link(&db, &token, PASSWORD).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let hash = password_hash(&db, "a@x.test").await.unwrap();
    assert!(hash.starts_with("$argon2id$"));

    let again = use_link(&db, &token, "another long password").await;
    assert_eq!(again, (StatusCode::GONE, error(SPENT)));
    assert_eq!(password_hash(&db, "a@x.test").await.unwrap(), hash);
}

#[sqlx::test]
async fn a_link_works_once_even_when_used_twice_at_the_same_moment(db: MySqlPool) {
    for round in 0..5 {
        let email = format!("a{round}@x.test");
        let token = invite(&db, &email, false).await.unwrap();

        let (first, second) = tokio::join!(
            use_link(&db, &token, PASSWORD),
            use_link(&db, &token, PASSWORD)
        );

        let mut statuses = [first.0, second.0];
        statuses.sort();
        assert_eq!(statuses, [StatusCode::NO_CONTENT, StatusCode::GONE]);
    }
}

#[sqlx::test]
async fn an_unknown_link_is_not_valid(db: MySqlPool) {
    let answer = use_link(&db, &tokens::new().0, PASSWORD).await;
    assert_eq!(
        answer,
        (StatusCode::NOT_FOUND, error("This link is not valid."))
    );
}

#[sqlx::test]
async fn an_expired_link_is_refused(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();
    sqlx::query("UPDATE links SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE")
        .execute(&db)
        .await
        .unwrap();

    let answer = use_link(&db, &token, PASSWORD).await;

    assert_eq!(answer, (StatusCode::GONE, error(SPENT)));
    assert_eq!(password_hash(&db, "a@x.test").await, None);
}

#[sqlx::test]
async fn a_short_password_is_refused_and_the_link_stays_usable(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();
    let refused = (
        StatusCode::UNPROCESSABLE_ENTITY,
        error("Use a password of 12 to 128 characters."),
    );

    assert_eq!(use_link(&db, &token, "elevenchars").await, refused);
    assert_eq!(use_link(&db, &token, &"é".repeat(129)).await, refused);
    assert_eq!(password_hash(&db, "a@x.test").await, None);

    // Characters are counted, not bytes.
    let (status, _) = use_link(&db, &token, &"é".repeat(128)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[sqlx::test]
async fn emails_are_one_account_whatever_the_case(db: MySqlPool) {
    invite(&db, " A@X.test ", false).await.unwrap();

    reset(&db, "a@x.test").await.unwrap();
    reset(&db, "A@x.TEST ").await.unwrap();
    set_disabled(&db, " A@X.TEST", true).await.unwrap();

    let second = invite(&db, "a@x.test", false).await.unwrap_err();
    assert_eq!(second.status, StatusCode::CONFLICT);
    let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&db)
        .await
        .unwrap();
    let teams: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM teams")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!((users, teams), (1, 1));
}

#[sqlx::test]
async fn an_unknown_email_cannot_be_reset_or_disabled(db: MySqlPool) {
    let reset = reset(&db, "a@x.test").await.unwrap_err();
    let disabled = set_disabled(&db, "a@x.test", true).await.unwrap_err();
    assert_eq!(reset.status, StatusCode::NOT_FOUND);
    assert_eq!(disabled.status, StatusCode::NOT_FOUND);
}

#[sqlx::test]
async fn a_reset_ends_open_sessions(db: MySqlPool) {
    invite(&db, "a@x.test", false).await.unwrap();
    invite(&db, "b@x.test", false).await.unwrap();
    open_session(&db, "a@x.test").await;
    open_session(&db, "b@x.test").await;

    let token = reset(&db, "a@x.test").await.unwrap();
    let (status, _) = use_link(&db, &token, PASSWORD).await;

    assert_eq!(status, StatusCode::NO_CONTENT);
    // Only the other user's session is left.
    assert_eq!(sessions(&db).await, 1);
}

#[sqlx::test]
async fn setting_a_password_spends_the_users_other_links(db: MySqlPool) {
    let invited = invite(&db, "a@x.test", false).await.unwrap();
    let other = invite(&db, "b@x.test", false).await.unwrap();
    let token = reset(&db, "a@x.test").await.unwrap();

    use_link(&db, &token, PASSWORD).await;

    let old = use_link(&db, &invited, "another long password").await;
    assert_eq!(old, (StatusCode::GONE, error(SPENT)));
    let (status, _) = use_link(&db, &other, PASSWORD).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[sqlx::test]
async fn disabling_ends_open_sessions(db: MySqlPool) {
    invite(&db, "a@x.test", false).await.unwrap();
    open_session(&db, "a@x.test").await;

    set_disabled(&db, "a@x.test", true).await.unwrap();
    assert_eq!(sessions(&db).await, 0);

    set_disabled(&db, "a@x.test", false).await.unwrap();
    let disabled: bool = sqlx::query_scalar("SELECT disabled FROM users")
        .fetch_one(&db)
        .await
        .unwrap();
    assert!(!disabled);
}

#[sqlx::test]
async fn disabling_spends_unused_links_for_good(db: MySqlPool) {
    let invited = invite(&db, "a@x.test", false).await.unwrap();
    let asked = reset(&db, "a@x.test").await.unwrap();
    let other = invite(&db, "b@x.test", false).await.unwrap();

    set_disabled(&db, "a@x.test", true).await.unwrap();
    set_disabled(&db, "a@x.test", false).await.unwrap();

    for old in [invited, asked] {
        let answer = use_link(&db, &old, PASSWORD).await;
        assert_eq!(answer, (StatusCode::GONE, error(SPENT)));
    }
    assert_eq!(password_hash(&db, "a@x.test").await, None);
    let new = reset(&db, "a@x.test").await.unwrap();
    assert_eq!(use_link(&db, &new, PASSWORD).await.0, StatusCode::NO_CONTENT);
    // Another account's link is not touched.
    assert_eq!(use_link(&db, &other, PASSWORD).await.0, StatusCode::NO_CONTENT);
}

#[sqlx::test]
async fn admin_commands_print_links_the_app_can_open(db: MySqlPool) {
    let run = |command, email| admin::run(&db, PUBLIC_URL, command, email);

    let created = run("create", "boss@x.test").await.unwrap().unwrap();
    let invited = run("invite", "a@x.test").await.unwrap().unwrap();
    let reset = run("reset", "a@x.test").await.unwrap().unwrap();
    assert_eq!(run("disable", "a@x.test").await.unwrap(), None);
    assert_eq!(run("enable", "a@x.test").await.unwrap(), None);
    assert!(run("delete", "a@x.test").await.is_err());

    for (line, kind) in [(created, "invite"), (invited, "invite"), (reset, "reset")] {
        let token = line
            .strip_prefix(&format!("{PUBLIC_URL}/#{kind}="))
            .unwrap();
        let stored: String =
            sqlx::query_scalar("SELECT CAST(kind AS CHAR) FROM links WHERE token_hash = ?")
                .bind(tokens::hash(token))
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(stored, kind);
    }
    let admins: Vec<String> = sqlx::query_scalar("SELECT email FROM users WHERE is_admin")
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!(admins, ["boss@x.test"]);
}

#[sqlx::test]
async fn setting_a_password_lifts_the_lockout(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();
    sqlx::query(
        "UPDATE users SET failed_logins = 5, locked_until = UTC_TIMESTAMP() + INTERVAL 15 MINUTE",
    )
    .execute(&db)
    .await
    .unwrap();

    let (status, _) = use_link(&db, &token, PASSWORD).await;

    assert_eq!(status, StatusCode::NO_CONTENT);
    let (failed, unlocked): (u32, bool) =
        sqlx::query_as("SELECT failed_logins, locked_until IS NULL FROM users")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!((failed, unlocked), (0, true));
}

#[sqlx::test]
async fn a_bad_request_is_answered_like_any_other_error(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();
    let path = format!("/api/links/{token}");
    let json = Some("application/json");
    let good = json!({ "password": PASSWORD }).to_string();
    let invalid = error("The request is not valid.");

    for (content_type, body, status) in [
        (json, "{".to_string(), StatusCode::BAD_REQUEST),
        (json, String::new(), StatusCode::BAD_REQUEST),
        (json, "{}".to_string(), StatusCode::UNPROCESSABLE_ENTITY),
        (
            Some("text/plain"),
            good.clone(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
        ),
        (None, good.clone(), StatusCode::UNSUPPORTED_MEDIA_TYPE),
    ] {
        let answer = send(&db, &path, content_type, body.clone()).await;
        assert_eq!(answer, (status, invalid.clone()), "{content_type:?} {body}");
    }
    assert_eq!(password_hash(&db, "a@x.test").await, None);
}

#[sqlx::test]
async fn a_large_body_is_refused(db: MySqlPool) {
    let token = invite(&db, "a@x.test", false).await.unwrap();

    let answer = use_link(&db, &token, &"a".repeat(5000)).await;

    assert_eq!(
        answer,
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            error("The request is too large.")
        )
    );
}
