use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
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
    /// Sends that share this name go over one connection: NTLM (src/ntlm.ts) answers a challenge that belongs to it.
    #[serde(default)]
    connection: Option<String>,
}

/// Mirrors `RequestSettings` in src/settings.ts.
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Seconds to wait for the whole response; 0 waits for ever.
    timeout_secs: u64,
    follow_redirects: bool,
    verify_ssl: bool,
    /// The app-wide proxy and certificates (src/network.ts). Never part of a saved request.
    network: Network,
}

/// Mirrors `Network` in src/network.ts. A blank field means "not set".
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Network {
    proxy: String,
    no_proxy: String,
    ca_file: String,
    cert_file: String,
    key_file: String,
}

impl Network {
    fn is_empty(&self) -> bool {
        [&self.proxy, &self.ca_file, &self.cert_file, &self.key_file]
            .iter()
            .all(|s| s.trim().is_empty())
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            timeout_secs: 30,
            follow_redirects: true,
            verify_ssl: true,
            network: Network::default(),
        }
    }
}

/// Mirrors `Auth` in src/Auth.tsx; the shape is also what is saved in `.req.json` files.
/// Only the chosen type's fields exist, so switching type can't leave a secret behind in the file.
// shortcut: OAuth 1 comes later.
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
    /// Digest needs the server's challenge first: the frontend (src/digest.ts) sends the request, and sends it again with
    /// the answer as an `Authorization` header typed into `headers`. Nothing is added here.
    Digest {},
    /// NTLM, like Digest, is worked out by the frontend (src/ntlm.ts) from the server's challenge. Nothing is added here.
    Ntlm {},
    /// Replaced by the folder's or collection's auth before the request is sent (src/inherit.ts); nothing is added here.
    Inherit {},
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
    timing: Timing,
    /// A body that isn't text (a picture, a PDF, a zip) as base64, with `body` left empty: as text it would only be
    /// replacement characters, and the app shows it, or saves it, from the bytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    body_base64: Option<String>,
}

/// Where the time of a send went, in milliseconds. `wait` runs from sending until the response headers arrive, so it
/// holds finding the server, connecting (and TLS) and the server's own time; `download` is reading the body. `ms` is
/// wait plus download, as before. The engine doesn't say how long DNS, the connection or TLS took on their own.
#[derive(Serialize, Debug, Default, Clone, Copy)]
pub struct Timing {
    pub prepare: f64,
    pub wait: f64,
    pub download: f64,
}

fn ms_between(a: Instant, b: Instant) -> f64 {
    (b.duration_since(a).as_secs_f64() * 10_000.0).round() / 10.0 // to a tenth of a millisecond
}

