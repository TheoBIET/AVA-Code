//! A project's data sources, for the monitoring blocks of its pages: Prometheus-compatible APIs (metrics.rs), PostgreSQL
//! databases read directly (metrics_sql.rs), and Grafana instances used as a proxy to every data source they have
//! (grafana_proxy.rs). They are kept in `ava.json` without their secrets: a token or a password is kept with the
//! integrations' keys, under a name of its own, and goes on only to the server it was saved for. The single metrics
//! source of older files (`Project.metrics`) becomes the list's first source, its saved token kept where it was.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::metrics::Auth;
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The id the single metrics source of older files gets: its secret stays under its old name.
pub const LEGACY_ID: &str = "prometheus";
const MAX_SOURCES: usize = 20;
const MAX_NAME: usize = 60;
/// A query's longest run on a PostgreSQL source, by default, and the most it can be set to.
pub const DEFAULT_TIMEOUT: u32 = 15;
const MAX_TIMEOUT: u32 = 300;
/// The rows a query reads at most, by default.
pub const DEFAULT_MAX_ROWS: u32 = 5_000;
const MAX_MAX_ROWS: u32 = 100_000;

/// How AVA talks TLS to a PostgreSQL server, as libpq's `sslmode`: `verify` is `verify-full`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SslMode {
    Disable,
    /// TLS when the server offers it, unverified (libpq's default).
    #[default]
    Prefer,
    /// TLS always, the certificate not checked.
    Require,
    /// TLS always, the certificate checked against the Mac's trusted roots and the host's name.
    Verify,
}

/// What a source is and where it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SourceKind {
    /// A Prometheus-compatible HTTP API: Prometheus, Thanos, Mimir, VictoriaMetrics, Grafana Cloud's endpoint.
    Prometheus {
        /// The API's address, without `/api/v1`.
        url: String,
        #[serde(default)]
        auth: Auth,
        /// Basic auth's user name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        user: Option<String>,
    },
    /// A PostgreSQL database, read in read-only transactions.
    Postgres {
        host: String,
        #[serde(default = "pg_port")]
        port: u16,
        database: String,
        user: String,
        #[serde(default)]
        sslmode: SslMode,
        /// A query's longest run, in seconds (15 by default).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout: Option<u32>,
        /// The rows a query reads at most (5,000 by default).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_rows: Option<u32>,
    },
    /// A Grafana instance: its data sources queried through its `/api/ds/query`, with a service account's token.
    Grafana { url: String },
}

fn pg_port() -> u16 {
    5432
}

/// A data source as `ava.json` keeps it: no secret, only whether one is saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSource {
    /// Its name in pages' YAML (`archive-db`): blocks and pages' maps say which source they read by it.
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub kind: SourceKind,
    /// A token or a password is saved for it.
    #[serde(default)]
    pub secret_saved: bool,
}

