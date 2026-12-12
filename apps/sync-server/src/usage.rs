//! The agents' usage in shared projects, as AVA reports it: per person, Mac, day, agent and model, the requests, tokens
//! and estimated cost (numbers only, never what was said). The server's admins choose whether it is collected.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::db::{Db, sql};

type Result<T> = std::result::Result<T, String>;

/// The setting that turns collection off (`"false"`); collected by default.
const COLLECT: &str = "collectUsage";

/// One day of one agent and model, as AVA sends it and the console reads it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    /// `YYYY-MM-DD`, the reporter's local day.
    pub day: String,
    /// `claude`, `codex`.
    pub agent: String,
    pub model: String,
    #[serde(default)]
    pub requests: u64,
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub cache_read: u64,
    #[serde(default)]
    pub cache_write: u64,
    /// Estimated, in USD, at API prices.
    #[serde(default)]
    pub cost: f64,
    /// On reads: whose and where.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login: Option<String>,
}

/// What the console asks for; `None` is "any".
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageFilter {
    pub from: Option<String>,
    pub to: Option<String>,
    pub project: Option<String>,
    pub login: Option<String>,
    pub agent: Option<String>,
    pub model: Option<String>,
}

/// A day as AVA writes it: `YYYY-MM-DD`.
pub fn valid_day(day: &str) -> bool {
    let b = day.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

impl Db {
    /// Whether the server keeps the agents' usage: on unless its admins turned it off.
    pub fn collects_usage(&self) -> Result<bool> {
        Ok(self.setting(COLLECT)?.as_deref() != Some("false"))
    }

    pub fn set_collects_usage(&self, on: bool) -> Result<()> {
        self.set_setting(COLLECT, if on { "true" } else { "false" })
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        use rusqlite::OptionalExtension;
        self.conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(sql)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// Keeps a report: per key, each figure keeps the higher of what was stored and what came, so a resend never
    /// counts twice and a report from a Mac that lost old logs never lowers what was recorded.
    pub fn record_usage(&self, project: &str, login: &str, device: &str, rows: &[UsageRow]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        for r in rows {
            tx.execute(
                "INSERT INTO usage (project_id, login, device, day, agent, model, requests, input, output, cache_read,
                   cache_write, cost) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT (project_id, login, device, day, agent, model) DO UPDATE SET
                   requests = max(requests, excluded.requests), input = max(input, excluded.input),
                   output = max(output, excluded.output), cache_read = max(cache_read, excluded.cache_read),
                   cache_write = max(cache_write, excluded.cache_write), cost = max(cost, excluded.cost)",
                params![
                    project,
                    login,
                    device,
                    r.day,
                    r.agent,
                    r.model,
                    r.requests as i64,
                    r.input as i64,
                    r.output as i64,
                    r.cache_read as i64,
                    r.cache_write as i64,
                    r.cost,
                ],
            )
            .map_err(sql)?;
        }
        tx.commit().map_err(sql)
    }

    /// The usage the filter picks, the Macs added up: one row per project, person, day, agent and model.
    pub fn usage(&self, filter: &UsageFilter) -> Result<Vec<UsageRow>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare(
                "SELECT project_id, login, day, agent, model, sum(requests), sum(input), sum(output),
                   sum(cache_read), sum(cache_write), sum(cost) FROM usage
                 WHERE (?1 IS NULL OR day >= ?1) AND (?2 IS NULL OR day <= ?2) AND (?3 IS NULL OR project_id = ?3)
                   AND (?4 IS NULL OR login = ?4) AND (?5 IS NULL OR agent = ?5) AND (?6 IS NULL OR model = ?6)
                 GROUP BY project_id, login, day, agent, model ORDER BY day",
            )
            .map_err(sql)?;
        statement
            .query_map(
                params![
                    filter.from,
                    filter.to,
                    filter.project,
                    filter.login,
                    filter.agent,
                    filter.model
                ],
                |row| {
                    Ok(UsageRow {
                        project: Some(row.get(0)?),
                        login: Some(row.get(1)?),
                        day: row.get(2)?,
                        agent: row.get(3)?,
                        model: row.get(4)?,
                        requests: row.get::<_, i64>(5)? as u64,
                        input: row.get::<_, i64>(6)? as u64,
                        output: row.get::<_, i64>(7)? as u64,
                        cache_read: row.get::<_, i64>(8)? as u64,
                        cache_write: row.get::<_, i64>(9)? as u64,
                        cost: row.get(10)?,
                    })
                },
            )
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Forgets every collected figure.
    pub fn delete_usage(&self) -> Result<()> {
        self.conn().execute("DELETE FROM usage", []).map(|_| ()).map_err(sql)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(day: &str, cost: f64, output: u64) -> UsageRow {
        UsageRow {
            day: day.into(),
            agent: "claude".into(),
            model: "claude-opus-5-5".into(),
            requests: 1,
            output,
            cost,
            ..UsageRow::default()
        }
    }

    #[test]
    fn macs_add_up_and_figures_never_drop() {
        let db = Db::open(":memory:").unwrap();
        db.record_usage("p", "alice", "mac-1", &[row("2026-12-10", 2.0, 100)])
            .unwrap();
        db.record_usage("p", "alice", "mac-2", &[row("2026-12-10", 1.0, 50)])
            .unwrap();
        // The same Mac again: smaller is ignored, larger raises.
        db.record_usage("p", "alice", "mac-1", &[row("2026-12-10", 0.5, 10)])
            .unwrap();
        let all = db.usage(&UsageFilter::default()).unwrap();
        assert_eq!(all.len(), 1);
        assert!((all[0].cost - 3.0).abs() < 1e-9);
        assert_eq!(all[0].output, 150);
        db.record_usage("p", "alice", "mac-1", &[row("2026-12-10", 4.0, 200)])
            .unwrap();
        let all = db.usage(&UsageFilter::default()).unwrap();
        assert!((all[0].cost - 5.0).abs() < 1e-9);
    }

    #[test]
    fn filters_and_the_switch() {
        let db = Db::open(":memory:").unwrap();
        assert!(db.collects_usage().unwrap(), "on by default");
        db.record_usage(
            "p",
            "alice",
            "m",
            &[row("2026-12-01", 1.0, 1), row("2026-12-09", 1.0, 1)],
        )
        .unwrap();
        db.record_usage("q", "bob", "m", &[row("2026-12-09", 1.0, 1)]).unwrap();
        let picked = db
            .usage(&UsageFilter {
                from: Some("2026-12-05".into()),
                project: Some("p".into()),
                ..UsageFilter::default()
            })
            .unwrap();
        assert_eq!(picked.len(), 1);
        assert_eq!(picked[0].login.as_deref(), Some("alice"));
        db.set_collects_usage(false).unwrap();
        assert!(!db.collects_usage().unwrap());
        db.delete_usage().unwrap();
        assert!(db.usage(&UsageFilter::default()).unwrap().is_empty());
    }

    #[test]
    fn days_are_checked() {
        assert!(valid_day("2026-12-11"));
        assert!(!valid_day("2026-1-11") && !valid_day("2026/12/11") && !valid_day("x"));
    }
}