/// One client per combination of the two settings that belong to the connection (redirects, certificate check), so
/// connections are still reused. The timeout is set on each request.
fn client_builder(follow_redirects: bool, verify_ssl: bool) -> reqwest::ClientBuilder {
    let mut builder = reqwest::Client::builder().danger_accept_invalid_certs(!verify_ssl);
    if !follow_redirects {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    builder
}

fn make_client(follow_redirects: bool, verify_ssl: bool) -> reqwest::Client {
    client_builder(follow_redirects, verify_ssl).build().expect("HTTP client")
}

/// Clients for named connections, each keeping one connection open. Only the latest few: a handshake is two sends, one
/// straight after the other.
static KEPT: Mutex<Vec<(String, reqwest::Client)>> = Mutex::new(Vec::new());
const KEEP: usize = 8;

fn kept_client(name: &str, s: &Settings) -> Result<reqwest::Client, String> {
    let mut kept = KEPT.lock().unwrap();
    if let Some((_, client)) = kept.iter().find(|(n, _)| n == name) {
        return Ok(client.clone());
    }
    // NTLM authenticates a connection, which HTTP/2 shares between requests.
    let builder = if s.network.is_empty() { client_builder(s.follow_redirects, s.verify_ssl) } else { network_builder(s)? };
    let client = builder.http1_only().pool_max_idle_per_host(1).build().map_err(|e| error_chain(&e))?;
    kept.push((name.to_string(), client.clone()));
    if kept.len() > KEEP {
        kept.remove(0);
    }
    Ok(client)
}

/// A client with the proxy and certificates of `s.network`, made for one send so an edited file is read again.
fn network_builder(s: &Settings) -> Result<reqwest::ClientBuilder, String> {
    let n = &s.network;
    let read = |what: &str, path: &str| {
        std::fs::read(path.trim()).map_err(|e| format!("Can't read the {what} \"{}\": {e}", path.trim()))
    };
    let mut builder = client_builder(s.follow_redirects, s.verify_ssl);
    if !n.proxy.trim().is_empty() {
        let proxy = reqwest::Proxy::all(n.proxy.trim())
            .map_err(|e| format!("The proxy address isn't valid: {}", error_chain(&e)))?
            .no_proxy(reqwest::NoProxy::from_string(&n.no_proxy));
        builder = builder.proxy(proxy);
    }
    if !n.ca_file.trim().is_empty() {
        let pem = read("CA certificate file", &n.ca_file)?;
        let certs = reqwest::Certificate::from_pem_bundle(&pem)
            .map_err(|e| format!("The CA certificate file isn't PEM: {}", error_chain(&e)))?;
        if certs.is_empty() {
            return Err("The CA certificate file holds no PEM certificate.".into());
        }
        for cert in certs {
            builder = builder.add_root_certificate(cert);
        }
    }
    if !n.cert_file.trim().is_empty() || !n.key_file.trim().is_empty() {
        let mut pem = Vec::new();
        for (what, path) in [("client certificate file", &n.cert_file), ("client key file", &n.key_file)] {
            if !path.trim().is_empty() {
                pem.extend(read(what, path)?);
                pem.push(b'\n');
            }
        }
        let identity = reqwest::Identity::from_pem(&pem).map_err(|e| {
            format!("The client certificate and key aren't a PEM pair (the key must not have a passphrase): {}", error_chain(&e))
        })?;
        builder = builder.identity(identity);
    }
    Ok(builder)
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
    // Files are not read here (this runs as you type): a snippet shows where each one would go.
    let request = build(&req, &placeholder)?;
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

/// Reads a file for a request body: a file field of a multipart form, or a binary body.
type ReadFile<'a> = &'a dyn Fn(&str) -> Result<Vec<u8>, String>;

// shortcut: a whole file is read into memory before it is sent; stream it if uploads of gigabytes are ever needed.
fn read_from_disk(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("Can't read the file \"{path}\": {e}"))
}

fn placeholder(path: &str) -> Result<Vec<u8>, String> {
    Ok(format!("<file: {path}>").into_bytes())
}

/// Applies variables, auth and defaults to the editor's request. Used for both sending and snippets.
fn build(req: &Req, read: ReadFile) -> Result<reqwest::Request, String> {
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
        | Auth::Digest {}
        | Auth::Ntlm {}
        | Auth::Inherit {}
        | Auth::None => {}
    }
    if req.body_type != "none" {
        let (body, forced) = body_of(&req.body_type, &req.body, &vars, read)?;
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
        "binary" => "application/octet-stream",
        _ => "text/plain",
    }
}

