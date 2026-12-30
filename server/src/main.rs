use std::error::Error;
use std::process::ExitCode;
use std::sync::Arc;

use play_request_server::config::Config;
use play_request_server::{AppState, MIGRATOR, admin, app, teams};
use sqlx::MySqlPool;
use tokio::net::TcpListener;

const USAGE: &str = "usage: play-request-server <migrate|serve|admin|team>";

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("migrate") => MIGRATOR.run(&connect().await?).await?,
        Some("serve") => serve().await?,
        Some("admin") => administer(&args[1..]).await?,
        Some("team") => manage_teams(&args[1..]).await?,
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

async fn administer(args: &[String]) -> Result<(), Box<dyn Error>> {
    let [command, email] = args else {
        return Err(admin::USAGE.into());
    };
    let config = Config::from_env()?;
    let db = connect().await?;
    if let Some(link) = admin::run(&db, &config.public_url, command, email).await? {
        if config.public_url_is_default {
            eprintln!(
                "Warning: PUBLIC_URL is not set, so this link starts with {}. Set it to the address people reach the server at.",
                config.public_url
            );
        }
        println!("{link}");
    }
    Ok(())
}

async fn manage_teams(args: &[String]) -> Result<(), Box<dyn Error>> {
    let command = teams::Command::parse(args)?;
    let printed = command.run(&connect().await?).await?;
    if !printed.is_empty() {
        println!("{printed}");
    }
    Ok(())
}

/// The address holds the database password, so it is never printed.
async fn connect() -> Result<MySqlPool, Box<dyn Error>> {
    let url = std::env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is not set")?;
    Ok(MySqlPool::connect(&url).await?)
}

async fn serve() -> Result<(), Box<dyn Error>> {
    let config = Config::from_env()?;
    let db = connect().await?;
    let listener = TcpListener::bind(config.listen).await?;
    println!("Listening on {}", config.listen);
    let state = AppState {
        db,
        config: Arc::new(config),
    };
    axum::serve(listener, app(state)).await?;
    Ok(())
}
