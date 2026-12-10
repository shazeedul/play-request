//! The browser half of the OAuth 2.0 authorization-code flow: a one-shot listener on 127.0.0.1 that receives the
//! redirect with the `code`. Everything else (URLs, PKCE, token requests) lives in the frontend.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

struct Flow {
    listener: Option<TcpListener>,
    cancel: Arc<Notify>,
}

// One sign-in at a time: starting a new one replaces (and so closes) the old listener.
static FLOW: Mutex<Option<Flow>> = Mutex::new(None);

/// Starts listening on 127.0.0.1 (port 0 picks a free one) and returns the port. Call before opening the browser,
/// so the redirect can never arrive before anything is listening.
#[tauri::command]
pub async fn oauth_listen(port: u16) -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("Can't listen on 127.0.0.1:{port} for the sign-in redirect: {e}"))?;
    let bound = listener.local_addr().map_err(|e| e.to_string())?.port();
    *FLOW.lock().unwrap() = Some(Flow {
        listener: Some(listener),
        cancel: Arc::new(Notify::new()),
    });
    Ok(bound)
}

/// Waits for the browser to be redirected to `path` with `?code=...&state=<state>`. A request with another path or
/// another state is answered and ignored, so a stray request can't end or hijack the sign-in.
#[tauri::command]
pub async fn oauth_wait(path: String, state: String, timeout_secs: u64) -> Result<String, String> {
    let (listener, cancel) = {
        let mut guard = FLOW.lock().unwrap();
        let flow = guard
            .as_mut()
            .ok_or("No sign-in is waiting; start one first.")?;
        (
            flow.listener
                .take()
                .ok_or("This sign-in is already being waited on.")?,
            flow.cancel.clone(),
        )
    };
    let deadline = tokio::time::sleep(Duration::from_secs(timeout_secs));
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            _ = &mut deadline => return Err("Timed out waiting for the browser sign-in.".into()),
            _ = cancel.notified() => return Err("Sign-in cancelled.".into()),
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                if let Some(result) = handle(stream, &path, &state).await {
                    return result;
                }
            }
        }
    }
}

/// Stops a sign-in that is being waited on (or is about to be).
#[tauri::command]
pub fn oauth_cancel() {
    if let Some(flow) = FLOW.lock().unwrap().as_ref() {
        flow.cancel.notify_one();
    }
}

/// Answers one request. `Some` ends the sign-in (code or provider error); `None` means keep waiting.
async fn handle(mut stream: TcpStream, path: &str, state: &str) -> Option<Result<String, String>> {
    let mut buf = vec![0u8; 8192];
    // A connection that says nothing must not hold up the real redirect.
    let n = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf))
        .await
        .ok()?
        .ok()?;
    let request = String::from_utf8_lossy(&buf[..n]);
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok();

    let Some(url) = url.filter(|u| method == "GET" && u.path() == path) else {
        reply(&mut stream, "404 Not Found", "Not found.").await;
        return None;
    };
    let query = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    if query("state").as_deref() != Some(state) {
        reply(&mut stream, "400 Bad Request", "This sign-in link doesn't match the request that is waiting. Close this tab and try again.").await;
        return None;
    }
    if let Some(error) = query("error") {
        let detail = query("error_description")
            .map(|d| format!(": {d}"))
            .unwrap_or_default();
        reply(
            &mut stream,
            "200 OK",
            &format!("Sign-in failed ({error}{detail}). You can close this tab."),
        )
        .await;
        return Some(Err(format!(
            "The provider returned an error: {error}{detail}"
        )));
    }
    match query("code") {
        Some(code) => {
            reply(
                &mut stream,
                "200 OK",
                "Signed in. You can close this tab and go back to the app.",
            )
            .await;
            Some(Ok(code))
        }
        None => {
            reply(&mut stream, "400 Bad Request", "The redirect had no code.").await;
            None
        }
    }
}

async fn reply(stream: &mut TcpStream, status: &str, message: &str) {
    let escaped = message
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Play Request</title><body style=\"font-family:system-ui;margin:3em\"><p>{escaped}</p>"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// The listener is one shared slot, so the tests that use it (here and in agent.rs) take turns.
#[cfg(test)]
pub(crate) static FLOW_TESTS: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    /// What the browser does: one GET against the listener.
    async fn browser(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    // One test, because the listener is a single shared slot and tests run in parallel.
    #[test]
    fn redirect_flow_ignores_strangers_reports_errors_times_out_and_cancels() {
        let _turn = FLOW_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        tauri::async_runtime::block_on(async {
            // A good redirect, after a favicon request, a wrong state and a missing code that must all be ignored.
            let port = oauth_listen(0).await.unwrap();
            let waiter =
                tauri::async_runtime::spawn(oauth_wait("/callback".into(), "S1".into(), 10));
            assert!(
                browser(port, "/favicon.ico")
                    .await
                    .starts_with("HTTP/1.1 404")
            );
            assert!(
                browser(port, "/callback?code=evil&state=WRONG")
                    .await
                    .starts_with("HTTP/1.1 400")
            );
            assert!(
                browser(port, "/callback?state=S1")
                    .await
                    .starts_with("HTTP/1.1 400")
            );
            let ok = browser(port, "/callback?code=abc%20123&state=S1").await;
            assert!(
                ok.starts_with("HTTP/1.1 200") && ok.contains("Signed in"),
                "{ok}"
            );
            assert_eq!(waiter.await.unwrap(), Ok("abc 123".to_string()));

            // The provider says no.
            let port = oauth_listen(0).await.unwrap();
            let waiter = tauri::async_runtime::spawn(oauth_wait("/cb".into(), "S2".into(), 10));
            let page = browser(
                port,
                "/cb?error=access_denied&error_description=User%20said%20%3Cno%3E&state=S2",
            )
            .await;
            assert!(page.contains("User said &lt;no&gt;"), "{page}"); // escaped in the page
            let err = waiter.await.unwrap().unwrap_err();
            assert_eq!(
                err,
                "The provider returned an error: access_denied: User said <no>"
            );

            // Nothing arrives.
            oauth_listen(0).await.unwrap();
            let err = oauth_wait("/callback".into(), "S3".into(), 1)
                .await
                .unwrap_err();
            assert!(err.starts_with("Timed out"), "{err}");

            // Cancelled while waiting, and cancelled before the wait even starts.
            oauth_listen(0).await.unwrap();
            let waiter =
                tauri::async_runtime::spawn(oauth_wait("/callback".into(), "S4".into(), 30));
            tokio::time::sleep(Duration::from_millis(100)).await;
            oauth_cancel();
            assert_eq!(waiter.await.unwrap(), Err("Sign-in cancelled.".to_string()));
            oauth_listen(0).await.unwrap();
            oauth_cancel();
            assert_eq!(
                oauth_wait("/callback".into(), "S5".into(), 30).await,
                Err("Sign-in cancelled.".to_string())
            );

            // Waiting twice, or with nothing started.
            *FLOW.lock().unwrap() = None;
            assert!(
                oauth_wait("/callback".into(), "S6".into(), 1)
                    .await
                    .is_err()
            );

            // A port that is taken gives a readable error.
            let taken = oauth_listen(0).await.unwrap();
            let err = oauth_listen(taken).await.unwrap_err();
            assert!(err.contains(&format!("127.0.0.1:{taken}")), "{err}");
        });
    }
}
