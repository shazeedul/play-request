// Requests here carry a session, so the shared POST helpers go unused.
#[allow(dead_code)]
mod common;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use common::server;
use play_request_server::accounts::invite;
use play_request_server::{MIGRATOR, tokens};
use serde_json::{Value, json};
use sqlx::MySqlPool;
use tower::ServiceExt;

const ANN: &str = "ann@x.test";
const BOB: &str = "bob@x.test";
const CAT: &str = "cat@x.test";
const DAN: &str = "dan@x.test";

/// A signed-in account.
struct Person {
    id: u64,
    email: &'static str,
    token: String,
}

async fn person(db: &MySqlPool, email: &'static str) -> Person {
    invite(db, email, false).await.unwrap();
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
    Person { id, email, token }
}

/// The answer's status and body; a body that isn't JSON reads as `null`.
async fn call(
    db: &MySqlPool,
    who: &Person,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {}", who.token));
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

async fn created(db: &MySqlPool, who: &Person, path: &str, name: &str) -> u64 {
    let (status, body) = call(db, who, "POST", path, Some(json!({ "name": name }))).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    body["id"].as_u64().unwrap()
}

async fn team_of(db: &MySqlPool, owner: &Person, name: &str) -> u64 {
    created(db, owner, "/api/teams", name).await
}

async fn workspace_of(db: &MySqlPool, owner: &Person, team: u64, name: &str) -> u64 {
    created(db, owner, &format!("/api/teams/{team}/workspaces"), name).await
}

async fn done(db: &MySqlPool, who: &Person, method: &str, path: &str, body: Option<Value>) {
    let (status, answer) = call(db, who, method, path, body).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{method} {path} {answer}");
}

async fn add(db: &MySqlPool, who: &Person, path: String, email: &str, role: &str) {
    let body = json!({ "email": email, "role": role });
    done(db, who, "PUT", &path, Some(body)).await;
}

async fn read(db: &MySqlPool, who: &Person, team: u64) -> Value {
    let (status, body) = call(db, who, "GET", &format!("/api/teams/{team}"), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

fn error(status: StatusCode, message: &str) -> (StatusCode, Value) {
    (status, json!({ "error": message }))
}

fn not_found() -> (StatusCode, Value) {
    error(StatusCode::NOT_FOUND, "Not found.")
}

fn forbidden() -> (StatusCode, Value) {
    error(StatusCode::FORBIDDEN, "You are not allowed to do that.")
}

fn needs_owner() -> (StatusCode, Value) {
    error(StatusCode::CONFLICT, "A team needs an owner.")
}

fn taken() -> (StatusCode, Value) {
    error(StatusCode::CONFLICT, "That name is already used.")
}

fn member(who: &Person, role: &str) -> Value {
    json!({ "userId": who.id, "email": who.email, "role": role })
}

/// Every route that names a team or a workspace, with a body it would accept.
fn routes(team: u64, workspace: u64, user: u64) -> Vec<(&'static str, String, Option<Value>)> {
    let name = || Some(json!({ "name": "Other" }));
    vec![
        ("GET", format!("/api/teams/{team}"), None),
        ("PATCH", format!("/api/teams/{team}"), name()),
        ("DELETE", format!("/api/teams/{team}"), None),
        (
            "PUT",
            format!("/api/teams/{team}/members"),
            Some(json!({ "email": CAT, "role": "owner" })),
        ),
        ("DELETE", format!("/api/teams/{team}/members/{user}"), None),
        ("POST", format!("/api/teams/{team}/workspaces"), name()),
        ("PATCH", format!("/api/workspaces/{workspace}"), name()),
        ("DELETE", format!("/api/workspaces/{workspace}"), None),
        (
            "PUT",
            format!("/api/workspaces/{workspace}/members"),
            Some(json!({ "email": CAT, "role": "editor" })),
        ),
        (
            "DELETE",
            format!("/api/workspaces/{workspace}/members/{user}"),
            None,
        ),
    ]
}

#[sqlx::test]
async fn creating_a_team_makes_you_owner(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let team = team_of(&db, &ann, "  Web  ").await;

    assert_eq!(
        read(&db, &ann, team).await,
        json!({
            "id": team, "name": "Web", "role": "owner",
            "members": [member(&ann, "owner")], "workspaces": [],
        })
    );
    let (_, me) = call(&db, &ann, "GET", "/api/me", None).await;
    assert_eq!(
        me["teams"][1],
        json!({ "id": team, "name": "Web", "role": "owner", "personal": false })
    );

    done(
        &db,
        &ann,
        "PATCH",
        &format!("/api/teams/{team}"),
        Some(json!({ "name": " Sites " })),
    )
    .await;
    assert_eq!(read(&db, &ann, team).await["name"], "Sites");

    workspace_of(&db, &ann, team, "Shop").await;
    done(&db, &ann, "DELETE", &format!("/api/teams/{team}"), None).await;
    let gone = call(&db, &ann, "GET", &format!("/api/teams/{team}"), None).await;
    assert_eq!(gone, not_found());
}

#[sqlx::test]
async fn names_have_1_to_100_characters(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let team = team_of(&db, &ann, &"é".repeat(100)).await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;

    let refused = error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Use a name of 1 to 100 characters.",
    );
    for name in ["   ", "two\nlines", &"n".repeat(101)] {
        for (method, path) in [
            ("POST", "/api/teams".to_string()),
            ("PATCH", format!("/api/teams/{team}")),
            ("POST", format!("/api/teams/{team}/workspaces")),
            ("PATCH", format!("/api/workspaces/{shop}")),
        ] {
            let body = Some(json!({ "name": name }));
            assert_eq!(call(&db, &ann, method, &path, body).await, refused);
        }
    }
}

#[sqlx::test]
async fn a_member_sees_only_their_workspaces(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    let cat = person(&db, CAT).await;
    let dan = person(&db, DAN).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    let secret = workspace_of(&db, &ann, team, "Secret plans").await;
    let members = |id| format!("/api/workspaces/{id}/members");
    add(&db, &ann, members(shop), BOB, "viewer").await;
    add(&db, &ann, members(shop), CAT, "editor").await;
    add(&db, &ann, members(secret), DAN, "editor").await;

    let seen = read(&db, &bob, team).await;
    assert_eq!(
        seen,
        json!({
            "id": team, "name": "Web", "role": "member",
            "members": [member(&ann, "owner"), member(&bob, "member"), member(&cat, "member")],
            "workspaces": [{
                "id": shop, "name": "Shop", "role": "viewer",
                "members": [member(&bob, "viewer"), member(&cat, "editor")],
            }],
        })
    );
    let text = seen.to_string();
    assert!(
        !text.contains("Secret plans") && !text.contains(DAN),
        "{text}"
    );

    // An owner sees everyone and every workspace, and may edit all of them.
    assert_eq!(
        read(&db, &ann, team).await,
        json!({
            "id": team, "name": "Web", "role": "owner",
            "members": [
                member(&ann, "owner"), member(&bob, "member"),
                member(&cat, "member"), member(&dan, "member"),
            ],
            "workspaces": [
                { "id": secret, "name": "Secret plans", "role": "editor",
                  "members": [member(&dan, "editor")] },
                { "id": shop, "name": "Shop", "role": "editor",
                  "members": [member(&bob, "viewer"), member(&cat, "editor")] },
            ],
        })
    );

    // A workspace Bob is not in answers like one that does not exist.
    for hidden in [secret, 999_999] {
        for (method, path, body) in routes(team, hidden, bob.id) {
            if path.starts_with("/api/workspaces/") {
                let answer = call(&db, &bob, method, &path, body).await;
                assert_eq!(answer, not_found(), "{method} {path}");
            }
        }
    }
}

#[sqlx::test]
async fn inviting_into_a_workspace_adds_the_member_to_the_team(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    let members = format!("/api/workspaces/{shop}/members");

    add(&db, &ann, members.clone(), " Bob@X.test ", "viewer").await;
    let seen = read(&db, &bob, team).await;
    assert_eq!(seen["role"], "member");
    assert_eq!(seen["workspaces"][0]["role"], "viewer");

    // Again changes the workspace role.
    add(&db, &ann, members.clone(), BOB, "editor").await;
    assert_eq!(
        read(&db, &bob, team).await["workspaces"][0]["role"],
        "editor"
    );

    // An owner put in a workspace stays an owner.
    add(&db, &ann, members.clone(), ANN, "viewer").await;
    let seen = read(&db, &ann, team).await;
    assert_eq!(seen["role"], "owner");
    assert_eq!(seen["workspaces"][0]["role"], "editor");

    // No account, or a disabled one: nobody is added.
    sqlx::query("UPDATE users SET disabled = TRUE WHERE id = ?")
        .bind(bob.id)
        .execute(&db)
        .await
        .unwrap();
    for (email, message) in [
        (
            "nobody@x.test",
            "No account has that email. Ask an admin to invite them.",
        ),
        (BOB, "That account is disabled. Ask an admin to enable it."),
    ] {
        for (path, role) in [
            (&members, "editor"),
            (&format!("/api/teams/{team}/members"), "member"),
        ] {
            let body = Some(json!({ "email": email, "role": role }));
            let refused = error(StatusCode::NOT_FOUND, message);
            assert_eq!(call(&db, &ann, "PUT", path, body).await, refused);
        }
    }

    for (path, role, message) in [
        (&members, "owner", "A role is editor or viewer."),
        (
            &format!("/api/teams/{team}/members"),
            "editor",
            "A role is owner or member.",
        ),
    ] {
        let body = Some(json!({ "email": ANN, "role": role }));
        assert_eq!(
            call(&db, &ann, "PUT", path, body).await,
            error(StatusCode::UNPROCESSABLE_ENTITY, message)
        );
    }
}

#[sqlx::test]
async fn only_an_owner_changes_things(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    person(&db, CAT).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    // An editor of a workspace is still no owner of its team.
    add(
        &db,
        &ann,
        format!("/api/workspaces/{shop}/members"),
        BOB,
        "editor",
    )
    .await;
    let before = read(&db, &ann, team).await;

    for (method, path, body) in routes(team, shop, ann.id) {
        if method != "GET" {
            let answer = call(&db, &bob, method, &path, body).await;
            assert_eq!(answer, forbidden(), "{method} {path}");
        }
    }
    assert_eq!(read(&db, &ann, team).await, before);
}

#[sqlx::test]
async fn outsiders_get_404(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    person(&db, CAT).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    let before = read(&db, &ann, team).await;

    for (team, shop) in [(team, shop), (999_999, 999_999)] {
        for user in [ann.id, bob.id] {
            for (method, path, body) in routes(team, shop, user) {
                let answer = call(&db, &bob, method, &path, body).await;
                assert_eq!(answer, not_found(), "{method} {path}");
            }
        }
    }
    for path in ["/api/teams/one", "/api/teams/-1"] {
        assert_eq!(call(&db, &bob, "GET", path, None).await, not_found());
    }
    assert_eq!(read(&db, &ann, team).await, before);

    // Signing in comes first.
    let stranger = Person {
        id: 0,
        email: "",
        token: "nothing".into(),
    };
    for (method, path, body) in routes(team, shop, ann.id) {
        let (status, _) = call(&db, &stranger, method, &path, body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
}

#[sqlx::test]
async fn removal_takes_effect_at_once(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    let cat = person(&db, CAT).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    let lab = workspace_of(&db, &ann, team, "Lab").await;
    let members = |id| format!("/api/workspaces/{id}/members");
    add(&db, &ann, members(shop), BOB, "editor").await;
    add(&db, &ann, members(lab), BOB, "editor").await;
    add(&db, &ann, members(shop), CAT, "viewer").await;

    // Out of one workspace.
    let out = format!("{}/{}", members(shop), bob.id);
    done(&db, &ann, "DELETE", &out, None).await;
    let seen = read(&db, &bob, team).await;
    assert_eq!(seen["workspaces"].as_array().unwrap().len(), 1);
    assert!(!seen.to_string().contains("Shop"), "{seen}");
    assert_eq!(call(&db, &ann, "DELETE", &out, None).await, not_found());

    // One leaves a workspace on their own.
    let own = format!("{}/{}", members(shop), cat.id);
    done(&db, &cat, "DELETE", &own, None).await;
    assert_eq!(read(&db, &cat, team).await["workspaces"], json!([]));

    // Out of the team, and so out of its workspaces.
    let out = format!("/api/teams/{team}/members/{}", bob.id);
    done(&db, &ann, "DELETE", &out, None).await;
    let gone = call(&db, &bob, "GET", &format!("/api/teams/{team}"), None).await;
    assert_eq!(gone, not_found());
    assert_eq!(call(&db, &ann, "DELETE", &out, None).await, not_found());

    // Back in the team, the workspaces do not come back.
    let body = format!("/api/teams/{team}/members");
    add(&db, &ann, body, BOB, "member").await;
    assert_eq!(read(&db, &bob, team).await["workspaces"], json!([]));

    // One leaves the team on their own.
    let own = format!("/api/teams/{team}/members/{}", cat.id);
    done(&db, &cat, "DELETE", &own, None).await;
    let gone = call(&db, &cat, "GET", &format!("/api/teams/{team}"), None).await;
    assert_eq!(gone, not_found());

    // A deleted workspace is gone for everyone.
    done(&db, &ann, "DELETE", &format!("/api/workspaces/{lab}"), None).await;
    let body = Some(json!({ "name": "Lab" }));
    let gone = call(&db, &ann, "PATCH", &format!("/api/workspaces/{lab}"), body).await;
    assert_eq!(gone, not_found());
}

#[sqlx::test]
async fn the_last_owner_cannot_leave_or_be_demoted(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let bob = person(&db, BOB).await;
    let team = team_of(&db, &ann, "Web").await;
    let members = format!("/api/teams/{team}/members");
    let demote = |who: &Person| Some(json!({ "email": who.email, "role": "member" }));
    add(&db, &ann, members.clone(), BOB, "member").await;

    let leave = format!("{members}/{}", ann.id);
    assert_eq!(call(&db, &ann, "DELETE", &leave, None).await, needs_owner());
    let answer = call(&db, &ann, "PUT", &members, demote(&ann)).await;
    assert_eq!(answer, needs_owner());
    add(&db, &ann, members.clone(), ANN, "owner").await;

    // Two owners going at once: one stays.
    for round in 0..20 {
        let team = team_of(&db, &ann, "Web").await;
        let members = format!("/api/teams/{team}/members");
        add(&db, &ann, members.clone(), BOB, "owner").await;
        let leave = format!("{members}/{}", ann.id);
        let other = async {
            if round % 2 == 0 {
                let leave = format!("{members}/{}", bob.id);
                call(&db, &bob, "DELETE", &leave, None).await
            } else {
                call(&db, &bob, "PUT", &members, demote(&bob)).await
            }
        };
        let (first, second) = tokio::join!(call(&db, &ann, "DELETE", &leave, None), other);

        let mut statuses = [first.0, second.0];
        statuses.sort();
        assert_eq!(
            statuses,
            [StatusCode::NO_CONTENT, StatusCode::CONFLICT],
            "round {round}: {first:?} {second:?}"
        );
    }
}

#[sqlx::test]
async fn a_personal_team_is_untouchable(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    person(&db, CAT).await;
    let personal: u64 = sqlx::query_scalar("SELECT id FROM teams WHERE personal_user_id = ?")
        .bind(ann.id)
        .fetch_one(&db)
        .await
        .unwrap();

    for (method, path, body) in routes(personal, 999_999, ann.id) {
        let answer = call(&db, &ann, method, &path, body).await;
        assert_eq!(answer, not_found(), "{method} {path}");
    }
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM members WHERE team_id = ?")
        .bind(personal)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(left, 1);
}

#[sqlx::test]
async fn workspace_names_are_unique_ignoring_case(db: MySqlPool) {
    let ann = person(&db, ANN).await;
    let team = team_of(&db, &ann, "Web").await;
    let shop = workspace_of(&db, &ann, team, "Shop").await;
    let lab = workspace_of(&db, &ann, team, "Lab").await;
    let list = format!("/api/teams/{team}/workspaces");

    let body = Some(json!({ "name": " sHOP " }));
    assert_eq!(call(&db, &ann, "POST", &list, body).await, taken());
    let body = Some(json!({ "name": "SHOP" }));
    let path = format!("/api/workspaces/{lab}");
    assert_eq!(call(&db, &ann, "PATCH", &path, body).await, taken());

    // Its own name in other letters is no clash, nor is the same name in another team.
    let body = Some(json!({ "name": "SHOP" }));
    done(&db, &ann, "PATCH", &format!("/api/workspaces/{shop}"), body).await;
    let other = team_of(&db, &ann, "Api").await;
    workspace_of(&db, &ann, other, "Shop").await;

    // Characters outside the basic plane are told apart.
    workspace_of(&db, &ann, team, "\u{1F680}").await;
    workspace_of(&db, &ann, team, "\u{1F389}").await;
}

#[sqlx::test(migrations = false)]
async fn old_roles_become_member(db: MySqlPool) {
    MIGRATOR.run_to(1, &db).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO users (id, email) VALUES (1, 'a@x.test'), (2, 'b@x.test'), (3, 'c@x.test'); \
         INSERT INTO teams (id, name) VALUES (1, 'Web'); \
         INSERT INTO members (team_id, user_id, role) \
         VALUES (1, 1, 'owner'), (1, 2, 'editor'), (1, 3, 'viewer')",
    )
    .execute(&db)
    .await
    .unwrap();

    MIGRATOR.run(&db).await.unwrap();

    let roles: Vec<String> =
        sqlx::query_scalar("SELECT CAST(role AS CHAR) FROM members ORDER BY user_id")
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(roles, ["owner", "member", "member"]);
}

/// The desktop app is another origin: its browser asks before it changes anything.
#[sqlx::test]
async fn the_desktop_app_may_change_things(db: MySqlPool) {
    for method in ["PATCH", "PUT", "DELETE"] {
        let request = Request::builder()
            .method("OPTIONS")
            .uri("/api/teams/1")
            .header(header::ORIGIN, "http://tauri.localhost")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, method)
            .body(Body::empty())
            .unwrap();
        let response = server(&db).oneshot(request).await.unwrap();
        let allowed = &response.headers()[header::ACCESS_CONTROL_ALLOW_METHODS];
        assert!(allowed.to_str().unwrap().contains(method), "{allowed:?}");
    }
}
