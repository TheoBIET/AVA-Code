//! Usage statistics and estimated API cost, read from the agents' own session logs, as Orca (MIT) does:
//! Claude Code writes `projects/**/*.jsonl` and Codex `sessions/**/*.jsonl` in each account's folder.
//!
//! Logs run to gigabytes, so each file is parsed once and kept in memory with its size and modification time;
//! later reports only parse new or grown files, in parallel.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use chrono::{DateTime, Local, NaiveDate};
use memchr::memmem;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::agents::{self, AgentKind};
use crate::pricing::{self, Price, Tokens};
use crate::quota::{Quota, QuotaWindow, timestamp};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Parsed log files, shared by every report.
#[derive(Clone, Default)]
pub struct UsageState(Arc<Mutex<HashMap<PathBuf, Arc<FileScan>>>>);

struct FileScan {
    len: u64,
    modified: SystemTime,
    entries: Vec<Entry>,
    /// Codex: the last usage limits the file reports, with when.
    limits: Option<(u64, Vec<QuotaWindow>)>,
}

/// One model request.
#[derive(Clone)]
struct Entry {
    /// Claude Code repeats a request in several files (resumed sessions) and several lines (streaming): one key each.
    key: u64,
    day: NaiveDate,
    model: Arc<str>,
    cwd: Arc<str>,
    session: Arc<str>,
    tokens: Tokens,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    pub days: Vec<Day>,
    pub totals: Group,
    pub sessions: usize,
    pub by_model: Vec<Group>,
    pub by_folder: Vec<Group>,
    pub by_account: Vec<Group>,
    /// Models with no known price: their tokens count, their cost does not.
    pub unpriced_models: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    /// `YYYY-MM-DD`, local time.
    pub date: String,
    pub claude: f64,
    pub codex: f64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub key: String,
    pub kind: Option<AgentKind>,
    pub requests: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// Estimated, in USD.
    pub cost: f64,
}

impl Group {
    fn add(&mut self, tokens: &Tokens, cost: f64) {
        self.requests += 1;
        self.input += tokens.input;
        self.output += tokens.output;
        self.cache_read += tokens.cache_read;
        self.cache_write += tokens.cache_write_5m + tokens.cache_write_1h;
        self.cost += cost;
    }
}

#[tauri::command]
pub async fn usage_report(store: State<'_, Store>, usage: State<'_, UsageState>, days: u32) -> Result<UsageReport> {
    let sources = agents::usage_sources(&store.read(|d| d.settings.agent_accounts.clone()));
    let usage = usage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || usage.report(&sources, days.clamp(1, 3650)))
        .await
        .map_err(|e| e.to_string())
}

/// Requests, each once by agent and key, with their account.
type Requests<'a> = HashMap<(AgentKind, u64), (&'a str, Entry)>;

/// One day of one agent and model in a shared project, as AVA reports it to the sync server: numbers only.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDay {
    /// `YYYY-MM-DD`, local time.
    pub day: String,
    pub agent: String,
    pub model: String,
    pub requests: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// Estimated, in USD.
    pub cost: f64,
}

fn price_of(kind: AgentKind, model: &str) -> Option<Price> {
    match kind {
        AgentKind::Claude => pricing::claude(model),
        AgentKind::Codex => pricing::codex(model),
        AgentKind::Cursor | AgentKind::Antigravity | AgentKind::Kilo | AgentKind::Opencode => None,
    }
}

