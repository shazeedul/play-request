//! The `admin` command as it is run: what it prints, and where.

use std::process::{Command, Output};

use play_request_server::MIGRATOR;
use sqlx::MySqlPool;

/// The test database's address. It holds a password, so it is never printed.
fn database_url(db: &MySqlPool) -> String {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL is not set");
    let options = db.connect_options();
    let name = options.get_database().expect("a test database");
    let (address, query) = url.split_once('?').unwrap_or((&url, ""));
    let host = address.find("://").expect("an address") + 3;
    let end = address[host..]
        .find('/')
        .map_or(address.len(), |i| host + i);
    format!("{}/{name}?{query}", &address[..end])
}

fn create(db: &MySqlPool, email: &str, public_url: Option<&str>) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_play-request-server"));
    command
        .args(["admin", "create", email])
        .env("DATABASE_URL", database_url(db))
        .env_remove("LISTEN")
        .env_remove("PUBLIC_URL");
    if let Some(public_url) = public_url {
        command.env("PUBLIC_URL", public_url);
    }
    command.output().unwrap()
}

#[sqlx::test(migrator = "MIGRATOR")]
async fn a_link_made_with_the_default_public_url_comes_with_a_warning(db: MySqlPool) {
    let unset = create(&db, "a@x.test", None);
    assert!(unset.status.success());
    let link = String::from_utf8_lossy(&unset.stdout);
    assert!(link.starts_with("http://localhost:8787/#invite="));
    assert_eq!(link.lines().count(), 1);
    assert!(String::from_utf8_lossy(&unset.stderr).contains("PUBLIC_URL is not set"));

    let set = create(&db, "b@x.test", Some("https://play.example.com"));
    assert!(set.status.success());
    assert!(String::from_utf8_lossy(&set.stdout).starts_with("https://play.example.com/#invite="));
    assert!(set.stderr.is_empty());
}

#[sqlx::test(migrator = "MIGRATOR")]
async fn a_public_url_without_a_scheme_is_refused_before_anything_is_made(db: MySqlPool) {
    let refused = create(&db, "a@x.test", Some("play.example.com"));
    assert!(!refused.status.success());
    assert!(refused.stdout.is_empty());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("PUBLIC_URL"));
    let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(users, 0);
}
