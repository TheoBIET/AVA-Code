//! The design proxy: one per running design server, on `127.0.0.1` with a port of its own. Frames load the dev server
//! through it, so its pages can be framed and carry AVA's frame-agent script (`rewrite.rs` says what changes).

pub mod rewrite;

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

use super::server::Upstream;
use rewrite::{
    AGENT_PATH, AGENT_TAG, ChunkedDecoder, HEALTH_PATH, Head, Injector, LAST_CHUNK, RESOURCE_PATH, chunk,
    downstream_response, is_upgrade, method, parse_head, should_inject, status, target, upstream_request,
};

/// The script every proxied page loads (`AGENT_PATH`).
pub const FRAME_AGENT_JS: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/resources/frame-agent.js"));

/// The sentence the 502 page shows: the server's state, its exit code and the end of its log.
pub type Explain = Arc<dyn Fn() -> String + Send + Sync>;

/// Client connections served at once (a thread each, two for a WebSocket); more are answered `503`.
const MAX_CONNECTIONS: usize = 96;
/// How long the dev server has to accept a connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
/// How long a client may stay silent: between requests on a kept-alive connection, or within one.
const CLIENT_IDLE: Duration = Duration::from_secs(30);
/// How long the dev server may stay silent within a response (a first compile can be slow).
const UPSTREAM_IDLE: Duration = Duration::from_secs(300);
/// How long a write may block on a peer that does not read.
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);
const BUF: usize = 16 * 1024;
/// How long another site has to hand over an image or a font (`RESOURCE_PATH`), and how large it may be.
const RESOURCE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_RESOURCE: u64 = 25 * 1024 * 1024;

/// The proxy's address, as frames load it.
pub fn origin(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// A running proxy. Dropping it closes its port and every connection it holds (WebSockets included).
pub struct Proxy {
    pub port: u16,
    shared: Arc<Shared>,
    accept: Option<JoinHandle<()>>,
}

/// The sockets of one client connection: its own, and the dev server's while a request is forwarded.
struct Sockets {
    client: TcpStream,
    upstream: Option<TcpStream>,
}

struct Shared {
    upstream: Upstream,
    explain: Explain,
    port: u16,
    stop: AtomicBool,
    next: AtomicU64,
    /// Clones of the open sockets, so a stop can shut them down under the threads that read them.
    live: Mutex<HashMap<u64, Sockets>>,
}

impl Shared {
    fn live(&self) -> MutexGuard<'_, HashMap<u64, Sockets>> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Registers a client connection; `None` once the proxy stops.
    fn track(&self, client: &TcpStream) -> Option<u64> {
        let clone = client.try_clone().ok()?;
        let mut live = self.live();
        if self.stopping() {
            return None;
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        live.insert(
            id,
            Sockets {
                client: clone,
                upstream: None,
            },
        );
        Some(id)
    }

    /// Registers the dev server's socket of connection `id` until the guard drops (the clone must not outlive it, or
    /// the dev server would never see the connection close).
    fn attach<'a>(&'a self, id: u64, upstream: &TcpStream) -> Attached<'a> {
        if let Ok(clone) = upstream.try_clone()
            && let Some(sockets) = self.live().get_mut(&id)
        {
            sockets.upstream = Some(clone);
        }
        if self.stopping() {
            let _ = upstream.shutdown(Shutdown::Both);
        }
        Attached { shared: self, id }
    }
}

struct Attached<'a> {
    shared: &'a Shared,
    id: u64,
}

impl Drop for Attached<'_> {
    fn drop(&mut self) {
        if let Some(sockets) = self.shared.live().get_mut(&self.id) {
            sockets.upstream = None;
        }
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        // The accept loop wakes on a connection of our own, sees the flag and ends, closing the port.
        let me = SocketAddr::from(([127, 0, 0, 1], self.port));
        let woke = TcpStream::connect_timeout(&me, Duration::from_secs(1)).is_ok();
        if let Some(accept) = self.accept.take()
            && woke
        {
            let _ = accept.join();
        }
        // Connection threads end on their own once their sockets are shut; none is waited for (one may be asking
        // `explain` for a 502 page while the caller holds the lock it needs).
        for (_, sockets) in self.shared.live().drain() {
            let _ = sockets.client.shutdown(Shutdown::Both);
            if let Some(upstream) = sockets.upstream {
                let _ = upstream.shutdown(Shutdown::Both);
            }
        }
    }
}

/// Starts a proxy for `upstream` on a free port of `127.0.0.1`.
pub fn start(upstream: Upstream, explain: Explain) -> Result<Proxy, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("The design proxy could not start: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let shared = Arc::new(Shared {
        upstream,
        explain,
        port,
        stop: AtomicBool::new(false),
        next: AtomicU64::new(0),
        live: Mutex::new(HashMap::new()),
    });
    let accept = std::thread::Builder::new()
        .name(format!("design-proxy-{port}"))
        .spawn({
            let shared = shared.clone();
            move || accept_loop(&listener, &shared)
        })
        .map_err(|e| format!("The design proxy could not start: {e}"))?;
    Ok(Proxy {
        port,
        shared,
        accept: Some(accept),
    })
}

fn accept_loop(listener: &TcpListener, shared: &Arc<Shared>) {
    for stream in listener.incoming() {
        if shared.stopping() {
            return;
        }
        let Ok(stream) = stream else {
            // Out of file descriptors, say: give the others time to close some.
            std::thread::sleep(Duration::from_millis(50));
            continue;
        };
        if shared.live().len() >= MAX_CONNECTIONS {
            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
            let _ = (&stream)
                .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            continue;
        }
        let Some(id) = shared.track(&stream) else { return };
        let spawned = std::thread::Builder::new().name("design-proxy-conn".into()).spawn({
            let shared = shared.clone();
            move || {
                serve(stream, &shared, id);
                shared.live().remove(&id);
            }
        });
        if spawned.is_err() {
            shared.live().remove(&id);
        }
    }
}