impl UsageState {
    /// The requests of the last `days` days, each once, with its account.
    fn requests<'a>(
        &self,
        sources: &'a [(String, AgentKind, PathBuf)],
        days: u32,
    ) -> (NaiveDate, NaiveDate, Requests<'a>) {
        let today = Local::now().date_naive();
        let first = today - chrono::Days::new(u64::from(days.max(1) - 1));
        let mut requests: Requests = HashMap::new();
        for (account, kind, home) in sources {
            for scan in self.scan(*kind, home) {
                for entry in scan.entries.iter().filter(|e| e.day >= first && e.day <= today) {
                    requests
                        .entry((*kind, entry.key))
                        .and_modify(|(_, seen)| seen.tokens = seen.tokens.max(entry.tokens))
                        .or_insert_with(|| (account.as_str(), entry.clone()));
                }
            }
        }
        (first, today, requests)
    }

    /// The agents' usage in each project over the last `days` days, by day, agent and model. `folders` lists each
    /// project's folders (its own, its services', its sessions'); a request counts for the project whose folder
    /// holds where it ran most closely.
    pub fn project_days(
        &self,
        sources: &[(String, AgentKind, PathBuf)],
        folders: &[(String, Vec<String>)],
        days: u32,
    ) -> HashMap<String, Vec<ProjectDay>> {
        let (_, _, requests) = self.requests(sources, days);
        let owners: Vec<(&Path, &str)> = folders
            .iter()
            .flat_map(|(project, list)| list.iter().map(move |f| (Path::new(f.as_str()), project.as_str())))
            .filter(|(folder, _)| folder.components().count() > 1)
            .collect();
        let owner = |cwd: &str| {
            let cwd = Path::new(cwd);
            owners
                .iter()
                .filter(|(folder, _)| cwd.starts_with(folder))
                .max_by_key(|(folder, _)| folder.components().count())
                .map(|(_, project)| *project)
        };
        let mut owned: HashMap<&str, Option<&str>> = HashMap::new();
        let mut groups: HashMap<(&str, NaiveDate, AgentKind, Arc<str>), Group> = HashMap::new();
        for ((kind, _), (_, entry)) in &requests {
            let Some(project) = *owned.entry(&entry.cwd).or_insert_with(|| owner(&entry.cwd)) else {
                continue;
            };
            let cost = price_of(*kind, &entry.model).map_or(0.0, |p| p.cost(&entry.tokens));
            groups
                .entry((project, entry.day, *kind, entry.model.clone()))
                .or_default()
                .add(&entry.tokens, cost);
        }
        let mut out: HashMap<String, Vec<ProjectDay>> = HashMap::new();
        for ((project, day, kind, model), group) in groups {
            let agent = match kind {
                AgentKind::Claude => "claude",
                AgentKind::Codex => "codex",
                AgentKind::Cursor => "cursor",
                AgentKind::Antigravity => "antigravity",
                AgentKind::Kilo => "kilo",
                AgentKind::Opencode => "opencode",
            };
            out.entry(project.to_owned()).or_default().push(ProjectDay {
                day: day.to_string(),
                agent: agent.to_owned(),
                model: model.to_string(),
                requests: group.requests,
                input: group.input,
                output: group.output,
                cache_read: group.cache_read,
                cache_write: group.cache_write,
                cost: group.cost,
            });
        }
        for rows in out.values_mut() {
            rows.sort_by(|a, b| (&a.day, &a.agent, &a.model).cmp(&(&b.day, &b.agent, &b.model)));
        }
        out
    }

    fn report(&self, sources: &[(String, AgentKind, PathBuf)], days: u32) -> UsageReport {
        // Deduplicated requests in range, with their account.
        let (first, today, requests) = self.requests(sources, days);

        let mut prices: HashMap<(AgentKind, Arc<str>), Option<Price>> = HashMap::new();
        let mut report = UsageReport::default();
        let mut days_cost: HashMap<NaiveDate, (f64, f64)> = HashMap::new();
        let mut models: HashMap<(AgentKind, Arc<str>), Group> = HashMap::new();
        let mut folders: HashMap<Arc<str>, Group> = HashMap::new();
        let mut accounts: HashMap<&str, Group> = HashMap::new();
        let mut sessions = HashSet::new();
        let mut unpriced = HashSet::new();

        for ((kind, _), (account, entry)) in &requests {
            let price = *prices
                .entry((*kind, entry.model.clone()))
                .or_insert_with(|| price_of(*kind, &entry.model));
            let cost = price.map_or(0.0, |p| p.cost(&entry.tokens));
            if price.is_none() {
                unpriced.insert(entry.model.to_string());
            }
            report.totals.add(&entry.tokens, cost);
            sessions.insert(entry.session.clone());
            let day = days_cost.entry(entry.day).or_default();
            match kind {
                AgentKind::Claude => day.0 += cost,
                AgentKind::Codex => day.1 += cost,
                AgentKind::Cursor | AgentKind::Antigravity | AgentKind::Kilo | AgentKind::Opencode => {}
            }
            models
                .entry((*kind, entry.model.clone()))
                .or_insert_with(|| Group {
                    key: entry.model.to_string(),
                    kind: Some(*kind),
                    ..Group::default()
                })
                .add(&entry.tokens, cost);
            folders
                .entry(entry.cwd.clone())
                .or_insert_with(|| Group {
                    key: entry.cwd.to_string(),
                    ..Group::default()
                })
                .add(&entry.tokens, cost);
            accounts
                .entry(account)
                .or_insert_with(|| Group {
                    key: (*account).to_owned(),
                    kind: Some(*kind),
                    ..Group::default()
                })
                .add(&entry.tokens, cost);
        }

        report.days = first
            .iter_days()
            .take_while(|d| *d <= today)
            .map(|date| {
                let (claude, codex) = days_cost.get(&date).copied().unwrap_or_default();
                Day {
                    date: date.to_string(),
                    claude,
                    codex,
                }
            })
            .collect();
        report.sessions = sessions.len();
        report.by_model = sorted(models.into_values());
        report.by_folder = sorted(folders.into_values());
        report.by_account = sorted(accounts.into_values());
        report.unpriced_models = unpriced.into_iter().collect();
        report.unpriced_models.sort();
        report
    }

    /// The latest usage limits Codex logged for this account.
    pub fn codex_quota(&self, home: &Path) -> Option<Quota> {
        self.scan(AgentKind::Codex, home)
            .iter()
            .filter_map(|scan| scan.limits.clone())
            .max_by_key(|(at, _)| *at)
            .map(|(updated_at, windows)| Quota { windows, updated_at })
    }

    /// The account's log files, parsing those that are new or changed.
    fn scan(&self, kind: AgentKind, home: &Path) -> Vec<Arc<FileScan>> {
        let roots: &[&str] = match kind {
            AgentKind::Claude => &["projects"],
            AgentKind::Codex => &["sessions", "archived_sessions"],
            AgentKind::Cursor | AgentKind::Antigravity | AgentKind::Kilo | AgentKind::Opencode => &[],
        };
        let mut files = Vec::new();
        for root in roots {
            jsonl_files(&home.join(root), &mut files);
        }
        let known = self.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let fresh: Vec<(PathBuf, Arc<FileScan>)> = files
            .par_iter()
            .filter_map(|(path, len, modified)| {
                let current = known.get(path).filter(|s| s.len == *len && s.modified == *modified);
                current.is_none().then(|| {
                    let mut scan = match kind {
                        AgentKind::Claude => parse_claude(path),
                        AgentKind::Codex
                        | AgentKind::Cursor
                        | AgentKind::Antigravity
                        | AgentKind::Kilo
                        | AgentKind::Opencode => parse_codex(path),
                    };
                    scan.len = *len;
                    scan.modified = *modified;
                    (path.clone(), Arc::new(scan))
                })
            })
            .collect();
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.extend(fresh);
        // Logs the agent deleted no longer count: forget them, or their entries stay in memory for good.
        let live: HashSet<&PathBuf> = files.iter().map(|(path, ..)| path).collect();
        let dirs: Vec<PathBuf> = roots.iter().map(|root| home.join(root)).collect();
        state.retain(|path, _| live.contains(path) || !dirs.iter().any(|dir| path.starts_with(dir)));
        files.iter().filter_map(|(path, ..)| state.get(path).cloned()).collect()
    }
}

