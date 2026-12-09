//! A local mock server that answers from saved examples. The frontend works out the routes (see src/mock.ts); this
//! side matches incoming requests to them and replies.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{HeaderName, HeaderValue};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::watch;

/// One saved example, ready to be served.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    /// The example's name; a request can ask for it with the `x-mock-response-name` header.
    name: String,
    method: String,
    /// `/users/42`, `/users/:id` or `/users/{{id}}`: a segment like the last two matches anything.
    path: String,
    /// Query pairs the request must have. A value starting with `{{` matches any value.
    #[serde(default)]
    query: Vec<(String, String)>,
    /// The body the example was saved for; it only decides between examples of the same route.
    #[serde(default)]
    request_body: String,
    status: u16,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    body: String,
}

// ---------- matching ----------

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            // Bytes, not str slicing: the two characters after a % might be part of a multi-byte character.
            let hex = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(v) = hex {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_wildcard(segment: &str) -> bool {
    (segment.starts_with(':') && segment.len() > 1) || segment.contains("{{")
}

/// How many wildcard segments the route used, or None if the path doesn't match.
fn path_match(route: &str, request: &str) -> Option<usize> {
    let r: Vec<&str> = route.split('/').filter(|s| !s.is_empty()).collect();
    let q: Vec<&str> = request.split('/').filter(|s| !s.is_empty()).collect();
    if r.len() != q.len() {
        return None;
    }
    let mut wild = 0;
    for (a, b) in r.iter().zip(&q) {
        if is_wildcard(a) {
            wild += 1;
        } else if decode(a) != decode(b) {
            return None;
        }
    }
    Some(wild)
}

fn query_match(route: &[(String, String)], request: &[(String, String)]) -> bool {
    route.iter().all(|(k, v)| {
        let (k, v) = (decode(&k.replace('+', " ")), decode(&v.replace('+', " ")));
        request
            .iter()
            .any(|(rk, rv)| *rk == k && (v.starts_with("{{") || *rv == v))
    })
}

fn same_body(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    a == b
        || matches!((serde_json::from_str::<serde_json::Value>(a), serde_json::from_str::<serde_json::Value>(b)), (Ok(x), Ok(y)) if x == y)
}

struct Asked<'a> {
    method: &'a str,
    path: &'a str,
    query: &'a [(String, String)],
    body: &'a str,
    /// `x-mock-response-name` / `x-mock-response-code`: ask for one particular example.
    want_name: Option<&'a str>,
    want_code: Option<u16>,
}

/// The best route for a request: the one with the fewest wildcards, then the one saved for this very body, then the
/// first in the list.
fn find<'a>(routes: &'a [Route], q: &Asked) -> Option<&'a Route> {
    let method = if q.method == "HEAD" { "GET" } else { q.method };
    routes
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            if !r.method.eq_ignore_ascii_case(method) {
                return None;
            }
            let wild = path_match(&r.path, q.path)?;
            if !query_match(&r.query, q.query)
                || q.want_name.is_some_and(|n| r.name != n)
                || q.want_code.is_some_and(|c| r.status != c)
            {
                return None;
            }
            let body_matches =
                !r.request_body.trim().is_empty() && same_body(&r.request_body, q.body);
            Some(((wild, !body_matches, i), r))
        })
        .min_by_key(|(key, _)| *key)
        .map(|(_, r)| r)
}

// ---------- the server ----------

struct State {
    routes: Vec<Route>,
    cors: bool,
    delay: Duration,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    id: u64,
    /// Milliseconds since the epoch.
    time: u64,
    method: String,
    path: String,
    status: u16,
    /// The example that answered, or None for "no example matches".
    matched: Option<String>,
    ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    entries: Vec<LogEntry>,
    /// Ask for entries from here next time.
    next: u64,
    running: bool,
    port: u16,
}

struct Log {
    next: u64,
    entries: VecDeque<LogEntry>,
}
static LOG: Mutex<Log> = Mutex::new(Log {
    next: 0,
    entries: VecDeque::new(),
});
struct Running {
    stop: watch::Sender<bool>,
    port: u16,
}
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

const MAX_LOG: usize = 1000;
const MAX_BODY: usize = 1024 * 1024;
// Replaying these from a saved response would break the reply or hand over a real session.
const NOT_REPLAYED: &[&str] = &[
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "date",
    "content-encoding",
    "set-cookie",
    "proxy-authenticate",
    "proxy-authorization",
];

