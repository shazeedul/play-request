// These tests only read; the shared POST helpers go unused.
#[allow(dead_code)]
mod common;

use std::process::Command as Process;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use common::server;
use play_request_server::accounts::invite;
use play_request_server::error::ApiError;
use play_request_server::teams::{Command, Role, create, remove_member, role_of, set_member};
use play_request_server::tokens;
use serde_json::{Value, json};
use sqlx::MySqlPool;

const ANN: &str = "ann@x.test";
const BOB: &str = "bob@x.test";

/// An account, and its user number.
async fn account(db: &MySqlPool, email: &str) -> u64 {
    invite(db, email, false).await.unwrap();
    sqlx::query_scalar("SELECT id FROM users WHERE email = ?")
        .bind(email)
        .fetch_one(db)
        .await
        .unwrap()
}

/// The teams `GET /api/me` shows a user, through a session made for the purpose.
async fn teams_of(db: &MySqlPool, user: u64) -> Value {
    let (token, hash) = tokens::new();
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, last_used_at) VALUES (?, ?, UTC_TIMESTAMP())",
    )
    .bind(hash)
    .bind(user)
    .execute(db)
    .await
    .unwrap();
    let request = Request::get("/api/me")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let response = tower::ServiceExt::oneshot(server(db), request)
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice::<Value>(&body).unwrap()["teams"].take()
}

async fn personal_team(db: &MySqlPool, user: u64) -> u64 {
    sqlx::query_scalar("SELECT id FROM teams WHERE personal_user_id = ?")
        .bind(user)
        .fetch_one(db)
        .await
        .unwrap()
}

fn refusal<T: std::fmt::Debug>(result: Result<T, ApiError>) -> (StatusCode, String) {
    let error = result.unwrap_err();
    (error.status, error.message)
}

fn needs_owner() -> (StatusCode, String) {
    (StatusCode::CONFLICT, "A team needs an owner.".into())
}

async fn command(db: &MySqlPool, args: &[&str]) -> Result<String, ApiError> {
    let args: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
    Command::parse(&args)?.run(db).await
}

#[sqlx::test]
async fn me_shows_each_team_with_its_role(db: MySqlPool) {
    let ann = account(&db, ANN).await;
    let bob = account(&db, BOB).await;
    let web = create(&db, "Web", "  Ann@X.Test ").await.unwrap();
    let api = create(&db, "Api", BOB).await.unwrap();
    set_member(&db, api, " ANN@x.test", Role::Viewer)
        .await
        .unwrap();
    set_member(&db, web, BOB, Role::Editor).await.unwrap();

    let personal = personal_team(&db, ann).await;
    assert_eq!(
        teams_of(&db, ann).await,
        json!([
            { "id": personal, "name": "Personal", "role": "owner", "personal": true },
            { "id": api, "name": "Api", "role": "viewer", "personal": false },
            { "id": web, "name": "Web", "role": "owner", "personal": false },
        ])
    );
    assert_eq!(role_of(&db, web, bob).await.unwrap(), Some(Role::Editor));
    assert_eq!(role_of(&db, api, bob).await.unwrap(), Some(Role::Owner));
    assert_eq!(role_of(&db, api, ann).await.unwrap(), Some(Role::Viewer));
    assert_eq!(role_of(&db, personal, bob).await.unwrap(), None);

    // Adding a member again changes the role.
    set_member(&db, api, ANN, Role::Editor).await.unwrap();
    assert_eq!(role_of(&db, api, ann).await.unwrap(), Some(Role::Editor));
}

#[sqlx::test]
async fn the_last_owner_cannot_be_removed_or_demoted(db: MySqlPool) {
    let ann = account(&db, ANN).await;
    account(&db, BOB).await;
    let team = create(&db, "Web", ANN).await.unwrap();
    set_member(&db, team, BOB, Role::Editor).await.unwrap();

    assert_eq!(refusal(remove_member(&db, team, ANN).await), needs_owner());
    for role in [Role::Editor, Role::Viewer] {
        assert_eq!(
            refusal(set_member(&db, team, ANN, role).await),
            needs_owner()
        );
    }
    assert_eq!(role_of(&db, team, ann).await.unwrap(), Some(Role::Owner));
    set_member(&db, team, ANN, Role::Owner).await.unwrap();

    // With a second owner, the first may go.
    set_member(&db, team, BOB, Role::Owner).await.unwrap();
    set_member(&db, team, ANN, Role::Viewer).await.unwrap();
    remove_member(&db, team, ANN).await.unwrap();
    assert_eq!(role_of(&db, team, ann).await.unwrap(), None);
}

#[sqlx::test]
async fn two_owners_leaving_at_once_leave_one(db: MySqlPool) {
    account(&db, ANN).await;
    account(&db, BOB).await;

    for round in 0..20 {
        let team = create(&db, "Web", ANN).await.unwrap();
        set_member(&db, team, BOB, Role::Owner).await.unwrap();

        // One removes, and one demotes or removes.
        let other = async {
            if round % 2 == 0 {
                remove_member(&db, team, BOB).await
            } else {
                set_member(&db, team, BOB, Role::Viewer).await
            }
        };
        let (first, second) = tokio::join!(remove_member(&db, team, ANN), other);

        let refused = match (first, second) {
            (Ok(()), Err(error)) | (Err(error), Ok(())) => (error.status, error.message),
            both => panic!("round {round}: one of two must be refused, got {both:?}"),
        };
        assert_eq!(refused, needs_owner(), "round {round}");
    }
}