fn sorted(groups: impl Iterator<Item = Group>) -> Vec<Group> {
    let mut groups: Vec<Group> = groups.collect();
    groups.sort_by(|a, b| {
        b.cost
            .total_cmp(&a.cost)
            .then((b.input + b.output + b.cache_read).cmp(&(a.input + a.output + a.cache_read)))
    });
    groups
}

/// Every `.jsonl` file under `dir`, with its size and modification time.
fn jsonl_files(dir: &Path, out: &mut Vec<(PathBuf, u64, SystemTime)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        if kind.is_dir() {
            jsonl_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "jsonl")
            && let Ok(meta) = entry.metadata()
        {
            out.push((path, meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
        }
    }
}

fn empty_scan() -> FileScan {
    FileScan {
        len: 0,
        modified: SystemTime::UNIX_EPOCH,
        entries: Vec::new(),
        limits: None,
    }
}

/// Calls `f` on each line that contains every needle.
fn lines(path: &Path, needles: &[&[u8]], mut f: impl FnMut(&[u8])) {
    let Ok(file) = fs::File::open(path) else { return };
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let finders: Vec<memmem::Finder> = needles.iter().map(memmem::Finder::new).collect();
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) if finders.iter().all(|f| f.find(&line).is_some()) => f(&line),
            Ok(_) => {}
        }
    }
}

