//! The local agent: the same engine as the desktop app (sending with files, certificate switch and shown redirects,
//! collections in folders, the mock server, the OAuth redirect listener, native file dialogs), served on this computer's
//! loopback so the web app can use it. A browser alone can't do any of that; with the agent the web app and the desktop
//! app run the same Rust code.
//!
//! Protocol: `POST /rpc/<command>` with the arguments of the desktop app's command as a JSON object (the same names the
//! frontend passes to `invoke`), answered with `{"ok": value}` or `{"err": "message"}`. `GET /hello` says what is
//! listening, with no secrets, so a page can tell "not running" from "wrong code".
//!
//! Who may use it: only this computer (it binds 127.0.0.1 and checks the Host header, against DNS rebinding), and only a
//! page that has the pairing code (a random secret printed when the agent starts, which the user pastes into the web
//! app once). Any website can *ask*; none can get an answer without the code.

use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::{collections, git, http, mock, oauth, vault};

/// Where the agent listens unless told otherwise.
pub const DEFAULT_PORT: u16 = 47831;
/// A request body can hold a whole file's worth of text; this only stops nonsense.
const MAX_BODY: usize = 512 * 1024 * 1024;

/// A fresh pairing code: 128 random bits as hex.
pub fn new_token() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Where the pairing code is kept between runs, so the web app is paired once and stays paired.
pub fn token_path() -> PathBuf {
    let dir = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(std::env::temp_dir);
    dir.join("play-request").join("agent-token")
}

/// The saved pairing code, or a new one saved now (always a new one with `renew`).
pub fn load_or_create_token(renew: bool) -> std::io::Result<String> {
    let path = token_path();
    if !renew
        && let Ok(saved) = std::fs::read_to_string(&path)
    {
        let saved = saved.trim();
        if saved.len() >= 32 {
            return Ok(saved.to_string());
        }
    }
    let token = new_token();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, &token)?;
    Ok(token)
}

/// Compares in time that doesn't depend on where the first difference is.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Serves until `stop` says so (connections already open finish what they are doing). `listener` is bound to 127.0.0.1;
/// `token` is the pairing code.
pub async fn serve(listener: TcpListener, token: String, mut stop: watch::Receiver<bool>) {
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let token: Arc<str> = token.into();
    loop {
        let stream = tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => stream,
                Err(_) => continue,
            },
            _ = stop.changed() => return,
        };
        let token = token.clone();
        let mut conn_stop = stop.clone();
        tauri::async_runtime::spawn(async move {
            let service = service_fn(move |req| handle(req, token.clone(), port));
            let conn = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service);
            tokio::pin!(conn);
            tokio::select! {
                _ = conn.as_mut() => {}
                // Turned off: finish the request in flight, then close, so a page that kept its connection open can't go on using it.
                _ = conn_stop.changed() => {
                    conn.as_mut().graceful_shutdown();
                    let _ = conn.await;
                }
            }
        });
    }
}

/// Serves until the process ends (the standalone agent).
pub async fn serve_forever(listener: TcpListener, token: String) {
    let (_keep, stop) = watch::channel(false); // the sender lives as long as this call, so the server is never told to stop
    serve(listener, token, stop).await;
}

// The desktop app can run the agent itself, so one program is enough: the user turns it on in the app, and the web app
// is paired with the code shown there (the same code the standalone agent keeps, so pairing is once whichever runs).

struct Running {
    stop: watch::Sender<bool>,
    port: u16,
    token: String,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

/// Whether this app is serving the web app, and what the web app needs to pair with it.
#[derive(Serialize, Debug)]
pub struct AgentStatus {
    running: bool,
    port: u16,
    code: String,
}

fn status() -> AgentStatus {
    match RUNNING.lock().unwrap().as_ref() {
        Some(r) => AgentStatus { running: true, port: r.port, code: r.token.clone() },
        None => AgentStatus { running: false, port: 0, code: String::new() },
    }
}

/// Starts serving on 127.0.0.1 (port 0 picks a free one) with this pairing code.
pub async fn start_with(port: u16, token: String) -> Result<AgentStatus, String> {
    if RUNNING.lock().unwrap().is_some() {
        return Err("The agent is already on in this app.".into());
    }
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| {
        format!("Can't listen on 127.0.0.1:{port}: {e}. Is the standalone agent (pnpm agent) already running? Stop it, or use another port.")
    })?;
    let bound = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (stop, rx) = watch::channel(false);
    tauri::async_runtime::spawn(serve(listener, token.clone(), rx));
    *RUNNING.lock().unwrap() = Some(Running { stop, port: bound, token });
    Ok(status())
}