#[sqlx::test]
async fn a_personal_team_takes_no_other_members(db: MySqlPool) {
    let ann = account(&db, ANN).await;
    let bob = account(&db, BOB).await;
    let personal = personal_team(&db, ann).await;

    for role in [Role::Owner, Role::Editor, Role::Viewer] {
        assert_eq!(
            refusal(set_member(&db, personal, BOB, role).await),
            (
                StatusCode::CONFLICT,
                "A personal team takes no other members.".into()
            )
        );
    }
    assert_eq!(role_of(&db, personal, bob).await.unwrap(), None);
    // Its owner stays its owner.
    assert_eq!(
        refusal(set_member(&db, personal, ANN, Role::Viewer).await),
        needs_owner()
    );
    assert_eq!(
        refusal(remove_member(&db, personal, ANN).await),
        needs_owner()
    );
}

#[sqlx::test]
async fn a_removed_member_no_longer_sees_the_team(db: MySqlPool) {
    account(&db, ANN).await;
    let bob = account(&db, BOB).await;
    let team = create(&db, "Web", ANN).await.unwrap();
    set_member(&db, team, BOB, Role::Editor).await.unwrap();
    assert_eq!(teams_of(&db, bob).await.as_array().unwrap().len(), 2);

    remove_member(&db, team, "Bob@x.test").await.unwrap();

    let personal = personal_team(&db, bob).await;
    assert_eq!(
        teams_of(&db, bob).await,
        json!([{ "id": personal, "name": "Personal", "role": "owner", "personal": true }])
    );
    assert_eq!(role_of(&db, team, bob).await.unwrap(), None);
}

#[sqlx::test]
async fn what_does_not_exist_is_refused_by_name(db: MySqlPool) {
    account(&db, ANN).await;
    account(&db, BOB).await;
    let team = create(&db, "Web", ANN).await.unwrap();
    let not_found = |message: &str| (StatusCode::NOT_FOUND, message.to_string());

    let nobody = "nobody@x.test";
    assert_eq!(
        refusal(create(&db, "Api", nobody).await),
        not_found("No account has this email.")
    );
    assert_eq!(
        refusal(set_member(&db, team, nobody, Role::Viewer).await),
        not_found("No account has this email.")
    );
    assert_eq!(
        refusal(set_member(&db, 999, ANN, Role::Viewer).await),
        not_found("No team has this number.")
    );
    assert_eq!(
        refusal(remove_member(&db, 999, ANN).await),
        not_found("No team has this number.")
    );
    assert_eq!(
        refusal(remove_member(&db, team, BOB).await),
        not_found("This person is not in the team.")
    );
    for name in ["  ", "two\nlines", &"n".repeat(256)] {
        assert_eq!(
            refusal(create(&db, name, ANN).await),
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                "Use a team name of 1 to 255 characters.".into()
            )
        );
    }
    // A refused command leaves no team behind.
    let teams: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM teams WHERE personal_user_id IS NULL")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(teams, 1);
}

#[sqlx::test]
async fn the_commands_make_change_and_list_teams(db: MySqlPool) {
    let ann = account(&db, ANN).await;
    let bob = account(&db, BOB).await;

    let id = command(&db, &["create", " Web team ", ANN]).await.unwrap();
    let team: u64 = id.parse().unwrap();
    assert_eq!(
        command(&db, &["add", &id, BOB, "editor"]).await.unwrap(),
        ""
    );
    assert_eq!(role_of(&db, team, bob).await.unwrap(), Some(Role::Editor));
    command(&db, &["add", &id, BOB, "owner"]).await.unwrap();
    assert_eq!(role_of(&db, team, bob).await.unwrap(), Some(Role::Owner));
    assert_eq!(command(&db, &["remove", &id, BOB]).await.unwrap(), "");
    assert_eq!(role_of(&db, team, bob).await.unwrap(), None);

    let (first, second) = (personal_team(&db, ann).await, personal_team(&db, bob).await);
    assert_eq!(
        command(&db, &["list"]).await.unwrap(),
        format!("{first}\tPersonal ({ANN})\n{second}\tPersonal ({BOB})\n{team}\tWeb team")
    );
}

#[test]
fn a_command_that_cannot_be_read_says_why() {
    let parse = |args: &[&str]| {
        let args: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
        Command::parse(&args).err().map(|error| error.message)
    };

    for args in [&[][..], &["drop"], &["create", "Web"], &["list", "all"]] {
        let message = parse(args).unwrap();
        assert!(message.starts_with("usage: "), "{message}");
    }
    assert_eq!(
        parse(&["add", "1", ANN, "admin"]).unwrap(),
        "A role is owner, editor or viewer."
    );
    assert_eq!(
        parse(&["remove", "one", ANN]).unwrap(),
        "No team has this number."
    );
}

/// The command line is checked before the database is reached, so none is needed here.
#[test]
fn a_failed_command_prints_why_and_exits_non_zero() {
    let output = Process::new(env!("CARGO_BIN_EXE_play-request-server"))
        .args(["team", "add", "1", ANN, "admin"])
        .env_remove("DATABASE_URL")
        .output()
        .unwrap();

    assert!(!output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stderr).trim(),
        "A role is owner, editor or viewer."
    );
    assert!(output.stdout.is_empty());
}
