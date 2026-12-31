//! The local agent for the web app. Run it, paste the pairing code it prints into the web app, and keep it running while
//! you use the web app. See src/agent.rs for what it does and who can use it.

use play_request_lib::agent;
use tokio::net::TcpListener;

const HELP: &str = "Play Request local agent\n\nUsage: play-request-agent [--port <n>] [--new-code]\n\n  --port <n>   listen on this port (default 47831)\n  --new-code   make a new pairing code (the web app has to be paired again)\n";

fn main() {
    let mut port = agent::DEFAULT_PORT;
    let mut renew = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => match args.next().and_then(|p| p.parse().ok()) {
                Some(p) => port = p,
                None => return eprintln!("--port needs a number, like --port 47831."),
            },
            "--new-code" => renew = true,
            "-h" | "--help" => return print!("{HELP}"),
            other => return eprintln!("Unknown option \"{other}\".\n\n{HELP}"),
        }
    }
    let token = match agent::load_or_create_token(renew) {
        Ok(t) => t,
        Err(e) => return eprintln!("Can't save the pairing code to {}: {e}", agent::token_path().display()),
    };
    tauri::async_runtime::block_on(async {
        let listener = match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(l) => l,
            Err(e) => return eprintln!("Can't listen on 127.0.0.1:{port}: {e}. Is the agent already running? Try --port <another number>."),
        };
        println!("Play Request local agent, listening on http://127.0.0.1:{port} (this computer only).");
        println!();
        println!("  Pairing code: {token}");
        println!();
        println!("In the web app open Settings, then Local agent, paste the code and press Connect. Keep this window open while you use the web app.");
        agent::serve_forever(listener, token).await;
    });
}
