//! What the design proxy rewrites, as pure functions: headers in both directions, and the streamed injection of
//! AVA's frame-agent script into HTML.

use super::super::server::Upstream;

pub const AGENT_PATH: &str = "/__ava/frame-agent.js";
pub const HEALTH_PATH: &str = "/__ava/health";
pub const AGENT_TAG: &str = r#"<script src="/__ava/frame-agent.js" data-ava-frame-agent></script>"#;
pub const HEAD_LIMIT: usize = 64 * 1024;
pub const SEARCH_WINDOW: usize = 64 * 1024;
pub const LAST_CHUNK: &[u8] = b"0\r\n\r\n";

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Head {
    /// The request line or the status line.
    pub first: String,
    pub headers: Vec<(String, String)>,
}

impl Head {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// Replaces the header (and its duplicates), or adds it.
    pub fn set(&mut self, name: &str, value: &str) {
        match self.headers.iter().position(|(n, _)| n.eq_ignore_ascii_case(name)) {
            Some(at) => {
                self.headers[at].1 = value.to_owned();
                let mut index = 0;
                self.headers.retain(|(n, _)| {
                    index += 1;
                    index - 1 <= at || !n.eq_ignore_ascii_case(name)
                });
            }
            None => self.headers.push((name.to_owned(), value.to_owned())),
        }
    }

    pub fn remove(&mut self, name: &str) {
        self.headers.retain(|(n, _)| !n.eq_ignore_ascii_case(name));
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = format!("{}\r\n", self.first);
        for (n, v) in &self.headers {
            out.push_str(&format!("{n}: {v}\r\n"));
        }
        out.push_str("\r\n");
        out.into_bytes()
    }
}

/// Parses a request or response head; `None` while it is incomplete. Answers the head and the bytes it took.
pub fn parse_head(bytes: &[u8]) -> Result<Option<(Head, usize)>, String> {
    let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if bytes.len() > HEAD_LIMIT {
            Err("The head is too large.".into())
        } else {
            Ok(None)
        };
    };
    if end > HEAD_LIMIT {
        return Err("The head is too large.".into());
    }
    let text = std::str::from_utf8(&bytes[..end]).map_err(|_| "The head is not text.".to_owned())?;
    let mut lines = text.split("\r\n");
    let first = lines.next().unwrap_or_default().to_owned();
    let mut headers = Vec::new();
    for line in lines {
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| format!("Bad header line {line:?}."))?;
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    Ok(Some((Head { first, headers }, end + 4)))
}

pub fn method(head: &Head) -> &str {
    head.first.split(' ').next().unwrap_or_default()
}

pub fn target(head: &Head) -> &str {
    head.first.split(' ').nth(1).unwrap_or_default()
}

pub fn status(head: &Head) -> u16 {
    head.first.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0)
}

pub fn is_upgrade(head: &Head) -> bool {
    head.get("upgrade").is_some()
        && head
            .get("connection")
            .is_some_and(|c| c.split(',').any(|t| t.trim().eq_ignore_ascii_case("upgrade")))
}

/// The request as the dev server should see it.
pub fn upstream_request(head: &Head, upstream: &Upstream, proxy_origin: &str) -> Head {
    let mut out = head.clone();
    for hop in ["Keep-Alive", "Proxy-Connection", "TE", "Trailer"] {
        out.remove(hop);
    }
    out.set("Host", &upstream.authority());
    if head.get("origin") == Some(proxy_origin) {
        out.set("Origin", &upstream.origin());
    }
    if let Some(referer) = head.get("referer")
        && let Some(rest) = referer.strip_prefix(proxy_origin)
        && (rest.is_empty() || rest.starts_with(['/', '?', '#']))
    {
        out.set("Referer", &format!("{}{rest}", upstream.origin()));
    }
    out.set("Accept-Encoding", "identity");
    if !is_upgrade(head) {
        out.set("Connection", "close");
    }
    out
}