/// The body as it goes on the wire, and the Content-Type it must carry when that depends on the body (multipart's
/// boundary). A form body is `name: value` lines; variables are filled in per field, then the field is encoded. A
/// multipart value that starts with `@` is a file (see `parts`); a binary body is the path of one.
fn body_of(
    body_type: &str,
    text: &str,
    vars: &[(String, String)],
    read: ReadFile,
) -> Result<(Vec<u8>, Option<String>), String> {
    let fields = || -> Vec<(String, String)> {
        parse_pairs(text)
            .into_iter()
            .map(|(k, v)| (resolve(&k, vars), resolve(&v, vars)))
            .collect()
    };
    match body_type {
        "urlencoded" => Ok((
            form_urlencoded::Serializer::new(String::new())
                .extend_pairs(&fields())
                .finish()
                .into_bytes(),
            None,
        )),
        "formdata" => {
            let parts = parts(&fields(), read)?;
            let boundary = new_boundary(&parts);
            let content_type = format!("multipart/form-data; boundary={boundary}");
            Ok((multipart(&parts, &boundary), Some(content_type)))
        }
        "binary" => {
            let path = resolve(text, vars);
            let path = path.trim();
            if path.is_empty() {
                return Err("Choose a file for the Binary body.".to_string());
            }
            Ok((read(path)?, None))
        }
        _ => Ok((resolve(text, vars).into_bytes(), None)),
    }
}

/// One field of a multipart form: text, or a file (then it has a file name and a media type).
struct Part {
    name: String,
    file: Option<(String, &'static str)>,
    data: Vec<u8>,
}

/// The fields of a multipart form. A value that starts with `@` is a file to send (`photo: @C:\pics\me.png`, like curl's
/// -F); a value that starts with `\@` is a text value that starts with an @.
fn parts(fields: &[(String, String)], read: ReadFile) -> Result<Vec<Part>, String> {
    fields
        .iter()
        .map(|(name, value)| {
            let Some(path) = value.strip_prefix('@') else {
                let text = value
                    .strip_prefix('\\')
                    .filter(|rest| rest.starts_with('@'))
                    .unwrap_or(value);
                return Ok(Part {
                    name: name.clone(),
                    file: None,
                    data: text.as_bytes().to_vec(),
                });
            };
            let path = path.trim();
            if path.is_empty() {
                return Err(format!(
                    "The file field \"{name}\" has no file. Write it as {name}: @path, or \\@ for a text value that starts with @."
                ));
            }
            let file = path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
            let mime = mime_for(&file);
            Ok(Part {
                name: name.clone(),
                data: read(path)?,
                file: Some((file, mime)),
            })
        })
        .collect()
}

/// The media type a file is sent as, from its extension (same table as `mimeFor` in src/mime.ts).
fn mime_for(file: &str) -> &'static str {
    let ext = file.rsplit_once('.').map_or("", |(_, e)| e).to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// A multipart body: one part per field, CRLF line ends, closed by `--boundary--`.
fn multipart(parts: &[Part], boundary: &str) -> Vec<u8> {
    // A quote or line break in a name would end its quoted string, so those are percent-escaped (as browsers do).
    let escape = |s: &str| {
        s.replace('\r', "%0D")
            .replace('\n', "%0A")
            .replace('"', "%22")
    };
    let mut out = Vec::new();
    for part in parts {
        out.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"",
                escape(&part.name)
            )
            .bytes(),
        );
        if let Some((file, mime)) = &part.file {
            out.extend(
                format!("; filename=\"{}\"\r\nContent-Type: {mime}", escape(file)).bytes(),
            );
        }
        out.extend(b"\r\n\r\n");
        out.extend(&part.data);
        out.extend(b"\r\n");
    }
    out.extend(format!("--{boundary}--\r\n").bytes());
    out
}

/// A random boundary that appears nowhere in the parts (std's hasher seeds are random, so no extra crate is needed).
fn new_boundary(parts: &[Part]) -> String {
    use std::hash::{BuildHasher, Hasher};
    let contains = |hay: &[u8], needle: &[u8]| hay.windows(needle.len()).any(|w| w == needle);
    loop {
        let n = std::collections::hash_map::RandomState::new()
            .build_hasher()
            .finish();
        let boundary = format!("----PlayRequestBoundary{n:016x}");
        if !parts.iter().any(|p| {
            contains(p.name.as_bytes(), boundary.as_bytes())
                || contains(&p.data, boundary.as_bytes())
        }) {
            return boundary;
        }
    }
}

