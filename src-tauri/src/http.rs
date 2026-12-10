use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Req {
    method: String,
    url: String,
    /// Postman bulk-edit style: one `Key: Value` per line.
    headers: String,
    /// "none", "json", "text", "xml", "html", "javascript", "urlencoded" or "formdata" (see src/bodyTypes.ts).
    body_type: String,
    body: String,
    /// Active environment's variables, same `key: value` lines; fill `{{key}}` in URL, headers, body and auth.
    vars: String,
    /// Missing in request files saved before auth existed.
    #[serde(default)]
    auth: Auth,
    /// Missing in request files saved before settings existed.
    #[serde(default)]
    settings: Settings,
    /// Names this send so `cancel_send` can stop it.
    #[serde(default)]
    id: Option<String>,
}

/// Mirrors `RequestSettings` in src/settings.ts.
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Seconds to wait for the whole response; 0 waits for ever.
    timeout_secs: u64,
    follow_redirects: bool,
    verify_ssl: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            timeout_secs: 30,
            follow_redirects: true,
            verify_ssl: true,
        }
    }
}

/// Mirrors `Auth` in src/Auth.tsx; the shape is also what is saved in `.req.json` files.
/// Only the chosen type's fields exist, so switching type can't leave a secret behind in the file.
// shortcut: Digest, OAuth 1 and collection-level inheritance come later.
#[derive(Deserialize, Default)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Auth {
    #[default]
    None,
    Bearer {
        token: String,
    },
    Basic {
        username: String,
        password: String,
    },
    ApiKey {
        key: String,
        value: String,
        #[serde(rename = "in")]
        location: KeyLocation,
    },
    /// Its settings (token URL, client id...) are used by the frontend, which gets the token and sends it as `Bearer`.
    /// Nothing is added here, and the other fields are ignored.
    #[serde(rename = "oauth2")]
    OAuth2 {},
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum KeyLocation {
    Header,
    Query,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Res {
    status: u16,
    status_text: String,
    headers: Vec<(String, String)>,
    body: String,
    size: usize,
    ms: u64,
}

/// One client per combination of the two settings that belong to the connection (redirects, certificate check), so
/// connections are still reused. The timeout is set on each request.
fn make_client(follow_redirects: bool, verify_ssl: bool) -> reqwest::Client {
    let mut builder = reqwest::Client::builder().danger_accept_invalid_certs(!verify_ssl);
    if !follow_redirects {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    builder.build().expect("HTTP client")
}

static CLIENTS: [LazyLock<reqwest::Client>; 4] = [
    LazyLock::new(|| make_client(false, false)),
    LazyLock::new(|| make_client(false, true)),
    LazyLock::new(|| make_client(true, false)),
    LazyLock::new(|| make_client(true, true)),
];

fn client_for(s: &Settings) -> &'static reqwest::Client {
    &CLIENTS[usize::from(s.follow_redirects) * 2 + usize::from(s.verify_ssl)]
}

/// Sends in flight that can be cancelled, by the id the frontend gave them.
static CANCELS: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// What `send` would transmit, as plain data, so code snippets show exactly the request that goes out.
#[derive(Serialize, Debug)]
pub struct Prepared {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

#[tauri::command]
pub fn prepare_request(req: Req) -> Result<Prepared, String> {
    let request = build(&req)?;
    Ok(Prepared {
        method: request.method().to_string(),
        url: request.url().to_string(),
        headers: request
            .headers()
            .iter()
            .map(|(k, v)| {
                (
                    title_case(k.as_str()),
                    String::from_utf8_lossy(v.as_bytes()).into_owned(),
                )
            })
            .collect(),
        body: request
            .body()
            .and_then(|b| b.as_bytes())
            .map(|b| String::from_utf8_lossy(b).into_owned()),
    })
}

/// `x-api-key` -> `X-Api-Key` (header names are stored lower-case).
fn title_case(name: &str) -> String {
    name.split('-')
        .map(|part| {
            let mut chars = part.chars();
            chars.next().map_or(String::new(), |first| {
                first.to_ascii_uppercase().to_string() + chars.as_str()
            })
        })
        .collect::<Vec<_>>()
        .join("-")
}

/// Applies variables, auth and defaults to the editor's request. Used for both sending and snippets.
fn build(req: &Req) -> Result<reqwest::Request, String> {
    let vars = parse_pairs(&req.vars);
    let url = resolve(&req.url, &vars);
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let url = if lower.starts_with("http://") || lower.starts_with("https://") {
        url.to_string()
    } else {
        format!("http://{url}") // like Postman: no scheme means http
    };
    let mut url = reqwest::Url::parse(&url).map_err(|e| format!("Invalid URL \"{url}\": {e}"))?;
    let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| e.to_string())?;
    let mut headers: Vec<_> = parse_pairs(&req.headers)
        .into_iter()
        .map(|(k, v)| (resolve(&k, &vars), resolve(&v, &vars)))
        .collect();
    // A multipart body sets its own Content-Type, because it carries the boundary; one typed by hand would not match it.
    if req.body_type == "formdata" {
        headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-type"));
    }

    // A query-string API key goes onto the URL before the request is built.
    if let Auth::ApiKey {
        key,
        value,
        location: KeyLocation::Query,
    } = &req.auth
    {
        let key = resolve(key, &vars);
        if !key.is_empty() {
            url.query_pairs_mut()
                .append_pair(&key, &resolve(value, &vars));
        }
    }

    let mut builder = client_for(&req.settings).request(method, url);
    if req.settings.timeout_secs > 0 {
        builder = builder.timeout(Duration::from_secs(req.settings.timeout_secs));
    }
    // A header you type yourself wins over the Auth tab, so a hand-written Authorization line isn't sent twice.
    let typed = |name: &str| headers.iter().any(|(k, _)| k.eq_ignore_ascii_case(name));
    // Blank credentials are skipped rather than sent as an empty header.
    match &req.auth {
        Auth::Bearer { token } => {
            let token = resolve(token, &vars);
            if !token.is_empty() && !typed("authorization") {
                builder = builder.bearer_auth(token);
            }
        }
        Auth::Basic { username, password } => {
            let (user, pass) = (resolve(username, &vars), resolve(password, &vars));
            if !(user.is_empty() && pass.is_empty()) && !typed("authorization") {
                builder = builder.basic_auth(user, Some(pass));
            }
        }
        Auth::ApiKey {
            key,
            value,
            location: KeyLocation::Header,
        } => {
            let key = resolve(key, &vars);
            if !key.is_empty() && !typed(&key) {
                builder = builder.header(key, resolve(value, &vars));
            }
        }
        Auth::ApiKey {
            location: KeyLocation::Query,
            ..
        }
        | Auth::OAuth2 {}
        | Auth::None => {}
    }
    if req.body_type != "none" {
        let (body, forced) = body_of(&req.body_type, &req.body, &vars);
        let typed_type = headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("content-type"));
        if let Some(content_type) = forced {
            builder = builder.header("content-type", content_type);
        } else if !typed_type {
            builder = builder.header("content-type", default_content_type(&req.body_type));
        }
        builder = builder.body(body);
    }
    for (key, value) in headers {
        builder = builder.header(key, value);
    }

    builder.build().map_err(|e| error_chain(&e))
}

