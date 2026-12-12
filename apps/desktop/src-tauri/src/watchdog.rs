//! The resource watchdog: a reading of the machine every few seconds (CPU over all cores, memory, swap, macOS's memory
//! pressure or Linux's PSI, and what the agents use, from the `ps` status.rs reads), one state with hysteresis (ok,
//! busy, critical), and the queue agent starts wait in while the machine is short.
//!
//! Every agent start passes [`pass`], called by terminal.rs's `agent_command` (terminals and chats). The page asks for
//! a ticket first (`watchdog_admit`); a queued ticket waits until the machine is fine again, then the queue lets its
//! starts go one by one, a few seconds apart. "Start anyway" is always there.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::run;

type Result<T> = std::result::Result<T, String>;

/// The event the page follows: the whole [`Status`], after each reading and each change to the queue.
pub const EVENT: &str = "watchdog";
/// One reading every so often: a `ps` and a `sysctl`, cheap.
const EVERY: Duration = Duration::from_secs(4);
/// Two starts the queue lets go are this far apart, so the second sees what the first costs.
const SPACING_MS: u64 = 8_000;
/// A level is left only once the readings stayed under it this long: no flapping.
const HOLD_MS: u64 = 20_000;
/// Swap that grew this much within the last minute is growing.
const SWAP_GROWTH: u64 = 256 << 20;
const SWAP_WINDOW_MS: u64 = 60_000;
/// A ticket given but never used (the page went away) is forgotten after this.
const TICKET_TTL_MS: u64 = 120_000;
/// A start just made counts as a running agent this long, until `ps` sees it.
const STARTING_MS: u64 = 10_000;
/// The CPU reading is smoothed over about this many seconds.
const CPU_SMOOTHING_S: f64 = 10.0;
/// Busy starts this far under the critical lines.
const BUSY_MEMORY_GAP: f64 = 8.0;
const BUSY_CPU_GAP: f64 = 15.0;
/// Staying at a level needs the readings this far under its lines to leave it.
const MEMORY_MARGIN: f64 = 3.0;
const CPU_MARGIN: f64 = 10.0;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    #[default]
    Ok,
    Busy,
    Critical,
}

/// The system's own word on memory: macOS's pressure level, or Linux's PSI.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Pressure {
    #[default]
    Normal,
    Warning,
    Critical,
}

/// One reading of the machine.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    /// All cores, 0 to 100, smoothed over about 10 s.
    pub cpu: f64,
    pub cores: usize,
    /// Bytes in use (not available), of `memory_total`.
    pub memory_used: u64,
    pub memory_total: u64,
    pub swap_used: u64,
    pub pressure: Pressure,
    /// The agents running (all of them, not only AVA's) and what they use with everything they started.
    pub agents: usize,
    pub agents_memory: u64,
    /// Percent of one core, summed.
    pub agents_cpu: f64,
}

impl Sample {
    fn memory_percent(&self) -> f64 {
        if self.memory_total == 0 {
            return 0.0;
        }
        self.memory_used as f64 * 100.0 / self.memory_total as f64
    }
}

/// When the machine is critical (settings.json's `watchdog.*`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Thresholds {
    /// Memory used, in percent, with swap growing.
    pub memory: f64,
    /// CPU over all cores, in percent, for `cpu_seconds`.
    pub cpu: f64,
    pub cpu_seconds: u64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Self {
            memory: 92.0,
            cpu: 95.0,
            cpu_seconds: 30,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Settings {
    enabled: bool,
    /// The most agents at once; 0 for no limit.
    max_agents: u32,
    thresholds: Thresholds,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            max_agents: 0,
            thresholds: Thresholds::default(),
        }
    }
}