/// Whether the response is a page that gets AVA's script.
pub fn should_inject(request: &Head, response: &Head) -> bool {
    let code = status(response);
    method(request) == "GET"
        && (200..300).contains(&code)
        && code != 204
        && response
            .get("content-type")
            .is_some_and(|t| t.trim().to_ascii_lowercase().starts_with("text/html"))
        && response
            .get("content-encoding")
            .is_none_or(|e| e.trim().is_empty() || e.trim().eq_ignore_ascii_case("identity"))
}

fn on_upstream(url: &str, upstream: &Upstream) -> bool {
    let port = upstream.port;
    [
        upstream.origin(),
        format!("http://localhost:{port}"),
        format!("http://127.0.0.1:{port}"),
    ]
    .iter()
    .any(|base| {
        url.strip_prefix(base.as_str())
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
    })
}

fn local_domain(attribute: &str) -> bool {
    let attribute = attribute.trim();
    attribute.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("domain="))
        && matches!(
            attribute[7..]
                .trim()
                .trim_start_matches('.')
                .to_ascii_lowercase()
                .as_str(),
            "localhost" | "127.0.0.1"
        )
}

/// The response as the frame should see it: it can be framed, its redirects and cookies stay on the proxy.
pub fn downstream_response(head: &Head, upstream: &Upstream, proxy_origin: &str, inject: bool) -> Head {
    let mut out = Head {
        first: head.first.clone(),
        headers: Vec::new(),
    };
    for (name, value) in &head.headers {
        let lower = name.to_ascii_lowercase();
        match lower.as_str() {
            "x-frame-options" | "content-security-policy" | "content-security-policy-report-only" => {}
            "location" if on_upstream(value, upstream) => {
                let rest = value.split_once("://").map_or("", |(_, r)| r);
                let path = rest.find(['/', '?', '#']).map_or("", |i| &rest[i..]);
                out.headers.push((name.clone(), format!("{proxy_origin}{path}")));
            }
            "set-cookie" => {
                let kept: Vec<&str> = value.split(';').filter(|a| !local_domain(a)).map(str::trim).collect();
                out.headers.push((name.clone(), kept.join("; ")));
            }
            _ => out.headers.push((name.clone(), value.clone())),
        }
    }
    if inject {
        out.remove("Content-Length");
        out.set("Transfer-Encoding", "chunked");
        out.set("Cache-Control", "no-store");
    }
    out
}

enum Scan {
    /// Insert the tag at this offset.
    At(usize),
    /// More bytes could still decide.
    Wait,
}

/// Puts the frame-agent tag into an HTML stream: after `<head …>`, else before the first `<script`, `<link` or
/// `<body`, else after the doctype. It holds only the start of the page, and injects exactly once.
#[derive(Debug, Default)]
pub struct Injector {
    held: Vec<u8>,
    done: bool,
}

impl Injector {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<u8> {
        if self.done {
            return bytes.to_vec();
        }
        self.held.extend_from_slice(bytes);
        match scan(&self.held) {
            Scan::At(at) => self.release(at),
            Scan::Wait if self.held.len() >= SEARCH_WINDOW => self.release(fallback(&self.held)),
            Scan::Wait => Vec::new(),
        }
    }

    pub fn finish(&mut self) -> Vec<u8> {
        if self.done {
            return Vec::new();
        }
        self.release(fallback(&self.held))
    }

    fn release(&mut self, at: usize) -> Vec<u8> {
        self.done = true;
        let held = std::mem::take(&mut self.held);
        let mut out = Vec::with_capacity(held.len() + AGENT_TAG.len());
        out.extend_from_slice(&held[..at]);
        out.extend_from_slice(AGENT_TAG.as_bytes());
        out.extend_from_slice(&held[at..]);
        out
    }
}

fn starts_with_ci(bytes: &[u8], marker: &[u8]) -> bool {
    bytes.len() >= marker.len() && bytes[..marker.len()].eq_ignore_ascii_case(marker)
}