fn log(method: &str, path: &str, status: u16, matched: Option<&str>, started: Instant) {
    let mut l = LOG.lock().unwrap();
    let id = l.next;
    l.next += 1;
    l.entries.push_back(LogEntry {
        id,
        time: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64),
        method: method.to_string(),
        path: path.to_string(),
        status,
        matched: matched.map(str::to_string),
        ms: started.elapsed().as_millis() as u64,
    });
    while l.entries.len() > MAX_LOG {
        l.entries.pop_front();
    }
}

/// Header values must be visible ASCII; an example name may not be.
fn ascii(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_graphic() || c == ' ' {
                c
            } else {
                '?'
            }
        })
        .collect()
}

fn reply(
    status: u16,
    headers: &[(String, String)],
    body: Vec<u8>,
    cors: bool,
) -> Response<Full<Bytes>> {
    let mut res = Response::new(Full::new(Bytes::from(body)));
    *res.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
    for (k, v) in headers {
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            res.headers_mut().append(name, value);
        }
    }
    if cors {
        let h = res.headers_mut();
        h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
        h.insert(
            "access-control-expose-headers",
            HeaderValue::from_static("*"),
        );
    }
    res
}

async fn handle(
    req: Request<Incoming>,
    st: Arc<State>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let started = Instant::now();
    let method = req.method().clone();
    let target = req
        .uri()
        .path_and_query()
        .map_or("/", |p| p.as_str())
        .to_string();
    let url = reqwest::Url::parse(&format!("http://localhost{target}")).ok();
    let path = url
        .as_ref()
        .map_or("/".to_string(), |u| u.path().to_string());
    let query: Vec<(String, String)> = url
        .as_ref()
        .map(|u| {
            u.query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect()
        })
        .unwrap_or_default();
    let header = |name: &str| {
        req.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let (want_name, want_code) = (
        header("x-mock-response-name"),
        header("x-mock-response-code").and_then(|c| c.trim().parse::<u16>().ok()),
    );

    // A browser asks before a cross-origin call; with CORS on, say yes.
    if st.cors && method == Method::OPTIONS {
        let mut res = reply(204, &[], Vec::new(), true);
        let h = res.headers_mut();
        h.insert(
            "access-control-allow-methods",
            HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS"),
        );
        h.insert(
            "access-control-allow-headers",
            HeaderValue::from_static("*"),
        );
        h.insert("access-control-max-age", HeaderValue::from_static("600"));
        log("OPTIONS", &path, 204, Some("(CORS preflight)"), started);
        return Ok(res);
    }

    let body = match Limited::new(req.into_body(), MAX_BODY).collect().await {
        Ok(b) => String::from_utf8_lossy(&b.to_bytes()).into_owned(),
        Err(_) => {
            log(method.as_str(), &path, 413, None, started);
            return Ok(reply(
                413,
                &[("content-type".into(), "text/plain".into())],
                b"The request body is over 1 MB.".to_vec(),
                st.cors,
            ));
        }
    };

    let incoming = Asked {
        method: method.as_str(),
        path: &path,
        query: &query,
        body: &body,
        want_name: want_name.as_deref(),
        want_code,
    };
    let found = find(&st.routes, &incoming);
    if !st.delay.is_zero() {
        tokio::time::sleep(st.delay).await;
    }
    let res = match found {
        Some(r) => {
            let mut headers: Vec<(String, String)> = r
                .headers
                .iter()
                .filter(|(k, _)| !NOT_REPLAYED.contains(&k.to_ascii_lowercase().as_str()))
                .cloned()
                .collect();
            if !headers
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
            {
                let json = serde_json::from_str::<serde_json::Value>(&r.body).is_ok();
                headers.push((
                    "content-type".into(),
                    if json {
                        "application/json"
                    } else {
                        "text/plain; charset=utf-8"
                    }
                    .into(),
                ));
            }
            headers.push(("x-mock-example".into(), ascii(&r.name)));
            // HEAD gets the headers a GET would, without the body.
            let payload = if method == Method::HEAD {
                Vec::new()
            } else {
                r.body.clone().into_bytes()
            };
            log(method.as_str(), &path, r.status, Some(&r.name), started);
            reply(r.status, &headers, payload, st.cors)
        }
        None => {
            let why = if want_name.is_some() || want_code.is_some() {
                "No example matches this request and the x-mock-response-* header."
            } else {
                "No example matches this request."
            };
            let json = serde_json::json!({ "error": why, "method": method.as_str(), "path": path });
            log(method.as_str(), &path, 404, None, started);
            reply(
                404,
                &[
                    ("content-type".into(), "application/json".into()),
                    ("x-mock-example".into(), "none".into()),
                ],
                json.to_string().into_bytes(),
                st.cors,
            )
        }
    };
    Ok(res)
}

async fn serve(listener: TcpListener, st: Arc<State>, mut stop: watch::Receiver<bool>) {
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let st = st.clone();
                let mut stop = stop.clone();
                tauri::async_runtime::spawn(async move {
                    let conn = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service_fn(move |req| handle(req, st.clone())));
                    tokio::pin!(conn);
                    tokio::select! { _ = &mut conn => {}, _ = stop.changed() => {} }
                });
            }
        }
    }
}

