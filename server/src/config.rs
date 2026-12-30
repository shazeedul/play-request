use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

/// The server's settings, read from the environment.
#[derive(Debug)]
pub struct Config {
    pub listen: SocketAddr,
    /// Where people reach the server, without a trailing slash.
    pub public_url: String,
    /// PUBLIC_URL was not set, so links only work on the server's own computer.
    pub public_url_is_default: bool,
    /// The built web app, when the server serves it too.
    pub web_dir: Option<PathBuf>,
    pub allowed_origins: Vec<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let listen = var("LISTEN").unwrap_or_else(|| "127.0.0.1:8787".into());
        let listen = listen
            .parse()
            .map_err(|_| format!("LISTEN is not an address and port: {listen}"))?;
        let (public_url, public_url_is_default) = public_url(var("PUBLIC_URL"))?;

        Ok(Self {
            listen,
            public_url,
            public_url_is_default,
            web_dir: var("WEB_DIR").map(PathBuf::from),
            allowed_origins: origins(&var("ALLOWED_ORIGINS").unwrap_or_default()),
        })
    }
}

/// PUBLIC_URL without its trailing slash, or the default and `true` when it is unset.
fn public_url(set: Option<String>) -> Result<(String, bool), String> {
    let Some(url) = set else {
        return Ok(("http://localhost:8787".into(), true));
    };
    let has_host = url.split_once("://").is_some_and(|(scheme, rest)| {
        (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
            && !rest.trim_start_matches('/').is_empty()
    });
    if !has_host {
        // The value is not repeated: it could hold a password.
        return Err("PUBLIC_URL must start with http:// or https://".into());
    }
    Ok((url.trim_end_matches('/').into(), false))
}

/// The entries of a comma-separated list of origins, as a browser sends them.
fn origins(list: &str) -> Vec<String> {
    list.split(',')
        .map(|origin| origin.trim().trim_end_matches('/'))
        .filter(|origin| !origin.is_empty())
        .map(String::from)
        .collect()
}

/// An environment variable; one set to nothing counts as unset.
fn var(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_public_url_is_an_http_address_without_a_trailing_slash() {
        assert_eq!(
            public_url(Some("https://play.example.com/".into())),
            Ok(("https://play.example.com".into(), false))
        );
        assert_eq!(
            public_url(Some("HTTP://localhost:8787".into())),
            Ok(("HTTP://localhost:8787".into(), false))
        );
        for wrong in [
            "play.example.com",
            "ftp://play.example.com",
            "https:/x",
            "https://",
            "/",
        ] {
            assert!(public_url(Some(wrong.into())).is_err(), "{wrong}");
        }
    }

    #[test]
    fn an_unset_public_url_is_the_default_and_says_so() {
        assert_eq!(public_url(None), Ok(("http://localhost:8787".into(), true)));
    }

    #[test]
    fn origins_are_listed_without_spaces_or_trailing_slashes() {
        assert_eq!(
            origins(" https://a.test/, https://b.test ,,"),
            ["https://a.test", "https://b.test"]
        );
    }
}
