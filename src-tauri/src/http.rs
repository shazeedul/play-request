use std::sync::LazyLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Req {
    method: String,
    url: String,
    /// Postman bulk-edit style: one `Key: Value` per line.
    headers: String,
    /// "none", "json" or "text".
    body_type: String,
    body: String,
    /// Active environment's variables, same `key: value` lines; fill `{{key}}` in URL, headers, body and auth.
    vars: String,
    /// Missing in request files saved before auth existed.
    #[serde(default)]
    auth: Auth,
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

// shortcut: fixed 30s timeout and no cancel button; make both request settings when the settings tab lands.
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .expect("HTTP client")
});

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
    let headers: Vec<_> = parse_pairs(&req.headers)
        .into_iter()
        .map(|(k, v)| (resolve(&k, &vars), resolve(&v, &vars)))
        .collect();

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

    let mut builder = CLIENT.request(method, url);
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
        if !headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        {
            let content_type = if req.body_type == "json" {
                "application/json"
            } else {
                "text/plain"
            };
            builder = builder.header("content-type", content_type);
        }
        builder = builder.body(resolve(&req.body, &vars));
    }
    for (key, value) in headers {
        builder = builder.header(key, value);
    }

    builder.build().map_err(|e| error_chain(&e))
}

#[tauri::command]
pub async fn send(req: Req) -> Result<Res, String> {
    let request = build(&req)?;
    let start = Instant::now();
    let res = CLIENT.execute(request).await.map_err(|e| error_chain(&e))?;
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
    let bytes = res.bytes().await.map_err(|e| error_chain(&e))?;
    Ok(Res {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        headers,
        size: bytes.len(),
        // shortcut: binary and non-UTF-8 bodies show replacement characters; add a raw/download view later.
        body: String::from_utf8_lossy(&bytes).into_owned(),
        ms: start.elapsed().as_millis() as u64,
    })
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
}
