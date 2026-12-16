//! A page's queries on a PostgreSQL source, read directly: Grafana's SQL macros (`$__timeFilter`, `$__timeGroup`…)
//! put in for the block's window, then the query run in a READ ONLY transaction with a statement timeout, its rows
//! read up to the source's cap. Connections are kept per source and closed after a few idle minutes; TLS goes through
//! rustls, verified against the Mac's roots in `verify` mode only (libpq's `prefer` and `require` don't check the
//! certificate). Values come back typed: numbers, times (ms), text, booleans and nulls.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, Once};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio_postgres::types::{FromSql, Kind, Type};

use crate::datasources::{DEFAULT_MAX_ROWS, DEFAULT_TIMEOUT, Resolved, SourceKind, SslMode};
use crate::metrics::{Column, ColumnKind, Fill, FillSpec, Table, Window};

type Result<T> = std::result::Result<T, String>;

/// How long a connection waits unused before it is closed, and how many a source keeps.
const IDLE: Duration = Duration::from_secs(300);
const KEEP: usize = 4;
/// Microseconds from the Unix epoch to PostgreSQL's (2000-01-01).
const PG_EPOCH_MS: i64 = 946_684_800_000;

// Macros.

/// A query with its macros put in, and the fill its `$__timeGroup` asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct Expanded {
    pub sql: String,
    pub fill: Option<FillSpec>,
}

fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// The arguments of a call that starts at `open` (just after its `(`): split at top-level commas, up to the `)` that
/// closes it, quotes and nested parentheses kept whole. Their end too.
fn arguments(text: &str, open: usize) -> Option<(Vec<String>, usize)> {
    let mut depth = 0;
    let mut quote: Option<char> = None;
    let mut args = Vec::new();
    let mut current = String::new();
    for (i, c) in text[open..].char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => {
                quote = None;
                current.push(c);
            }
            (Some(_), c) => current.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                current.push(c);
            }
            (None, '(') => {
                depth += 1;
                current.push(c);
            }
            (None, ')') if depth == 0 => {
                let last = current.trim().to_owned();
                if !last.is_empty() || !args.is_empty() {
                    args.push(last);
                }
                return Some((args, open + i + 1));
            }
            (None, ')') => {
                depth -= 1;
                current.push(c);
            }
            (None, ',') if depth == 0 => args.push(std::mem::take(&mut current).trim().to_owned()),
            (None, c) => current.push(c),
        }
    }
    None
}

fn unquote(text: &str) -> &str {
    let t = text.trim();
    t.strip_prefix('\'')
        .and_then(|r| r.strip_suffix('\''))
        .or_else(|| t.strip_prefix('"').and_then(|r| r.strip_suffix('"')))
        .unwrap_or(t)
}

/// A `$__timeGroup`'s interval in seconds: `'5m'`, `5m`, `auto` (the window's step).
fn interval_of(arg: &str, window: &Window) -> Result<u64> {
    let text = unquote(arg);
    if text.eq_ignore_ascii_case("auto") || text.is_empty() {
        return Ok(window.step.max(1));
    }
    match crate::metrics::parse_duration(text) {
        Some(secs) if secs > 0 => Ok(secs),
        _ => Err(format!("“{text}” is not an interval: a duration such as 30s, 5m, 1h.")),
    }
}

fn fill_of(arg: &str) -> Result<Fill> {
    let text = unquote(arg);
    if text.eq_ignore_ascii_case("null") {
        return Ok(Fill::Null);
    }
    if text.eq_ignore_ascii_case("previous") {
        return Ok(Fill::Previous);
    }
    text.parse::<f64>()
        .map(Fill::Value)
        .map_err(|_| format!("“{text}” is not a fill: a number, NULL or previous."))
}