/// Lets the web app use this app's engine: starts the agent on `port` with the saved pairing code.
#[tauri::command]
pub async fn agent_start(port: u16) -> Result<AgentStatus, String> {
    let token = load_or_create_token(false)
        .map_err(|e| format!("Can't save the pairing code to {}: {e}", token_path().display()))?;
    start_with(port, token).await
}

/// Stops it. Requests the web app already has in flight finish; nothing new gets in.
#[tauri::command]
pub fn agent_stop() {
    if let Some(r) = RUNNING.lock().unwrap().take() {
        let _ = r.stop.send(true);
    }
}

#[tauri::command]
pub fn agent_status() -> AgentStatus {
    status()
}

type Reply = Response<Full<Bytes>>;

fn reply(status: StatusCode, body: Value) -> Reply {
    let mut res = Response::new(Full::new(Bytes::from(body.to_string())));
    *res.status_mut() = status;
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    res
}

/// The CORS headers for the page that asked: its own origin is echoed back (never `*` for anything but /hello, which has
/// nothing to protect). `Allow-Private-Network` answers Chrome's check for a public page reaching a local address.
fn cors(res: &mut Reply, origin: Option<&HeaderValue>) {
    let Some(origin) = origin else { return };
    let h = res.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    h.insert(header::VARY, HeaderValue::from_static("Origin"));
    h.insert(
        "access-control-allow-private-network",
        HeaderValue::from_static("true"),
    );
}

async fn handle(
    req: Request<Incoming>,
    token: Arc<str>,
    port: u16,
) -> Result<Reply, Infallible> {
    let origin = req.headers().get(header::ORIGIN).cloned();
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    // Only this computer's own names for it: a page that got another name to point here (DNS rebinding) is turned away.
    let mine = [format!("127.0.0.1:{port}"), format!("localhost:{port}"), format!("[::1]:{port}")];
    let mut res = if !mine.iter().any(|m| *m == host) {
        reply(StatusCode::FORBIDDEN, json!({ "err": "Wrong host name." }))
    } else {
        route(req, &token).await
    };
    cors(&mut res, origin.as_ref());
    Ok(res)
}

async fn route(req: Request<Incoming>, token: &str) -> Reply {
    let (parts, body) = req.into_parts();
    match (&parts.method, parts.uri.path()) {
        (&Method::OPTIONS, _) => {
            let mut res = Response::new(Full::new(Bytes::new()));
            *res.status_mut() = StatusCode::NO_CONTENT;
            let h = res.headers_mut();
            h.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, OPTIONS"),
            );
            h.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("authorization, content-type"),
            );
            h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
            res
        }
        (&Method::GET, "/hello") => reply(
            StatusCode::OK,
            json!({ "agent": "play-request", "version": env!("CARGO_PKG_VERSION"), "protocol": 1 }),
        ),
        (&Method::POST, path) if path.starts_with("/rpc/") => {
            let given = parts
                .headers
                .get(header::AUTHORIZATION)
                .and_then(|h| h.to_str().ok())
                .and_then(|h| h.strip_prefix("Bearer "))
                .unwrap_or("");
            if !same(given, token) {
                return reply(
                    StatusCode::UNAUTHORIZED,
                    json!({ "err": "The pairing code is missing or wrong." }),
                );
            }
            let Ok(collected) = Limited::new(body, MAX_BODY).collect().await else {
                return reply(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    json!({ "err": "The request is too large." }),
                );
            };
            let command = &path["/rpc/".len()..];
            match dispatch(command, &collected.to_bytes()).await {
                Ok(value) => reply(StatusCode::OK, json!({ "ok": value })),
                Err(message) => reply(StatusCode::OK, json!({ "err": message })),
            }
        }
        _ => reply(StatusCode::NOT_FOUND, json!({ "err": "Not found." })),
    }
}

/// Reads the command's arguments out of the request body.
fn args<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, String> {
    serde_json::from_slice(if body.is_empty() { b"{}" } else { body })
        .map_err(|e| format!("Bad arguments: {e}"))
}

fn value<T: serde::Serialize>(result: Result<T, String>) -> Result<Value, String> {
    result.and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
}