/// What a connection does after a response.
#[derive(PartialEq)]
enum Next {
    KeepAlive,
    Close,
}

/// How a message's body ends.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Framing {
    Empty,
    Length(u64),
    Chunked,
    /// When the sender closes (a response only).
    Close,
}

fn serve(mut client: TcpStream, shared: &Shared, id: u64) {
    let _ = client.set_read_timeout(Some(CLIENT_IDLE));
    let _ = client.set_write_timeout(Some(WRITE_TIMEOUT));
    let _ = client.set_nodelay(true);
    let mut buf = Vec::new();
    while !shared.stopping() {
        let head = match read_head(&mut client, &mut buf) {
            Ok(Some(head)) => head,
            Ok(None) => return,
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                let _ = reply(&mut client, "400 Bad Request", &[], b"Bad request.", false, true);
                return;
            }
            Err(_) => return,
        };
        if handle(&mut client, &mut buf, &head, shared, id) == Next::Close {
            return;
        }
    }
}

/// Reads a head from `stream` into `buf`; `None` when the peer closed between messages. The bytes after the head stay
/// in `buf`.
fn read_head(stream: &mut TcpStream, buf: &mut Vec<u8>) -> io::Result<Option<Head>> {
    let mut tmp = [0u8; BUF];
    loop {
        if !buf.is_empty() {
            match parse_head(buf) {
                Ok(Some((head, used))) => {
                    buf.drain(..used);
                    return Ok(Some(head));
                }
                Ok(None) => {}
                Err(e) => return Err(io::Error::new(io::ErrorKind::InvalidData, e)),
            }
        }
        let n = stream.read(&mut tmp)?;
        if n == 0 {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Err(io::ErrorKind::UnexpectedEof.into())
            };
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

/// The client's `Host`, when it names this proxy (anything else could be a DNS-rebinding page reaching in).
fn own_host(head: &Head, port: u16) -> Option<String> {
    let host = head.get("host")?.trim().to_ascii_lowercase();
    [format!("127.0.0.1:{port}"), format!("localhost:{port}")]
        .contains(&host)
        .then_some(host)
}

/// Whether the client wants the connection closed after this exchange.
fn wants_close(head: &Head) -> bool {
    let tokens = |value: Option<&str>, token: &str| {
        value.is_some_and(|v| v.split(',').any(|t| t.trim().eq_ignore_ascii_case(token)))
    };
    let connection = head.get("connection");
    if head.first.ends_with("HTTP/1.0") {
        !tokens(connection, "keep-alive")
    } else {
        tokens(connection, "close")
    }
}

fn request_framing(head: &Head) -> Result<Framing, ()> {
    if let Some(te) = head.get("transfer-encoding") {
        let last = te.rsplit(',').next().unwrap_or_default().trim();
        return if last.eq_ignore_ascii_case("chunked") {
            Ok(Framing::Chunked)
        } else {
            Err(())
        };
    }
    match head.get("content-length") {
        Some(length) => length.trim().parse().map(Framing::Length).map_err(|_| ()),
        None => Ok(Framing::Empty),
    }
}

fn response_framing(request: &Head, response: &Head) -> Framing {
    let code = status(response);
    if method(request) == "HEAD" || (100..200).contains(&code) || code == 204 || code == 304 {
        return Framing::Empty;
    }
    if let Some(te) = response.get("transfer-encoding") {
        let last = te.rsplit(',').next().unwrap_or_default().trim();
        return if last.eq_ignore_ascii_case("chunked") {
            Framing::Chunked
        } else {
            Framing::Close
        };
    }
    match response.get("content-length").map(|l| l.trim().parse()) {
        Some(Ok(length)) => Framing::Length(length),
        _ => Framing::Close,
    }
}

/// Answers a request with a response of the proxy's own.
fn reply(
    client: &mut TcpStream,
    status: &str,
    headers: &[(&str, &str)],
    body: &[u8],
    head_only: bool,
    close: bool,
) -> io::Result<()> {
    let mut head = Head {
        first: format!("HTTP/1.1 {status}"),
        headers: headers
            .iter()
            .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
            .collect(),
    };
    head.set("Content-Length", &body.len().to_string());
    if close {
        head.set("Connection", "close");
    }
    let mut out = head.to_bytes();
    if !head_only {
        out.extend_from_slice(body);
    }
    client.write_all(&out)
}

fn handle(client: &mut TcpStream, buf: &mut Vec<u8>, head: &Head, shared: &Shared, id: u64) -> Next {
    let head_only = method(head) == "HEAD";
    let Ok(framing) = request_framing(head) else {
        let _ = reply(client, "400 Bad Request", &[], b"Bad request body.", head_only, true);
        return Next::Close;
    };
    let Some(host) = own_host(head, shared.port) else {
        let _ = reply(
            client,
            "421 Misdirected Request",
            &[],
            b"Not this host.",
            head_only,
            true,
        );
        return Next::Close;
    };
    // Origin-form only: this is never an open proxy.
    if !target(head).starts_with('/') {
        let _ = reply(client, "400 Bad Request", &[], b"Not a path.", head_only, true);
        return Next::Close;
    }
    // A WebSocket's only client is a page of this proxy (a frame's HMR): one opened by another site's page is refused,
    // whatever the dev server would say.
    let own_origin = |origin: &str| {
        let origin = origin.trim().to_ascii_lowercase();
        origin == format!("http://127.0.0.1:{}", shared.port) || origin == format!("http://localhost:{}", shared.port)
    };
    if is_upgrade(head) && head.get("origin").is_some_and(|o| !own_origin(o)) {
        let _ = reply(client, "403 Forbidden", &[], b"Not this origin.", head_only, true);
        return Next::Close;
    }
    // A service worker would outlive this run at this origin, and serve its pages to another project's frames once
    // the port is reused: its script is not found.
    if head
        .get("service-worker")
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("script"))
    {
        let _ = reply(
            client,
            "404 Not Found",
            &[("Cache-Control", "no-store")],
            b"Service workers are off in AVA's Design view.",
            head_only,
            true,
        );
        return Next::Close;
    }
    // A request of the proxy's own leaves its body unread: the connection cannot carry another one after it.
    let close = wants_close(head);
    let keep = |sent: io::Result<()>, close: bool| match sent {
        Ok(()) if !close => Next::KeepAlive,
        _ => Next::Close,
    };
    let path = target(head).split(['?', '#']).next().unwrap_or_default();
    if path == AGENT_PATH {
        let own_close = close || framing != Framing::Empty;
        let headers = [
            ("Content-Type", "application/javascript"),
            ("Cache-Control", "no-store"),
        ];
        let sent = reply(
            client,
            "200 OK",
            &headers,
            FRAME_AGENT_JS.as_bytes(),
            head_only,
            own_close,
        );
        return keep(sent, own_close);
    }
    if path == HEALTH_PATH {
        let own_close = close || framing != Framing::Empty;
        let headers = [("Content-Type", "text/plain"), ("Cache-Control", "no-store")];
        let sent = match connect(&shared.upstream, Duration::from_secs(1)) {
            Some(_) => reply(client, "200 OK", &headers, b"up", head_only, own_close),
            None => reply(
                client,
                "503 Service Unavailable",
                &headers,
                b"down",
                head_only,
                own_close,
            ),
        };
        return keep(sent, own_close);
    }
    if path == RESOURCE_PATH {
        let own_close = close || framing != Framing::Empty;
        // Only the proxy's own pages ask (a browser says where a request comes from).
        let foreign = head
            .get("sec-fetch-site")
            .is_some_and(|site| !site.trim().eq_ignore_ascii_case("same-origin"));
        let answer = if foreign || !matches!(method(head), "GET" | "HEAD") {
            Err(("403 Forbidden", "Not for this page.".to_owned()))
        } else {
            resource(target(head), head.get("accept")).map_err(|e| ("502 Bad Gateway", e))
        };
        let sent = match answer {
            Ok((kind, bytes)) => {
                let headers = [
                    ("Content-Type", kind.as_str()),
                    ("Cache-Control", "no-store"),
                    ("X-Content-Type-Options", "nosniff"),
                    // An SVG opened on its own runs nothing at this origin.
                    ("Content-Security-Policy", "default-src 'none'; sandbox"),
                ];
                reply(client, "200 OK", &headers, &bytes, head_only, own_close)
            }
            Err((status, why)) => {
                let headers = [("Content-Type", "text/plain"), ("Cache-Control", "no-store")];
                reply(client, status, &headers, why.as_bytes(), head_only, own_close)
            }
        };
        return keep(sent, own_close);
    }
    forward(client, buf, head, framing, shared, id, &format!("http://{host}"), close)
}

/// The image or font at the `url` of `target`'s query, which a capture cannot read itself without the CORS leave of its
/// site: its type and its bytes. Anything else is refused, so the pages learn nothing more than they can show.
fn resource(target: &str, accept: Option<&str>) -> Result<(String, Vec<u8>), String> {
    let asked = reqwest::Url::parse(&format!("http://proxy{target}")).map_err(|e| e.to_string())?;
    let url = asked.query_pairs().find(|(name, _)| name == "url").map(|(_, url)| url);
    let url = url
        .and_then(|url| reqwest::Url::parse(&url).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or("Not an address of an image.")?;
    let response = reqwest::blocking::Client::builder()
        .user_agent("AVA Code")
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(RESOURCE_TIMEOUT)
        .build()
        .and_then(|client| {
            client
                .get(url)
                .header(reqwest::header::ACCEPT, accept.unwrap_or("image/*"))
                .send()
        })
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|e| e.without_url().to_string())?;
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .filter(|kind| {
            let kind = kind.trim().to_ascii_lowercase();
            kind.starts_with("image/") || kind.starts_with("font/")
        })
        .ok_or("Neither an image nor a font.")?
        .to_owned();
    let mut bytes = Vec::new();
    response
        .take(MAX_RESOURCE + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_RESOURCE {
        return Err("The image is too large.".into());
    }
    Ok((kind, bytes))
}

fn connect(upstream: &Upstream, timeout: Duration) -> Option<TcpStream> {
    let host = upstream.host.trim_start_matches('[').trim_end_matches(']');
    (host, upstream.port)
        .to_socket_addrs()
        .ok()?
        .find_map(|address| TcpStream::connect_timeout(&address, timeout).ok())
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The page a frame shows while the dev server does not answer; it reloads once the server is back. It loads the frame
/// agent too, which tells the canvas the server is down (the `ava-frame-state` meta) instead of ready.
fn unreachable_page(explanation: &str) -> String {
    format!(
        r#"<!doctype html>
<html><head><meta charset="utf-8"><meta name="ava-frame-state" content="down">{AGENT_TAG}<title>The dev server isn't answering</title>
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#fff;color:#3f3f46;font:13px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}}
main{{max-width:560px;padding:32px}}
h1{{margin:0 0 8px;font-size:15px;font-weight:600;color:#18181b}}
pre{{margin:0 0 12px;padding:12px;border-radius:6px;background:#f4f4f5;white-space:pre-wrap;word-break:break-word;font:12px/1.5 ui-monospace,Menlo,monospace}}
p{{margin:0;color:#71717a}}
</style></head>
<body><main><h1>The dev server isn't answering</h1><pre>{}</pre><p>This page reloads by itself when it answers again.</p></main>
<script>setInterval(function(){{fetch("{HEALTH_PATH}",{{cache:"no-store"}}).then(function(r){{if(r.ok)location.reload()}},function(){{}})}},2000)</script>
</body></html>
"#,
        escape(explanation)
    )
}

fn bad_gateway(client: &mut TcpStream, shared: &Shared, head_only: bool, close: bool) -> Next {
    let page = unreachable_page(&(shared.explain)());
    let headers = [
        ("Content-Type", "text/html; charset=utf-8"),
        ("Cache-Control", "no-store"),
    ];
    match reply(client, "502 Bad Gateway", &headers, page.as_bytes(), head_only, close) {
        Ok(()) if !close => Next::KeepAlive,
        _ => Next::Close,
    }
}

/// Takes a body's pieces: as they came, and without their chunk framing.
type Sink<'a> = dyn FnMut(&[u8], &[u8]) -> io::Result<()> + 'a;

/// Reads a body framed as `framing` from `src`, the bytes already in `pre` first, and hands each piece to `sink` as it
/// came (`raw`) and without its chunk framing (`data`). What follows the body stays in `pre`. `Err` when the sender
/// closed early, broke the framing, or `sink` failed.
fn pump(src: &mut TcpStream, pre: &mut Vec<u8>, framing: Framing, sink: &mut Sink) -> io::Result<()> {
    let mut tmp = vec![0u8; BUF];
    match framing {
        Framing::Empty => Ok(()),
        Framing::Length(mut left) => {
            let take = left.min(pre.len() as u64) as usize;
            if take > 0 {
                let first: Vec<u8> = pre.drain(..take).collect();
                sink(&first, &first)?;
                left -= take as u64;
            }
            while left > 0 {
                let want = left.min(BUF as u64) as usize;
                let n = src.read(&mut tmp[..want])?;
                if n == 0 {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                sink(&tmp[..n], &tmp[..n])?;
                left -= n as u64;
            }
            Ok(())
        }
        Framing::Chunked => {
            let mut decoder = ChunkedDecoder::default();
            let mut data = std::mem::take(pre);
            loop {
                let (decoded, used) = decoder
                    .push_counted(&data)
                    .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
                if used > 0 {
                    sink(&data[..used], &decoded)?;
                }
                if decoder.done() {
                    pre.extend_from_slice(&data[used..]);
                    return Ok(());
                }
                data.clear();
                let n = src.read(&mut tmp)?;
                if n == 0 {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                data.extend_from_slice(&tmp[..n]);
            }
        }
        Framing::Close => {
            if !pre.is_empty() {
                let first = std::mem::take(pre);
                sink(&first, &first)?;
            }
            loop {
                let n = src.read(&mut tmp)?;
                if n == 0 {
                    return Ok(());
                }
                sink(&tmp[..n], &tmp[..n])?;
            }
        }
    }
}

/// Sends one request to the dev server on a connection of its own and streams its answer back.
#[allow(clippy::too_many_arguments)]
fn forward(
    client: &mut TcpStream,
    buf: &mut Vec<u8>,
    head: &Head,
    framing: Framing,
    shared: &Shared,
    id: u64,
    proxy_origin: &str,
    close: bool,
) -> Next {
    let upstream = &shared.upstream;
    let head_only = method(head) == "HEAD";
    let Some(mut up) = connect(upstream, CONNECT_TIMEOUT) else {
        // The body was not read: the connection cannot go on after it.
        return bad_gateway(client, shared, head_only, close || framing != Framing::Empty);
    };
    let _attached = shared.attach(id, &up);
    let _ = up.set_read_timeout(Some(UPSTREAM_IDLE));
    let _ = up.set_write_timeout(Some(WRITE_TIMEOUT));
    let _ = up.set_nodelay(true);

    let upgrade = is_upgrade(head);
    let mut request = upstream_request(head, upstream, proxy_origin);
    if framing == Framing::Chunked {
        request.remove("Content-Length");
    }
    // The proxy says go on itself, so the client's body is never waiting for the dev server's interim answer.
    if request
        .get("expect")
        .is_some_and(|e| e.trim().eq_ignore_ascii_case("100-continue"))
    {
        request.remove("Expect");
        if client.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").is_err() {
            return Next::Close;
        }
    }
    if up.write_all(&request.to_bytes()).is_err() {
        return bad_gateway(client, shared, head_only, true);
    }
    if !upgrade && pump(client, buf, framing, &mut |raw, _| up.write_all(raw)).is_err() {
        return Next::Close;
    }

    let mut ubuf = Vec::new();
    let response = loop {
        match read_head(&mut up, &mut ubuf) {
            // An interim answer (`103 Early Hints`): passed on, the final one follows.
            Ok(Some(interim)) if (100..200).contains(&status(&interim)) && status(&interim) != 101 => {
                let interim = downstream_response(&interim, upstream, proxy_origin, false);
                if client.write_all(&interim.to_bytes()).is_err() {
                    return Next::Close;
                }
            }
            Ok(Some(response)) => break response,
            _ => return bad_gateway(client, shared, head_only, true),
        }
    };

    if status(&response) == 101 {
        if !upgrade {
            return Next::Close;
        }
        let mut out = downstream_response(&response, upstream, proxy_origin, false).to_bytes();
        out.append(&mut ubuf);
        if client.write_all(&out).is_err() || up.write_all(buf).is_err() {
            return Next::Close;
        }
        buf.clear();
        tunnel(client, &up);
        return Next::Close;
    }

    let inject = should_inject(head, &response);
    let body = response_framing(head, &response);
    let close = close || (body == Framing::Close && !inject);
    let mut out = downstream_response(&response, upstream, proxy_origin, inject);
    if close {
        out.set("Connection", "close");
    }
    if client.write_all(&out.to_bytes()).is_err() {
        return Next::Close;
    }
    let sent = if inject {
        let mut injector = Injector::new();
        let streamed = pump(&mut up, &mut ubuf, body, &mut |_, data| {
            client.write_all(&chunk(&injector.push(data)))
        });
        streamed.and_then(|()| {
            let mut end = chunk(&injector.finish());
            end.extend_from_slice(LAST_CHUNK);
            client.write_all(&end)
        })
    } else {
        pump(&mut up, &mut ubuf, body, &mut |raw, _| client.write_all(raw))
    };
    match sent {
        Ok(()) if !close => Next::KeepAlive,
        _ => Next::Close,
    }
}

/// Copies bytes both ways between the client and the dev server (a WebSocket, HMR's) until either side closes.
fn tunnel(client: &TcpStream, up: &TcpStream) {
    for socket in [client, up] {
        let _ = socket.set_read_timeout(None);
    }
    let (Ok(client_back), Ok(up_back)) = (client.try_clone(), up.try_clone()) else {
        return;
    };
    let back = std::thread::Builder::new()
        .name("design-proxy-ws".into())
        .spawn(move || copy(&up_back, &client_back));
    copy(client, up);
    if let Ok(back) = back {
        let _ = back.join();
    }
}

/// Copies `from` into `to` until either ends, then shuts both down so the other direction ends too.
fn copy(mut from: &TcpStream, mut to: &TcpStream) {
    let mut tmp = vec![0u8; BUF];
    loop {
        match from.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if to.write_all(&tmp[..n]).is_err() {
                    break;
                }
            }
        }
    }
    let _ = from.shutdown(Shutdown::Both);
    let _ = to.shutdown(Shutdown::Both);
}

#[cfg(test)]
mod tests {
    use super::rewrite::{
        AGENT_PATH, AGENT_TAG, ChunkedDecoder, HEALTH_PATH, Head, LAST_CHUNK, RESOURCE_PATH, chunk, parse_head,
    };
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    /// A fake dev server on `127.0.0.1:0`: `answer` handles each connection on a thread of its own.
    fn upstream(answer: impl Fn(TcpStream) + Send + Sync + 'static) -> Upstream {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let answer = Arc::new(answer);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let answer = answer.clone();
                std::thread::spawn(move || answer(stream));
            }
        });
        Upstream {
            host: "127.0.0.1".into(),
            port,
        }
    }

    /// A port nothing listens on.
    fn closed_port() -> u16 {
        TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    /// Reads a request head (and nothing after it) from the fake server's side.
    fn read_request(stream: &mut TcpStream) -> Head {
        let mut buf = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            if let Some((head, _)) = parse_head(&buf).unwrap() {
                return head;
            }
            if stream.read(&mut byte).unwrap() == 0 {
                panic!("the request ended early: {:?}", String::from_utf8_lossy(&buf));
            }
            buf.push(byte[0]);
        }
    }

    fn proxy_for(upstream: Upstream) -> Proxy {
        start(
            upstream,
            Arc::new(|| "The dev server exited with code 1.\n<b>Error</b>: boom".into()),
        )
        .unwrap()
    }

    fn connect(proxy: &Proxy) -> TcpStream {
        let stream = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        stream
    }

    fn request(path: &str, port: u16, extra: &str) -> String {
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n")
    }

    struct Response {
        head: Head,
        body: Vec<u8>,
    }

    impl Response {
        fn status(&self) -> u16 {
            super::rewrite::status(&self.head)
        }

        fn text(&self) -> String {
            String::from_utf8_lossy(&self.body).into_owned()
        }
    }

    /// Reads one response from the client's side, decoding a chunked body; `buf` keeps what comes after it.
    fn read_response(stream: &mut TcpStream, buf: &mut Vec<u8>, head_only: bool) -> Response {
        let mut tmp = [0u8; 4096];
        let head = loop {
            if let Some((head, used)) = parse_head(buf).unwrap() {
                buf.drain(..used);
                break head;
            }
            let n = stream.read(&mut tmp).unwrap();
            assert!(
                n > 0,
                "the proxy closed before a response: {:?}",
                String::from_utf8_lossy(buf)
            );
            buf.extend_from_slice(&tmp[..n]);
        };
        let code = super::rewrite::status(&head);
        if head_only || code < 200 || code == 204 || code == 304 {
            return Response { head, body: Vec::new() };
        }
        let mut body = Vec::new();
        if head.get("transfer-encoding").is_some() {
            let mut decoder = ChunkedDecoder::default();
            loop {
                body.extend(decoder.push(buf).unwrap());
                buf.clear();
                if decoder.done() {
                    break;
                }
                let n = stream.read(&mut tmp).unwrap();
                assert!(n > 0, "the chunked body ended early");
                buf.extend_from_slice(&tmp[..n]);
            }
        } else if let Some(length) = head.get("content-length") {
            let length: usize = length.parse().unwrap();
            while buf.len() < length {
                let n = stream.read(&mut tmp).unwrap();
                assert!(n > 0, "the body ended early");
                buf.extend_from_slice(&tmp[..n]);
            }
            body = buf.drain(..length).collect();
        } else {
            body = std::mem::take(buf);
            stream.read_to_end(&mut body).unwrap();
        }
        Response { head, body }
    }

    fn exchange(proxy: &Proxy, raw: &str) -> Response {
        let mut stream = connect(proxy);
        stream.write_all(raw.as_bytes()).unwrap();
        read_response(&mut stream, &mut Vec::new(), raw.starts_with("HEAD "))
    }

    /// A fake server that answers every request with `response`.
    fn answering(response: &'static [u8]) -> Upstream {
        upstream(move |mut s| {
            read_request(&mut s);
            s.write_all(response).unwrap();
        })
    }

    #[test]
    fn a_capture_reads_the_images_of_other_sites_and_nothing_else() {
        let serving = |kind: &str| {
            let response =
                format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: 3\r\nConnection: close\r\n\r\npng");
            let site = answering(Box::leak(response.into_boxed_str()).as_bytes());
            format!("http://127.0.0.1:{}/a.png?w=1", site.port)
        };
        let proxy = proxy_for(answering(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\napp"));
        let ask = |url: &str, extra: &str| {
            let url = url
                .replace(':', "%3A")
                .replace('/', "%2F")
                .replace('?', "%3F")
                .replace('=', "%3D");
            let extra = format!("Connection: close\r\n{extra}");
            exchange(
                &proxy,
                &request(&format!("{RESOURCE_PATH}?url={url}"), proxy.port, &extra),
            )
        };

        let image = ask(&serving("image/webp"), "Sec-Fetch-Site: same-origin\r\n");
        assert_eq!((image.status(), image.text().as_str()), (200, "png"));
        assert_eq!(image.head.get("content-type"), Some("image/webp"));
        assert_eq!(image.head.get("x-content-type-options"), Some("nosniff"));

        let page = ask(&serving("text/html"), "");
        assert_eq!(
            (page.status(), page.text().as_str()),
            (502, "Neither an image nor a font.")
        );
        assert_eq!(ask("file:///etc/hosts", "").status(), 502);
        assert_eq!(
            ask(&serving("image/png"), "Sec-Fetch-Site: cross-site\r\n").status(),
            403
        );
    }

    const PAGE: &str = "<!doctype html><html><head><title>x</title></head><body>hi</body></html>";

    #[test]
    fn html_is_injected_once_and_blockers_are_gone() {
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             X-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n\
             Connection: keep-alive\r\n\r\n{PAGE}",
            PAGE.len()
        );
        let proxy = proxy_for(answering(Box::leak(response.into_boxed_str()).as_bytes()));
        let res = exchange(&proxy, &request("/", proxy.port, "Connection: close\r\n"));
        assert_eq!(res.status(), 200);
        assert_eq!(res.head.get("x-frame-options"), None);
        assert_eq!(res.head.get("content-security-policy"), None);
        assert_eq!(res.head.get("content-length"), None);
        assert_eq!(res.head.get("transfer-encoding"), Some("chunked"));
        assert_eq!(res.head.get("cache-control"), Some("no-store"));
        let text = res.text();
        assert_eq!(text.matches(AGENT_TAG).count(), 1, "{text}");
        assert_eq!(text, PAGE.replace("<head>", &format!("<head>{AGENT_TAG}")));
    }

    #[test]
    fn chunked_html_is_injected_while_streaming() {
        // The upstream sends the rest only once the client has seen the tag (or after 5 s): a proxy that held the page
        // until its end would leave the client's read to time out.
        let (seen_tag, wait) = mpsc::channel::<()>();
        let wait = std::sync::Mutex::new(wait);
        let up = upstream(move |mut s| {
            read_request(&mut s);
            let mut first =
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
            first.extend(chunk(b"<html><head>"));
            s.write_all(&first).unwrap();
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(5));
            let mut rest = chunk(b"<title>x</title></head><body>late</body></html>");
            rest.extend_from_slice(LAST_CHUNK);
            s.write_all(&rest).unwrap();
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        stream.write_all(request("/", proxy.port, "").as_bytes()).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut seen = Vec::new();
        let mut tmp = [0u8; 4096];
        while !String::from_utf8_lossy(&seen).contains(AGENT_TAG) {
            let n = stream
                .read(&mut tmp)
                .expect("the tag comes before the upstream sends the rest");
            assert!(n > 0);
            seen.extend_from_slice(&tmp[..n]);
        }
        assert!(!String::from_utf8_lossy(&seen).contains("late"));
        seen_tag.send(()).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let res = read_response(&mut stream, &mut seen, false);
        let text = res.text();
        assert_eq!(text.matches(AGENT_TAG).count(), 1);
        assert!(text.starts_with(&format!("<html><head>{AGENT_TAG}<title>")), "{text}");
        assert!(text.ends_with("late</body></html>"), "{text}");
    }

    #[test]
    fn gzip_html_passes_through_untouched() {
        const BODY: &[u8] = b"\x1f\x8b\x08\x00<head>\x00\xff\x01binary";
        let mut response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\n\r\n",
            BODY.len()
        )
        .into_bytes();
        response.extend_from_slice(BODY);
        let proxy = proxy_for(answering(Box::leak(response.into_boxed_slice())));
        let res = exchange(&proxy, &request("/", proxy.port, ""));
        assert_eq!(res.status(), 200);
        assert_eq!(res.head.get("content-encoding"), Some("gzip"));
        assert_eq!(res.head.get("content-length"), Some(BODY.len().to_string().as_str()));
        assert_eq!(res.body, BODY);
    }

    #[test]
    fn the_upstream_sees_identity_and_its_own_host() {
        let (tx, rx) = mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        let up = upstream(move |mut s| {
            let head = read_request(&mut s);
            tx.lock().unwrap().send(head).unwrap();
            s.write_all(b"HTTP/1.1 204 No Content\r\n\r\n").unwrap();
        });
        let authority = up.authority();
        let up_origin = up.origin();
        let proxy = proxy_for(up);
        let me = origin(proxy.port);
        let extra = format!("Accept-Encoding: gzip, br\r\nOrigin: {me}\r\nReferer: {me}/cart\r\nCookie: sid=1\r\n");
        let res = exchange(&proxy, &request("/api?x=1", proxy.port, &extra));
        assert_eq!(res.status(), 204);
        let seen = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(seen.first, "GET /api?x=1 HTTP/1.1");
        assert_eq!(seen.get("host"), Some(authority.as_str()));
        assert_eq!(seen.get("accept-encoding"), Some("identity"));
        assert_eq!(seen.get("origin"), Some(up_origin.as_str()));
        assert_eq!(seen.get("referer"), Some(format!("{up_origin}/cart").as_str()));
        assert_eq!(seen.get("cookie"), Some("sid=1"));
    }

    #[test]
    fn websocket_upgrade_is_tunnelled() {
        let up = upstream(|mut s| {
            let head = read_request(&mut s);
            assert_eq!(head.get("upgrade"), Some("websocket"));
            s.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
                  Sec-WebSocket-Accept: abc\r\n\r\n",
            )
            .unwrap();
            let mut buf = [0u8; 1024];
            loop {
                match s.read(&mut buf) {
                    Ok(0) | Err(_) => return,
                    Ok(n) => s.write_all(&buf[..n]).unwrap(),
                }
            }
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        let extra =
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n";
        stream
            .write_all(request("/?token=1", proxy.port, extra).as_bytes())
            .unwrap();
        let mut buf = Vec::new();
        let res = read_response(&mut stream, &mut buf, true);
        assert_eq!(res.status(), 101);
        assert_eq!(res.head.get("connection"), Some("Upgrade"));
        assert_eq!(res.head.get("upgrade"), Some("websocket"));
        assert!(buf.is_empty());
        for word in [&b"ping"[..], b"pong"] {
            stream.write_all(word).unwrap();
            let mut echo = [0u8; 4];
            stream.read_exact(&mut echo).unwrap();
            assert_eq!(&echo, word);
        }
    }

    #[test]
    fn upstream_down_answers_a_retrying_502_page() {
        let proxy = proxy_for(Upstream {
            host: "127.0.0.1".into(),
            port: closed_port(),
        });
        let res = exchange(&proxy, &request("/checkout", proxy.port, ""));
        assert_eq!(res.status(), 502);
        assert!(res.head.get("content-type").unwrap().starts_with("text/html"));
        assert_eq!(res.head.get("cache-control"), Some("no-store"));
        let text = res.text();
        assert!(text.contains("<title>The dev server isn't answering</title>"), "{text}");
        assert!(text.contains("The dev server exited with code 1."), "{text}");
        assert!(text.contains("&lt;b&gt;Error&lt;/b&gt;: boom"), "{text}");
        assert!(text.contains(HEALTH_PATH), "{text}");
        assert!(text.contains("2000"), "{text}");
        assert_eq!(text.matches(AGENT_TAG).count(), 1, "{text}");
        assert!(
            text.contains(r#"<meta name="ava-frame-state" content="down">"#),
            "{text}"
        );
        let health = exchange(&proxy, &request(HEALTH_PATH, proxy.port, ""));
        assert_eq!(health.status(), 503);
    }

    #[test]
    fn health_answers_when_the_upstream_accepts() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let res = exchange(&proxy, &request(HEALTH_PATH, proxy.port, ""));
        assert_eq!(res.status(), 200);
        assert_eq!(res.head.get("cache-control"), Some("no-store"));
    }

    #[test]
    fn another_host_is_refused() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let raw = "GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n";
        assert_eq!(exchange(&proxy, raw).status(), 421);
        let raw = format!("GET / HTTP/1.1\r\nHost: evil.example:{}\r\n\r\n", proxy.port);
        assert_eq!(exchange(&proxy, &raw).status(), 421);
        assert_eq!(exchange(&proxy, "GET / HTTP/1.1\r\n\r\n").status(), 421);
        let raw = format!("GET / HTTP/1.1\r\nHost: localhost:{}\r\n\r\n", proxy.port);
        assert_eq!(exchange(&proxy, &raw).status(), 204);
    }

    #[test]
    fn a_websocket_from_another_site_is_refused() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n";
        let foreign = format!("{upgrade}Origin: https://evil.example\r\n");
        assert_eq!(exchange(&proxy, &request("/_hmr", proxy.port, &foreign)).status(), 403);
        let other_port = format!("{upgrade}Origin: http://127.0.0.1:1\r\n");
        assert_eq!(
            exchange(&proxy, &request("/_hmr", proxy.port, &other_port)).status(),
            403
        );
        // A plain request from another site is the dev server's to judge.
        let plain = "Origin: https://evil.example\r\n";
        assert_eq!(exchange(&proxy, &request("/", proxy.port, plain)).status(), 204);
    }

    #[test]
    fn a_service_worker_script_is_refused() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let res = exchange(&proxy, &request("/sw.js", proxy.port, "Service-Worker: script\r\n"));
        assert_eq!(res.status(), 404);
    }

    #[test]
    fn an_absolute_target_is_refused() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let raw = format!(
            "GET http://example.com/ HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
            proxy.port
        );
        assert_eq!(exchange(&proxy, &raw).status(), 400);
        let raw = format!(
            "CONNECT example.com:443 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
            proxy.port
        );
        assert_eq!(exchange(&proxy, &raw).status(), 400);
    }

    #[test]
    fn two_requests_on_one_connection_are_both_answered() {
        let up = upstream(|mut s| {
            let head = read_request(&mut s);
            let path = super::rewrite::target(&head).to_owned();
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{path}",
                path.len()
            );
            s.write_all(reply.as_bytes()).unwrap();
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        // Both at once: the second waits in the proxy's buffer while the first is answered.
        let both = format!("{}{}", request("/one", proxy.port, ""), request("/two", proxy.port, ""));
        stream.write_all(both.as_bytes()).unwrap();
        let mut buf = Vec::new();
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "/one");
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "/two");
        stream.write_all(request("/three", proxy.port, "").as_bytes()).unwrap();
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "/three");
    }

    #[test]
    fn a_chunked_body_that_is_not_injected_keeps_its_framing_and_the_connection() {
        let up = upstream(|mut s| {
            read_request(&mut s);
            let mut reply =
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
            reply.extend(chunk(b"{\"a\":"));
            reply.extend(chunk(b"1}"));
            reply.extend_from_slice(LAST_CHUNK);
            s.write_all(&reply).unwrap();
            // A server that ignores `Connection: close` must not hold the client.
            std::thread::sleep(Duration::from_secs(3));
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut buf = Vec::new();
        for _ in 0..2 {
            stream.write_all(request("/data", proxy.port, "").as_bytes()).unwrap();
            let res = read_response(&mut stream, &mut buf, false);
            assert_eq!(res.head.get("transfer-encoding"), Some("chunked"));
            assert_eq!(res.text(), "{\"a\":1}");
        }
    }

    #[test]
    fn a_close_delimited_body_closes_the_connection_after_it() {
        let proxy = proxy_for(answering(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/css\r\n\r\nbody{color:red}",
        ));
        let mut stream = connect(&proxy);
        stream.write_all(request("/a.css", proxy.port, "").as_bytes()).unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).unwrap();
        let (head, used) = parse_head(&raw).unwrap().unwrap();
        assert_eq!(super::rewrite::status(&head), 200);
        assert_eq!(&raw[used..], b"body{color:red}");
    }

    #[test]
    fn request_bodies_reach_the_upstream() {
        let up = upstream(|mut s| {
            let head = read_request(&mut s);
            let mut body = Vec::new();
            if head.get("transfer-encoding").is_some() {
                let mut decoder = ChunkedDecoder::default();
                let mut tmp = [0u8; 1024];
                while !decoder.done() {
                    let n = s.read(&mut tmp).unwrap();
                    body.extend(decoder.push(&tmp[..n]).unwrap());
                }
            } else {
                let length: usize = head.get("content-length").unwrap().parse().unwrap();
                body.resize(length, 0);
                s.read_exact(&mut body).unwrap();
            }
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
            s.write_all(reply.as_bytes()).unwrap();
            s.write_all(&body).unwrap();
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        let port = proxy.port;
        let mut buf = Vec::new();
        stream
            .write_all(
                format!("POST /a HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 5\r\n\r\nhello").as_bytes(),
            )
            .unwrap();
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "hello");
        let mut chunked =
            format!("POST /b HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nTransfer-Encoding: chunked\r\n\r\n").into_bytes();
        chunked.extend(chunk(b"wor"));
        chunked.extend(chunk(b"ld"));
        chunked.extend_from_slice(LAST_CHUNK);
        stream.write_all(&chunked).unwrap();
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "world");
        let expect =
            format!("POST /c HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n");
        stream.write_all(expect.as_bytes()).unwrap();
        assert_eq!(read_response(&mut stream, &mut buf, true).status(), 100);
        stream.write_all(b"ok").unwrap();
        assert_eq!(read_response(&mut stream, &mut buf, false).text(), "ok");
    }

    #[test]
    fn a_head_request_has_no_body_and_keeps_the_connection() {
        let up = upstream(|mut s| {
            read_request(&mut s);
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 50\r\n\r\n")
                .unwrap();
        });
        let proxy = proxy_for(up);
        let mut stream = connect(&proxy);
        let mut buf = Vec::new();
        let head = format!("HEAD / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", proxy.port);
        for _ in 0..2 {
            stream.write_all(head.as_bytes()).unwrap();
            let res = read_response(&mut stream, &mut buf, true);
            assert_eq!(res.status(), 200);
            assert_eq!(res.head.get("content-length"), Some("50"));
        }
    }

    #[test]
    fn the_frame_agent_is_served() {
        let proxy = proxy_for(answering(b"HTTP/1.1 204 No Content\r\n\r\n"));
        let res = exchange(&proxy, &request(AGENT_PATH, proxy.port, ""));
        assert_eq!(res.status(), 200);
        assert_eq!(res.head.get("content-type"), Some("application/javascript"));
        assert_eq!(res.head.get("cache-control"), Some("no-store"));
        assert_eq!(res.body, FRAME_AGENT_JS.as_bytes());
    }

    #[test]
    fn the_bundled_frame_agent_speaks_the_protocol() {
        assert!(FRAME_AGENT_JS.contains("ava-frame/1"));
    }

    #[test]
    fn dropping_the_proxy_closes_its_port_and_its_connections() {
        let up = upstream(|mut s| {
            read_request(&mut s);
            s.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
                .unwrap();
            let mut buf = [0u8; 64];
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
        });
        let proxy = proxy_for(up);
        let port = proxy.port;
        let mut idle = connect(&proxy);
        idle.write_all(request(AGENT_PATH, port, "").as_bytes()).unwrap();
        read_response(&mut idle, &mut Vec::new(), false);
        let mut tunnel = connect(&proxy);
        let extra = "Upgrade: websocket\r\nConnection: Upgrade\r\n";
        tunnel.write_all(request("/hmr", port, extra).as_bytes()).unwrap();
        assert_eq!(read_response(&mut tunnel, &mut Vec::new(), true).status(), 101);

        let dropped = Instant::now();
        drop(proxy);
        assert!(dropped.elapsed() < Duration::from_secs(2), "{:?}", dropped.elapsed());
        for mut open in [idle, tunnel] {
            let mut rest = Vec::new();
            let _ = open.read_to_end(&mut rest);
            assert!(rest.is_empty());
        }
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }
}
