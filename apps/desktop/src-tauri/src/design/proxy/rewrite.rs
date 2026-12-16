//! What the design proxy rewrites, as pure functions: headers in both directions, and the streamed injection of
//! AVA's frame-agent script into HTML.

use super::super::server::Upstream;

pub const AGENT_PATH: &str = "/__ava/frame-agent.js";
pub const HEALTH_PATH: &str = "/__ava/health";
/// Where a capture reads an image or a font of another site, `?url=` (`src/frameAgent/resources.ts`).
pub const RESOURCE_PATH: &str = "/__ava/resource";
/// The origins of AVA's own window, the only parents the frame agent answers: macOS and Linux (`tauri://localhost`) and
/// Windows (`http(s)://tauri.localhost`).
macro_rules! app_origins {
    () => {
        "tauri://localhost http://tauri.localhost https://tauri.localhost"
    };
}
/// `tauri dev`'s window, at `build.devUrl` of tauri.conf.json: debug builds only.
#[cfg(debug_assertions)]
macro_rules! dev_origins {
    () => {
        " http://localhost:1430"
    };
}
#[cfg(not(debug_assertions))]
macro_rules! dev_origins {
    () => {
        ""
    };
}
/// The parent origins stamped on the agent's tag (`data-parents`), space-separated, for the tests.
#[cfg(test)]
pub const PARENT_ORIGINS: &str = concat!(app_origins!(), dev_origins!());
/// The script tag put into every proxied page. Any site can frame the proxy, so the agent reads `data-parents` and
/// answers no other parent.
pub const AGENT_TAG: &str = concat!(
    r#"<script src="/__ava/frame-agent.js" data-ava-frame-agent data-parents=""#,
    app_origins!(),
    dev_origins!(),
    r#""></script>"#
);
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

/// Whether the response is a page that gets AVA's script: a plain 200 to a GET, as HTML, not compressed.
pub fn should_inject(request: &Head, response: &Head) -> bool {
    method(request) == "GET"
        && status(response) == 200
        && response
            .get("content-type")
            .is_some_and(|t| t.trim().to_ascii_lowercase().starts_with("text/html"))
        && response
            .get("content-encoding")
            .is_none_or(|e| e.trim().is_empty() || e.trim().eq_ignore_ascii_case("identity"))
}

/// The proxy URL for a `Location` that points at the dev server (any spelling of it), else `None`.
fn on_upstream(url: &str, upstream: &Upstream, proxy_origin: &str) -> Option<String> {
    let rest = if url.get(..2) == Some("//") {
        &url[2..]
    } else if url.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://")) {
        &url[7..]
    } else {
        return None;
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, path) = rest.split_at(end);
    let authority = authority.to_ascii_lowercase();
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.contains(']') => (h, p.parse::<u16>().ok()?),
        _ => (authority.as_str(), 80),
    };
    let own = host == upstream.host.to_ascii_lowercase();
    (port == upstream.port && (own || matches!(host, "localhost" | "127.0.0.1" | "[::1]")))
        .then(|| format!("{proxy_origin}{path}"))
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

/// A cookie the frame can keep. The frame sits inside AVA, a different site from the page it shows, so the browser
/// treats it as a third-party context: cookies with `SameSite=Lax`, `Strict` or nothing are never sent, and a
/// login-gated route would render logged out. So `SameSite` and `Secure` are dropped and `SameSite=None; Secure`
/// appended; browsers accept that on `http://127.0.0.1`, a secure context. A `Domain` naming the dev server's own
/// host is dropped too, so the cookie belongs to the proxy.
fn frame_cookie(value: &str) -> String {
    let mut parts: Vec<&str> = value
        .split(';')
        .map(str::trim)
        .filter(|a| {
            !local_domain(a)
                && !a.eq_ignore_ascii_case("secure")
                && !a.get(..9).is_some_and(|p| p.eq_ignore_ascii_case("samesite="))
        })
        .collect();
    parts.extend(["SameSite=None", "Secure"]);
    parts.join("; ")
}