impl Settings {
    fn read(path: &PathBuf) -> Self {
        let values = crate::user_settings::values(path);
        let number = |key: &str| values.get(key).and_then(Value::as_f64);
        let defaults = Self::default();
        Self {
            enabled: values.get("watchdog.enabled").and_then(Value::as_bool) != Some(false),
            max_agents: number("watchdog.maxAgents").map_or(0, |n| n.clamp(0.0, 999.0) as u32),
            thresholds: Thresholds {
                memory: number("watchdog.memoryPercent").map_or(defaults.thresholds.memory, |n| n.clamp(50.0, 99.0)),
                cpu: number("watchdog.cpuPercent").map_or(defaults.thresholds.cpu, |n| n.clamp(50.0, 100.0)),
                cpu_seconds: defaults.thresholds.cpu_seconds,
            },
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The state, with hysteresis

/// Ok, busy or critical from the readings as they come: rising at once, falling only after `HOLD_MS` of readings
/// clearly under the level (by `MEMORY_MARGIN` and `CPU_MARGIN`).
#[derive(Debug, Default)]
pub struct Gauge {
    level: Level,
    /// Since when the CPU is over its line, for "for 30 s".
    cpu_high_since: Option<u64>,
    /// Since when the readings ask for less than the level.
    calm_since: Option<u64>,
    /// The swap in use over the last minute, to tell whether it grows.
    swap: VecDeque<(u64, u64)>,
}

impl Gauge {
    pub fn update(&mut self, now: u64, s: &Sample, t: &Thresholds) -> Level {
        self.swap.push_back((now, s.swap_used));
        while self
            .swap
            .front()
            .is_some_and(|(at, _)| now.saturating_sub(*at) > SWAP_WINDOW_MS)
        {
            self.swap.pop_front();
        }
        let lowest = self.swap.iter().map(|(_, bytes)| *bytes).min().unwrap_or(s.swap_used);
        let swap_growing = s.swap_used.saturating_sub(lowest) >= SWAP_GROWTH;
        if s.cpu >= t.cpu {
            self.cpu_high_since.get_or_insert(now);
        } else {
            self.cpu_high_since = None;
        }
        let cpu_sustained = self
            .cpu_high_since
            .is_some_and(|since| now.saturating_sub(since) >= t.cpu_seconds * 1000);

        let raised = classify(s, t, swap_growing, cpu_sustained, false);
        let held = classify(s, t, swap_growing, true, true);
        if raised > self.level {
            self.level = raised;
            self.calm_since = None;
        } else if held >= self.level {
            self.calm_since = None;
        } else {
            let since = *self.calm_since.get_or_insert(now);
            if now.saturating_sub(since) >= HOLD_MS {
                self.level = held;
                self.calm_since = None;
            }
        }
        self.level
    }
}

/// The level the readings ask for; `holding` lowers the lines by the margins (to stay at a level, not reach it).
fn classify(s: &Sample, t: &Thresholds, swap_growing: bool, cpu_sustained: bool, holding: bool) -> Level {
    let memory = s.memory_percent();
    let (memory_line, cpu_line) = if holding {
        (t.memory - MEMORY_MARGIN, t.cpu - CPU_MARGIN)
    } else {
        (t.memory, t.cpu)
    };
    if s.pressure == Pressure::Critical
        || (memory >= memory_line && swap_growing)
        || (s.cpu >= cpu_line && cpu_sustained)
    {
        return Level::Critical;
    }
    if s.pressure == Pressure::Warning || memory >= memory_line - BUSY_MEMORY_GAP || s.cpu >= cpu_line - BUSY_CPU_GAP {
        return Level::Busy;
    }
    Level::Ok
}

/// What the readings say, for a person: "Memory 94 % used, swap 6.1 GB".
fn reason(s: &Sample, level: Level) -> Option<String> {
    if level == Level::Ok {
        return None;
    }
    let mut parts = Vec::new();
    let memory = s.memory_percent();
    if memory >= 75.0 || s.pressure != Pressure::Normal {
        let mut part = format!("Memory {memory:.0} % used");
        if s.swap_used >= 1_000_000_000 {
            part.push_str(&format!(", swap {}", gigabytes(s.swap_used)));
        }
        if s.pressure == Pressure::Critical {
            part.push_str(", pressure critical");
        }
        parts.push(part);
    }
    if s.cpu >= 70.0 {
        parts.push(format!("CPU {:.0} %", s.cpu));
    }
    if parts.is_empty() {
        parts.push("The machine is under load".into());
    }
    Some(parts.join(" · "))
}

/// In decimal gigabytes, as the page shows sizes.
fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

// ---------------------------------------------------------------------------------------------------------------
// The queue

/// A start waiting for resources.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub ticket: u64,
    /// "Claude Code in checkout-redesign".
    pub label: String,
    pub project_id: String,
    /// Since when, in milliseconds since 1970.
    pub since: u64,
}

/// The starts waiting, first in first out, and the tickets let through but not used yet.
#[derive(Debug, Default)]
pub struct Queue {
    next: u64,
    waiting: VecDeque<Waiting>,
    /// Tickets free to start, with when they were given.
    admitted: Vec<(u64, u64)>,
    /// When the last starts were made (tickets used), so they count until `ps` sees them.
    recent: Vec<u64>,
    last_admitted: Option<u64>,
}

impl Queue {
    fn ticket(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    /// A ticket free to start now.
    pub fn admit(&mut self, now: u64) -> u64 {
        let ticket = self.ticket();
        self.let_go(ticket, now);
        ticket
    }

    fn let_go(&mut self, ticket: u64, now: u64) {
        self.admitted.push((ticket, now));
        self.last_admitted = Some(now);
    }

    /// A start that waits its turn, last in line.
    pub fn push(&mut self, label: String, project_id: String, now: u64) -> u64 {
        let ticket = self.ticket();
        self.waiting.push_back(Waiting {
            ticket,
            label,
            project_id,
            since: now,
        });
        ticket
    }

    /// Its place in line, from 1.
    #[cfg(test)]
    pub fn position(&self, ticket: u64) -> Option<usize> {
        self.waiting.iter().position(|w| w.ticket == ticket).map(|i| i + 1)
    }

    pub fn cancel(&mut self, ticket: u64) -> bool {
        let before = self.waiting.len();
        self.waiting.retain(|w| w.ticket != ticket);
        self.admitted.retain(|(t, _)| *t != ticket);
        self.waiting.len() != before
    }

    /// Out of the line and free to start, whatever the machine says.
    pub fn start_anyway(&mut self, ticket: u64, now: u64) -> bool {
        if !self.cancel(ticket) {
            return false;
        }
        self.let_go(ticket, now);
        true
    }

    /// Lets the first in line go when `open` and the last start is `SPACING_MS` old.
    pub fn release(&mut self, now: u64, open: bool) -> Option<u64> {
        if !open || self.last_admitted.is_some_and(|at| now.saturating_sub(at) < SPACING_MS) {
            return None;
        }
        let first = self.waiting.pop_front()?;
        self.let_go(first.ticket, now);
        Some(first.ticket)
    }

    /// Everyone in line goes: the watchdog was turned off.
    fn release_all(&mut self, now: u64) {
        while let Some(first) = self.waiting.pop_front() {
            self.let_go(first.ticket, now);
        }
    }

    /// Uses a ticket that was let through; false when it was not, or long ago.
    pub fn take(&mut self, ticket: u64, now: u64) -> bool {
        self.expire(now);
        let before = self.admitted.len();
        self.admitted.retain(|(t, _)| *t != ticket);
        if self.admitted.len() == before {
            return false;
        }
        self.recent.push(now);
        true
    }

    fn expire(&mut self, now: u64) {
        self.admitted.retain(|(_, at)| now.saturating_sub(*at) < TICKET_TTL_MS);
        self.recent.retain(|at| now.saturating_sub(*at) < STARTING_MS);
    }

    /// Starts let through that `ps` may not see yet.
    fn starting(&self) -> usize {
        self.admitted.len() + self.recent.len()
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The watchdog

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    level: Level,
    /// What the readings say when the machine is busy or critical.
    reason: Option<String>,
    sample: Sample,
    /// Why a start would wait now, if it would.
    hold: Option<String>,
    queue: Vec<Waiting>,
    /// Tickets free to start.
    admitted: Vec<u64>,
    /// 0 for no limit.
    max_agents: u32,
    memory_threshold: f64,
    cpu_threshold: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Admission {
    ticket: u64,
    queued: bool,
}

#[derive(Default)]
struct Inner {
    settings: Settings,
    sample: Sample,
    level: Level,
    reason: Option<String>,
    gauge: Gauge,
    queue: Queue,
}

impl Inner {
    /// Why a start would wait now: the machine is critical, or as many agents run as allowed.
    fn hold(&self) -> Option<String> {
        if !self.settings.enabled {
            return None;
        }
        if self.level == Level::Critical {
            return Some(
                self.reason
                    .clone()
                    .unwrap_or_else(|| "The machine is short of resources".into()),
            );
        }
        let max = self.settings.max_agents as usize;
        let running = self.sample.agents + self.queue.starting();
        (max > 0 && running >= max).then(|| format!("{running} agents running, the most you allow is {max}"))
    }

    fn status(&self) -> Status {
        Status {
            enabled: self.settings.enabled,
            level: self.level,
            reason: self.reason.clone(),
            sample: self.sample.clone(),
            hold: self.hold(),
            queue: self.queue.waiting.iter().cloned().collect(),
            admitted: self.queue.admitted.iter().map(|(t, _)| *t).collect(),
            max_agents: self.settings.max_agents,
            memory_threshold: self.settings.thresholds.memory,
            cpu_threshold: self.settings.thresholds.cpu,
        }
    }
}

#[derive(Clone, Default)]
pub struct Watchdog(Arc<Mutex<Inner>>);

impl Watchdog {
    /// Reads the machine every `EVERY`, in a thread of its own, and lets the queue go when it can.
    pub fn start(app: AppHandle, settings: PathBuf) -> Self {
        let dog = Self::default();
        let worker = dog.clone();
        std::thread::spawn(move || {
            let mut sampler = Sampler::default();
            loop {
                let settings = Settings::read(&settings);
                let sample = sampler.read();
                let status = worker.tick(now_ms(), settings, sample);
                let _ = app.emit(EVENT, status);
                std::thread::sleep(EVERY);
            }
        });
        dog
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tick(&self, now: u64, settings: Settings, sample: Sample) -> Status {
        let mut inner = self.lock();
        inner.settings = settings;
        inner.level = inner.gauge.update(now, &sample, &settings.thresholds);
        inner.reason = reason(&sample, inner.level);
        inner.sample = sample;
        inner.queue.expire(now);
        if settings.enabled {
            let open = inner.hold().is_none();
            inner.queue.release(now, open);
        } else {
            inner.queue.release_all(now);
        }
        inner.status()
    }

    fn admit(&self, now: u64, label: String, project_id: String) -> Admission {
        let mut inner = self.lock();
        inner.queue.expire(now);
        let wait = inner.settings.enabled && (inner.hold().is_some() || !inner.queue.waiting.is_empty());
        if wait {
            Admission {
                ticket: inner.queue.push(label, project_id, now),
                queued: true,
            }
        } else {
            Admission {
                ticket: inner.queue.admit(now),
                queued: false,
            }
        }
    }

    fn pass(&self, now: u64, ticket: Option<u64>) -> Result<()> {
        let mut inner = self.lock();
        match ticket {
            Some(ticket) if inner.queue.take(ticket, now) => Ok(()),
            Some(_) => Err("This start was cancelled, or waited too long: start it again.".into()),
            None => {
                inner.queue.expire(now);
                let hold = inner.hold();
                match hold {
                    Some(why) if inner.settings.enabled => {
                        Err(format!("Not started, the machine is short of resources: {why}."))
                    }
                    _ => {
                        inner.queue.recent.push(now);
                        Ok(())
                    }
                }
            }
        }
    }

    fn status(&self) -> Status {
        self.lock().status()
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// The gate every agent start goes through: a ticket the queue let through, or none when nothing holds starts back.
pub(crate) fn pass(app: &AppHandle, ticket: Option<u64>) -> Result<()> {
    match app.try_state::<Watchdog>() {
        Some(dog) => dog.pass(now_ms(), ticket),
        None => Ok(()),
    }
}

/// A turn for a start no page waits on (a headless run): a ticket at once when the machine has room, else a place in
/// the queue (shown with the others, "Start anyway" included) until the queue lets it go. `Ok(None)` without a
/// watchdog; an error when `cancelled` says so or the start was taken out of the queue.
pub(crate) fn wait_turn(
    app: &AppHandle,
    label: String,
    project_id: String,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<u64>> {
    let Some(dog) = app.try_state::<Watchdog>() else {
        return Ok(None);
    };
    let admission = dog.admit(now_ms(), label, project_id);
    changed(app, &dog);
    let ticket = admission.ticket;
    if !admission.queued {
        return Ok(Some(ticket));
    }
    loop {
        if cancelled() {
            dog.lock().queue.cancel(ticket);
            changed(app, &dog);
            return Err("Cancelled while it waited for resources.".into());
        }
        {
            let inner = dog.lock();
            if inner.queue.admitted.iter().any(|(t, _)| *t == ticket) {
                return Ok(Some(ticket));
            }
            if !inner.queue.waiting.iter().any(|w| w.ticket == ticket) {
                return Err("Taken out of the queue before it started.".into());
            }
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

/// Why a start asked now would wait, and how many starts wait already: for the boards' `start_member`.
pub(crate) fn would_wait(app: &AppHandle) -> Option<(String, usize)> {
    let dog = app.try_state::<Watchdog>()?;
    let inner = dog.lock();
    let waiting = inner.queue.waiting.len();
    match inner.hold() {
        Some(why) => Some((why, waiting)),
        None if waiting > 0 && inner.settings.enabled => Some(("other starts wait before it".into(), waiting)),
        None => None,
    }
}

fn changed(app: &AppHandle, dog: &Watchdog) -> Status {
    let status = dog.status();
    let _ = app.emit(EVENT, status.clone());
    status
}

#[tauri::command]
pub fn watchdog_status(dog: State<'_, Watchdog>) -> Status {
    dog.status()
}

/// A ticket to start an agent: free to go, or queued until the machine has room (the page waits for it then).
#[tauri::command]
pub fn watchdog_admit(app: AppHandle, dog: State<'_, Watchdog>, project_id: String, label: String) -> Admission {
    let admission = dog.admit(now_ms(), label, project_id);
    changed(&app, &dog);
    admission
}

#[tauri::command]
pub fn watchdog_start_anyway(app: AppHandle, dog: State<'_, Watchdog>, ticket: u64) -> Status {
    dog.lock().queue.start_anyway(ticket, now_ms());
    changed(&app, &dog)
}

#[tauri::command]
pub fn watchdog_cancel(app: AppHandle, dog: State<'_, Watchdog>, ticket: u64) -> Status {
    dog.lock().queue.cancel(ticket);
    changed(&app, &dog)
}

/// Asks an agent's process to end (SIGTERM), from the Resources panel; refused for anything but an agent.
#[tauri::command]
pub async fn stop_agent_process(pid: u32) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::status::is_agent(pid) {
            return Err("This process is not an agent, or has ended.".to_owned());
        }
        let ok = run(
            Command::new("/bin/kill").args(["-TERM", &pid.to_string()]),
            Duration::from_secs(3),
        )
        .is_some_and(|o| o.status.success());
        if ok {
            Ok(())
        } else {
            Err("Could not stop the agent.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------------------------------------------
// Readings

struct Memory {
    used: u64,
    total: u64,
    swap: u64,
    pressure: Pressure,
}

#[derive(Default)]
struct Sampler {
    cpu: Option<f64>,
    last: Option<Instant>,
    #[cfg(target_os = "linux")]
    stat: Option<(u64, u64)>,
}

impl Sampler {
    fn read(&mut self) -> Sample {
        let procs = crate::status::processes();
        let (agents, load) = crate::status::agent_totals(&procs);
        let cores = std::thread::available_parallelism().map_or(1, std::num::NonZero::get);
        let raw = self.cpu_now(&procs, cores);
        // An exponential average: a burst of a second or two barely moves it.
        let elapsed = self.last.map_or(CPU_SMOOTHING_S, |at| at.elapsed().as_secs_f64());
        let weight = 1.0 - (-elapsed / CPU_SMOOTHING_S).exp();
        let cpu = self.cpu.map_or(raw, |before| before + weight * (raw - before));
        self.cpu = Some(cpu);
        self.last = Some(Instant::now());
        let memory = memory();
        Sample {
            cpu,
            cores,
            memory_used: memory.used,
            memory_total: memory.total,
            swap_used: memory.swap,
            pressure: memory.pressure,
            agents,
            agents_memory: load.memory,
            agents_cpu: load.cpu,
        }
    }

    /// The `ps` columns added up, over the cores: ps's own figures are already averaged by the kernel.
    #[cfg(not(target_os = "linux"))]
    fn cpu_now(&mut self, procs: &[crate::status::Proc], cores: usize) -> f64 {
        let total: f64 = procs.iter().map(|p| p.cpu).sum();
        (total / cores as f64).clamp(0.0, 100.0)
    }

    /// /proc/stat's busy time against its total since the last reading.
    #[cfg(target_os = "linux")]
    fn cpu_now(&mut self, _procs: &[crate::status::Proc], _cores: usize) -> f64 {
        let Some(now) = std::fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|text| parse_proc_stat(&text))
        else {
            return 0.0;
        };
        let before = self.stat.replace(now);
        match before {
            Some((busy, total)) if now.1 > total => {
                (now.0.saturating_sub(busy) as f64 * 100.0 / (now.1 - total) as f64).clamp(0.0, 100.0)
            }
            _ => 0.0,
        }
    }
}

#[cfg(target_os = "macos")]
fn memory() -> Memory {
    let total = crate::status::total_memory();
    let text = run(
        Command::new("/usr/sbin/sysctl").args([
            "-n",
            "kern.memorystatus_level",
            "kern.memorystatus_vm_pressure_level",
            "vm.swapusage",
        ]),
        Duration::from_secs(3),
    )
    .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    .unwrap_or_default();
    parse_sysctl(&text, total)
}

#[cfg(not(target_os = "macos"))]
fn memory() -> Memory {
    let meminfo = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let psi = std::fs::read_to_string("/proc/pressure/memory").ok();
    parse_meminfo(&meminfo, psi.as_deref())
}

/// `sysctl -n kern.memorystatus_level kern.memorystatus_vm_pressure_level vm.swapusage`: the percent of memory
/// available, the pressure (1 normal, 2 warning, 4 critical) and the swap line.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_sysctl(text: &str, total: u64) -> Memory {
    let mut lines = text.lines();
    let available = lines.next().and_then(|l| l.trim().parse::<f64>().ok());
    let pressure = match lines.next().and_then(|l| l.trim().parse::<u32>().ok()) {
        Some(4) => Pressure::Critical,
        Some(2) => Pressure::Warning,
        _ => Pressure::Normal,
    };
    let swap = lines
        .next()
        .and_then(|l| l.split("used = ").nth(1))
        .and_then(|rest| rest.split_whitespace().next())
        .map_or(0, size);
    Memory {
        used: available.map_or(0, |free| {
            (total as f64 * (100.0 - free.clamp(0.0, 100.0)) / 100.0) as u64
        }),
        total,
        swap,
        pressure,
    }
}

/// `1024.50M`, `2.00G`, `512K`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn size(text: &str) -> u64 {
    let (number, unit) = text.split_at(text.len().saturating_sub(1));
    let factor = match unit {
        "K" => 1u64 << 10,
        "M" => 1 << 20,
        "G" => 1 << 30,
        "T" => 1 << 40,
        _ => return text.parse().unwrap_or(0),
    };
    number.parse::<f64>().map_or(0, |n| (n * factor as f64) as u64)
}

/// /proc/meminfo (in kB) and /proc/pressure/memory: `full` stalls past 10 % are critical, `some` past 10 % a warning.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn parse_meminfo(text: &str, psi: Option<&str>) -> Memory {
    let field = |name: &str| {
        text.lines()
            .find(|l| l.starts_with(name))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|n| n.parse::<u64>().ok())
            .map_or(0, |kb| kb * 1024)
    };
    let total = field("MemTotal:");
    let available = field("MemAvailable:");
    let stall = |kind: &str| {
        psi.and_then(|p| p.lines().find(|l| l.starts_with(kind)))
            .and_then(|l| l.split_whitespace().find_map(|w| w.strip_prefix("avg10=")))
            .and_then(|n| n.parse::<f64>().ok())
            .unwrap_or(0.0)
    };
    let pressure = if stall("full") >= 10.0 {
        Pressure::Critical
    } else if stall("some") >= 10.0 {
        Pressure::Warning
    } else {
        Pressure::Normal
    };
    Memory {
        used: total.saturating_sub(available),
        total,
        swap: field("SwapTotal:").saturating_sub(field("SwapFree:")),
        pressure,
    }
}

/// The `cpu` line of /proc/stat: busy time and total time, in ticks.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_proc_stat(text: &str) -> Option<(u64, u64)> {
    let line = text.lines().find(|l| l.starts_with("cpu "))?;
    let ticks: Vec<u64> = line.split_whitespace().skip(1).filter_map(|n| n.parse().ok()).collect();
    let total: u64 = ticks.iter().sum();
    // idle and iowait.
    let idle = ticks.get(3).copied().unwrap_or(0) + ticks.get(4).copied().unwrap_or(0);
    Some((total.saturating_sub(idle), total))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1 << 30;

    fn sample(memory_percent: f64, swap: u64, cpu: f64) -> Sample {
        Sample {
            cpu,
            cores: 10,
            memory_total: 32 * GB,
            memory_used: (32.0 * GB as f64 * memory_percent / 100.0) as u64,
            swap_used: swap,
            ..Sample::default()
        }
    }

    /// Feeds one reading every 4 s from `start`, returning the level after each.
    fn feed(gauge: &mut Gauge, start: u64, readings: &[Sample]) -> Vec<Level> {
        let t = Thresholds::default();
        readings
            .iter()
            .enumerate()
            .map(|(i, s)| gauge.update(start + i as u64 * 4_000, s, &t))
            .collect()
    }

    #[test]
    fn memory_with_swap_growing_is_critical_at_once() {
        let mut gauge = Gauge::default();
        let levels = feed(
            &mut gauge,
            0,
            &[
                sample(60.0, 2 * GB, 20.0),
                sample(93.0, 2 * GB, 20.0),
                sample(94.0, 3 * GB, 20.0),
            ],
        );
        // High memory alone, swap still: busy; swap grows: critical.
        assert_eq!(levels, [Level::Ok, Level::Busy, Level::Critical]);
    }

    #[test]
    fn pressure_decides_alone() {
        let mut gauge = Gauge::default();
        let mut s = sample(50.0, 0, 10.0);
        s.pressure = Pressure::Warning;
        assert_eq!(feed(&mut gauge, 0, &[s.clone()]), [Level::Busy]);
        s.pressure = Pressure::Critical;
        assert_eq!(feed(&mut gauge, 4_000, &[s]), [Level::Critical]);
    }

    #[test]
    fn cpu_must_stay_high_for_thirty_seconds() {
        let mut gauge = Gauge::default();
        let busy: Vec<Sample> = (0..9).map(|_| sample(40.0, 0, 97.0)).collect();
        let levels = feed(&mut gauge, 0, &busy);
        // 0 s to 28 s: busy; 32 s: critical.
        assert!(levels[..8].iter().all(|l| *l == Level::Busy));
        assert_eq!(levels[8], Level::Critical);
    }

    #[test]
    fn falls_back_only_after_a_calm_spell() {
        let mut gauge = Gauge::default();
        let t = Thresholds::default();
        let mut s = sample(50.0, 0, 10.0);
        s.pressure = Pressure::Critical;
        assert_eq!(gauge.update(0, &s, &t), Level::Critical);
        // Back to normal: still critical for HOLD_MS, then down.
        let calm = sample(50.0, 0, 10.0);
        assert_eq!(gauge.update(4_000, &calm, &t), Level::Critical);
        assert_eq!(gauge.update(20_000, &calm, &t), Level::Critical);
        assert_eq!(gauge.update(24_000, &calm, &t), Level::Ok);
    }

    #[test]
    fn does_not_flap_around_the_line() {
        let mut gauge = Gauge::default();
        let t = Thresholds::default();
        // Over the line with swap growing, then hovering just under it: within the margin, it stays critical.
        assert_eq!(gauge.update(0, &sample(93.0, GB, 20.0), &t), Level::Busy);
        assert_eq!(gauge.update(4_000, &sample(93.0, 2 * GB, 20.0), &t), Level::Critical);
        for (i, memory) in [91.0, 93.0, 90.0, 92.5, 91.5, 90.5].into_iter().enumerate() {
            let now = 8_000 + i as u64 * 4_000;
            assert_eq!(gauge.update(now, &sample(memory, 2 * GB, 20.0), &t), Level::Critical);
        }
        // Swap stops growing and a minute passes: it steps down to busy, not ok, memory being high.
        let mut level = Level::Critical;
        for i in 0..30 {
            level = gauge.update(40_000 + i * 4_000, &sample(91.0, 2 * GB, 20.0), &t);
        }
        assert_eq!(level, Level::Busy);
    }

    #[test]
    fn reason_says_what_is_short() {
        let mut s = sample(94.0, 6 * GB, 20.0);
        s.pressure = Pressure::Warning;
        assert_eq!(
            reason(&s, Level::Critical).as_deref(),
            Some("Memory 94 % used, swap 6.4 GB")
        );
        assert_eq!(reason(&s, Level::Ok), None);
        assert_eq!(
            reason(&sample(30.0, 0, 97.0), Level::Critical).as_deref(),
            Some("CPU 97 %")
        );
    }

    #[test]
    fn queue_is_first_in_first_out_and_spaced() {
        let mut queue = Queue::default();
        let a = queue.push("a".into(), "p".into(), 0);
        let b = queue.push("b".into(), "p".into(), 1);
        let c = queue.push("c".into(), "p".into(), 2);
        assert_eq!((queue.position(a), queue.position(c)), (Some(1), Some(3)));
        // Closed: nobody goes.
        assert_eq!(queue.release(10_000, false), None);
        assert_eq!(queue.release(10_000, true), Some(a));
        // Too soon after the last one.
        assert_eq!(queue.release(12_000, true), None);
        assert_eq!(queue.release(18_000, true), Some(b));
        assert_eq!(queue.position(c), Some(1));
        assert!(queue.take(a, 19_000));
        assert!(!queue.take(a, 19_000), "a ticket is used once");
        assert_eq!(queue.release(26_000, true), Some(c));
        assert_eq!(queue.release(40_000, true), None);
    }

    #[test]
    fn cancel_and_start_anyway() {
        let mut queue = Queue::default();
        let a = queue.push("a".into(), "p".into(), 0);
        let b = queue.push("b".into(), "p".into(), 0);
        let c = queue.push("c".into(), "p".into(), 0);
        assert!(queue.cancel(a));
        assert!(!queue.take(a, 1), "a cancelled start cannot start");
        assert!(queue.start_anyway(c, 2));
        assert!(queue.take(c, 3));
        assert_eq!(queue.position(b), Some(1));
        assert!(!queue.start_anyway(a, 4), "gone from the line");
    }

    #[test]
    fn tickets_expire() {
        let mut queue = Queue::default();
        let a = queue.admit(0);
        assert_eq!(queue.starting(), 1);
        assert!(!queue.take(a, TICKET_TTL_MS + 1));
    }

    #[test]
    fn the_gate_holds_starts_when_critical_or_full() {
        let dog = Watchdog::default();
        let settings = Settings {
            max_agents: 2,
            ..Settings::default()
        };
        let mut s = sample(50.0, 0, 10.0);
        s.agents = 1;
        dog.tick(0, settings, s.clone());
        let first = dog.admit(1, "a".into(), "p".into());
        assert!(!first.queued);
        // One running and one starting: the limit.
        let second = dog.admit(2, "b".into(), "p".into());
        assert!(second.queued);
        assert!(dog.pass(3, None).is_err());
        assert!(dog.pass(3, Some(first.ticket)).is_ok());
        // Critical: everything waits; turned off: everything goes.
        s.agents = 0;
        s.pressure = Pressure::Critical;
        let status = dog.tick(20_000, settings, s.clone());
        assert_eq!(status.level, Level::Critical);
        assert_eq!(status.queue.len(), 1);
        let off = Settings {
            enabled: false,
            ..settings
        };
        let status = dog.tick(24_000, off, s);
        assert!(status.queue.is_empty());
        assert!(dog.pass(25_000, Some(second.ticket)).is_ok());
        assert!(dog.pass(25_000, None).is_ok());
    }

    #[test]
    fn reads_macos_sysctl() {
        let memory = parse_sysctl(
            "37\n2\ntotal = 16384.00M  used = 15524.88M  free = 859.12M  (encrypted)\n",
            24 * GB,
        );
        assert_eq!(memory.pressure, Pressure::Warning);
        assert!((memory.used as f64 / (24 * GB) as f64 - 0.63).abs() < 1e-6);
        assert_eq!(memory.swap, (15524.88 * f64::from(1u32 << 20)) as u64);
    }

    #[test]
    fn reads_linux_meminfo_and_pressure() {
        let memory = parse_meminfo(
            "MemTotal:       16000000 kB\nMemFree:          500000 kB\nMemAvailable:    2000000 kB\nSwapTotal:       4000000 kB\nSwapFree:        1000000 kB\n",
            Some("some avg10=12.50 avg60=3.00 avg300=1.00 total=1\nfull avg10=2.00 avg60=1.00 avg300=0.00 total=1\n"),
        );
        assert_eq!(memory.used, 14_000_000 * 1024);
        assert_eq!(memory.swap, 3_000_000 * 1024);
        assert_eq!(memory.pressure, Pressure::Warning);
        assert_eq!(
            parse_proc_stat("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3\n"),
            Some((200, 1000))
        );
    }
}