/// Starts serving on 127.0.0.1 (port 0 picks a free one) and returns the port. Only this computer can reach it.
#[tauri::command]
pub async fn mock_start(
    routes: Vec<Route>,
    port: u16,
    cors: bool,
    delay_ms: u64,
) -> Result<u16, String> {
    if RUNNING.lock().unwrap().is_some() {
        return Err("A mock server is already running; stop it first.".into());
    }
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("Can't listen on 127.0.0.1:{port}: {e}"))?;
    let bound = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (stop, rx) = watch::channel(false);
    *LOG.lock().unwrap() = Log {
        next: 0,
        entries: VecDeque::new(),
    };
    let state = Arc::new(State {
        routes,
        cors,
        delay: Duration::from_millis(delay_ms.min(60_000)),
    });
    tauri::async_runtime::spawn(serve(listener, state, rx));
    *RUNNING.lock().unwrap() = Some(Running { stop, port: bound });
    Ok(bound)
}

#[tauri::command]
pub fn mock_stop() {
    if let Some(r) = RUNNING.lock().unwrap().take() {
        let _ = r.stop.send(true);
    }
}

/// The requests the mock has answered since entry `since`.
#[tauri::command]
pub fn mock_log(since: u64) -> LogPage {
    let l = LOG.lock().unwrap();
    let r = RUNNING.lock().unwrap();
    LogPage {
        entries: l
            .entries
            .iter()
            .filter(|e| e.id >= since)
            .cloned()
            .collect(),
        next: l.next,
        running: r.is_some(),
        port: r.as_ref().map_or(0, |r| r.port),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(name: &str, method: &str, path: &str, status: u16, body: &str) -> Route {
        Route {
            name: name.into(),
            method: method.into(),
            path: path.into(),
            query: vec![],
            request_body: String::new(),
            status,
            headers: vec![],
            body: body.into(),
        }
    }
    fn ask<'a>(routes: &'a [Route], method: &'a str, path: &'a str) -> Option<&'a str> {
        find(
            routes,
            &Asked {
                method,
                path,
                query: &[],
                body: "",
                want_name: None,
                want_code: None,
            },
        )
        .map(|r| r.name.as_str())
    }

    #[test]
    fn decoding() {
        assert_eq!(decode("a%20b%2Fc"), "a b/c");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz%4"), "%zz%4");
        assert_eq!(decode("%E2%9C%93"), "✓");
    }

    #[test]
    fn paths_methods_wildcards_and_trailing_slashes() {
        let routes = vec![
            route("list", "GET", "/users", 200, ""),
            route("one", "GET", "/users/:id", 200, ""),
            route("me", "GET", "/users/me", 200, ""),
            route("brace", "GET", "/orders/{{orderId}}/items", 200, ""),
            route("create", "POST", "/users", 201, ""),
            route("root", "GET", "/", 200, ""),
            route("spaced", "GET", "/files/my%20file", 200, ""),
        ];
        assert_eq!(ask(&routes, "GET", "/users"), Some("list"));
        assert_eq!(ask(&routes, "GET", "/users/"), Some("list")); // trailing slash ignored
        assert_eq!(ask(&routes, "GET", "/users/42"), Some("one"));
        assert_eq!(ask(&routes, "GET", "/users/me"), Some("me")); // the literal beats the wildcard
        assert_eq!(ask(&routes, "GET", "/orders/9/items"), Some("brace"));
        assert_eq!(ask(&routes, "POST", "/users"), Some("create"));
        assert_eq!(ask(&routes, "post", "/users"), Some("create"));
        assert_eq!(ask(&routes, "DELETE", "/users"), None);
        assert_eq!(ask(&routes, "GET", "/users/1/2"), None);
        assert_eq!(ask(&routes, "GET", "/"), Some("root"));
        assert_eq!(ask(&routes, "GET", "/nope"), None);
        assert_eq!(ask(&routes, "HEAD", "/users"), Some("list")); // HEAD answers like GET
        assert_eq!(ask(&routes, "GET", "/files/my%20file"), Some("spaced"));
        assert_eq!(ask(&routes, "GET", "/files/my file"), Some("spaced")); // encoded or not
    }

    #[test]
    fn query_constraints_only_when_the_example_has_them() {
        let mut with_query = route("page2", "GET", "/items", 200, "");
        with_query.query = vec![
            ("page".into(), "2".into()),
            ("sort".into(), "{{sortBy}}".into()),
        ];
        let plain = route("any", "GET", "/items", 200, "");
        let routes = vec![with_query, plain];
        let q = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<Vec<_>>()
        };
        let go = |pairs: &[(&str, &str)]| {
            let query = q(pairs);
            find(
                &routes,
                &Asked {
                    method: "GET",
                    path: "/items",
                    query: &query,
                    body: "",
                    want_name: None,
                    want_code: None,
                },
            )
            .map(|r| r.name.clone())
        };
        assert_eq!(
            go(&[("page", "2"), ("sort", "name"), ("extra", "x")]).as_deref(),
            Some("page2")
        ); // extra params are fine, {{..}} matches any value
        assert_eq!(
            go(&[("page", "3"), ("sort", "name")]).as_deref(),
            Some("any")
        ); // wrong value: falls back to the route without constraints
        assert_eq!(go(&[("page", "2")]).as_deref(), Some("any")); // a missing param too
        assert_eq!(go(&[]).as_deref(), Some("any"));
    }

    #[test]
    fn several_examples_for_one_route_choose_by_body_then_order_and_can_be_asked_for() {
        let mut ann = route("Created Ann", "POST", "/users", 201, "");
        ann.request_body = r#"{"name":"Ann"}"#.into();
        let mut bo = route("Created Bo", "POST", "/users", 201, "");
        bo.request_body = r#"{ "name": "Bo" }"#.into();
        let mut bad = route("Invalid", "POST", "/users", 422, "");
        bad.request_body = "{}".into();
        let routes = vec![bad, ann, bo];
        let go = |body: &str, name: Option<&str>, code: Option<u16>| {
            find(
                &routes,
                &Asked {
                    method: "POST",
                    path: "/users",
                    query: &[],
                    body,
                    want_name: name,
                    want_code: code,
                },
            )
            .map(|r| r.name.clone())
        };
        assert_eq!(
            go(r#"{"name":"Bo"}"#, None, None).as_deref(),
            Some("Created Bo")
        ); // same JSON, different spacing
        assert_eq!(
            go(r#"{"name": "Ann"}"#, None, None).as_deref(),
            Some("Created Ann")
        );
        assert_eq!(go("something else", None, None).as_deref(), Some("Invalid")); // nothing fits the body: the first one
        assert_eq!(go("{}", None, Some(201)).as_deref(), Some("Created Ann")); // asked for a status code
        assert_eq!(
            go("{}", Some("Created Bo"), None).as_deref(),
            Some("Created Bo")
        ); // asked for a name
        assert_eq!(go("{}", Some("Nope"), None), None);
        assert_eq!(go("{}", None, Some(500)), None);
    }

    // One test, because the server and its log are single shared slots and tests run in parallel.
    #[test]
    fn serves_examples_over_real_http_logs_them_and_stops() {
        tauri::async_runtime::block_on(async {
            let mut json = route("Found", "GET", "/users/:id", 200, r#"{"id":1}"#);
            json.headers = vec![
                ("content-type".into(), "application/vnd.api+json".into()),
                ("x-id".into(), "7".into()),
                ("content-length".into(), "999".into()),
                ("content-encoding".into(), "gzip".into()),
                ("set-cookie".into(), "sid=secret".into()),
            ];
            let mut text = route("Plain", "GET", "/text", 202, "hello");
            text.name = "Héllo ✓".into();
            let routes = vec![json, text, route("Gone", "DELETE", "/users/1", 410, "")];
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();

            let port = mock_start(routes.clone(), 0, false, 0).await.unwrap();
            let url = |p: &str| format!("http://127.0.0.1:{port}{p}");

            let r = client.get(url("/users/5?x=1")).send().await.unwrap();
            assert_eq!(r.status(), 200);
            assert_eq!(r.headers()["content-type"], "application/vnd.api+json");
            assert_eq!(r.headers()["x-id"], "7");
            assert_eq!(r.headers()["x-mock-example"], "Found");
            assert!(
                r.headers().get("set-cookie").is_none()
                    && r.headers().get("content-encoding").is_none()
            );
            assert_eq!(r.text().await.unwrap(), r#"{"id":1}"#); // the saved content-length of 999 was not replayed

            let r = client.get(url("/text")).send().await.unwrap();
            assert_eq!(
                (
                    r.status().as_u16(),
                    r.headers()["content-type"].to_str().unwrap().to_string()
                ),
                (202, "text/plain; charset=utf-8".to_string())
            );
            assert_eq!(r.headers()["x-mock-example"], "H?llo ?"); // not ASCII: shown with ? rather than breaking the header
            let r = client.head(url("/users/5")).send().await.unwrap();
            assert_eq!(r.status(), 200);
            assert_eq!(r.text().await.unwrap(), ""); // HEAD: headers, no body
            let r = client.delete(url("/users/1")).send().await.unwrap();
            assert_eq!(r.status(), 410);
            assert!(r.headers().get("access-control-allow-origin").is_none()); // CORS is off unless asked for

            let r = client.get(url("/missing")).send().await.unwrap();
            assert_eq!(
                (
                    r.status().as_u16(),
                    r.headers()["x-mock-example"].to_str().unwrap().to_string()
                ),
                (404, "none".to_string())
            );
            let body: serde_json::Value = serde_json::from_str(&r.text().await.unwrap()).unwrap();
            assert_eq!(
                (
                    body["error"].as_str().unwrap(),
                    body["path"].as_str().unwrap()
                ),
                ("No example matches this request.", "/missing")
            );
            let r = client
                .get(url("/users/5"))
                .header("x-mock-response-name", "Nope")
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 404);
            let options = reqwest::Method::OPTIONS;
            let r = client
                .request(options.clone(), url("/users/5"))
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 404); // with CORS off an OPTIONS request is just another request

            // The log has what was asked and how it was answered.
            let page = mock_log(0);
            assert!(page.running && page.port == port);
            let seen: Vec<(String, String, u16, Option<String>)> = page
                .entries
                .iter()
                .map(|e| {
                    (
                        e.method.clone(),
                        e.path.clone(),
                        e.status,
                        e.matched.clone(),
                    )
                })
                .collect();
            assert_eq!(
                seen[0],
                ("GET".into(), "/users/5".into(), 200, Some("Found".into()))
            );
            assert_eq!(seen[4], ("GET".into(), "/missing".into(), 404, None));
            assert_eq!(seen[6], ("OPTIONS".into(), "/users/5".into(), 404, None));
            assert_eq!(seen.len(), 7);
            assert_eq!(mock_log(page.next).entries.len(), 0); // asking from the end gives nothing new
            assert_eq!(mock_log(5).entries.len(), 2);

            // Only one at a time, and the port is released on stop.
            assert!(
                mock_start(routes.clone(), 0, false, 0)
                    .await
                    .unwrap_err()
                    .contains("already running")
            );
            mock_stop();
            tokio::time::sleep(Duration::from_millis(200)).await;
            assert!(client.get(url("/users/5")).send().await.is_err()); // connection refused
            assert!(!mock_log(0).running);

            // CORS on: preflight is answered and every reply carries the headers. A delay slows replies down.
            let port = mock_start(routes, 0, true, 300).await.unwrap();
            let url = |p: &str| format!("http://127.0.0.1:{port}{p}");
            let t = Instant::now();
            let r = client
                .request(options, url("/users/5"))
                .header("origin", "http://app.example")
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 204);
            assert_eq!(r.headers()["access-control-allow-origin"], "*");
            assert!(
                r.headers()["access-control-allow-methods"]
                    .to_str()
                    .unwrap()
                    .contains("DELETE")
            );
            assert!(t.elapsed() < Duration::from_millis(250)); // a preflight is not delayed
            let t = Instant::now();
            let r = client.get(url("/users/5")).send().await.unwrap();
            assert!(t.elapsed() >= Duration::from_millis(290));
            assert_eq!(r.headers()["access-control-allow-origin"], "*");

            // A body over 1 MB is refused rather than held in memory. The server may answer 413 or drop the connection
            // while the client is still sending, so either counts.
            match client
                .post(url("/users/1"))
                .body(vec![b'x'; MAX_BODY + 10])
                .send()
                .await
            {
                Ok(r) => assert_eq!(r.status(), 413),
                Err(_) => {}
            }
            mock_stop();
        });
    }
}