/// Grafana's SQL macros put in for the window: `$__timeFilter(col)`, `$__timeFrom()`, `$__timeTo()`,
/// `$__timeGroup(col, interval[, fill])`, `$__timeGroupAlias(…)`, and their `$__unixEpoch…` twins for columns of
/// seconds. Grafana's other `$__` variables are put in before (`metrics::put_builtins`).
pub fn expand_macros(sql: &str, window: &Window) -> Result<Expanded> {
    let mut out = String::with_capacity(sql.len());
    let mut fill = None;
    let mut rest = 0;
    let bytes = sql.as_bytes();
    let mut i = 0;
    while let Some(found) = sql[i..].find("$__") {
        let start = i + found;
        let name_end = (start + 3..bytes.len())
            .find(|j| !(bytes[*j].is_ascii_alphanumeric() || bytes[*j] == b'_'))
            .unwrap_or(bytes.len());
        let name = &sql[start + 3..name_end];
        let paren = sql[name_end..]
            .char_indices()
            .find(|(_, c)| !c.is_whitespace())
            .filter(|(_, c)| *c == '(')
            .map(|(k, _)| name_end + k + 1);
        let known = matches!(
            name,
            "timeFilter"
                | "timeFrom"
                | "timeTo"
                | "timeGroup"
                | "timeGroupAlias"
                | "unixEpochFilter"
                | "unixEpochFrom"
                | "unixEpochTo"
                | "unixEpochNanoFilter"
                | "unixEpochNanoFrom"
                | "unixEpochNanoTo"
                | "unixEpochGroup"
                | "unixEpochGroupAlias"
        );
        // The ends of the window need no parentheses: `$__timeFrom` is `$__timeFrom()`.
        let bare = matches!(
            name,
            "timeFrom" | "timeTo" | "unixEpochFrom" | "unixEpochTo" | "unixEpochNanoFrom" | "unixEpochNanoTo"
        );
        let (args, end) = match (paren, known) {
            (Some(open), true) => {
                arguments(sql, open).ok_or_else(|| format!("$__{name}( is not closed: a ) is missing."))?
            }
            (None, true) if bare => (Vec::new(), name_end),
            _ => {
                i = name_end.max(start + 3);
                continue;
            }
        };
        let arg = |n: usize| {
            args.get(n)
                .map(String::as_str)
                .filter(|a| !a.is_empty())
                .ok_or_else(|| format!("$__{name} needs a column."))
        };
        let (from_s, to_s) = (window.from.div_euclid(1000), window.to.div_euclid(1000));
        let group = |epoch: String, args: &[String], fill: &mut Option<FillSpec>| -> Result<String> {
            let secs = interval_of(args.get(1).map_or("", String::as_str), window)?;
            if let Some(f) = args.get(2).filter(|a| !a.is_empty()) {
                *fill = Some(FillSpec {
                    interval_ms: i64::try_from(secs).unwrap_or(i64::MAX / 1000) * 1000,
                    fill: fill_of(f)?,
                });
            }
            Ok(format!("floor({epoch}/{secs})*{secs}"))
        };
        let text = match name {
            "timeFilter" => format!("{} BETWEEN '{}' AND '{}'", arg(0)?, iso(window.from), iso(window.to)),
            "timeFrom" => format!("'{}'", iso(window.from)),
            "timeTo" => format!("'{}'", iso(window.to)),
            "timeGroup" => group(format!("extract(epoch from {})", arg(0)?), &args, &mut fill)?,
            "timeGroupAlias" => format!(
                "{} AS \"time\"",
                group(format!("extract(epoch from {})", arg(0)?), &args, &mut fill)?
            ),
            "unixEpochFilter" => format!("{0} >= {from_s} AND {0} <= {to_s}", arg(0)?),
            "unixEpochFrom" => from_s.to_string(),
            "unixEpochTo" => to_s.to_string(),
            "unixEpochNanoFilter" => format!(
                "{0} >= {1} AND {0} <= {2}",
                arg(0)?,
                i128::from(window.from) * 1_000_000,
                i128::from(window.to) * 1_000_000
            ),
            "unixEpochNanoFrom" => (i128::from(window.from) * 1_000_000).to_string(),
            "unixEpochNanoTo" => (i128::from(window.to) * 1_000_000).to_string(),
            "unixEpochGroup" => group(arg(0)?.to_owned(), &args, &mut fill)?,
            _ => format!("{} AS \"time\"", group(arg(0)?.to_owned(), &args, &mut fill)?),
        };
        out.push_str(&sql[rest..start]);
        out.push_str(&text);
        rest = end;
        i = end;
    }
    out.push_str(&sql[rest..]);
    Ok(Expanded { sql: out, fill })
}

// Connections.

struct Idle {
    client: tokio_postgres::Client,
    since: Instant,
}

static POOL: LazyLock<Mutex<HashMap<String, Vec<Idle>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static SWEEPER: Once = Once::new();

fn key(project_id: &str, source_id: &str) -> String {
    format!("{project_id}/{source_id}")
}

/// Closes a source's connections: it changed or went.
pub fn forget(project_id: &str, source_id: &str) {
    if let Ok(mut pool) = POOL.lock() {
        pool.remove(&key(project_id, source_id));
    }
}