impl SourceKind {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Prometheus { .. } => "Prometheus",
            Self::Postgres { .. } => "PostgreSQL",
            Self::Grafana { .. } => "Grafana",
        }
    }

    /// Where a saved secret may go: a server's scheme, host and port, a database's user, host, port and name. A
    /// secret is never sent anywhere else than where it was saved for.
    pub fn origin(&self) -> Option<String> {
        match self {
            Self::Prometheus { url, .. } | Self::Grafana { url } => crate::metrics::origin(url),
            Self::Postgres {
                host,
                port,
                database,
                user,
                ..
            } => Some(format!(
                "postgres://{}@{}:{port}/{}",
                user.trim(),
                host.trim().to_lowercase(),
                database.trim()
            )),
        }
    }

    /// Whether it needs a secret, and what the user is asked for.
    fn secret_needed(&self) -> Option<&'static str> {
        match self {
            Self::Prometheus { auth: Auth::None, .. } => None,
            Self::Prometheus { auth: Auth::Bearer, .. } | Self::Grafana { .. } => Some("paste the token"),
            Self::Prometheus { auth: Auth::Basic, .. } | Self::Postgres { .. } => Some("type the password"),
        }
    }

    /// The way of signing in: a token saved for one is not the password of another.
    fn sign_in(&self) -> &'static str {
        match self {
            Self::Prometheus { auth: Auth::Basic, .. } => "basic",
            Self::Prometheus { .. } => "bearer",
            Self::Postgres { .. } => "postgres",
            Self::Grafana { .. } => "grafana",
        }
    }

    /// The fields trimmed and checked.
    fn clean(self) -> Result<Self> {
        Ok(match self {
            Self::Prometheus { url, auth, user } => {
                let user = user.map(|u| u.trim().to_owned()).filter(|u| !u.is_empty());
                if auth == Auth::Basic && user.is_none() {
                    return Err("Basic auth needs a user name.".into());
                }
                Self::Prometheus {
                    url: crate::metrics::base_url(&url)?,
                    auth,
                    user: user.filter(|_| auth == Auth::Basic),
                }
            }
            Self::Grafana { url } => {
                let url = crate::metrics::base_url(&url)
                    .map_err(|_| "Grafana's address starts with https:// or http://.".to_owned())?;
                Self::Grafana {
                    url: url.trim_end_matches("/api").to_owned(),
                }
            }
            Self::Postgres {
                host,
                port,
                database,
                user,
                sslmode,
                timeout,
                max_rows,
            } => {
                let host = host.trim().to_owned();
                let database = database.trim().to_owned();
                let user = user.trim().to_owned();
                if host.is_empty() || host.contains(['/', ' ', '?', '#']) {
                    return Err("The database's host is a name or an address, such as db.example.com.".into());
                }
                if database.is_empty() || user.is_empty() {
                    return Err("Say the database's name and the user AVA reads it as.".into());
                }
                Self::Postgres {
                    host,
                    port: if port == 0 { pg_port() } else { port },
                    database,
                    user,
                    sslmode,
                    timeout: timeout
                        .map(|t| t.clamp(1, MAX_TIMEOUT))
                        .filter(|t| *t != DEFAULT_TIMEOUT),
                    max_rows: max_rows
                        .map(|r| r.clamp(1, MAX_MAX_ROWS))
                        .filter(|r| *r != DEFAULT_MAX_ROWS),
                }
            }
        })
    }
}

/// Where a source's secret is kept, beside the integrations' keys: the old single source's under its old name.
pub fn account(project_id: &str, source_id: &str) -> String {
    if source_id == LEGACY_ID {
        format!("metrics/{project_id}")
    } else {
        format!("metrics/{project_id}/{source_id}")
    }
}

/// Forgets the secrets of a project's sources, when the project goes.
pub fn forget_secrets(project_id: &str, sources: &[DataSource]) {
    crate::integrations::secret_delete(&account(project_id, LEGACY_ID));
    for source in sources {
        crate::integrations::secret_delete(&account(project_id, &source.id));
    }
}

/// Brings older files up to date: the single metrics source becomes the first of the list, its token where it was.
pub fn migrate(data: &mut Data) {
    for project in &mut data.projects {
        migrate_project(project);
    }
}

pub fn migrate_project(project: &mut Project) {
    let Some(old) = project.metrics.take() else {
        return;
    };
    if project.sources.iter().any(|s| s.id == LEGACY_ID) {
        return;
    }
    project.sources.insert(
        0,
        DataSource {
            id: LEGACY_ID.into(),
            name: "Prometheus".into(),
            kind: SourceKind::Prometheus {
                url: old.url,
                auth: old.auth,
                user: old.user,
            },
            secret_saved: old.secret_saved,
        },
    );
}

/// A source's id made from its name (`Archive DB` → `archive-db`), numbered when taken.
fn free_id(name: &str, taken: &[&str]) -> String {
    let mut base = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c);
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    let mut base: String = base.trim_end_matches('-').chars().take(32).collect();
    base = base.trim_end_matches('-').to_owned();
    if base.is_empty() {
        base = "source".into();
    }
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id.as_str()) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// A project's source, and its secret when it has one.
#[derive(Clone)]
pub struct Resolved {
    pub source: DataSource,
    pub secret: Option<String>,
}

/// The project's source of `id`, or its first one; with its secret, read once.
pub fn resolve(store: &Store, project_id: &str, id: Option<&str>) -> Result<Resolved> {
    let sources = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| p.sources.clone())
        })
        .ok_or_else(crate::projects::not_found)?;
    let source = match id.filter(|i| !i.is_empty()) {
        Some(id) => sources
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("The project has no data source “{id}” anymore: map the page's sources again."))?,
        None => sources
            .into_iter()
            .next()
            .ok_or("Add a data source to the project first: Settings › the project › Data sources.")?,
    };
    let secret = match source.kind.secret_needed() {
        None => None,
        Some(_) => Some(
            crate::integrations::secret_get(&account(project_id, &source.id)).ok_or_else(|| {
                format!(
                    "{}'s token or password is not saved: set it again in Settings › Data sources.",
                    source.name
                )
            })?,
        ),
    };
    Ok(Resolved { source, secret })
}