/// The Content-Type a body gets unless one is typed (same table as `defaultContentType` in src/bodyTypes.ts).
fn default_content_type(body_type: &str) -> &'static str {
    match body_type {
        "json" => "application/json",
        "xml" => "application/xml",
        "html" => "text/html",
        "javascript" => "application/javascript",
        "urlencoded" => "application/x-www-form-urlencoded",
        _ => "text/plain",
    }
}

/// The body as it goes on the wire, and the Content-Type it must carry when that depends on the body (multipart's
/// boundary). A form body is `name: value` lines; variables are filled in per field, then the field is encoded.
fn body_of(body_type: &str, text: &str, vars: &[(String, String)]) -> (String, Option<String>) {
    let fields = || -> Vec<(String, String)> {
        parse_pairs(text)
            .into_iter()
            .map(|(k, v)| (resolve(&k, vars), resolve(&v, vars)))
            .collect()
    };
    match body_type {
        "urlencoded" => (
            form_urlencoded::Serializer::new(String::new())
                .extend_pairs(&fields())
                .finish(),
            None,
        ),
        "formdata" => {
            let fields = fields();
            let boundary = new_boundary(&fields);
            let content_type = format!("multipart/form-data; boundary={boundary}");
            (multipart(&fields, &boundary), Some(content_type))
        }
        _ => (resolve(text, vars), None),
    }
}