fn scan(held: &[u8]) -> Scan {
    const BEFORE: [&[u8]; 3] = [b"<script", b"<link", b"<body"];
    let mut from = 0;
    while let Some(lt) = held[from..].iter().position(|&b| b == b'<') {
        let at = from + lt;
        let rest = &held[at..];
        if starts_with_ci(rest, b"<head") {
            match rest.get(5) {
                None => return Scan::Wait,
                Some(b) if b.is_ascii_whitespace() || *b == b'>' || *b == b'/' => {
                    return match rest.iter().position(|&b| b == b'>') {
                        Some(end) => Scan::At(at + end + 1),
                        None => Scan::Wait,
                    };
                }
                Some(_) => {}
            }
        } else if BEFORE.iter().any(|m| starts_with_ci(rest, m)) {
            return Scan::At(at);
        } else if [&b"<head"[..], b"<script", b"<link", b"<body"]
            .iter()
            .any(|m| m.len() > rest.len() && starts_with_ci(m, rest))
        {
            // A marker may still be completed by the next bytes.
            return Scan::Wait;
        }
        from = at + 1;
    }
    Scan::Wait
}

/// Where the tag goes when nothing better was found: after a leading doctype, else at the start.
fn fallback(held: &[u8]) -> usize {
    let start = held.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(held.len());
    if starts_with_ci(&held[start..], b"<!doctype")
        && let Some(end) = held[start..].iter().position(|&b| b == b'>')
    {
        return start + end + 1;
    }
    0
}

#[derive(Debug, Default, Clone, Copy)]
enum ChunkState {
    #[default]
    Size,
    Data(usize),
    DataEnd,
    Trailer,
    Done,
}

/// Decodes a chunked body as it arrives.
#[derive(Debug, Default)]
pub struct ChunkedDecoder {
    state: ChunkState,
    line: Vec<u8>,
}

impl ChunkedDecoder {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            match self.state {
                ChunkState::Done => break,
                ChunkState::Data(left) => {
                    let n = left.min(bytes.len() - i);
                    out.extend_from_slice(&bytes[i..i + n]);
                    i += n;
                    self.state = if n == left {
                        ChunkState::DataEnd
                    } else {
                        ChunkState::Data(left - n)
                    };
                }
                _ => {
                    let b = bytes[i];
                    i += 1;
                    if b != b'\n' {
                        self.line.push(b);
                        if self.line.len() > 4096 {
                            return Err("A chunk line is too long.".into());
                        }
                        continue;
                    }
                    let line = std::mem::take(&mut self.line);
                    let line = line.strip_suffix(b"\r").unwrap_or(&line);
                    self.state = match self.state {
                        ChunkState::Size => {
                            let text = std::str::from_utf8(line).map_err(|_| "Bad chunk size.".to_owned())?;
                            let hex = text.split(';').next().unwrap_or_default().trim();
                            match usize::from_str_radix(hex, 16).map_err(|_| format!("Bad chunk size {hex:?}."))? {
                                0 => ChunkState::Trailer,
                                n => ChunkState::Data(n),
                            }
                        }
                        ChunkState::DataEnd if line.is_empty() => ChunkState::Size,
                        ChunkState::DataEnd => return Err("A chunk does not end where it should.".into()),
                        ChunkState::Trailer if line.is_empty() => ChunkState::Done,
                        other => other,
                    };
                }
            }
        }
        Ok(out)
    }

    pub fn done(&self) -> bool {
        matches!(self.state, ChunkState::Done)
    }
}