#[tauri::command]
pub async fn send(req: Req) -> Result<Res, String> {
    let begin = Instant::now();
    let request = build(&req, &read_from_disk)?;
    let client = match &req.connection {
        Some(name) => kept_client(name, &req.settings)?,
        None if req.settings.network.is_empty() => client_for(&req.settings).clone(),
        None => network_builder(&req.settings)?.build().map_err(|e| error_chain(&e))?,
    };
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
        let headers_at = Instant::now();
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
        let (text, binary) = match std::str::from_utf8(&bytes) {
            Ok(t) => (Some(t.to_string()), None),
            Err(_) => (None, Some(base64::engine::general_purpose::STANDARD.encode(&bytes))),
        };
        Ok::<Res, String>(Res {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or_default().to_string(),
            headers,
            size: bytes.len(),
            body: text.unwrap_or_default(),
            body_base64: binary,
            ms: start.elapsed().as_millis() as u64,
            timing: Timing {
                prepare: ms_between(begin, start),
                wait: ms_between(start, headers_at),
                download: ms_between(headers_at, Instant::now()),
            },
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
            connection: None,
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

    fn through(network: &str) -> Settings {
        serde_json::from_str(&format!(r#"{{"network":{network}}}"#)).unwrap()
    }

    #[test]
    fn a_proxy_gets_the_request_and_a_bad_certificate_file_says_so() {
        let (proxy, server) =
            serve_once("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let settings = through(&format!(r#"{{"proxy":"{proxy}"}}"#));
        tauri::async_runtime::block_on(send(Req {
            settings,
            ..req("GET", "http://example.invalid/a", "", "none", "", "")
        }))
        .unwrap();
        assert!(server.join().unwrap().starts_with("GET http://example.invalid/a HTTP/1.1"));

        for (network, expected) in [
            (r#"{"caFile":"no-such.pem"}"#, "Can't read the CA certificate file"),
            (r#"{"caFile":"Cargo.toml"}"#, "no PEM certificate"),
            (r#"{"certFile":"Cargo.toml"}"#, "aren't a PEM pair"),
        ] {
            let err = tauri::async_runtime::block_on(send(Req {
                settings: through(network),
                ..req("GET", "http://example.invalid", "", "none", "", "")
            }))
            .unwrap_err();
            assert!(err.contains(expected), "{network}: {err}");
        }
    }

    /// Serves one canned response and returns the raw request it received, as text.
    fn serve_once(response: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let (addr, bytes) = serve_bytes(response);
        let text = std::thread::spawn(move || String::from_utf8(bytes.join().unwrap()).unwrap());
        (addr, text)
    }

    /// The same, as bytes: a file in the request isn't text.
    fn serve_bytes(response: &'static str) -> (String, std::thread::JoinHandle<Vec<u8>>) {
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
            raw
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
        assert!(serde_json::from_str::<Auth>(r#"{"type":"mystery"}"#).is_err());
        // Digest and inherit are the frontend's business (src/digest.ts, src/inherit.ts): they are accepted with their
        // fields and add nothing to what is sent.
        for json in [
            r#"{"type":"digest","username":"ann","password":"pw"}"#,
            r#"{"type":"inherit"}"#,
        ] {
            let auth: Auth = serde_json::from_str(json).unwrap();
            let sent = prepare_request(Req {
                auth,
                ..req("GET", "x.io", "", "none", "", "")
            })
            .unwrap();
            assert!(sent.headers.is_empty(), "{json}");
        }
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

    #[test]
    fn sends_with_one_connection_name_share_a_connection_even_through_a_proxy() {
        // One connection is accepted, and both requests have to arrive on it.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            for _ in 0..2 {
                let (mut raw, mut buf) = (Vec::new(), [0; 1024]);
                while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = stream.read(&mut buf).unwrap();
                    assert!(n > 0, "the connection was closed between the two sends");
                    raw.extend_from_slice(&buf[..n]);
                }
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").unwrap();
            }
        });
        // A proxy makes a client for every send, so without the name the second would connect again.
        for _ in 0..2 {
            tauri::async_runtime::block_on(send(Req {
                settings: through(&format!(r#"{{"proxy":"{addr}"}}"#)),
                connection: Some("handshake".into()),
                ..req("GET", "http://example.invalid/a", "", "none", "", "")
            }))
            .unwrap();
        }
        server.join().unwrap();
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

    /// A file with these bytes, in a folder of its own; returns its path (with `/`, which every platform accepts).
    fn temp_file(name: &str, bytes: &[u8]) -> String {
        let dir = std::env::temp_dir().join(format!("play-request-test-{}-{}", std::process::id(), name));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().replace('\\', "/")
    }

    /// Sends `req` to a server that answers 200, and returns the bytes it received.
    fn received_bytes(req: impl FnOnce(&str) -> Req) -> Vec<u8> {
        let (addr, server) =
            serve_bytes("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        tauri::async_runtime::block_on(send(req(&addr))).unwrap();
        server.join().unwrap()
    }

    // The bodies below are also built in src/request.ts (for the command line); src/request.test.ts repeats these inputs.
    #[test]
    fn multipart_files_are_sent_as_file_parts() {
        let png: &[u8] = b"\x89PNG\r\n\x1a\n\x00\xff--end";
        let path = temp_file("pic.PNG", png);
        let raw = received_bytes(|a| Req {
            vars: format!("dir: {}", path.rsplit_once('/').unwrap().0),
            ..req(
                "POST",
                a,
                "",
                "formdata",
                "note: hello\nphoto: @{{dir}}/pic.PNG\nat: \\@bob\n\"q\": @{{dir}}/pic.PNG",
                "",
            )
        });
        let text = String::from_utf8_lossy(&raw).into_owned();
        let boundary = text
            .lines()
            .find_map(|l| l.strip_prefix("content-type: multipart/form-data; boundary="))
            .expect("a multipart content type")
            .to_string();
        let body_start = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let mut want = Vec::new();
        want.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhello\r\n").bytes());
        want.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"pic.PNG\"\r\nContent-Type: image/png\r\n\r\n").bytes());
        want.extend(png);
        want.extend(format!("\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"at\"\r\n\r\n@bob\r\n").bytes());
        want.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"%22q%22\"; filename=\"pic.PNG\"\r\nContent-Type: image/png\r\n\r\n").bytes());
        want.extend(png);
        want.extend(format!("\r\n--{boundary}--\r\n").bytes());
        assert_eq!(&raw[body_start..], &want[..], "{text}");
    }

    #[test]
    fn a_binary_body_is_the_file_as_it_is() {
        let bytes: &[u8] = b"\x00\x01\x02\xfe\xff binary \r\n";
        let path = temp_file("blob.bin", bytes);
        let raw = received_bytes(|a| Req {
            vars: format!("f: {path}"),
            ..req("POST", a, "", "binary", " {{f}} ", "")
        });
        let body_start = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        assert_eq!(&raw[body_start..], bytes);
        let head = String::from_utf8_lossy(&raw[..body_start]).to_ascii_lowercase();
        assert!(head.contains("content-type: application/octet-stream"), "{head}");
        assert!(head.contains(&format!("content-length: {}", bytes.len())), "{head}");

        // A Content-Type typed by hand wins.
        let raw = received_bytes(|a| req("PUT", a, "Content-Type: image/png", "binary", &path, ""));
        let head = String::from_utf8_lossy(&raw).to_ascii_lowercase();
        assert!(head.contains("content-type: image/png"), "{head}");
        assert!(!head.contains("octet-stream"), "{head}");
    }

    #[test]
    fn file_problems_are_reported_plainly_and_snippets_never_read_files() {
        let missing = "http://x.io/".to_string();
        let sent = |body_type: &str, body: &str| {
            tauri::async_runtime::block_on(send(req("POST", &missing, "", body_type, body, ""))).unwrap_err()
        };
        let err = sent("formdata", "f: @/no/such/file.png");
        assert!(err.starts_with("Can't read the file \"/no/such/file.png\": "), "{err}");
        assert!(sent("binary", "/no/such/blob").starts_with("Can't read the file"));
        let err = sent("formdata", "f: @  ");
        assert!(err.contains("The file field \"f\" has no file"), "{err}");
        assert_eq!(sent("binary", "   "), "Choose a file for the Binary body.");

        // Code snippets are built as you type, so a file is not read; its place is marked.
        let p = prepare_request(req("POST", "x.io", "", "formdata", "a: 1\nf: @/no/such/file.png", "")).unwrap();
        let body = p.body.unwrap();
        assert!(body.contains("name=\"f\"; filename=\"file.png\"\r\nContent-Type: image/png\r\n\r\n<file: /no/such/file.png>\r\n"), "{body}");
        let p = prepare_request(req("POST", "x.io", "", "binary", "/no/blob.bin", "")).unwrap();
        assert_eq!(p.body.as_deref(), Some("<file: /no/blob.bin>"));
        assert_eq!(header_of(&p, "Content-Type").as_deref(), Some("application/octet-stream"));
        // urlencoded forms never treat @ as a file.
        let p = prepare_request(req("POST", "x.io", "", "urlencoded", "a: @b", "")).unwrap();
        assert_eq!(p.body.as_deref(), Some("a=%40b"));
    }

    #[test]
    fn media_types_come_from_the_extension() {
        for (file, mime) in [
            ("a.png", "image/png"),
            ("A.JPG", "image/jpeg"),
            ("x.jpeg", "image/jpeg"),
            ("doc.pdf", "application/pdf"),
            ("data.csv", "text/csv"),
            ("page.htm", "text/html"),
            ("pack.tar.gz", "application/octet-stream"),
            ("README", "application/octet-stream"),
            (".png", "image/png"),
        ] {
            assert_eq!(mime_for(file), mime, "{file}");
        }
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

    #[test]
    fn the_time_is_split_into_waiting_for_the_answer_and_reading_the_body() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            std::thread::sleep(std::time::Duration::from_millis(300)); // the server thinks
            s.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nhello").unwrap();
            s.flush().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(200)); // then the body comes slowly
            s.write_all(b"world").unwrap();
        });
        let res = tauri::async_runtime::block_on(send(req("GET", &format!("http://{addr}/"), "", "none", "", ""))).unwrap();
        assert_eq!(res.body, "helloworld");
        let t = res.timing;
        assert!(t.wait >= 290.0 && t.wait < 1500.0, "{t:?}");
        assert!(t.download >= 190.0 && t.download < 1500.0, "{t:?}");
        assert!(t.prepare >= 0.0 && t.prepare < 100.0, "{t:?}");
        // the total is the wait and the download, as before
        assert!((res.ms as f64 - (t.wait + t.download)).abs() <= 2.0, "{} vs {t:?}", res.ms);
    }

    #[test]
    fn a_body_that_is_not_text_comes_as_base64_and_text_stays_text() {
        use std::io::{Read, Write};
        let png: Vec<u8> = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0xff];
        let serve = |body: Vec<u8>, kind: &'static str| {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            std::thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let _ = s.read(&mut [0u8; 4096]);
                s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\n\r\n", body.len()).as_bytes()).unwrap();
                s.write_all(&body).unwrap();
            });
            format!("http://{addr}/")
        };
        let res = tauri::async_runtime::block_on(send(req("GET", &serve(png.clone(), "image/png"), "", "none", "", ""))).unwrap();
        assert_eq!(res.body, "");
        assert_eq!(res.size, png.len());
        let back = base64::engine::general_purpose::STANDARD.decode(res.body_base64.unwrap()).unwrap();
        assert_eq!(back, png);
        let text = tauri::async_runtime::block_on(send(req("GET", &serve("héllo".as_bytes().to_vec(), "text/plain"), "", "none", "", ""))).unwrap();
        assert_eq!((text.body.as_str(), text.body_base64), ("héllo", None));
    }
}