/// The response as the frame should see it: it can be framed (no `X-Frame-Options`, no CSP, no cross-origin isolation
/// headers), its redirects and cookies stay on the proxy, and the upstream's connection headers are dropped (the proxy
/// closes after the body; a 101 keeps `Connection: Upgrade`). When `inject`, the body is rewritten, so it goes out
/// chunked and uncached.
///
/// For the server (Task 6): when injecting, decode the upstream body (`ChunkedDecoder` if it was chunked, else read to
/// the length or the close), feed each piece to `Injector::push`, send the result through `chunk`, then
/// `Injector::finish` and `LAST_CHUNK`. When not injecting, pass the body through raw with its original framing
/// (headers keep `Content-Length` or `Transfer-Encoding`). Bytes after `ChunkedDecoder::done()` are dropped.
pub fn downstream_response(head: &Head, upstream: &Upstream, proxy_origin: &str, inject: bool) -> Head {
    let switching = status(head) == 101;
    let mut out = Head {
        first: head.first.clone(),
        headers: Vec::new(),
    };
    for (name, value) in &head.headers {
        match name.to_ascii_lowercase().as_str() {
            "x-frame-options"
            | "content-security-policy"
            | "content-security-policy-report-only"
            | "cross-origin-opener-policy"
            | "cross-origin-embedder-policy"
            | "keep-alive"
            | "proxy-connection" => {}
            "connection" if !switching => {}
            "location" => {
                let rewritten = on_upstream(value, upstream, proxy_origin);
                out.headers
                    .push((name.clone(), rewritten.unwrap_or_else(|| value.clone())));
            }
            "set-cookie" => out.headers.push((name.clone(), frame_cookie(value))),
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

/// Where the first `<name` tag starts, if `rest` begins with it: `Some(true)` for a whole tag name (the next byte is
/// whitespace, `>` or `/`), `Some(false)` when more bytes could still complete it, `None` otherwise.
fn tag_named(rest: &[u8], name: &[u8]) -> Option<bool> {
    if rest.len() <= name.len() {
        return name[..rest.len()].eq_ignore_ascii_case(rest).then_some(false);
    }
    if !starts_with_ci(rest, name) {
        return None;
    }
    let next = rest[name.len()];
    (next.is_ascii_whitespace() || next == b'>' || next == b'/').then_some(true)
}

/// The offset after the `>` that ends the tag at the start of `rest`; quoted attribute values may hold a `>`.
fn tag_end(rest: &[u8]) -> Option<usize> {
    let mut quote = None;
    for (i, &b) in rest.iter().enumerate() {
        match (quote, b) {
            (Some(q), _) if b == q => quote = None,
            (Some(_), _) => {}
            (None, b'"' | b'\'') => quote = Some(b),
            (None, b'>') => return Some(i + 1),
            _ => {}
        }
    }
    None
}

fn find_ci(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|w| w.eq_ignore_ascii_case(needle))
}

/// Looks for the place of the tag in the start of a page. It skips comments and the body of `<style>`, and ends a tag
/// at the first `>` outside quotes. It reads the held bytes from the start each time, so how the page was cut into
/// chunks never matters.
fn scan(held: &[u8]) -> Scan {
    let mut from = 0;
    while let Some(lt) = held[from..].iter().position(|&b| b == b'<') {
        let at = from + lt;
        let rest = &held[at..];
        if rest.len() < 4 && b"<!--".starts_with(rest) {
            return Scan::Wait;
        }
        if rest.starts_with(b"<!--") {
            match find_ci(&rest[4..], b"-->") {
                Some(end) => from = at + 4 + end + 3,
                None => return Scan::Wait,
            }
            continue;
        }
        match tag_named(rest, b"<head") {
            Some(false) => return Scan::Wait,
            Some(true) => {
                return tag_end(rest).map_or(Scan::Wait, |end| Scan::At(at + end));
            }
            None => {}
        }
        match tag_named(rest, b"<style") {
            Some(false) => return Scan::Wait,
            Some(true) => {
                let Some(end) = tag_end(rest) else { return Scan::Wait };
                match find_ci(&rest[end..], b"</style") {
                    Some(close) => from = at + end + close,
                    None => return Scan::Wait,
                }
                continue;
            }
            None => {}
        }
        for name in [&b"<script"[..], b"<link", b"<body"] {
            match tag_named(rest, name) {
                Some(false) => return Scan::Wait,
                Some(true) => return Scan::At(at),
                None => {}
            }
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
    #[cfg(test)]
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<u8>, String> {
        self.push_counted(bytes).map(|(out, _)| out)
    }

    /// Like `push`, and also answers how many of the bytes belong to the body: all of them until it is `done()`,
    /// then those up to its end (what follows is the next message on the connection).
    pub fn push_counted(&mut self, bytes: &[u8]) -> Result<(Vec<u8>, usize), String> {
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
        Ok((out, i))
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

    #[test]
    fn the_agent_tag_names_avas_window_as_the_only_parents() {
        assert_eq!(
            AGENT_TAG,
            format!(
                r#"<script src="/__ava/frame-agent.js" data-ava-frame-agent data-parents="{PARENT_ORIGINS}"></script>"#
            )
        );
        let parents: Vec<&str> = PARENT_ORIGINS.split(' ').collect();
        assert_eq!(
            &parents[..3],
            ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
        );
        // `tauri dev`'s window is a parent in debug builds only.
        assert_eq!(parents.contains(&"http://localhost:1430"), cfg!(debug_assertions));
        assert_eq!(parents.len(), if cfg!(debug_assertions) { 4 } else { 3 });
    }

    #[test]
    fn the_dev_parent_is_tauri_conf_dev_url() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json"))).unwrap();
        let dev_url = conf["build"]["devUrl"].as_str().unwrap().trim_end_matches('/');
        assert_eq!(
            dev_url, "http://localhost:1430",
            "update dev_origins! in rewrite.rs with devUrl"
        );
        if cfg!(debug_assertions) {
            assert!(PARENT_ORIGINS.split(' ').any(|origin| origin == dev_url));
        }
    }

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
            [
                "sid=1; Path=/; SameSite=None; Secure",
                "b=2; HttpOnly; SameSite=None; Secure",
                "c=3; Domain=example.com; Path=/; SameSite=None; Secure"
            ]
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
    fn chunked_decoder_counts_the_bytes_of_its_body() {
        let wire: &[u8] = b"3\r\nabc\r\n0\r\n\r\nGET /next HTTP/1.1\r\n";
        let mut d = ChunkedDecoder::default();
        let (out, used) = d.push_counted(&wire[..5]).unwrap();
        assert_eq!((out.as_slice(), used), (&b"ab"[..], 5));
        let (out, used) = d.push_counted(&wire[5..]).unwrap();
        assert_eq!(out, b"c");
        assert_eq!(&wire[5 + used..], b"GET /next HTTP/1.1\r\n");
        assert!(d.done());
        assert_eq!(d.push_counted(b"more").unwrap(), (Vec::new(), 0));
    }

    #[test]
    fn chunk_frames_bytes() {
        assert_eq!(chunk(b"hello world!"), b"c\r\nhello world!\r\n");
        assert_eq!(chunk(b""), b"");
        assert_eq!(LAST_CHUNK, b"0\r\n\r\n");
    }

    #[test]
    fn cookies_become_usable_in_a_cross_site_frame() {
        let cookies = |values: &[&str]| -> Vec<String> {
            let headers: Vec<(&str, &str)> = values.iter().map(|v| ("Set-Cookie", *v)).collect();
            downstream_response(&head("HTTP/1.1 200 OK", &headers), &up(), PROXY, false)
                .headers
                .into_iter()
                .map(|(_, v)| v)
                .collect()
        };
        assert_eq!(
            cookies(&["a=1; SameSite=Strict; Path=/; secure", "b=2; samesite=lax", "c=3"]),
            [
                "a=1; Path=/; SameSite=None; Secure",
                "b=2; SameSite=None; Secure",
                "c=3; SameSite=None; Secure"
            ]
        );
    }

    #[test]
    fn injector_skips_comments_styles_and_quoted_attributes() {
        let s = inject_all(&[b"<!doctype html><!-- <head> <script> --><head><title>x</title></head>"]);
        assert!(s.contains(&format!("--><head>{AGENT_TAG}<title>")), "{s}");
        let s = inject_all(&[b"<!doctype html><head data-x=\"a>b\" y='>'><title>x</title>"]);
        assert!(s.contains(&format!("y='>'>{AGENT_TAG}<title>")), "{s}");
        let s = inject_all(&[b"<!doctype html><link-card></link-card><head><title>x</title>"]);
        assert!(s.contains(&format!("<head>{AGENT_TAG}<title>")), "{s}");
        let s = inject_all(&[b"<!doctype html><style>a::before{content:'<head>'}</style><head>"]);
        assert!(
            s.contains(&format!("<head>{AGENT_TAG}")) && s.matches(AGENT_TAG).count() == 1,
            "{s}"
        );
        assert!(s.find(AGENT_TAG).unwrap() > s.find("</style>").unwrap());
    }

    #[test]
    fn injector_tricky_pages_survive_every_split() {
        let pages = [
            "<!doctype html><!-- <head> --><head data-x=\"a>b\"><title>x</title>",
            "<!doctype html><link-card></link-card><HEAD><title>x</title>",
            "<!doctype html><style>x{content:'<head>'}</style><head>",
        ];
        for page in pages {
            let whole = inject_all(&[page.as_bytes()]);
            assert_eq!(whole.matches(AGENT_TAG).count(), 1);
            for at in 0..=page.len() {
                let (a, b) = page.as_bytes().split_at(at);
                assert_eq!(inject_all(&[a, b]), whole, "{page} split at {at}");
            }
        }
    }

    #[test]
    fn only_a_200_gets_the_tag() {
        let get = head("GET / HTTP/1.1", &[]);
        let html = |s: &str| head(s, &[("Content-Type", "text/html")]);
        assert!(!should_inject(&get, &html("HTTP/1.1 206 Partial Content")));
        assert!(!should_inject(&get, &html("HTTP/1.1 201 Created")));
    }

    #[test]
    fn responses_drop_connection_and_isolation_headers() {
        let res = head(
            "HTTP/1.1 200 OK",
            &[
                ("Connection", "keep-alive"),
                ("Keep-Alive", "timeout=5"),
                ("Proxy-Connection", "keep-alive"),
                ("Cross-Origin-Opener-Policy", "same-origin"),
                ("Cross-Origin-Embedder-Policy", "require-corp"),
                ("ETag", "x"),
            ],
        );
        let out = downstream_response(&res, &up(), PROXY, false);
        assert_eq!(out.headers, vec![("ETag".to_string(), "x".to_string())]);
        let switching = head(
            "HTTP/1.1 101 Switching Protocols",
            &[("Connection", "Upgrade"), ("Upgrade", "websocket")],
        );
        let out = downstream_response(&switching, &up(), PROXY, false);
        assert_eq!(out.get("connection"), Some("Upgrade"));
    }

    #[test]
    fn redirects_match_other_spellings_of_the_dev_server() {
        let loc = |v: &str| {
            let res = head("HTTP/1.1 302 Found", &[("Location", v)]);
            downstream_response(&res, &up(), PROXY, false)
                .get("location")
                .unwrap()
                .to_string()
        };
        assert_eq!(loc("//localhost:5173/a"), "http://127.0.0.1:51000/a");
        assert_eq!(loc("HTTP://LocalHost:5173/b"), "http://127.0.0.1:51000/b");
        assert_eq!(loc("http://[::1]:5173/c"), "http://127.0.0.1:51000/c");
        assert_eq!(loc("http://[::1]:9999/c"), "http://[::1]:9999/c");
        assert_eq!(loc("https://localhost:5173/d"), "https://localhost:5173/d");
    }
}