/// What the settings send: the source (no id for a new one) and a new secret (empty keeps the saved one).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(flatten)]
    pub kind: SourceKind,
}

/// Adds a source to the project or changes one; its secret is saved, kept (same way of signing in, same server) or
/// asked for again.
pub fn save(store: &Store, project_id: &str, input: SourceInput, secret: Option<String>) -> Result<(Project, String)> {
    let secret = secret.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let name = input.name.trim().to_owned();
    if name.is_empty() {
        return Err("A data source needs a name.".into());
    }
    if name.chars().count() > MAX_NAME {
        return Err(format!("A data source's name is {MAX_NAME} characters at most."));
    }
    let kind = input.kind.clean()?;
    let sources = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| p.sources.clone())
        })
        .ok_or_else(crate::projects::not_found)?;
    let before = input
        .id
        .as_deref()
        .map(|id| {
            sources
                .iter()
                .find(|s| s.id == id)
                .cloned()
                .ok_or_else(|| format!("The project has no data source “{id}”."))
        })
        .transpose()?;
    if before.is_none() && sources.len() >= MAX_SOURCES {
        return Err(format!("A project has {MAX_SOURCES} data sources at most."));
    }
    let id = match &before {
        Some(b) => b.id.clone(),
        None => free_id(&name, &sources.iter().map(|s| s.id.as_str()).collect::<Vec<_>>()),
    };
    let key = account(project_id, &id);
    let saved = match (kind.secret_needed(), secret) {
        (None, _) => {
            crate::integrations::secret_delete(&key);
            false
        }
        (Some(_), Some(secret)) => {
            crate::integrations::secret_set(&key, &secret)?;
            true
        }
        (Some(ask), None) => {
            let had = before.as_ref().filter(|b| b.secret_saved);
            let same_server = had.is_some_and(|b| b.kind.origin() == kind.origin() && kind.origin().is_some());
            let same_way = had.is_some_and(|b| b.kind.sign_in() == kind.sign_in());
            if same_server && same_way {
                true
            } else if same_way {
                return Err(format!(
                    "The address is another server's: {ask} again, the saved one stays with its server."
                ));
            } else {
                let mut ask = ask.to_owned();
                ask[..1].make_ascii_uppercase();
                return Err(format!("{ask}."));
            }
        }
    };
    let source = DataSource {
        id: id.clone(),
        name,
        kind,
        secret_saved: saved,
    };
    crate::metrics_sql::forget(project_id, &id);
    let project = store.write(|d| {
        let project = crate::projects::find(d, project_id)?;
        match project.sources.iter_mut().find(|s| s.id == id) {
            Some(old) => *old = source,
            None => project.sources.push(source),
        }
        Ok(project.clone())
    })?;
    Ok((project, id))
}

/// Takes a source away, its secret with it. Pages that read it say so and offer another.
pub fn remove(store: &Store, project_id: &str, source_id: &str) -> Result<Project> {
    let project = store.write(|d| {
        let project = crate::projects::find(d, project_id)?;
        let before = project.sources.len();
        project.sources.retain(|s| s.id != source_id);
        if project.sources.len() == before {
            return Err(format!("The project has no data source “{source_id}”."));
        }
        Ok(project.clone())
    })?;
    crate::integrations::secret_delete(&account(project_id, source_id));
    crate::metrics_sql::forget(project_id, source_id);
    Ok(project)
}

// The UI's commands.

/// The project after the change, and the source's id (a new one's is made from its name).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub project: Project,
    pub id: String,
}

#[tauri::command]
pub fn save_data_source(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    source: SourceInput,
    secret: Option<String>,
) -> Result<Saved> {
    let (project, id) = save(&store, &project_id, source, secret)?;
    let _ = app.emit("project-changed", &project);
    Ok(Saved { project, id })
}

#[tauri::command]
pub fn remove_data_source(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    source_id: String,
) -> Result<Project> {
    let project = remove(&store, &project_id, &source_id)?;
    let _ = app.emit("project-changed", &project);
    Ok(project)
}

/// Checks a source: Prometheus answers a query, PostgreSQL a `SELECT version()`, Grafana lists its data sources.
#[tauri::command]
pub async fn test_data_source(store: State<'_, Store>, project_id: String, source_id: String) -> Result<String> {
    let resolved = resolve(&store, &project_id, Some(&source_id))?;
    test(&project_id, &resolved).await
}

