use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

/// The server's settings, read from the environment.
#[derive(Debug)]
pub struct Config {
    pub listen: SocketAddr,
    /// Where people reach the server, without a trailing slash.
    pub public_url: String,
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
        let public_url = var("PUBLIC_URL").unwrap_or_else(|| "http://localhost:8787".into());

        Ok(Self {
            listen,
            public_url: public_url.trim_end_matches('/').into(),
            web_dir: var("WEB_DIR").map(PathBuf::from),
            allowed_origins: origins(&var("ALLOWED_ORIGINS").unwrap_or_default()),
        })
    }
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
    fn origins_are_listed_without_spaces_or_trailing_slashes() {
        assert_eq!(
            origins(" https://a.test/, https://b.test ,,"),
            ["https://a.test", "https://b.test"]
        );
    }
}