/// A multipart body of text fields: one part per field, CRLF line ends, closed by `--boundary--`.
fn multipart(fields: &[(String, String)], boundary: &str) -> String {
    let mut out = String::new();
    for (name, value) in fields {
        // A quote or line break in a name would end its quoted string, so those are percent-escaped (as browsers do).
        let name = name
            .replace('\r', "%0D")
            .replace('\n', "%0A")
            .replace('"', "%22");
        out.push_str(&format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
        ));
    }
    out.push_str(&format!("--{boundary}--\r\n"));
    out
}

/// A random boundary that appears nowhere in the fields (std's hasher seeds are random, so no extra crate is needed).
fn new_boundary(fields: &[(String, String)]) -> String {
    use std::hash::{BuildHasher, Hasher};
    loop {
        let n = std::collections::hash_map::RandomState::new()
            .build_hasher()
            .finish();
        let boundary = format!("----PlayRequestBoundary{n:016x}");
        if !fields
            .iter()
            .any(|(k, v)| k.contains(&boundary) || v.contains(&boundary))
        {
            return boundary;
        }
    }
}

#[tauri::command]
pub async fn send(req: Req) -> Result<Res, String> {
    let request = build(&req)?;
    let client = client_for(&req.settings);
    let secs = req.settings.timeout_secs;
    // A timeout says so, with what to change; anything else shows the whole chain of causes.
    let failed = |e: reqwest::Error| {
        if e.is_timeout() {
            format!("The request took longer than {secs} s and was stopped. Change the timeout in the request's Settings tab.")
        } else {
            error_chain(&e)
        }
    };
    let start = Instant::now();
    let work = async {
        let res = client.execute(request).await.map_err(failed)?;
        let status = res.status();
        let headers = res
            .headers()
            .iter()
            .map(|(k, v)| {
                (
                    k.to_string(),
                    String::from_utf8_lossy(v.as_bytes()).into_owned(),
                )
            })
            .collect();
        let bytes = res.bytes().await.map_err(failed)?;
        Ok::<Res, String>(Res {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or_default().to_string(),
            headers,
            size: bytes.len(),
            // shortcut: binary and non-UTF-8 bodies show replacement characters; add a raw/download view later.
            body: String::from_utf8_lossy(&bytes).into_owned(),
            ms: start.elapsed().as_millis() as u64,
        })
    };
    let Some(id) = req.id.clone() else {
        return work.await;
    };
    // Dropping `work` closes the connection, which is all cancelling a send needs.
    let (stop, stopped) = oneshot::channel();
    CANCELS.lock().unwrap().insert(id.clone(), stop);
    let result = tokio::select! {
        r = work => r,
        _ = stopped => Err("Request cancelled.".to_string()),
    };
    CANCELS.lock().unwrap().remove(&id);
    result
}

/// Stops the send that was given this id, if it is still going.
#[tauri::command]
pub fn cancel_send(id: String) {
    if let Some(stop) = CANCELS.lock().unwrap().remove(&id) {
        let _ = stop.send(());
    }
}