/// Reuses the previous `Arc` while a file repeats the same value, as cwds, models and sessions do.
fn intern(slot: &mut Arc<str>, value: &str) -> Arc<str> {
    if &**slot != value {
        *slot = Arc::from(value);
    }
    slot.clone()
}

fn local_day(timestamp: &str) -> Option<NaiveDate> {
    DateTime::parse_from_rfc3339(timestamp)
        .ok()
        .map(|t| t.with_timezone(&Local).date_naive())
}

fn hash(parts: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    parts.hash(&mut hasher);
    hasher.finish()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeLine {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    timestamp: String,
    #[serde(default)]
    cwd: String,
    #[serde(default)]
    session_id: String,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    uuid: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    model: String,
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize)]
struct ClaudeUsage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_creation: Option<CacheCreation>,
}

#[derive(Deserialize)]
struct CacheCreation {
    #[serde(default)]
    ephemeral_5m_input_tokens: u64,
    #[serde(default)]
    ephemeral_1h_input_tokens: u64,
}

/// Claude Code: one `assistant` line per response, with the model and its token usage.
fn parse_claude(path: &Path) -> FileScan {
    let mut scan = empty_scan();
    let (mut model, mut cwd, mut session): (Arc<str>, Arc<str>, Arc<str>) = ("".into(), "".into(), "".into());
    lines(path, &[br#""type":"assistant""#, br#""usage""#], |line| {
        let Ok(line) = serde_json::from_slice::<ClaudeLine>(line) else {
            return;
        };
        let Some(message) = line.message.filter(|_| line.kind == "assistant") else {
            return;
        };
        let (Some(usage), Some(day)) = (message.usage, local_day(&line.timestamp)) else {
            return;
        };
        if message.model.is_empty() || message.model.starts_with('<') {
            return; // `<synthetic>`: messages Claude Code writes itself.
        }
        let (write_1h, mut write_5m) = usage
            .cache_creation
            .map_or((0, 0), |c| (c.ephemeral_1h_input_tokens, c.ephemeral_5m_input_tokens));
        write_5m += usage.cache_creation_input_tokens.saturating_sub(write_1h + write_5m);
        let tokens = Tokens {
            input: usage.input_tokens,
            output: usage.output_tokens,
            cache_read: usage.cache_read_input_tokens,
            cache_write_5m: write_5m,
            cache_write_1h: write_1h,
        };
        if tokens == Tokens::default() {
            return;
        }
        let key = match (&message.id, &line.request_id, &line.uuid) {
            (Some(id), request, _) => hash((id, request)),
            (None, _, Some(uuid)) => hash(uuid),
            _ => return,
        };
        let session_id = if line.session_id.is_empty() {
            path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
        } else {
            line.session_id
        };
        scan.entries.push(Entry {
            key,
            day,
            model: intern(&mut model, &message.model),
            cwd: intern(&mut cwd, &line.cwd),
            session: intern(&mut session, &session_id),
            tokens,
        });
    });
    scan.entries = collapse(std::mem::take(&mut scan.entries));
    scan
}

/// One entry per request: Claude Code writes a streamed response as several lines with the same key, and a report
/// keeps the largest counts of a key anyway. Kept for every log of the run, so the fewer the better.
fn collapse(entries: Vec<Entry>) -> Vec<Entry> {
    let mut at: HashMap<u64, usize> = HashMap::with_capacity(entries.len());
    let mut out: Vec<Entry> = Vec::with_capacity(entries.len());
    for entry in entries {
        match at.get(&entry.key) {
            Some(&i) => out[i].tokens = out[i].tokens.max(entry.tokens),
            None => {
                at.insert(entry.key, out.len());
                out.push(entry);
            }
        }
    }
    out.shrink_to_fit();
    out
}