/// Closes the connections idle for a while, every minute.
fn sweep_later() {
    SWEEPER.call_once(|| {
        tauri::async_runtime::spawn(async {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                if let Ok(mut pool) = POOL.lock() {
                    for idle in pool.values_mut() {
                        idle.retain(|c| c.since.elapsed() < IDLE && !c.client.is_closed());
                    }
                    pool.retain(|_, idle| !idle.is_empty());
                }
            }
        });
    });
}

/// Accepts any certificate: libpq's `prefer` and `require` encrypt without checking who answers.
#[derive(Debug)]
struct Unverified(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for Unverified {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

fn tls_config(verify: bool) -> Result<rustls::ClientConfig> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?;
    Ok(if verify {
        let mut roots = rustls::RootCertStore::empty();
        for cert in rustls_native_certs::load_native_certs().certs {
            let _ = roots.add(cert);
        }
        builder.with_root_certificates(roots).with_no_client_auth()
    } else {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Unverified(provider)))
            .with_no_client_auth()
    })
}

/// PostgreSQL's own words for an error, with its detail and hint.
fn describe(e: &tokio_postgres::Error) -> String {
    if let Some(db) = e.as_db_error() {
        if db.code() == &tokio_postgres::error::SqlState::QUERY_CANCELED {
            return "The query ran longer than the source's timeout: narrow it, or raise the timeout in Settings › Data sources.".into();
        }
        let mut text = db.message().to_owned();
        if let Some(detail) = db.detail() {
            text.push_str(&format!(" ({detail})"));
        }
        if let Some(hint) = db.hint() {
            text.push_str(&format!(". {hint}"));
        }
        return text;
    }
    let mut text = e.to_string();
    let mut source = std::error::Error::source(e);
    while let Some(s) = source {
        text.push_str(&format!(": {s}"));
        source = s.source();
    }
    text
}

async fn connect(resolved: &Resolved) -> Result<tokio_postgres::Client> {
    let SourceKind::Postgres {
        host,
        port,
        database,
        user,
        sslmode,
        ..
    } = &resolved.source.kind
    else {
        return Err(format!("{} is not a PostgreSQL source.", resolved.source.name));
    };
    let mut config = tokio_postgres::Config::new();
    config
        .host(host.as_str())
        .port(*port)
        .dbname(database.as_str())
        .user(user.as_str())
        .application_name("AVA")
        .connect_timeout(Duration::from_secs(10));
    if let Some(password) = &resolved.secret {
        config.password(password.as_str());
    }
    let failed = |e: tokio_postgres::Error| format!("Could not connect to {}: {}", resolved.source.name, describe(&e));
    let client = if *sslmode == SslMode::Disable {
        config.ssl_mode(tokio_postgres::config::SslMode::Disable);
        let (client, connection) = config.connect(tokio_postgres::NoTls).await.map_err(failed)?;
        tauri::async_runtime::spawn(async move {
            let _ = connection.await;
        });
        client
    } else {
        config.ssl_mode(if *sslmode == SslMode::Prefer {
            tokio_postgres::config::SslMode::Prefer
        } else {
            tokio_postgres::config::SslMode::Require
        });
        let tls = tokio_postgres_rustls::MakeRustlsConnect::new(tls_config(*sslmode == SslMode::Verify)?);
        let (client, connection) = config.connect(tls).await.map_err(failed)?;
        tauri::async_runtime::spawn(async move {
            let _ = connection.await;
        });
        client
    };
    Ok(client)
}

async fn acquire(project_id: &str, resolved: &Resolved) -> Result<tokio_postgres::Client> {
    sweep_later();
    let idle = POOL.lock().ok().and_then(|mut pool| {
        let list = pool.get_mut(&key(project_id, &resolved.source.id))?;
        while let Some(idle) = list.pop() {
            if !idle.client.is_closed() {
                return Some(idle.client);
            }
        }
        None
    });
    match idle {
        Some(client) => Ok(client),
        None => connect(resolved).await,
    }
}

fn release(project_id: &str, source_id: &str, client: tokio_postgres::Client) {
    if client.is_closed() {
        return;
    }
    if let Ok(mut pool) = POOL.lock() {
        let list = pool.entry(key(project_id, source_id)).or_default();
        if list.len() < KEEP {
            list.push(Idle {
                client,
                since: Instant::now(),
            });
        }
    }
}

// Values.

/// A value as it comes, in PostgreSQL's binary format: decoded below by its type.
struct Raw<'a>(Option<&'a [u8]>);

impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(_: &Type, raw: &'a [u8]) -> std::result::Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(Raw(Some(raw)))
    }

    fn from_sql_null(_: &Type) -> std::result::Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(Raw(None))
    }

    fn accepts(_: &Type) -> bool {
        true
    }
}