/// What a source's test says: its answer, or why it gave none.
pub async fn test(project_id: &str, resolved: &Resolved) -> Result<String> {
    match &resolved.source.kind {
        SourceKind::Prometheus { .. } => {
            let client = crate::metrics::Client::new(resolved)?;
            client.call("query", &[("query", "1".into())]).await?;
            Ok(format!("{} answers.", client.base))
        }
        SourceKind::Postgres { .. } => crate::metrics_sql::test(project_id, resolved).await,
        SourceKind::Grafana { .. } => {
            let list = crate::grafana_proxy::datasources(resolved).await?;
            Ok(format!(
                "Grafana answers: {} data {}.",
                list.len(),
                if list.len() == 1 { "source" } else { "sources" }
            ))
        }
    }
}

/// A Grafana source's own data sources, to pick the one a dashboard's panels read.
#[tauri::command]
pub async fn grafana_datasources(
    store: State<'_, Store>,
    project_id: String,
    source_id: String,
) -> Result<Vec<crate::grafana_proxy::GrafanaDatasource>> {
    let resolved = resolve(&store, &project_id, Some(&source_id))?;
    crate::grafana_proxy::datasources(&resolved).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_single_source_becomes_the_first_of_the_list() {
        let mut project: Project = serde_json::from_str(
            r#"{"id":"p1","name":"Halden","createdAt":1,
                "metrics":{"url":"https://prom.halden.example","auth":"bearer","secretSaved":true}}"#,
        )
        .unwrap();
        assert!(project.metrics.is_some());
        migrate_project(&mut project);
        assert!(project.metrics.is_none());
        assert_eq!(project.sources.len(), 1);
        let source = &project.sources[0];
        assert_eq!(source.id, LEGACY_ID);
        assert!(source.secret_saved);
        assert_eq!(
            source.kind,
            SourceKind::Prometheus {
                url: "https://prom.halden.example".into(),
                auth: Auth::Bearer,
                user: None,
            }
        );
        // Its token stays under its old name: nothing moves in the keychain.
        assert_eq!(account("p1", LEGACY_ID), "metrics/p1");
        assert_eq!(account("p1", "archive-db"), "metrics/p1/archive-db");
        // Saved again, the file holds the list alone; read again, it stays one source.
        let json = serde_json::to_string(&project).unwrap();
        assert!(!json.contains("\"metrics\""), "{json}");
        assert!(json.contains("\"sources\":[{\"id\":\"prometheus\""), "{json}");
        let mut again: Project = serde_json::from_str(&json).unwrap();
        migrate_project(&mut again);
        assert_eq!(again.sources, project.sources);
    }

    #[test]
    fn reads_and_checks_each_kind() {
        let pg: DataSource = serde_json::from_str(
            r#"{"id":"archive-db","name":"Archive DB","type":"postgres","host":"db.example.com",
                "database":"archive","user":"grafana_ro","sslmode":"verify"}"#,
        )
        .unwrap();
        let SourceKind::Postgres { port, sslmode, .. } = &pg.kind else {
            panic!("{pg:?}")
        };
        assert_eq!((*port, *sslmode), (5432, SslMode::Verify));
        assert_eq!(
            pg.kind.origin().as_deref(),
            Some("postgres://grafana_ro@db.example.com:5432/archive")
        );
        let grafana = SourceKind::Grafana {
            url: " https://grafana.example.com/api/ ".into(),
        }
        .clean()
        .unwrap();
        assert_eq!(
            grafana,
            SourceKind::Grafana {
                url: "https://grafana.example.com".into()
            }
        );
        assert!(
            SourceKind::Postgres {
                host: "db example".into(),
                port: 5432,
                database: "x".into(),
                user: "u".into(),
                sslmode: SslMode::Prefer,
                timeout: None,
                max_rows: None
            }
            .clean()
            .is_err()
        );
        let cleaned = SourceKind::Postgres {
            host: " db.example.com ".into(),
            port: 0,
            database: "archive".into(),
            user: "ro".into(),
            sslmode: SslMode::Require,
            timeout: Some(15),
            max_rows: Some(1_000_000),
        }
        .clean()
        .unwrap();
        assert_eq!(
            cleaned,
            SourceKind::Postgres {
                host: "db.example.com".into(),
                port: 5432,
                database: "archive".into(),
                user: "ro".into(),
                sslmode: SslMode::Require,
                timeout: None,
                max_rows: Some(MAX_MAX_ROWS),
            }
        );
        assert_eq!(free_id("Archive DB", &[]), "archive-db");
        assert_eq!(free_id("Archive DB", &["archive-db"]), "archive-db-2");
        assert_eq!(free_id("!!", &[]), "source");
    }
}