/// Codex: `session_meta` gives the session and folder, `turn_context` the model, and `token_count` events the
/// usage (`last_token_usage`, else the growth of `total_token_usage`) and the latest usage limits.
fn parse_codex(path: &Path) -> FileScan {
    let mut scan = empty_scan();
    let (mut model, mut cwd, mut session): (Arc<str>, Arc<str>, Arc<str>) = ("".into(), "".into(), "".into());
    let mut previous_total: Option<(u64, u64, u64)> = None;
    lines(path, &[], |line| {
        let is = |needle: &[u8]| memmem::find(line, needle).is_some();
        if !(is(b"session_meta") || is(b"turn_context") || is(b"token_count")) {
            return;
        }
        let Ok(line) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let payload = &line["payload"];
        match (line["type"].as_str(), payload["type"].as_str()) {
            (Some("session_meta"), _) => {
                if let Some(id) = payload["id"].as_str() {
                    intern(&mut session, id);
                }
                if let Some(dir) = payload["cwd"].as_str() {
                    intern(&mut cwd, dir);
                }
            }
            (Some("turn_context"), _) => {
                if let Some(name) = payload["model"].as_str() {
                    intern(&mut model, name);
                }
                if let Some(dir) = payload["cwd"].as_str() {
                    intern(&mut cwd, dir);
                }
            }
            (Some("event_msg"), Some("token_count")) => {
                let at = line["timestamp"].as_str().unwrap_or_default();
                if let Some(windows) = codex_limits(&payload["rate_limits"]) {
                    let at_ms = timestamp(&line["timestamp"]).unwrap_or(0);
                    if scan.limits.as_ref().is_none_or(|(seen, _)| *seen <= at_ms) {
                        scan.limits = Some((at_ms, windows));
                    }
                }
                let info = &payload["info"];
                let total = codex_tuple(&info["total_token_usage"]);
                let usage = if info["last_token_usage"].is_object() {
                    codex_tuple(&info["last_token_usage"])
                } else {
                    match (total, previous_total) {
                        (Some(t), Some(p)) if t.0 >= p.0 && t.2 >= p.2 => {
                            Some((t.0 - p.0, t.1.saturating_sub(p.1), t.2 - p.2))
                        }
                        (t, _) => t,
                    }
                };
                if total.is_some() && total == previous_total {
                    return; // The same totals logged again.
                }
                previous_total = total.or(previous_total);
                let (Some((input, cached, output)), Some(day)) = (usage, local_day(at)) else {
                    return;
                };
                if input + output == 0 || model.is_empty() {
                    return;
                }
                let cached = cached.min(input);
                scan.entries.push(Entry {
                    key: hash((&*session, total, at)),
                    day,
                    model: model.clone(),
                    cwd: cwd.clone(),
                    session: session.clone(),
                    tokens: Tokens {
                        input: input - cached,
                        output,
                        cache_read: cached,
                        ..Tokens::default()
                    },
                });
            }
            _ => {}
        }
    });
    scan
}

/// Input (cached included), cached input and output tokens (reasoning included).
fn codex_tuple(usage: &Value) -> Option<(u64, u64, u64)> {
    Some((
        usage["input_tokens"].as_u64()?,
        usage["cached_input_tokens"].as_u64().unwrap_or(0),
        usage["output_tokens"].as_u64()?,
    ))
}