/// What a column of `ty` holds.
pub fn kind_of(ty: &Type) -> ColumnKind {
    match *ty {
        Type::BOOL => ColumnKind::Bool,
        Type::INT2
        | Type::INT4
        | Type::INT8
        | Type::OID
        | Type::FLOAT4
        | Type::FLOAT8
        | Type::NUMERIC
        | Type::MONEY => ColumnKind::Number,
        Type::INTERVAL => ColumnKind::Number,
        Type::TIMESTAMP | Type::TIMESTAMPTZ | Type::DATE => ColumnKind::Time,
        _ => ColumnKind::String,
    }
}

fn be<const N: usize>(raw: &[u8], at: usize) -> Option<[u8; N]> {
    raw.get(at..at + N)?.try_into().ok()
}

/// A `numeric` in PostgreSQL's binary format as a float: its base-10000 digits, weight and sign. NaN and the
/// infinities are null.
pub fn numeric(raw: &[u8]) -> Option<f64> {
    let digits = usize::try_from(i16::from_be_bytes(be(raw, 0)?)).ok()?;
    let weight = i32::from(i16::from_be_bytes(be(raw, 2)?));
    let sign = u16::from_be_bytes(be(raw, 4)?);
    if sign != 0 && sign != 0x4000 {
        return None;
    }
    let mut value = 0f64;
    for i in 0..digits {
        let digit = f64::from(i16::from_be_bytes(be(raw, 8 + 2 * i)?));
        value += digit * 10_000f64.powi(weight - i32::try_from(i).ok()?);
    }
    Some(if sign == 0x4000 { -value } else { value })
}

/// Microseconds since 2000-01-01 as ms since the epoch; the infinities are null.
fn pg_time(micros: i64) -> Option<i64> {
    (micros != i64::MAX && micros != i64::MIN).then(|| PG_EPOCH_MS + micros.div_euclid(1000))
}

fn number(n: f64) -> Value {
    if n.is_finite() { json!(n) } else { Value::Null }
}

/// A value of type `ty` from its binary form.
pub fn decode(ty: &Type, raw: Option<&[u8]>) -> Value {
    let Some(raw) = raw else {
        return Value::Null;
    };
    let text = || String::from_utf8_lossy(raw).into_owned();
    let decoded = match *ty {
        Type::BOOL => raw.first().map(|b| json!(*b != 0)),
        Type::INT2 => be(raw, 0).map(|b| json!(i16::from_be_bytes(b))),
        Type::INT4 => be(raw, 0).map(|b| json!(i32::from_be_bytes(b))),
        Type::OID => be(raw, 0).map(|b| json!(u32::from_be_bytes(b))),
        Type::INT8 => be(raw, 0).map(|b| json!(i64::from_be_bytes(b))),
        #[allow(clippy::cast_precision_loss)]
        Type::MONEY => be(raw, 0).map(|b| number(i64::from_be_bytes(b) as f64 / 100.0)),
        Type::FLOAT4 => be(raw, 0).map(|b| number(f64::from(f32::from_be_bytes(b)))),
        Type::FLOAT8 => be(raw, 0).map(|b| number(f64::from_be_bytes(b))),
        Type::NUMERIC => Some(numeric(raw).map_or(Value::Null, number)),
        Type::TIMESTAMP | Type::TIMESTAMPTZ => {
            be(raw, 0).map(|b| pg_time(i64::from_be_bytes(b)).map_or(Value::Null, |ms| json!(ms)))
        }
        Type::DATE => be(raw, 0).map(|b| {
            let days = i32::from_be_bytes(b);
            if days == i32::MAX || days == i32::MIN {
                Value::Null
            } else {
                json!(PG_EPOCH_MS + i64::from(days) * 86_400_000)
            }
        }),
        #[allow(clippy::cast_precision_loss)]
        Type::INTERVAL => (|| {
            let micros = i64::from_be_bytes(be(raw, 0)?);
            let days = i32::from_be_bytes(be(raw, 8)?);
            let months = i32::from_be_bytes(be(raw, 12)?);
            Some(number(
                micros as f64 / 1e6 + f64::from(days) * 86_400.0 + f64::from(months) * 30.0 * 86_400.0,
            ))
        })(),
        Type::TIME => be(raw, 0).map(|b| {
            let secs = i64::from_be_bytes(b) / 1_000_000;
            json!(format!("{:02}:{:02}:{:02}", secs / 3600, secs / 60 % 60, secs % 60))
        }),
        Type::JSONB => Some(json!(
            String::from_utf8_lossy(raw.get(1..).unwrap_or_default()).into_owned()
        )),
        Type::UUID if raw.len() == 16 => {
            let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
            Some(json!(format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            )))
        }
        Type::CHAR => raw.first().map(|b| json!((*b as char).to_string())),
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN | Type::JSON | Type::XML => {
            Some(json!(text()))
        }
        _ => match ty.kind() {
            Kind::Enum(_) => Some(json!(text())),
            Kind::Array(member) => Some(json!(
                array_text(member, raw).unwrap_or_else(|| format!("{{{}}}", ty.name()))
            )),
            // citext and other text-like extension types read as UTF-8.
            _ if std::str::from_utf8(raw).is_ok_and(|t| !t.chars().any(char::is_control)) => Some(json!(text())),
            _ => Some(json!(format!("({})", ty.name()))),
        },
    };
    decoded.unwrap_or(Value::Null)
}

