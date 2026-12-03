//! The public origin, fetched natively over `reqwest`.

use std::future::Future;
use std::pin::Pin;

use crate::bucket::{ObjectSource, ReadRange};
use crate::error::HttpError;

/// The most bytes one origin read may return. The largest object a route
/// reads whole is a JSON document (a manifest, a store's group metadata, a
/// product index or station table), a few MB at most, and a ranged read is
/// one inner chunk or shard index, far smaller; 32 MiB leaves an order of
/// magnitude of room. Without a cap one request could pull a whole shard
/// (an origin that ignores `Range`, or a path naming a large object) into
/// memory.
pub const MAX_BODY_BYTES: u64 = 32 * 1024 * 1024;

pub struct Http {
    pub client: reqwest::Client,
    pub origin: String,
    /// [`MAX_BODY_BYTES`] outside the tests.
    pub max_body: u64,
}

fn upstream(error: reqwest::Error) -> HttpError {
    HttpError::new(502, "upstream_failed", error.to_string())
}

fn too_large(url: &url::Url, limit: u64) -> HttpError {
    HttpError::new(
        502,
        "upstream_failed",
        format!("GET {url}: the object is larger than {limit} bytes"),
    )
}

/// The body, read chunk by chunk and abandoned as soon as it passes `limit`,
/// so an oversized object is never held whole.
async fn limited_body(
    mut response: reqwest::Response,
    url: &url::Url,
    limit: u64,
) -> Result<Vec<u8>, HttpError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit)
    {
        return Err(too_large(url, limit));
    }
    let mut body = Vec::with_capacity(response.content_length().unwrap_or(0) as usize);
    while let Some(chunk) = response.chunk().await.map_err(upstream)? {
        if (body.len() + chunk.len()) as u64 > limit {
            return Err(too_large(url, limit));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

impl ObjectSource for Http {
    fn read<'a>(
        &'a self,
        path: &'a str,
        range: Option<ReadRange>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, HttpError>> + 'a>> {
        self.read_with_version(path, range, None)
    }

    fn read_with_version<'a>(
        &'a self,
        path: &'a str,
        range: Option<ReadRange>,
        version: Option<&'a str>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, HttpError>> + 'a>> {
        Box::pin(async move {
            let mut url = origin_url(&self.origin, path)?;
            if let Some(version) = version {
                url.query_pairs_mut().append_pair("v", version);
            }
            let kind = if range.is_some() { "range" } else { "whole" };
            let started = std::time::Instant::now();
            let mut request = self.client.get(url.clone());
            if let Some(header) = range.as_ref().map(ReadRange::header) {
                request = request.header("range", header);
            }
            let read = async {
                let response = request.send().await.map_err(upstream)?;
                let status = response.status().as_u16();
                origin_status(path, &url, status)?;
                let bytes = limited_body(response, &url, self.max_body).await?;
                Ok::<_, HttpError>((bytes, status))
            }
            .await;
            let result = match &read {
                Ok(_) => "ok",
                Err(error) if error.status == 404 => "not_found",
                Err(_) => "error",
            };
            let length = read.as_ref().map_or(0, |(bytes, _)| bytes.len());
            crate::metrics::upstream(kind, result, started.elapsed(), length);
            let (bytes, status) = read?;
            Ok(origin_body(bytes, range, status))
        })
    }
}

/// The URL of `path` under a public origin.
fn origin_url(origin: &str, path: &str) -> Result<url::Url, HttpError> {
    let url = format!(
        "{}/{}",
        origin.trim_end_matches('/'),
        path.trim_start_matches('/')
    );
    url::Url::parse(&url).map_err(|error| {
        HttpError::new(
            502,
            "upstream_failed",
            format!("{url} is not a URL: {error}"),
        )
    })
}

/// An origin answer's status as the handlers see it: a missing object is
/// `404 not_found`, anything else outside 2xx an upstream failure.
fn origin_status(path: &str, url: &url::Url, status: u16) -> Result<(), HttpError> {
    if status == 404 {
        return Err(HttpError::new(
            404,
            "not_found",
            format!("no object {path}"),
        ));
    }
    if !(200..300).contains(&status) {
        return Err(HttpError::new(
            502,
            "upstream_failed",
            format!("GET {url} -> {status}"),
        ));
    }
    Ok(())
}

/// The requested bytes of an origin answer. A `206` honoured the range; an
/// origin that ignored `Range` sent the whole object, sliced here as the point
/// products do.
fn origin_body(bytes: Vec<u8>, range: Option<ReadRange>, status: u16) -> Vec<u8> {
    match range {
        Some(range) if status != 206 => range.slice(&bytes).to_vec(),
        _ => bytes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};

    /// An origin on a loopback port, served from a thread of its own, that
    /// answers one request with `head` and then `body_length` bytes; and the
    /// `Http` reading it with a cap of `limit`.
    fn origin(head: &'static str, body_length: usize, limit: u64) -> Http {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&vec![b'x'; body_length]);
            }
        });
        Http {
            // A proxy from the environment would never reach the loopback.
            client: reqwest::Client::builder()
                .no_proxy()
                .build()
                .expect("a client"),
            origin: format!("http://{address}/"),
            max_body: limit,
        }
    }

    fn read(http: &Http) -> impl Future<Output = Result<Vec<u8>, HttpError>> + '_ {
        http.read("gfs/collection.json", None)
    }

    #[tokio::test]
    async fn a_live_manifest_is_fetched_at_the_version_in_the_pointer() {
        use crate::{point::resolve_run, Data};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let server = std::thread::spawn(move || {
            for (path, body) in [
                ("/gfs/collection.json", r#"{"xue:pointer":"latest.json"}"#),
                (
                    "/latest.json",
                    r#"{"manifestPath":"gfs.2026092506/manifest.json","manifestCrc32":"660d6978"}"#,
                ),
                (
                    "/gfs.2026092506/manifest.json?v=660d6978",
                    r#"{"bundles":[{"variable":"tmp2m"}]}"#,
                ),
            ] {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut first = String::new();
                BufReader::new(&stream)
                    .read_line(&mut first)
                    .expect("request line");
                // An edge can still hold the previous manifest under the bare URL.
                let body = if first == format!("GET {path} HTTP/1.1\r\n") {
                    body
                } else {
                    r#"{"bundles":[]}"#
                };
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .expect("response");
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("client");
        let data = Data::from_origin(client, &format!("http://{address}/"));
        let run = resolve_run(&data, "gfs", None).await.expect("live run");
        server.join().expect("origin");
        assert_eq!(run.manifest.bundles.len(), 1);
        assert_eq!(run.manifest.bundles[0].variable, "tmp2m");
    }

    #[tokio::test]
    async fn a_declared_oversized_body_is_refused_before_it_is_read() {
        let http = origin(
            "HTTP/1.1 200 OK\r\ncontent-length: 4096\r\nconnection: close\r\n\r\n",
            4096,
            1024,
        );
        let error = read(&http).await.expect_err("over the cap");
        assert_eq!(
            (error.status, error.code.as_str()),
            (502, "upstream_failed")
        );
        assert!(
            error.message.contains("larger than 1024 bytes"),
            "{}",
            error.message
        );
    }

    #[tokio::test]
    async fn an_undeclared_oversized_body_is_abandoned_at_the_cap() {
        // No length: the body runs until the connection closes.
        let http = origin("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n", 4096, 1024);
        let error = read(&http).await.expect_err("over the cap");
        assert_eq!(
            (error.status, error.code.as_str()),
            (502, "upstream_failed")
        );
        assert!(
            error.message.contains("larger than 1024 bytes"),
            "{}",
            error.message
        );
    }

    #[tokio::test]
    async fn a_body_within_the_cap_is_read_whole() {
        let http = origin("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n", 1024, 1024);
        assert_eq!(read(&http).await.expect("within the cap").len(), 1024);
    }
}