/// One chunk of a chunked body (nothing for no bytes: an empty chunk would end the body).
pub fn chunk(bytes: &[u8]) -> Vec<u8> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut out = format!("{:x}\r\n", bytes.len()).into_bytes();
    out.extend_from_slice(bytes);
    out.extend_from_slice(b"\r\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROXY: &str = "http://127.0.0.1:51000";

    fn up() -> Upstream {
        Upstream {
            host: "localhost".into(),
            port: 5173,
        }
    }

    fn head(first: &str, headers: &[(&str, &str)]) -> Head {
        Head {
            first: first.into(),
            headers: headers.iter().map(|(n, v)| ((*n).into(), (*v).into())).collect(),
        }
    }

    fn inject_all(chunks: &[&[u8]]) -> String {
        let mut i = Injector::new();
        let mut out = Vec::new();
        for c in chunks {
            out.extend(i.push(c));
        }
        out.extend(i.finish());
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn parses_a_head_in_pieces() {
        let raw = b"GET /a HTTP/1.1\r\nHost: x\r\nAccept:  */* \r\n\r\nBODY";
        assert_eq!(parse_head(&raw[..10]), Ok(None));
        assert_eq!(parse_head(&raw[..raw.len() - 4]).unwrap().unwrap().1, raw.len() - 4);
        let (h, used) = parse_head(raw).unwrap().unwrap();
        assert_eq!(used, raw.len() - 4);
        assert_eq!(h.first, "GET /a HTTP/1.1");
        assert_eq!(h.get("accept"), Some("*/*"));
        assert_eq!(method(&h), "GET");
        assert_eq!(target(&h), "/a");
        assert_eq!(h.to_bytes(), b"GET /a HTTP/1.1\r\nHost: x\r\nAccept: */*\r\n\r\n");
        assert!(parse_head(&vec![b'a'; HEAD_LIMIT + 1]).is_err());
        assert!(parse_head(b"GET / HTTP/1.1\r\nbroken\r\n\r\n").is_err());
        assert_eq!(status(&head("HTTP/1.1 302 Found", &[])), 302);
    }

    #[test]
    fn upstream_request_rewrites_host_origin_and_encoding() {
        let req = head(
            "GET /src/main.tsx HTTP/1.1",
            &[
                ("Host", "127.0.0.1:51000"),
                ("Origin", "http://127.0.0.1:51000"),
                ("Referer", "http://127.0.0.1:51000/cart"),
                ("Accept-Encoding", "gzip, br"),
                ("Keep-Alive", "5"),
                ("TE", "trailers"),
                ("Cookie", "a=b"),
            ],
        );
        let out = upstream_request(&req, &up(), PROXY);
        assert_eq!(out.first, req.first);
        assert_eq!(out.get("host"), Some("localhost:5173"));
        assert_eq!(out.get("origin"), Some("http://localhost:5173"));
        assert_eq!(out.get("referer"), Some("http://localhost:5173/cart"));
        assert_eq!(out.get("accept-encoding"), Some("identity"));
        assert_eq!(out.get("connection"), Some("close"));
        assert_eq!(out.get("cookie"), Some("a=b"));
        assert_eq!(out.get("keep-alive"), None);
        assert_eq!(out.get("te"), None);
    }

    #[test]
    fn an_upgrade_keeps_its_connection_headers() {
        let req = head(
            "GET /?token=1 HTTP/1.1",
            &[
                ("Host", "127.0.0.1:51000"),
                ("Upgrade", "websocket"),
                ("Connection", "Upgrade"),
            ],
        );
        assert!(is_upgrade(&req));
        let out = upstream_request(&req, &up(), PROXY);
        assert_eq!(out.get("upgrade"), Some("websocket"));
        assert_eq!(out.get("connection"), Some("Upgrade"));
        assert_eq!(out.get("host"), Some("localhost:5173"));
        assert!(!is_upgrade(&head("GET / HTTP/1.1", &[("Connection", "keep-alive")])));
    }

    #[test]
    fn strips_framing_and_csp_headers() {
        let res = head(
            "HTTP/1.1 200 OK",
            &[
                ("X-Frame-Options", "DENY"),
                (
                    "Content-Security-Policy",
                    "frame-ancestors 'none'; script-src 'nonce-x' 'strict-dynamic'",
                ),
                ("content-security-policy-report-only", "default-src 'self'"),
                ("Content-Type", "text/html"),
            ],
        );
        let out = downstream_response(&res, &up(), PROXY, false);
        assert_eq!(out.headers, vec![("Content-Type".to_string(), "text/html".to_string())]);
    }

    #[test]
    fn rewrites_redirects_and_cookie_domains_to_the_proxy() {
        let loc = |v: &str| {
            let res = head("HTTP/1.1 302 Found", &[("Location", v)]);
            downstream_response(&res, &up(), PROXY, false)
                .get("location")
                .unwrap()
                .to_string()
        };
        assert_eq!(loc("http://localhost:5173/login"), "http://127.0.0.1:51000/login");
        assert_eq!(loc("http://127.0.0.1:5173/a?b=1"), "http://127.0.0.1:51000/a?b=1");
        assert_eq!(loc("http://localhost:5173"), "http://127.0.0.1:51000");
        assert_eq!(loc("https://accounts.example.com/x"), "https://accounts.example.com/x");
        assert_eq!(loc("http://localhost:51730/x"), "http://localhost:51730/x");
        assert_eq!(loc("/relative"), "/relative");

        let res = head(
            "HTTP/1.1 200 OK",
            &[
                ("Set-Cookie", "sid=1; Domain=localhost; Path=/"),
                ("Set-Cookie", "b=2; domain=.127.0.0.1; HttpOnly"),
                ("Set-Cookie", "c=3; Domain=example.com; Path=/"),
            ],
        );
        let out = downstream_response(&res, &up(), PROXY, false);
        let cookies: Vec<&str> = out
            .headers
            .iter()
            .filter(|(n, _)| n == "Set-Cookie")
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(
            cookies,
            ["sid=1; Path=/", "b=2; HttpOnly", "c=3; Domain=example.com; Path=/"]
        );
    }

    #[test]
    fn injected_responses_are_chunked_and_uncached() {
        let res = head(
            "HTTP/1.1 200 OK",
            &[("Content-Length", "10"), ("Cache-Control", "max-age=60")],
        );
        let out = downstream_response(&res, &up(), PROXY, true);
        assert_eq!(out.get("content-length"), None);
        assert_eq!(out.get("transfer-encoding"), Some("chunked"));
        assert_eq!(out.get("cache-control"), Some("no-store"));
        let plain = downstream_response(&res, &up(), PROXY, false);
        assert_eq!(plain.get("content-length"), Some("10"));
        assert_eq!(plain.get("cache-control"), Some("max-age=60"));
    }

    #[test]
    fn compressed_html_is_not_injected() {
        let req = head("GET / HTTP/1.1", &[]);
        let res = |enc: Option<&str>| {
            let mut h = head("HTTP/1.1 200 OK", &[("Content-Type", "text/html; charset=utf-8")]);
            if let Some(e) = enc {
                h.set("Content-Encoding", e);
            }
            h
        };
        assert!(!should_inject(&req, &res(Some("gzip"))));
        assert!(!should_inject(&req, &res(Some("br"))));
        assert!(should_inject(&req, &res(Some("identity"))));
        assert!(should_inject(&req, &res(None)));
    }

    #[test]
    fn only_successful_html_gets_the_tag() {
        let get = head("GET / HTTP/1.1", &[]);
        let html = |s: &str| head(s, &[("Content-Type", "text/html")]);
        assert!(should_inject(&get, &html("HTTP/1.1 200 OK")));
        assert!(!should_inject(&get, &html("HTTP/1.1 304 Not Modified")));
        assert!(!should_inject(&get, &html("HTTP/1.1 204 No Content")));
        assert!(!should_inject(
            &get,
            &head("HTTP/1.1 200 OK", &[("Content-Type", "text/css")])
        ));
        assert!(!should_inject(&get, &head("HTTP/1.1 200 OK", &[])));
        assert!(!should_inject(&head("HEAD / HTTP/1.1", &[]), &html("HTTP/1.1 200 OK")));
    }

    #[test]
    fn injector_streams_and_injects_once() {
        let mut i = Injector::new();
        let mut out = i.push(b"<!doctype html><html><he");
        out.extend(i.push(b"ad lang=\"en\"><title>x</title></head><body><head>"));
        out.extend(i.finish());
        let s = String::from_utf8(out).unwrap();
        assert_eq!(s.matches(AGENT_TAG).count(), 1);
        assert!(s.starts_with(&format!("<!doctype html><html><head lang=\"en\">{AGENT_TAG}<title>")));
    }

    #[test]
    fn injector_survives_a_split_at_every_offset() {
        let pages = [
            "<!DOCTYPE html><HTML><HEAD lang=en><TITLE>x</TITLE></HEAD><BODY>hi</BODY></HTML>",
            "<!doctype html><header>no</header><head>\n<meta>\n</head><body></body>",
            "<!doctype html><html><body><p>no head</p><script>1</script>",
            "<!doctype html><p>nothing known</p>",
        ];
        for page in pages {
            let whole = inject_all(&[page.as_bytes()]);
            assert_eq!(whole.matches(AGENT_TAG).count(), 1, "{page}");
            assert_eq!(whole.replace(AGENT_TAG, ""), page);
            for at in 0..=page.len() {
                let (a, b) = page.as_bytes().split_at(at);
                assert_eq!(inject_all(&[a, b]), whole, "{page} split at {at}");
            }
            let bytes: Vec<&[u8]> = page.as_bytes().chunks(1).collect();
            assert_eq!(inject_all(&bytes), whole, "{page} byte by byte");
        }
    }

    #[test]
    fn injector_matches_markers_in_any_case() {
        let s = inject_all(&[b"<!doctype html><HeAd>x</HeAd>"]);
        assert!(s.starts_with(&format!("<!doctype html><HeAd>{AGENT_TAG}x")));
    }

    #[test]
    fn injector_without_head_goes_before_the_first_script_or_after_the_doctype() {
        let s = inject_all(&[b"<!doctype html><html><SCRIPT src=a></SCRIPT>"]);
        assert!(s.contains(&format!("<html>{AGENT_TAG}<SCRIPT")));
        let s = inject_all(&[b"<!doctype html><html><link rel=x><body>"]);
        assert!(s.contains(&format!("<html>{AGENT_TAG}<link")));
        let s = inject_all(&[b"<!DocType html><p>plain</p>"]);
        assert_eq!(s, format!("<!DocType html>{AGENT_TAG}<p>plain</p>"));
        let s = inject_all(&[b"<p>no doctype</p>"]);
        assert_eq!(s, format!("{AGENT_TAG}<p>no doctype</p>"));
        assert_eq!(inject_all(&[]), AGENT_TAG);
    }

    #[test]
    fn injector_does_not_hold_a_huge_page() {
        let mut i = Injector::new();
        let mut page = b"<!doctype html>".to_vec();
        page.extend(vec![b'x'; 200 * 1024]);
        let first = i.push(&page);
        assert!(first.len() >= page.len());
        let s = String::from_utf8(first).unwrap();
        assert!(s.starts_with(&format!("<!doctype html>{AGENT_TAG}x")));
        assert_eq!(i.push(b"<head>"), b"<head>");
        assert_eq!(i.finish(), b"");
    }

    #[test]
    fn chunked_decoder_handles_split_sizes_extensions_and_trailers() {
        let wire: &[u8] = b"5;ext=1\r\nhello\r\nA\r\n0123456789\r\n0\r\nX-Trailer: 1\r\n\r\nleftover";
        for at in 0..=wire.len() {
            let mut d = ChunkedDecoder::default();
            let (a, b) = wire.split_at(at);
            let mut out = d.push(a).unwrap();
            out.extend(d.push(b).unwrap());
            assert_eq!(out, b"hello0123456789", "split at {at}");
            assert!(d.done(), "split at {at}");
        }
        let mut d = ChunkedDecoder::default();
        let mut out = Vec::new();
        for b in wire {
            out.extend(d.push(&[*b]).unwrap());
        }
        assert_eq!(out, b"hello0123456789");
        assert!(ChunkedDecoder::default().push(b"zz\r\n").is_err());
        let mut d = ChunkedDecoder::default();
        d.push(b"2\r\nab").unwrap();
        assert!(!d.done());
        assert!(d.push(b"XX\r\n").is_err());
    }

    #[test]
    fn chunk_frames_bytes() {
        assert_eq!(chunk(b"hello world!"), b"c\r\nhello world!\r\n");
        assert_eq!(chunk(b""), b"");
        assert_eq!(LAST_CHUNK, b"0\r\n\r\n");
    }
}