/// Replaces `{{name}}` with the first matching variable; unknown names stay as typed, like Postman.
// shortcut: variables are not resolved inside other variables' values; add when nested vars are needed.
fn resolve(text: &str, vars: &[(String, String)]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let Some(len) = rest[start + 2..].find("}}") else {
            break;
        };
        let end = start + 2 + len + 2;
        let name = &rest[start + 2..end - 2];
        out.push_str(&rest[..start]);
        match vars.iter().find(|(k, _)| k == name) {
            Some((_, value)) => out.push_str(value),
            None => out.push_str(&rest[start..end]),
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// Parses Postman bulk-edit lines: `Key: Value` per line; blank lines and `//` lines are skipped.
fn parse_pairs(text: &str) -> Vec<(String, String)> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("//"))
        .filter_map(|line| {
            let (key, value) = line.split_once(':').unwrap_or((line, ""));
            let key = key.trim();
            (!key.is_empty()).then(|| (key.to_string(), value.trim().to_string()))
        })
        .collect()
}

/// reqwest's top message ("error sending request") hides the cause, so append the whole source chain.
fn error_chain(e: &dyn std::error::Error) -> String {
    let mut msg = e.to_string();
    let mut source = e.source();
    while let Some(cause) = source {
        msg.push_str(": ");
        msg.push_str(&cause.to_string());
        source = cause.source();
    }
    msg
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn req(method: &str, url: &str, headers: &str, body_type: &str, body: &str, vars: &str) -> Req {
        Req {
            method: method.into(),
            url: url.into(),
            headers: headers.into(),
            body_type: body_type.into(),
            body: body.into(),
            vars: vars.into(),
            auth: Auth::None,
            settings: Settings::default(),
            id: None,
        }
    }

    /// Sends `req` (its URL is a path; the test server's address is put in front) and returns the raw request text received.
    fn received_with(req: impl FnOnce(&str) -> Req) -> String {
        let (addr, server) =
            serve_once("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        tauri::async_runtime::block_on(send(req(&addr))).unwrap();
        server.join().unwrap()
    }

    fn with_auth(addr: &str, path: &str, headers: &str, vars: &str, auth: &str) -> Req {
        Req {
            auth: serde_json::from_str(auth).unwrap(),
            ..req("GET", &format!("{addr}{path}"), headers, "none", "", vars)
        }
    }

    /// Serves one canned response and returns the raw request it received.
    fn serve_once(response: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (mut raw, mut buf) = (Vec::new(), [0; 1024]);
            // Read headers plus the Content-Length body before answering, or the reply can race a reset.
            loop {
                let n = stream.read(&mut buf).unwrap();
                raw.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&raw).into_owned();
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text[..end]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse().unwrap())
                        })
                        .unwrap_or(0);
                    if raw.len() >= end + 4 + len {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8(raw).unwrap()
        });
        (addr, handle)
    }

    #[test]
    fn parses_bulk_lines() {
        let parsed = parse_pairs(
            "Accept: application/json\n// X-Off: 1\n\n  X-Empty\nAuthorization: Bearer a:b\n: no-key",
        );
        let expected = [
            ("Accept", "application/json"),
            ("X-Empty", ""),
            ("Authorization", "Bearer a:b"),
        ]
        .map(|(k, v)| (k.to_string(), v.to_string()));
        assert_eq!(parsed, expected);
    }

    #[test]
    fn resolves_known_variables_only() {
        let vars = parse_pairs("base: https://x.io\nid: 7\nid: 8");
        assert_eq!(
            resolve("{{base}}/u/{{id}}?q={{missing}}&r={{open", &vars),
            "https://x.io/u/7?q={{missing}}&r={{open"
        );
    }

    #[test]
    fn sends_request_and_reads_response() {
        let (addr, server) = serve_once(
            "HTTP/1.1 201 Created\r\nX-Test: yes\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello",
        );
        // Variables in URL, header and body; the host has no scheme, so it must default to http.
        let vars = format!("host: {addr}\na: 1");
        let sent = req(
            "POST",
            "{{host}}/items",
            "X-A: {{a}}",
            "json",
            r#"{"a":{{a}}}"#,
            &vars,
        );
        let res = tauri::async_runtime::block_on(send(sent)).unwrap();
        let raw = server.join().unwrap();

        assert!(raw.starts_with("POST /items HTTP/1.1\r\n"), "{raw}");
        assert!(raw.contains("content-type: application/json\r\n"), "{raw}");
        assert!(raw.contains("x-a: 1\r\n"), "{raw}");
        assert!(raw.ends_with(r#"{"a":1}"#), "{raw}");
        assert_eq!((res.status, res.status_text.as_str()), (201, "Created"));
        assert_eq!((res.body.as_str(), res.size), ("hello", 5));
        assert!(res.headers.contains(&("x-test".into(), "yes".into())));
    }

    #[test]
    fn auth_json_shape_and_old_files() {
        // The exact JSON the UI saves and sends.
        let key: Auth =
            serde_json::from_str(r#"{"type":"apiKey","key":"k","value":"v","in":"query"}"#)
                .unwrap();
        assert!(matches!(
            key,
            Auth::ApiKey {
                location: KeyLocation::Query,
                ..
            }
        ));
        assert!(serde_json::from_str::<Auth>(r#"{"type":"digest"}"#).is_err());
        // OAuth 2.0 settings are kept by the frontend; Rust accepts the whole shape and adds nothing itself.
        let oauth: Auth = serde_json::from_str(
            r#"{"type":"oauth2","grant":"client_credentials","tokenUrl":"https://x/t","clientId":"c","clientSecret":"s","scope":"a b","clientAuth":"basic","pkce":true,"redirectUri":"http://127.0.0.1:8765/callback","authUrl":""}"#,
        )
        .unwrap();
        assert!(matches!(oauth, Auth::OAuth2 {}));
        let sent = prepare_request(Req {
            auth: oauth,
            ..req("GET", "x.io", "", "none", "", "")
        })
        .unwrap();
        assert!(sent.headers.is_empty());
        // A request saved before auth existed has no `auth` field at all.
        let old: Req = serde_json::from_str(
            r#"{"method":"GET","url":"x","headers":"","bodyType":"none","body":"","vars":""}"#,
        )
        .unwrap();
        assert!(matches!(old.auth, Auth::None));
    }

    #[test]
    fn sends_bearer_basic_and_api_key_auth() {
        // Bearer, with the token coming from an environment variable.
        let raw = received_with(|a| {
            with_auth(a, "/", "", "t: abc", r#"{"type":"bearer","token":"{{t}}"}"#)
        });
        assert!(raw.contains("authorization: Bearer abc\r\n"), "{raw}");

        // Basic: base64("user:pass") = dXNlcjpwYXNz
        let raw = received_with(|a| {
            with_auth(
                a,
                "/",
                "",
                "",
                r#"{"type":"basic","username":"user","password":"pass"}"#,
            )
        });
        assert!(
            raw.contains("authorization: Basic dXNlcjpwYXNz\r\n"),
            "{raw}"
        );

        // API key as a header, and as a query parameter appended after the existing query.
        let raw = received_with(|a| {
            with_auth(
                a,
                "/",
                "",
                "",
                r#"{"type":"apiKey","key":"X-Api-Key","value":"k1","in":"header"}"#,
            )
        });
        assert!(raw.contains("x-api-key: k1\r\n"), "{raw}");
        let raw = received_with(|a| {
            with_auth(
                a,
                "/p?a=1",
                "",
                "",
                r#"{"type":"apiKey","key":"key","value":"v 1","in":"query"}"#,
            )
        });
        assert!(raw.starts_with("GET /p?a=1&key=v+1 HTTP/1.1\r\n"), "{raw}");
        assert!(!raw.to_lowercase().contains("authorization"), "{raw}");
    }

    #[test]
    fn typed_header_wins_and_blank_credentials_are_skipped() {
        let raw = received_with(|a| {
            with_auth(
                a,
                "/",
                "Authorization: manual",
                "",
                r#"{"type":"bearer","token":"abc"}"#,
            )
        });
        assert!(raw.contains("authorization: manual\r\n"), "{raw}");
        assert!(!raw.contains("Bearer"), "{raw}");

        for blank in [
            r#"{"type":"bearer","token":""}"#,
            r#"{"type":"basic","username":"","password":""}"#,
            r#"{"type":"apiKey","key":"","value":"v","in":"header"}"#,
            r#"{"type":"apiKey","key":"","value":"v","in":"query"}"#,
        ] {
            let raw = received_with(|a| with_auth(a, "/x", "", "", blank));
            assert!(raw.starts_with("GET /x HTTP/1.1\r\n"), "{blank}: {raw}");
            assert!(
                !raw.to_lowercase().contains("authorization"),
                "{blank}: {raw}"
            );
        }
    }

    #[test]
    fn prepared_request_is_what_send_builds() {
        let vars = "host: api.example.com\nv: 7";
        let sent = Req {
            auth: serde_json::from_str(r#"{"type":"basic","username":"user","password":"pass"}"#)
                .unwrap(),
            ..req(
                "POST",
                "{{host}}/p?a=1",
                "x-custom: 1",
                "json",
                r#"{"a":"{{v}}"}"#,
                vars,
            )
        };
        let p = prepare_request(sent).unwrap();
        assert_eq!(
            (p.method.as_str(), p.url.as_str()),
            ("POST", "http://api.example.com/p?a=1")
        );
        assert_eq!(p.body.as_deref(), Some(r#"{"a":"7"}"#));
        let header = |n: &str| {
            p.headers
                .iter()
                .find(|(k, _)| k == n)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(header("Authorization"), Some("Basic dXNlcjpwYXNz"));
        assert_eq!(header("Content-Type"), Some("application/json"));
        assert_eq!(header("X-Custom"), Some("1"));

        // No body means no body and no content type; the URL gets a path like the real request.
        let get = prepare_request(req("GET", "x.io", "", "none", "", "")).unwrap();
        assert_eq!(
            (get.url.as_str(), get.body, get.headers.len()),
            ("http://x.io/", None, 0)
        );
        assert!(prepare_request(req("GET", "http://", "", "none", "", "")).is_err());
    }

    fn header_of(p: &Prepared, name: &str) -> Option<String> {
        p.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.clone())
    }

    // The bodies below are also built in src/request.ts; src/request.test.ts repeats these inputs and expected strings.
    #[test]
    fn raw_bodies_get_their_content_type_unless_one_is_typed() {
        for (kind, expected) in [
            ("json", "application/json"),
            ("text", "text/plain"),
            ("xml", "application/xml"),
            ("html", "text/html"),
            ("javascript", "application/javascript"),
            ("anything else", "text/plain"),
        ] {
            let p = prepare_request(req("POST", "x.io", "", kind, "<a/>", "")).unwrap();
            assert_eq!(
                header_of(&p, "content-type").as_deref(),
                Some(expected),
                "{kind}"
            );
            assert_eq!(p.body.as_deref(), Some("<a/>"));
        }
        let typed = prepare_request(req(
            "POST",
            "x.io",
            "content-type: application/soap+xml",
            "xml",
            "<a/>",
            "",
        ))
        .unwrap();
        let count = typed
            .headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("content-type"))
            .count();
        assert_eq!(count, 1);
        assert_eq!(
            header_of(&typed, "content-type").as_deref(),
            Some("application/soap+xml")
        );
    }

    #[test]
    fn urlencoded_body_fields_are_filled_then_encoded() {
        let body = "a: 1 2\n// off: x\nb&c: x=y\nuni: é ~*\nvar: {{v}}\n{{k}}: z\na: again\nempty:";
        let p = prepare_request(req(
            "POST",
            "x.io",
            "",
            "urlencoded",
            body,
            "v: a&b+c\nk: key",
        ))
        .unwrap();
        assert_eq!(
            p.body.as_deref(),
            Some("a=1+2&b%26c=x%3Dy&uni=%C3%A9+%7E*&var=a%26b%2Bc&key=z&a=again&empty=")
        );
        assert_eq!(
            header_of(&p, "content-type").as_deref(),
            Some("application/x-www-form-urlencoded")
        );
        // No fields is an empty body, still a form.
        let none =
            prepare_request(req("POST", "x.io", "", "urlencoded", "// nothing\n", "")).unwrap();
        assert_eq!(none.body.as_deref(), Some(""));
        // A typed Content-Type wins, as for any other body.
        let typed = prepare_request(req(
            "POST",
            "x.io",
            "Content-Type: text/plain",
            "urlencoded",
            "a: 1",
            "",
        ))
        .unwrap();
        assert_eq!(
            header_of(&typed, "content-type").as_deref(),
            Some("text/plain")
        );
    }

    #[test]
    fn multipart_body_has_a_part_per_field_and_its_own_content_type() {
        let body = "name: Ann\nnote: line {{v}}\n// off: x\n\"q\": say \"hi\"\n";
        let p = prepare_request(req(
            "POST",
            "x.io",
            "Content-Type: text/plain\nX-A: 1",
            "formdata",
            body,
            "v: 1",
        ))
        .unwrap();
        let content_type = header_of(&p, "content-type").unwrap();
        let b = content_type
            .strip_prefix("multipart/form-data; boundary=")
            .expect(&content_type);
        assert!(
            b.starts_with("----PlayRequestBoundary") && b.len() == 39,
            "{b}"
        );
        let part = |name: &str, value: &str| {
            format!("--{b}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n")
        };
        let expected = format!(
            "{}{}{}--{b}--\r\n",
            part("name", "Ann"),
            part("note", "line 1"),
            part("%22q%22", "say \"hi\"")
        );
        assert_eq!(p.body.as_deref(), Some(expected.as_str()));
        // The typed Content-Type is replaced (it couldn't carry this boundary); other headers stay.
        let count = p
            .headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("content-type"))
            .count();
        assert_eq!(count, 1);
        assert_eq!(header_of(&p, "x-a").as_deref(), Some("1"));
        // Each request gets its own boundary, and no fields is still a valid, empty multipart body.
        let again = prepare_request(req("POST", "x.io", "", "formdata", "", "")).unwrap();
        let again_type = header_of(&again, "content-type").unwrap();
        assert_ne!(again_type, content_type);
        let b2 = again_type
            .strip_prefix("multipart/form-data; boundary=")
            .unwrap();
        assert_eq!(
            again.body.as_deref(),
            Some(format!("--{b2}--\r\n").as_str())
        );
    }

    #[test]
    fn form_bodies_are_sent_as_built() {
        let raw = received_with(|a| {
            req(
                "POST",
                &format!("{a}/f"),
                "",
                "urlencoded",
                "a: 1 2\nb: &",
                "",
            )
        });
        assert!(
            raw.contains("content-type: application/x-www-form-urlencoded\r\n"),
            "{raw}"
        );
        assert!(raw.ends_with("a=1+2&b=%26"), "{raw}");
        let raw = received_with(|a| req("POST", &format!("{a}/f"), "", "formdata", "a: 1", ""));
        assert!(
            raw.contains("content-type: multipart/form-data; boundary=----PlayRequestBoundary"),
            "{raw}"
        );
        assert!(
            raw.contains("Content-Disposition: form-data; name=\"a\"\r\n\r\n1\r\n--"),
            "{raw}"
        );
        assert!(raw.ends_with("--\r\n"), "{raw}");
    }

    #[test]
    fn invalid_url_is_reported_plainly() {
        let err = tauri::async_runtime::block_on(send(req("GET", "http://", "", "none", "", "")))
            .unwrap_err();
        assert!(err.starts_with("Invalid URL"), "{err}");
    }

    #[test]
    fn reports_connection_errors_with_cause() {
        // Bind then drop: nothing listens on this port any more.
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let url = format!("http://127.0.0.1:{port}");
        let err =
            tauri::async_runtime::block_on(send(req("GET", &url, "", "none", "", ""))).unwrap_err();
        assert!(err.to_lowercase().contains("connect"), "{err}");
    }

    /// Answers each connection in turn with the next response (built from the server's own address, so one can redirect
    /// to the other) and reads its request first. Returns the address.
    fn serve_in_turn(responses: impl FnOnce(&str) -> Vec<String>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let responses = responses(&addr);
        std::thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let (mut raw, mut buf) = (Vec::new(), [0; 1024]);
                while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = stream.read(&mut buf).unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        addr
    }

    /// Accepts one connection and says nothing for `secs` seconds, like a server that never answers.
    fn serve_silent(secs: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_secs(secs));
            drop(stream);
        });
        addr
    }

    #[test]
    fn settings_have_defaults_and_old_files_have_none() {
        let old: Req = serde_json::from_str(
            r#"{"method":"GET","url":"x","headers":"","bodyType":"none","body":"","vars":""}"#,
        )
        .unwrap();
        assert_eq!(
            (
                old.settings.timeout_secs,
                old.settings.follow_redirects,
                old.settings.verify_ssl
            ),
            (30, true, true)
        );
        // Each setting falls back to its own default.
        let some: Req = serde_json::from_str(
            r#"{"method":"GET","url":"x","headers":"","bodyType":"none","body":"","vars":"","settings":{"timeoutSecs":5,"verifySsl":false},"id":"a"}"#,
        )
        .unwrap();
        assert_eq!(
            (
                some.settings.timeout_secs,
                some.settings.follow_redirects,
                some.settings.verify_ssl
            ),
            (5, true, false)
        );
        assert_eq!(some.id.as_deref(), Some("a"));
        // The four clients are four different ones, picked by the two connection settings.
        let pick = |follow_redirects, verify_ssl| {
            client_for(&Settings {
                follow_redirects,
                verify_ssl,
                ..Settings::default()
            }) as *const reqwest::Client
        };
        let all = [pick(false, false), pick(false, true), pick(true, false), pick(true, true)];
        assert!((0..4).all(|i| (0..i).all(|j| all[i] != all[j])));
        assert_eq!(pick(true, true), pick(true, true));
    }

    #[test]
    fn redirects_are_followed_or_shown() {
        let moved = |to: &str| {
            format!("HTTP/1.1 302 Found\r\nLocation: http://{to}/next\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        };
        let done = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndone";

        let addr = serve_in_turn(|a| vec![moved(a), done.to_string()]);
        let followed =
            tauri::async_runtime::block_on(send(req("GET", &addr, "", "none", "", ""))).unwrap();
        assert_eq!((followed.status, followed.body.as_str()), (200, "done"));

        let addr = serve_in_turn(|a| vec![moved(a)]);
        let shown = tauri::async_runtime::block_on(send(Req {
            settings: Settings {
                follow_redirects: false,
                ..Settings::default()
            },
            ..req("GET", &addr, "", "none", "", "")
        }))
        .unwrap();
        assert_eq!(shown.status, 302);
        assert!(
            shown
                .headers
                .iter()
                .any(|(k, v)| k == "location" && v.ends_with("/next")),
            "{:?}",
            shown.headers
        );
    }

    #[test]
    fn a_slow_server_times_out_with_a_message_that_says_what_to_change() {
        let addr = serve_silent(5);
        let started = Instant::now();
        let err = tauri::async_runtime::block_on(send(Req {
            settings: Settings {
                timeout_secs: 1,
                ..Settings::default()
            },
            ..req("GET", &addr, "", "none", "", "")
        }))
        .unwrap_err();
        assert!(err.contains("took longer than 1 s"), "{err}");
        assert!(err.contains("Settings"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn a_send_in_flight_can_be_cancelled() {
        let addr = serve_silent(5);
        let id = "test-cancel".to_string();
        let started = Instant::now();
        let err = tauri::async_runtime::block_on(async {
            let task = tauri::async_runtime::spawn(send(Req {
                id: Some(id.clone()),
                settings: Settings {
                    timeout_secs: 0, // no timeout: only the cancel can end this
                    ..Settings::default()
                },
                ..req("GET", &addr, "", "none", "", "")
            }));
            tokio::time::sleep(Duration::from_millis(300)).await;
            cancel_send(id.clone());
            task.await.unwrap().unwrap_err()
        });
        assert_eq!(err, "Request cancelled.");
        assert!(started.elapsed() < Duration::from_secs(4));
        assert!(!CANCELS.lock().unwrap().contains_key("test-cancel"));
        cancel_send("never-sent".into()); // nothing to cancel is not an error
    }
}