/// A one-dimensional array of text or numbers as PostgreSQL writes it: `{a,b}`.
fn array_text(member: &Type, raw: &[u8]) -> Option<String> {
    let dims = i32::from_be_bytes(be(raw, 0)?);
    if dims == 0 {
        return Some("{}".into());
    }
    if dims != 1 {
        return None;
    }
    let count = usize::try_from(i32::from_be_bytes(be(raw, 12)?)).ok()?;
    let mut at = 20;
    let mut items = Vec::new();
    for _ in 0..count.min(1_000) {
        let len = i32::from_be_bytes(be(raw, at)?);
        at += 4;
        if len < 0 {
            items.push("NULL".to_owned());
            continue;
        }
        let len = usize::try_from(len).ok()?;
        let value = decode(member, Some(raw.get(at..at + len)?));
        at += len;
        items.push(match value {
            Value::String(s) => s,
            other => other.to_string(),
        });
    }
    Some(format!("{{{}}}", items.join(",")))
}

// Running.

/// A query's first word, past spaces, comments and opening parentheses.
fn first_word(sql: &str) -> String {
    let mut rest = sql;
    loop {
        let trimmed = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
        if let Some(line) = trimmed.strip_prefix("--") {
            rest = line.split_once('\n').map_or("", |(_, after)| after);
        } else if trimmed.starts_with("/*") {
            // PostgreSQL's block comments nest.
            let mut depth = 0;
            let mut at = 0;
            let bytes = trimmed.as_bytes();
            while at < bytes.len() {
                if bytes[at..].starts_with(b"/*") {
                    depth += 1;
                    at += 2;
                } else if bytes[at..].starts_with(b"*/") {
                    depth -= 1;
                    at += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    at += 1;
                }
            }
            rest = trimmed.get(at..).unwrap_or_default();
        } else {
            rest = trimmed;
            break;
        }
    }
    rest.chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_lowercase()
}

/// Only a statement that reads goes: a read-only transaction still lets `COPY … TO PROGRAM`, `DO` or `CALL` run.
pub fn check_reads(sql: &str) -> Result<()> {
    let word = first_word(sql);
    if ["select", "with", "values", "table", "show", "explain"].contains(&word.as_str()) {
        Ok(())
    } else {
        Err(format!(
            "AVA only reads: a query starts with SELECT or WITH, not {}.",
            if word.is_empty() {
                "this".to_owned()
            } else {
                word.to_uppercase()
            }
        ))
    }
}

/// Runs one query in a READ ONLY transaction with the source's statement timeout; its first rows, up to its cap.
pub async fn run(project_id: &str, resolved: &Resolved, sql: &str) -> Result<Table> {
    let SourceKind::Postgres { timeout, max_rows, .. } = &resolved.source.kind else {
        return Err(format!("{} is not a PostgreSQL source.", resolved.source.name));
    };
    check_reads(sql)?;
    let timeout = timeout.unwrap_or(DEFAULT_TIMEOUT);
    let cap = max_rows.unwrap_or(DEFAULT_MAX_ROWS);
    let mut client = acquire(project_id, resolved).await?;
    let ran = tokio::time::timeout(
        Duration::from_secs(u64::from(timeout) + 10),
        read(&mut client, sql, timeout, cap),
    )
    .await
    .unwrap_or_else(|_| Err(format!("{} did not answer in {timeout} s.", resolved.source.name)));
    if ran.is_ok() {
        release(project_id, &resolved.source.id, client);
    }
    ran
}

