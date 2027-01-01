//! Requests to Carbon Cloud as the person signed in to the app, whose login stays in this server's memory.

use std::{
    net::{IpAddr, Ipv4Addr},
    sync::RwLock,
};

use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::Value;

pub(crate) struct Link {
    pub(crate) client: Client,
    ipv4: RwLock<Option<Client>>,
    endpoint: String,
    pub(crate) token: String,
}

pub(crate) struct Answer {
    pub(crate) status: StatusCode,
    pub(crate) bytes: Vec<u8>,
}

impl Answer {
    pub(crate) fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or_default()
    }
}

/// Where this build's Cloud is, or nothing where it has none.
pub(crate) fn endpoint() -> &'static str {
    option_env!("VITE_CARBON_CLOUD_URL").unwrap_or_default().trim_end_matches('/')
}

impl Link {
    pub(crate) fn new(endpoint: &str, token: &str) -> anyhow::Result<Self> {
        anyhow::ensure!(
            endpoint.starts_with("https://") || endpoint.starts_with("http://127.0.0.1:") || endpoint.starts_with("http://localhost:"),
            "Cloud is not configured."
        );
        Ok(Self { client: crate::http().clone(), ipv4: RwLock::new(None), endpoint: endpoint.into(), token: token.into() })
    }

    /// Whether only this computer's IPv4 address gets through.
    pub(crate) fn pinned(&self) -> bool {
        self.ipv4.read().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    /// The address of a WebSocket route.
    pub(crate) fn socket(&self, path: &str) -> String {
        format!("{}{path}", self.endpoint.replacen("http", "ws", 1))
    }

    /// Keep a working route with this login, leaving the shared HTTP pool alone.
    pub(crate) async fn send(&self, path: &str, build: impl Fn(&Client, String) -> RequestBuilder) -> reqwest::Result<Answer> {
        let send = async |client: &Client| -> reqwest::Result<(Answer, bool)> {
            let response = build(client, format!("{}{path}", self.endpoint)).bearer_auth(&self.token).send().await?;
            let ipv6 = response.remote_addr().is_some_and(|peer| peer.is_ipv6());
            Ok((Answer { status: response.status(), bytes: response.bytes().await?.into() }, ipv6))
        };
        let pinned = self.ipv4.read().unwrap_or_else(|e| e.into_inner()).clone();
        let remember = |client| *self.ipv4.write().unwrap_or_else(|e| e.into_inner()) = client;
        let (mut answer, ipv6) = send(pinned.as_ref().unwrap_or(&self.client)).await.inspect_err(|_| {
            if pinned.is_some() {
                remember(None);
            }
        })?;
        // The Cloud edge refuses an unlisted IP before dispatch. Other failures may follow a committed write.
        let refused_route = refused_route(&answer);
        if refused_route && pinned.is_some() {
            remember(None);
            (answer, _) = send(&self.client).await?;
        } else if refused_route && ipv6 {
            let ipv4 = Client::builder()
                .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
                .user_agent(concat!("Carbon/", env!("CARGO_PKG_VERSION")))
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            (answer, _) = send(&ipv4).await?;
            if answer.status.is_success() {
                remember(Some(ipv4));
            }
        }
        Ok(answer)
    }
}

/// The edge turned this computer's address away, which says nothing about the account.
pub(crate) fn refused_route(answer: &Answer) -> bool {
    answer.status == StatusCode::FORBIDDEN && answer.json()["message"] == "Cloud request unavailable."
}
