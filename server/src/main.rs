use std::error::Error;
use std::process::ExitCode;
use std::sync::Arc;

use play_request_server::config::Config;
use play_request_server::{AppState, MIGRATOR, app};
use sqlx::MySqlPool;
use tokio::net::TcpListener;

const USAGE: &str = "usage: play-request-server <migrate|serve>";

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
    match std::env::args().nth(1).as_deref() {
        Some("migrate") => MIGRATOR.run(&connect().await?).await?,
        Some("serve") => serve().await?,
        _ => return Err(USAGE.into()),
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