async fn read(client: &mut tokio_postgres::Client, sql: &str, timeout: u32, cap: u32) -> Result<Table> {
    let failed = |e: tokio_postgres::Error| describe(&e);
    let tx = client
        .build_transaction()
        .read_only(true)
        .start()
        .await
        .map_err(failed)?;
    tx.batch_execute(&format!("SET LOCAL statement_timeout = {}", u64::from(timeout) * 1000))
        .await
        .map_err(failed)?;
    let statement = tx.prepare(sql.trim().trim_end_matches(';')).await.map_err(failed)?;
    let portal = tx.bind(&statement, &[]).await.map_err(failed)?;
    let rows = tx
        .query_portal(&portal, i32::try_from(cap.saturating_add(1)).unwrap_or(i32::MAX))
        .await
        .map_err(failed)?;
    let _ = tx.rollback().await;
    let columns: Vec<Column> = statement
        .columns()
        .iter()
        .map(|c| Column::new(c.name(), kind_of(c.type_())))
        .collect();
    let types: Vec<Type> = statement.columns().iter().map(|c| c.type_().clone()).collect();
    let truncated = rows.len() > cap as usize;
    let rows = rows
        .iter()
        .take(cap as usize)
        .map(|row| {
            types
                .iter()
                .enumerate()
                .map(|(i, ty)| decode(ty, row.try_get::<_, Raw<'_>>(i).ok().and_then(|r| r.0)))
                .collect()
        })
        .collect();
    Ok(Table {
        query: 0,
        name: None,
        columns,
        rows,
        truncated,
    })
}

/// Checks a source: it connects and answers `SELECT version()` in a read-only transaction.
pub async fn test(project_id: &str, resolved: &Resolved) -> Result<String> {
    forget(project_id, &resolved.source.id);
    let table = run(
        project_id,
        resolved,
        "SELECT version(), current_setting('is_superuser') = 'on'",
    )
    .await?;
    let superuser = table.rows.first().and_then(|r| r.get(1)) == Some(&Value::Bool(true));
    let version = table
        .rows
        .first()
        .and_then(|r| r.first())
        .and_then(Value::as_str)
        .unwrap_or("PostgreSQL");
    let short: String = version
        .split(" on ")
        .next()
        .unwrap_or(version)
        .chars()
        .take(60)
        .collect();
    Ok(if superuser {
        format!(
            "{short} answers, read-only. {} signs in as a superuser: a role that can only read is safer.",
            resolved.source.name
        )
    } else {
        format!("{short} answers, read-only.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-16 10:00 to 16:00 UTC, a five-minute step.
    fn window() -> Window {
        Window {
            from: 1_797_415_200_000,
            to: 1_797_436_800_000,
            range: 21_600,
            step: 300,
            points: 72,
        }
    }

    #[test]
    fn puts_grafanas_macros_in() {
        let w = window();
        let sql = "SELECT $__timeGroupAlias(j.\"endedAt\", '5m', 0), count(*) AS succeeded FROM job j \
                   WHERE $__timeFilter(j.\"endedAt\") AND j.status = 'done' GROUP BY 1 ORDER BY 1";
        let expanded = expand_macros(sql, &w).unwrap();
        assert_eq!(
            expanded.sql,
            "SELECT floor(extract(epoch from j.\"endedAt\")/300)*300 AS \"time\", count(*) AS succeeded FROM job j \
             WHERE j.\"endedAt\" BETWEEN '2026-12-16T10:00:00.000Z' AND '2026-12-16T16:00:00.000Z' AND j.status = 'done' GROUP BY 1 ORDER BY 1"
        );
        assert_eq!(
            expanded.fill,
            Some(FillSpec {
                interval_ms: 300_000,
                fill: Fill::Value(0.0)
            })
        );
        let e = expand_macros(
            "SELECT $__timeGroup(created_at, '1h', NULL) AS t, $__timeFrom(), $__timeTo()",
            &w,
        )
        .unwrap();
        assert_eq!(
            e.sql,
            "SELECT floor(extract(epoch from created_at)/3600)*3600 AS t, '2026-12-16T10:00:00.000Z', '2026-12-16T16:00:00.000Z'"
        );
        assert_eq!(e.fill.unwrap().fill, Fill::Null);
        // Without their parentheses, the ends of the window still go in; `$__timeFromX` is not one.
        assert_eq!(
            expand_macros(
                "t > $__timeFrom AND t < $__timeTo AND s >= $__unixEpochFrom $__timeFromX",
                &w
            )
            .unwrap()
            .sql,
            "t > '2026-12-16T10:00:00.000Z' AND t < '2026-12-16T16:00:00.000Z' AND s >= 1797415200 $__timeFromX"
        );
        let e = expand_macros(
            "WHERE $__unixEpochFilter(ts) GROUP BY $__unixEpochGroupAlias(ts, 10m, previous)",
            &w,
        )
        .unwrap();
        assert_eq!(
            e.sql,
            "WHERE ts >= 1797415200 AND ts <= 1797436800 GROUP BY floor(ts/600)*600 AS \"time\""
        );
        assert_eq!(e.fill.unwrap().fill, Fill::Previous);
        // A function call inside the column, and a comma in a string, stay whole.
        let e = expand_macros("$__timeFilter(coalesce(a, b)) AND x = 'a,b'", &w).unwrap();
        assert!(e.sql.starts_with("coalesce(a, b) BETWEEN"), "{}", e.sql);
        // The interval of auto is the window's step; $__interval was put in before as 5m.
        let filled = crate::metrics::put_builtins("$__timeGroup(t, $__interval)", &w);
        assert_eq!(
            expand_macros(&filled, &w).unwrap().sql,
            "floor(extract(epoch from t)/300)*300"
        );
        assert_eq!(
            expand_macros("$__timeGroup(t, auto)", &w).unwrap().sql,
            "floor(extract(epoch from t)/300)*300"
        );
        // Unknown names and dollar-quoting are left as written; a macro left open says so.
        assert_eq!(
            expand_macros("SELECT $__schema, $$x$$", &w).unwrap().sql,
            "SELECT $__schema, $$x$$"
        );
        assert!(expand_macros("$__timeFilter(t", &w).is_err());
        assert!(expand_macros("$__timeGroup(t, 'soon')", &w).is_err());
        assert!(expand_macros("$__timeFilter()", &w).is_err());
    }

    #[test]
    fn only_reading_statements_go() {
        for sql in [
            "SELECT 1",
            "  -- the panel\n/* a note */ (SELECT 1) UNION (SELECT 2)",
            "with latest AS (SELECT 1) SELECT * FROM latest",
            "VALUES (1)",
            "EXPLAIN SELECT 1",
            "/* a /* nested */ note */ SELECT 1",
        ] {
            assert!(check_reads(sql).is_ok(), "{sql}");
        }
        for sql in [
            "COPY (SELECT 1) TO PROGRAM 'id'",
            "DO $$ BEGIN END $$",
            "CALL p()",
            "-- SELECT\nDELETE FROM job",
            "/* SELECT */ SET ROLE postgres",
            "/* /* */ SELECT */ COPY (SELECT 1) TO PROGRAM 'id'",
            "",
        ] {
            assert!(check_reads(sql).is_err(), "{sql}");
        }
    }

    #[test]
    fn decodes_postgres_binary_values() {
        // 1234.5678: digits 1234, 5678, weight 0, positive, scale 4.
        let raw = [0, 2, 0, 0, 0, 0, 0, 4, 0x04, 0xd2, 0x16, 0x2e];
        assert!((numeric(&raw).unwrap() - 1234.5678).abs() < 1e-9);
        // -0.05: one digit 500 at weight -1.
        let raw = [0, 1, 0xff, 0xff, 0x40, 0, 0, 2, 0x01, 0xf4];
        assert!((numeric(&raw).unwrap() + 0.05).abs() < 1e-12);
        assert_eq!(numeric(&[0, 0, 0, 0, 0xc0, 0, 0, 0]), None, "NaN");
        assert_eq!(numeric(&[0, 0, 0, 0, 0, 0, 0, 0]), Some(0.0));
        // 2026-12-16 10:00 UTC as PostgreSQL's microseconds.
        let micros: i64 = (1_797_415_200_000 - PG_EPOCH_MS) * 1000;
        assert_eq!(
            decode(&Type::TIMESTAMPTZ, Some(&micros.to_be_bytes())),
            json!(1_797_415_200_000i64)
        );
        assert_eq!(decode(&Type::TIMESTAMP, Some(&i64::MAX.to_be_bytes())), Value::Null);
        assert_eq!(
            decode(&Type::DATE, Some(&9_481i32.to_be_bytes())),
            json!(1_765_843_200_000i64)
        );
        assert_eq!(decode(&Type::INT8, Some(&42i64.to_be_bytes())), json!(42));
        assert_eq!(decode(&Type::FLOAT8, Some(&f64::NAN.to_be_bytes())), Value::Null);
        assert_eq!(decode(&Type::BOOL, Some(&[1])), json!(true));
        assert_eq!(decode(&Type::TEXT, Some(b"S2_MSIL1C")), json!("S2_MSIL1C"));
        assert_eq!(decode(&Type::TEXT, None), Value::Null);
        assert_eq!(decode(&Type::JSONB, Some(b"\x01{\"a\":1}")), json!("{\"a\":1}"));
        let mut interval = 90_000_000i64.to_be_bytes().to_vec();
        interval.extend(1i32.to_be_bytes());
        interval.extend(0i32.to_be_bytes());
        assert_eq!(decode(&Type::INTERVAL, Some(&interval)), json!(86_490.0));
        // A text[]: one dimension, two elements.
        let mut array = Vec::new();
        for n in [1i32, 0, 25, 2, 1] {
            array.extend(n.to_be_bytes());
        }
        for item in ["S1", "S2"] {
            array.extend(i32::try_from(item.len()).unwrap().to_be_bytes());
            array.extend(item.as_bytes());
        }
        assert_eq!(decode(&Type::TEXT_ARRAY, Some(&array)), json!("{S1,S2}"));
        assert_eq!(kind_of(&Type::NUMERIC), ColumnKind::Number);
        assert_eq!(kind_of(&Type::TIMESTAMPTZ), ColumnKind::Time);
        assert_eq!(kind_of(&Type::VARCHAR), ColumnKind::String);
    }

    /// Against a throwaway PostgreSQL: `docker run --rm -d -p 55432:5432 -e POSTGRES_PASSWORD=ava postgres:17`, then
    /// `cargo test -- --ignored reads_a_real_postgres`.
    #[test]
    #[ignore = "needs a PostgreSQL on localhost:55432"]
    fn reads_a_real_postgres() {
        let resolved = Resolved {
            source: crate::datasources::DataSource {
                id: "pg".into(),
                name: "Local".into(),
                kind: SourceKind::Postgres {
                    host: "127.0.0.1".into(),
                    port: 55432,
                    database: "postgres".into(),
                    user: "postgres".into(),
                    sslmode: SslMode::Disable,
                    timeout: Some(2),
                    max_rows: Some(3),
                },
                secret_saved: true,
            },
            secret: Some("ava".into()),
        };
        tauri::async_runtime::block_on(async {
            let version = test("p", &resolved).await.unwrap();
            assert!(version.contains("PostgreSQL"), "{version}");
            let table = run(
                "p",
                &resolved,
                "SELECT now() - make_interval(mins => g) AS time, g::numeric / 4 AS value, 'job ' || g AS metric \
                 FROM generate_series(1, 5) g",
            )
            .await
            .unwrap();
            assert_eq!(table.rows.len(), 3);
            assert!(table.truncated);
            assert_eq!(table.columns[0].kind, ColumnKind::Time);
            assert_eq!(table.rows[0][1], json!(0.25));
            // Read only: a write fails, and the connection goes on.
            let write = run("p", &resolved, "CREATE TABLE ava_x (id int)").await.unwrap_err();
            assert!(write.contains("only reads"), "{write}");
            let write = run("p", &resolved, "SELECT nextval('ava_seq')").await.unwrap_err();
            assert!(
                write.contains("does not exist") || write.contains("read-only"),
                "{write}"
            );
            // Two statements can't hide behind one.
            assert!(run("p", &resolved, "SELECT 1; DROP TABLE x").await.is_err());
            // A read-only transaction lets COPY TO PROGRAM run, as a superuser: only reading statements go.
            let copy = run("p", &resolved, "COPY (SELECT 1) TO PROGRAM 'touch /tmp/ava-escaped'")
                .await
                .unwrap_err();
            assert!(copy.contains("only reads"), "{copy}");
            let cte = run(
                "p",
                &resolved,
                "WITH d AS (DELETE FROM pg_class WHERE false RETURNING 1) SELECT 1",
            )
            .await
            .unwrap_err();
            assert!(cte.contains("read-only"), "{cte}");
            let slow = run("p", &resolved, "SELECT pg_sleep(5)").await.unwrap_err();
            assert!(slow.contains("timeout"), "{slow}");
            assert!(run("p", &resolved, "SELECT 1").await.is_ok());
            // prefer: the server offers no TLS, AVA goes on in the clear; require: it refuses.
            let mut tls = Resolved {
                source: resolved.source.clone(),
                secret: resolved.secret.clone(),
            };
            if let SourceKind::Postgres { sslmode, .. } = &mut tls.source.kind {
                *sslmode = SslMode::Prefer;
            }
            tls.source.id = "pg-prefer".into();
            assert!(test("p", &tls).await.is_ok());
            if let SourceKind::Postgres { sslmode, .. } = &mut tls.source.kind {
                *sslmode = SslMode::Require;
            }
            tls.source.id = "pg-require".into();
            assert!(test("p", &tls).await.is_err());
        });
    }
}
