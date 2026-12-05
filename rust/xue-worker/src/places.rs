//! `/v1/places/search`: a pass-through to a place-name service on the same
//! machine (`XUE_API_PLACES_UPSTREAM`). The route forwards a fixed set of
//! query parameters and answers the service's status, `Content-Type` and
//! body as they come. It reads nothing in them: what a result holds is the
//! service's contract, not this API's.

use std::time::Duration;

use url::Url;

use crate::error::HttpError;

/// The route, as `route::normalize` gives it.
pub const ROUTE: &str = "/v1/places/search";

/// The query parameters forwarded; every other one is dropped.
const FORWARDED: [&str; 4] = ["q", "lang", "limit", "fuzzy"];

/// How long the service may take: it answers in milliseconds, so a slow
/// answer means it is down.
pub const TIMEOUT: Duration = Duration::from_secs(2);

/// The service's answer, unread.
pub struct Forwarded {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

/// The service's search URL for a request: `search` under `upstream`, with
/// the forwarded parameters in the order the request gave them.
pub fn upstream_url(upstream: &str, request: &Url) -> Result<Url, HttpError> {
    let invalid = || {
        HttpError::new(
            502,
            "upstream_failed",
            "XUE_API_PLACES_UPSTREAM is not a URL",
        )
    };
    let base = if upstream.ends_with('/') {
        Url::parse(upstream)
    } else {
        Url::parse(&format!("{upstream}/"))
    }
    .map_err(|_| invalid())?;
    let mut url = base.join("search").map_err(|_| invalid())?;
    let pairs: Vec<(String, String)> = request
        .query_pairs()
        .filter(|(name, _)| FORWARDED.contains(&name.as_ref()))
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    url.set_query(None);
    if !pairs.is_empty() {
        url.query_pairs_mut().extend_pairs(pairs);
    }
    Ok(url)
}

/// Ask the service. Unreachable, or slower than [`TIMEOUT`]: `502`.
pub async fn forward(
    client: &reqwest::Client,
    upstream: &str,
    request: &Url,
) -> Result<Forwarded, HttpError> {
    let url = upstream_url(upstream, request)?;
    let unavailable = |error: reqwest::Error| {
        HttpError::new(502, "upstream_failed", format!("place search: {error}"))
    };
    let response = client
        .get(url)
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(unavailable)?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    let body = response.bytes().await.map_err(unavailable)?.to_vec();
    Ok(Forwarded {
        status,
        content_type,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(query: &str) -> Url {
        Url::parse(&format!("http://localhost{ROUTE}?{query}")).unwrap()
    }

    #[test]
    fn forwards_only_the_listed_parameters() {
        let url = upstream_url(
            "http://127.0.0.1:8789",
            &request("q=%E6%A8%AA%E6%B5%9C&lang=ja&levels=locality&limit=8&fuzzy=1&callback=x"),
        )
        .unwrap();
        assert_eq!(
            url.as_str(),
            "http://127.0.0.1:8789/search?q=%E6%A8%AA%E6%B5%9C&lang=ja&limit=8&fuzzy=1"
        );
    }

    #[test]
    fn keeps_a_path_under_the_upstream() {
        let url = upstream_url("http://127.0.0.1:8789/places", &request("q=a")).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:8789/places/search?q=a");
        let bare = upstream_url("http://127.0.0.1:8789/", &request("x=1")).unwrap();
        assert_eq!(bare.as_str(), "http://127.0.0.1:8789/search");
    }

    #[test]
    fn refuses_an_upstream_that_is_not_a_url() {
        let error = upstream_url("not a url", &request("q=a")).unwrap_err();
        assert_eq!(
            (error.status, error.code.as_str()),
            (502, "upstream_failed")
        );
    }
}