fn codex_limits(limits: &Value) -> Option<Vec<QuotaWindow>> {
    let windows: Vec<QuotaWindow> = ["primary", "secondary"]
        .iter()
        .filter_map(|name| {
            let window = &limits[name];
            let used = window["used_percent"].as_f64()?;
            let minutes = window["window_minutes"].as_u64().unwrap_or(0);
            let label = match minutes {
                300 => "5-hour".to_owned(),
                10080 => "Weekly".to_owned(),
                43200 => "Monthly".to_owned(),
                m if m % 1440 == 0 && m > 0 => format!("{} days", m / 1440),
                m if m % 60 == 0 && m > 0 => format!("{} hours", m / 60),
                m => format!("{m} minutes"),
            };
            Some(QuotaWindow::new(label, used, timestamp(&window["resets_at"])))
        })
        .collect();
    (!windows.is_empty()).then_some(windows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streamed_lines_of_a_request_are_one_entry_with_the_largest_counts() {
        let entry = |key, output| Entry {
            key,
            day: NaiveDate::from_ymd_opt(2026, 12, 16).unwrap(),
            model: "m".into(),
            cwd: "/".into(),
            session: "s".into(),
            tokens: Tokens {
                output,
                ..Tokens::default()
            },
        };
        let out = collapse(vec![entry(1, 5), entry(2, 1), entry(1, 40), entry(1, 12)]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].tokens.output, 40);
        assert_eq!(out[1].tokens.output, 1);
    }

    fn write(lines: &[&str]) -> PathBuf {
        let path = std::env::temp_dir().join(format!("ava-usage-{}.jsonl", uuid::Uuid::new_v4()));
        fs::write(&path, lines.join("\n")).unwrap();
        path
    }

    #[test]
    fn reads_claude_responses() {
        let path = write(&[
            r#"{"type":"user","message":{"content":"hi"}}"#,
            r#"{"type":"assistant","sessionId":"s","cwd":"/w","timestamp":"2026-12-01T10:00:00Z","requestId":"r","message":{"id":"m","model":"claude-opus-5-5","content":[{"type":"text","text":"\"usage\""}],"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":100,"cache_creation_input_tokens":30,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":30}}}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-01T10:00:01Z","message":{"model":"<synthetic>","usage":{"input_tokens":0,"output_tokens":0}}}"#,
        ]);
        let scan = parse_claude(&path);
        assert_eq!(scan.entries.len(), 1);
        let e = &scan.entries[0];
        assert_eq!(
            (e.tokens.input, e.tokens.cache_read, e.tokens.cache_write_1h),
            (10, 100, 30)
        );
        assert_eq!(&*e.cwd, "/w");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn usage_goes_to_the_project_whose_folder_is_closest() {
        let home = std::env::temp_dir().join(format!("ava-usage-home-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(home.join("projects/x")).unwrap();
        let now = Local::now().to_rfc3339();
        let line = |id: &str, cwd: &str| {
            format!(
                r#"{{"type":"assistant","sessionId":"s","cwd":"{cwd}","timestamp":"{now}","requestId":"{id}","message":{{"id":"{id}","model":"claude-opus-5-5","usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#
            )
        };
        let lines = [
            line("a", "/w/app"),
            line("b", "/w/app/svc/src"),
            line("c", "/w/apple"),
            line("d", "/other"),
        ];
        fs::write(home.join("projects/x/s.jsonl"), lines.join("\n")).unwrap();
        let sources = vec![("me".to_owned(), AgentKind::Claude, home.clone())];
        let folders = vec![
            ("p1".to_owned(), vec!["/w/app".to_owned()]),
            ("p2".to_owned(), vec!["/w/app/svc".to_owned()]),
        ];
        let days = UsageState::default().project_days(&sources, &folders, 7);
        assert_eq!(days.len(), 2, "/w/apple and /other belong to neither");
        let p1 = &days["p1"];
        assert_eq!((p1.len(), p1[0].requests, p1[0].input), (1, 1, 10));
        assert_eq!(p1[0].agent, "claude");
        assert_eq!(p1[0].day, Local::now().date_naive().to_string());
        assert!(p1[0].cost > 0.0);
        assert_eq!(days["p2"][0].requests, 1);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn reads_codex_turns_and_limits() {
        let path = write(&[
            r#"{"type":"session_meta","payload":{"id":"s","cwd":"/w"}}"#,
            r#"{"type":"turn_context","payload":{"model":"gpt-5.5","cwd":"/w"}}"#,
            r#"{"timestamp":"2026-12-01T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10},"last_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10}},"rate_limits":{"primary":{"used_percent":12.5,"window_minutes":300,"resets_at":4102444800}}}}"#,
            r#"{"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10},"last_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10}}}}"#,
            r#"{"timestamp":"2026-12-01T10:00:02Z","type":"event_msg","payload":{"type":"token_count","info":null}}"#,
        ]);
        let scan = parse_codex(&path);
        assert_eq!(scan.entries.len(), 1);
        assert_eq!(
            (scan.entries[0].tokens.input, scan.entries[0].tokens.cache_read),
            (60, 40)
        );
        let (_, windows) = scan.limits.unwrap();
        assert_eq!((windows[0].label.as_str(), windows[0].used_percent), ("5-hour", 12.5));
        fs::remove_file(path).unwrap();
    }

    /// The real logs on this machine, timed: `cargo test -- --ignored --nocapture`.
    #[test]
    #[ignore = "reads ~/.claude and ~/.codex"]
    fn reports_this_machines_usage() {
        let sources = agents::usage_sources(&[]);
        let state = UsageState::default();
        let start = std::time::Instant::now();
        let report = state.report(&sources, 30);
        let first = start.elapsed();
        let start = std::time::Instant::now();
        state.report(&sources, 30);
        println!(
            "30 days: ${:.2}, {} requests, {} sessions, unpriced {:?}; first scan {first:?}, then {:?}",
            report.totals.cost,
            report.totals.requests,
            report.sessions,
            report.unpriced_models,
            start.elapsed()
        );
        assert!(report.totals.requests > 0);
    }
}