/// Runs one command. The names and arguments are those of the desktop app's commands (src/hostTauri.ts), plus the dialogs
/// the desktop app gets from its dialog plugin, and `ping`.
async fn dispatch(command: &str, body: &[u8]) -> Result<Value, String> {
    #[derive(Deserialize)]
    struct Request {
        req: http::Req,
    }
    #[derive(Deserialize)]
    struct Id {
        id: String,
    }
    #[derive(Deserialize)]
    struct Root {
        root: String,
    }
    #[derive(Deserialize)]
    struct RootName {
        root: String,
        name: String,
    }
    #[derive(Deserialize)]
    struct Save {
        root: String,
        old: Option<String>,
        name: String,
        content: String,
    }
    #[derive(Deserialize)]
    struct RootFolder {
        root: String,
        folder: String,
    }
    #[derive(Deserialize)]
    struct Commit {
        root: String,
        message: String,
    }
    #[derive(Deserialize)]
    struct SaveFolder {
        root: String,
        folder: String,
        content: String,
    }
    #[derive(Deserialize)]
    struct Port {
        port: u16,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Wait {
        path: String,
        state: String,
        timeout_secs: u64,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Mock {
        routes: Vec<mock::Route>,
        port: u16,
        cors: bool,
        delay_ms: u64,
    }
    #[derive(Deserialize)]
    struct Since {
        since: u64,
    }
    #[derive(Deserialize)]
    struct Title {
        title: String,
    }
    match command {
        "ping" => Ok(json!("pong")),
        "send" => value(http::send(args::<Request>(body)?.req).await),
        "prepare_request" => value(http::prepare_request(args::<Request>(body)?.req)),
        "cancel_send" => {
            http::cancel_send(args::<Id>(body)?.id);
            Ok(Value::Null)
        }
        "list_requests" => value(collections::list_requests(args::<Root>(body)?.root)),
        "load_request" => {
            let a = args::<RootName>(body)?;
            value(collections::load_request(a.root, a.name))
        }
        "save_request" => {
            let a = args::<Save>(body)?;
            value(collections::save_request(a.root, a.old, a.name, a.content))
        }
        "delete_request" => {
            let a = args::<RootName>(body)?;
            value(collections::delete_request(a.root, a.name))
        }
        "load_folder" => {
            let a = args::<RootFolder>(body)?;
            value(collections::load_folder(a.root, a.folder))
        }
        "secret_key" => value(vault::key(vault::SERVICE)),
        "git_status" => value(git::git_status(args::<Root>(body)?.root)),
        "git_commit" => {
            let a = args::<Commit>(body)?;
            value(git::git_commit(a.root, a.message))
        }
        "save_folder" => {
            let a = args::<SaveFolder>(body)?;
            value(collections::save_folder(a.root, a.folder, a.content))
        }
        "oauth_listen" => value(oauth::oauth_listen(args::<Port>(body)?.port).await),
        "oauth_wait" => {
            let a = args::<Wait>(body)?;
            value(oauth::oauth_wait(a.path, a.state, a.timeout_secs).await)
        }
        "oauth_cancel" => {
            oauth::oauth_cancel();
            Ok(Value::Null)
        }
        "mock_start" => {
            let a = args::<Mock>(body)?;
            value(mock::mock_start(a.routes, a.port, a.cors, a.delay_ms).await)
        }
        "mock_stop" => {
            mock::mock_stop();
            Ok(Value::Null)
        }
        "mock_log" => value(Ok(mock::mock_log(args::<Since>(body)?.since))),
        "pick_folder" => Ok(json!(pick(true, args::<Title>(body)?.title).await)),
        "pick_file" => Ok(json!(pick(false, args::<Title>(body)?.title).await)),
        other => Err(format!("The agent has no command \"{other}\".")),
    }
}

/// The operating system's own folder or file dialog, as the desktop app shows. `None` when it is cancelled.
async fn pick(folder: bool, title: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = rfd::FileDialog::new().set_title(&title);
        let chosen = if folder { dialog.pick_folder() } else { dialog.pick_file() };
        chosen.map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    /// An agent on a free port; returns its address.
    fn start() -> String {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let addr = listener.local_addr().unwrap().to_string();
            tauri::async_runtime::spawn(serve_forever(listener, TOKEN.to_string()));
            addr
        })
    }

    fn call(addr: &str, command: &str, body: Value, token: Option<&str>) -> (u16, Value) {
        tauri::async_runtime::block_on(async {
            let mut req = reqwest::Client::new()
                .post(format!("http://{addr}/rpc/{command}"))
                .header("origin", "https://app.test")
                .body(body.to_string());
            if let Some(t) = token {
                req = req.header("authorization", format!("Bearer {t}"));
            }
            let res = req.send().await.unwrap();
            let status = res.status().as_u16();
            (status, serde_json::from_str(&res.text().await.unwrap()).unwrap())
        })
    }

    fn rpc(addr: &str, command: &str, body: Value) -> Value {
        let (status, v) = call(addr, command, body, Some(TOKEN));
        assert_eq!(status, 200, "{v}");
        v
    }

    fn temp_dir(name: &str) -> String {
        let dir = std::env::temp_dir().join(format!("play-request-agent-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.to_string_lossy().into_owned()
    }

    /// Answers one request with `body` after reading the whole request; returns the address.
    fn serve_text(body: &'static str) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        });
        addr
    }

    #[test]
    fn hello_needs_no_code_and_tells_what_is_listening() {
        let addr = start();
        let res = tauri::async_runtime::block_on(async {
            reqwest::Client::new()
                .get(format!("http://{addr}/hello"))
                .header("origin", "https://app.test")
                .send()
                .await
                .unwrap()
        });
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["access-control-allow-origin"], "https://app.test");
        let v: Value = serde_json::from_str(&tauri::async_runtime::block_on(res.text()).unwrap()).unwrap();
        assert_eq!(v["agent"], "play-request");
        assert_eq!(v["protocol"], 1);
        assert!(!v.to_string().contains(TOKEN));
    }

    #[test]
    fn a_command_needs_the_pairing_code() {
        let addr = start();
        let (status, v) = call(&addr, "ping", json!({}), None);
        assert_eq!((status, v["err"].as_str().is_some()), (401, true));
        let (status, _) = call(&addr, "ping", json!({}), Some("wrong"));
        assert_eq!(status, 401);
        let (status, _) = call(&addr, "ping", json!({}), Some(&TOKEN[..31]));
        assert_eq!(status, 401, "a prefix of the code is not the code");
        assert_eq!(rpc(&addr, "ping", json!({})), json!({ "ok": "pong" }));
    }

    #[test]
    fn a_page_asking_first_gets_the_headers_a_browser_needs() {
        let addr = start();
        let res = tauri::async_runtime::block_on(async {
            reqwest::Client::new()
                .request(Method::OPTIONS, format!("http://{addr}/rpc/send"))
                .header("origin", "https://app.test")
                .header("access-control-request-method", "POST")
                .header("access-control-request-headers", "authorization,content-type")
                .header("access-control-request-private-network", "true")
                .send()
                .await
                .unwrap()
        });
        assert_eq!(res.status(), 204);
        let h = res.headers();
        assert_eq!(h["access-control-allow-origin"], "https://app.test");
        assert_eq!(h["access-control-allow-private-network"], "true");
        assert!(h["access-control-allow-headers"].to_str().unwrap().contains("authorization"));
        assert!(h["access-control-allow-methods"].to_str().unwrap().contains("POST"));
    }

    #[test]
    fn another_host_name_is_turned_away() {
        // A page on evil.test that was made to resolve to 127.0.0.1 sends its own name as Host.
        let addr = start();
        let res = tauri::async_runtime::block_on(async {
            reqwest::Client::new()
                .get(format!("http://{addr}/hello"))
                .header("host", "evil.test")
                .send()
                .await
                .unwrap()
        });
        assert_eq!(res.status(), 403);
    }

    #[test]
    fn unknown_commands_and_bad_arguments_are_plain_messages() {
        let addr = start();
        assert_eq!(rpc(&addr, "format_disk", json!({})), json!({ "err": "The agent has no command \"format_disk\"." }));
        let v = rpc(&addr, "list_requests", json!({ "wrong": 1 }));
        assert!(v["err"].as_str().unwrap().starts_with("Bad arguments:"), "{v}");
        let (status, _) = tauri::async_runtime::block_on(async {
            let res = reqwest::Client::new().get(format!("http://{addr}/nope")).send().await.unwrap();
            (res.status().as_u16(), ())
        });
        assert_eq!(status, 404);
    }

    #[test]
    fn collections_in_folders_work_like_the_desktop_app() {
        let addr = start();
        let root = temp_dir("collections");
        let saved = |name: &str, old: Value, content: &str| rpc(&addr, "save_request", json!({ "root": root, "old": old, "name": name, "content": content }));
        assert_eq!(saved("users/Get", Value::Null, "{\"a\":1}"), json!({ "ok": null }));
        assert_eq!(saved("Top", Value::Null, "{}"), json!({ "ok": null }));
        assert_eq!(rpc(&addr, "list_requests", json!({ "root": root })), json!({ "ok": ["Top", "users/Get"] }));
        assert_eq!(rpc(&addr, "load_request", json!({ "root": root, "name": "users/Get" })), json!({ "ok": "{\"a\":1}" }));
        // the rules of the desktop app, in the same words
        assert_eq!(saved("top", Value::Null, "x"), json!({ "err": "A request named \"top\" already exists" }));
        assert_eq!(saved("Renamed", json!("Top"), "{}"), json!({ "ok": null }));
        assert_eq!(rpc(&addr, "delete_request", json!({ "root": root, "name": "Renamed" })), json!({ "ok": null }));
        assert_eq!(rpc(&addr, "list_requests", json!({ "root": root })), json!({ "ok": ["users/Get"] }));
        assert!(rpc(&addr, "list_requests", json!({ "root": format!("{root}/missing") }))["err"].is_string());
        // a folder's settings (`folder.json`) are reached the same way
        assert_eq!(rpc(&addr, "load_folder", json!({ "root": root, "folder": "users" })), json!({ "ok": "" }));
        assert_eq!(rpc(&addr, "save_folder", json!({ "root": root, "folder": "users", "content": "{\"auth\":{}}" })), json!({ "ok": null }));
        assert_eq!(rpc(&addr, "load_folder", json!({ "root": root, "folder": "users" })), json!({ "ok": "{\"auth\":{}}" }));
        assert!(rpc(&addr, "save_folder", json!({ "root": root, "folder": "../out", "content": "{}" }))["err"].is_string());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_request_is_sent_by_the_same_engine_with_its_settings_and_files() {
        let addr = start();
        let target = serve_text("pong");
        let sent = rpc(&addr, "send", json!({ "req": { "method": "GET", "url": target, "headers": "", "bodyType": "none", "body": "", "vars": "" } }));
        assert_eq!(sent["ok"]["status"], 200);
        assert_eq!(sent["ok"]["body"], "pong");

        // a file in a form is read by the agent, from its path on this computer
        let dir = temp_dir("file");
        let path = format!("{dir}/note.txt").replace('\\', "/");
        std::fs::write(&path, "from disk").unwrap();
        let prepared = rpc(&addr, "prepare_request", json!({ "req": { "method": "POST", "url": "x.io", "headers": "", "bodyType": "formdata", "body": format!("f: @{path}"), "vars": "" } }));
        assert!(prepared["ok"]["body"].as_str().unwrap().contains(&format!("<file: {path}>")), "{prepared}");
        let missing = rpc(&addr, "send", json!({ "req": { "method": "POST", "url": "http://127.0.0.1:9/", "headers": "", "bodyType": "binary", "body": format!("{dir}/gone.bin"), "vars": "" } }));
        assert!(missing["err"].as_str().unwrap().starts_with("Can't read the file"), "{missing}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_send_in_flight_is_cancelled_by_a_second_call() {
        let addr = start();
        // a server that accepts and never answers
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let target = silent.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (stream, _) = silent.accept().unwrap();
            std::thread::sleep(std::time::Duration::from_secs(5));
            drop(stream);
        });
        let started = std::time::Instant::now();
        let a = addr.clone();
        let sender = std::thread::spawn(move || {
            rpc(&a, "send", json!({ "req": { "method": "GET", "url": target, "headers": "", "bodyType": "none", "body": "", "vars": "", "id": "agent-cancel", "settings": { "timeoutSecs": 0 } } }))
        });
        std::thread::sleep(std::time::Duration::from_millis(400));
        assert_eq!(rpc(&addr, "cancel_send", json!({ "id": "agent-cancel" })), json!({ "ok": null }));
        assert_eq!(sender.join().unwrap(), json!({ "err": "Request cancelled." }));
        assert!(started.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn the_mock_server_runs_through_the_agent() {
        let addr = start();
        let started = rpc(&addr, "mock_start", json!({ "routes": [], "port": 0, "cors": false, "delayMs": 0 }));
        let port = started["ok"].as_u64().expect("a port");
        assert!(port > 0);
        let again = rpc(&addr, "mock_start", json!({ "routes": [], "port": 0, "cors": false, "delayMs": 0 }));
        assert!(again["err"].as_str().unwrap().contains("already running"), "{again}");
        let log = rpc(&addr, "mock_log", json!({ "since": 0 }));
        assert_eq!(log["ok"]["running"], true);
        assert_eq!(log["ok"]["port"], port);
        rpc(&addr, "mock_stop", json!({}));
        assert_eq!(rpc(&addr, "mock_log", json!({ "since": 0 }))["ok"]["running"], false);
    }

    #[test]
    fn the_sign_in_redirect_is_heard_by_the_agent() {
        let _turn = crate::oauth::FLOW_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let addr = start();
        // the browser is sent to this listener after the provider's login page; the web app waits for what it brings back
        let port = rpc(&addr, "oauth_listen", json!({ "port": 0 }))["ok"].as_u64().expect("a port");
        let waiting = addr.clone();
        let waiter = std::thread::spawn(move || rpc(&waiting, "oauth_wait", json!({ "path": "/callback", "state": "S-agent", "timeoutSecs": 10 })));
        std::thread::sleep(std::time::Duration::from_millis(300));
        let page = tauri::async_runtime::block_on(async {
            reqwest::get(format!("http://127.0.0.1:{port}/callback?code=abc%20123&state=S-agent")).await.unwrap().text().await.unwrap()
        });
        assert!(page.contains("Signed in"), "{page}");
        assert_eq!(waiter.join().unwrap(), json!({ "ok": "abc 123" }));
        // and it can be given up on
        rpc(&addr, "oauth_listen", json!({ "port": 0 }));
        let waiting = addr.clone();
        let waiter = std::thread::spawn(move || rpc(&waiting, "oauth_wait", json!({ "path": "/callback", "state": "S2", "timeoutSecs": 30 })));
        std::thread::sleep(std::time::Duration::from_millis(300));
        rpc(&addr, "oauth_cancel", json!({}));
        assert_eq!(waiter.join().unwrap(), json!({ "err": "Sign-in cancelled." }));
    }

    #[test]
    fn the_app_can_run_the_agent_itself_and_stop_it() {
        // `start_with` takes the code, so no real pairing code file is touched here.
        assert!(!agent_status().running);
        let on = tauri::async_runtime::block_on(start_with(0, TOKEN.to_string())).unwrap();
        assert!(on.running && on.port > 0 && on.code == TOKEN);
        assert_eq!((agent_status().running, agent_status().port), (true, on.port));
        let again = tauri::async_runtime::block_on(start_with(0, TOKEN.to_string())).unwrap_err();
        assert!(again.contains("already on"), "{again}");
        let addr = format!("127.0.0.1:{}", on.port);
        assert_eq!(rpc(&addr, "ping", json!({})), json!({ "ok": "pong" }));

        agent_stop();
        assert!(!agent_status().running);
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(std::net::TcpStream::connect(&addr).is_err(), "nothing listens after it is turned off");

        // a page that kept its connection open must not be able to go on using the agent once it is off
        let on = tauri::async_runtime::block_on(start_with(0, TOKEN.to_string())).unwrap();
        let mut kept = std::net::TcpStream::connect(format!("127.0.0.1:{}", on.port)).unwrap();
        kept.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
        let ask = format!("GET /hello HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", on.port);
        let answered = |kept: &mut std::net::TcpStream| {
            kept.write_all(ask.as_bytes()).ok()?;
            let mut buf = [0u8; 2048];
            let n = kept.read(&mut buf).ok()?;
            (n > 0).then(|| String::from_utf8_lossy(&buf[..n]).into_owned())
        };
        assert!(answered(&mut kept).is_some_and(|r| r.starts_with("HTTP/1.1 200")), "answers while on");
        agent_stop();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(answered(&mut kept).is_none(), "the open connection is closed once it is off");

        // a port that is taken (by the standalone agent, say) says so, and leaves it off
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = taken.local_addr().unwrap().port();
        let err = tauri::async_runtime::block_on(start_with(port, TOKEN.to_string())).unwrap_err();
        assert!(err.contains(&format!("127.0.0.1:{port}")) && err.contains("standalone agent"), "{err}");
        assert!(!agent_status().running);
    }

    #[test]
    fn the_pairing_code_is_random_and_kept() {
        let (a, b) = (new_token(), new_token());
        assert_eq!((a.len(), b.len()), (32, 32));
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert!(same("abc", "abc") && !same("abc", "abd") && !same("abc", "ab") && !same("", "a"));
    }
}
