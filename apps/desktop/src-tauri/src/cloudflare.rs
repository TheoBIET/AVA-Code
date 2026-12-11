//! A project's Cloudflare: its zone (overview, traffic, cache, a few settings), DNS records, the account's R2 buckets
//! and their objects, and the Workers and Pages it serves. Calls go to Cloudflare's API with the project's Cloudflare
//! integration key (`CLOUDFLARE_API_TOKEN`, its own or the global one), read from `~/.ava/config.json` on each call and
//! never kept nor logged. Only the id of the zone the user picked is kept, on the project.

use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{Emitter, State};

use crate::github::client;
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

const API: &str = "https://api.cloudflare.com/client/v4";
const KEY: &str = "CLOUDFLARE_API_TOKEN";
const NOT_CONNECTED: &str = "Cloudflare is not connected: add its API token in Settings › Integrations.";
/// Uploads go through the IPC as base64: past this, the dashboard or Wrangler does better.
const MAX_UPLOAD: usize = 100 * 1024 * 1024;

/// What a call needs the token to do, and the permission that allows it, for the message when it may not.
type Need = (&'static str, &'static str);
const ZONES: Need = ("read the zones", "Zone › Zone › Read");
const SETTINGS: Need = ("change the zone's settings", "Zone › Zone Settings › Edit");
const DNS: Need = ("edit DNS records", "Zone › DNS › Edit");
const PURGE: Need = ("purge the cache", "Zone › Cache Purge › Purge");
const ANALYTICS: Need = ("read analytics", "Zone › Analytics › Read");
const R2: Need = ("use R2", "Account › Workers R2 Storage › Edit");
const WORKERS: Need = (
    "read Workers and Pages",
    "Account › Workers Scripts › Read and Cloudflare Pages › Read",
);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Zone {
    pub id: String,
    pub name: String,
    /// `active`, `pending`, `initializing`, `moved`…
    pub status: String,
    pub plan: Option<String>,
    pub name_servers: Vec<String>,
    pub original_registrar: Option<String>,
    pub paused: bool,
    pub account_id: String,
    pub account_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoneList {
    pub zones: Vec<Zone>,
    /// The project's zone: the one picked, else one matched from its hosts.
    pub zone_id: Option<String>,
    /// The zone was matched, not picked.
    pub matched: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoneDetail {
    /// `off`, `flexible`, `full`, `strict`.
    pub ssl: Option<String>,
    pub always_https: Option<bool>,
    pub development_mode: Option<bool>,
    /// Seconds left in development mode.
    pub development_left: Option<i64>,
    pub page_rules: Option<usize>,
    /// The registration's end, when the domain is at Cloudflare Registrar and the token may read it.
    pub expires_at: Option<String>,
    pub auto_renew: Option<bool>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    /// ISO 8601: the hour or the day.
    pub at: String,
    pub requests: u64,
    pub cached: u64,
    pub bytes: u64,
    pub threats: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecord {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub content: String,
    pub proxied: bool,
    pub proxiable: bool,
    /// Seconds; 1 is Cloudflare's "Auto".
    pub ttl: u64,
    pub priority: Option<u64>,
    pub comment: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsInput {
    /// Set to edit that record; none adds one.
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub content: String,
    pub proxied: bool,
    pub ttl: u64,
    pub priority: Option<u64>,
    pub comment: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    pub name: String,
    pub location: Option<String>,
    pub created_at: Option<String>,
    pub storage_class: Option<String>,
    pub objects: Option<u64>,
    /// Bytes.
    pub size: Option<u64>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct R2Object {
    pub key: String,
    pub size: u64,
    pub uploaded: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectPage {
    pub objects: Vec<R2Object>,
    /// The folders under the prefix, each ending with `/`.
    pub prefixes: Vec<String>,
    /// Where the next page starts; none at the end.
    pub cursor: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagesProject {
    pub name: String,
    pub domains: Vec<String>,
    /// Its domains include the zone.
    pub on_zone: bool,
    pub url: Option<String>,
    /// The last deployment's stage (`build`, `deploy`…) and its status (`success`, `failure`, `active`…).
    pub stage: Option<String>,
    pub status: Option<String>,
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub deployed_at: Option<String>,
    pub dashboard: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worker {
    pub name: String,
    /// Its routes and custom domains on the zone.
    pub routes: Vec<String>,
    pub modified_at: Option<String>,
    pub dashboard: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployments {
    pub pages: Vec<PagesProject>,
    pub workers: Vec<Worker>,
}

/// Whether the project resolves a Cloudflare token.
#[tauri::command]
pub fn cloudflare_connected(store: State<'_, Store>, project_id: String) -> bool {
    token(&store, &project_id).is_ok()
}

/// The account's zones, and the project's among them.
#[tauri::command]
pub async fn cloudflare_zones(store: State<'_, Store>, project_id: String) -> Result<ZoneList> {
    let cf = Cf::new(&store, &project_id)?;
    let mut zones = Vec::new();
    for page in 1..=20 {
        let (result, info) = cf.get(&format!("/zones?per_page=50&page={page}"), ZONES).await?;
        zones.extend(result.as_array().into_iter().flatten().filter_map(parse_zone));
        if info["total_pages"].as_u64().is_none_or(|total| page >= total) {
            break;
        }
    }
    zones.sort_by(|a, b| a.name.cmp(&b.name));
    let (picked, hosts) = store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == project_id);
        (
            project.and_then(|p| p.cloudflare_zone_id.clone()),
            project.map(hosts_of).unwrap_or_default(),
        )
    });
    let (zone_id, matched) = match picked.filter(|id| zones.iter().any(|z| &z.id == id)) {
        Some(id) => (Some(id), false),
        None => (match_zone(&hosts, &zones).map(|z| z.id.clone()), true),
    };
    let matched = matched && zone_id.is_some();
    Ok(ZoneList {
        zones,
        zone_id,
        matched,
    })
}

/// Keeps a zone as the project's; `None` goes back to matching one.
#[tauri::command]
pub fn set_cloudflare_zone(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    zone_id: Option<String>,
) -> Result<()> {
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        project.cloudflare_zone_id = zone_id.filter(|id| !id.trim().is_empty());
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(())
}

/// The zone's settings AVA shows, its page rules and its registration: each on its own, what the token may not read
/// stays empty.
#[tauri::command]
pub async fn cloudflare_zone(store: State<'_, Store>, project_id: String, zone_id: String) -> Result<ZoneDetail> {
    let cf = Cf::new(&store, &project_id)?;
    let (zone, _) = cf.get(&format!("/zones/{zone_id}"), ZONES).await?;
    let zone = parse_zone(&zone).ok_or("Cloudflare sent a zone without a name.")?;
    let setting = |name: &'static str| {
        let (cf, zone_id) = (cf.clone(), zone_id.clone());
        async move {
            cf.get(&format!("/zones/{zone_id}/settings/{name}"), SETTINGS)
                .await
                .ok()
                .map(|(r, _)| r)
        }
    };
    let ssl = setting("ssl").await;
    let https = setting("always_use_https").await;
    let dev = setting("development_mode").await;
    let rules = cf
        .get(&format!("/zones/{zone_id}/pagerules"), ZONES)
        .await
        .ok()
        .and_then(|(r, _)| r.as_array().map(Vec::len));
    let registrar = cf
        .get(
            &format!("/accounts/{}/registrar/domains/{}", zone.account_id, zone.name),
            ZONES,
        )
        .await
        .ok()
        .map(|(r, _)| r);
    let on = |v: &Option<Value>| v.as_ref().and_then(|v| v["value"].as_str()).map(|s| s == "on");
    Ok(ZoneDetail {
        ssl: ssl.as_ref().and_then(|v| text(&v["value"])),
        always_https: on(&https),
        development_mode: on(&dev),
        development_left: dev
            .as_ref()
            .and_then(|v| v["time_remaining"].as_i64())
            .filter(|s| *s > 0),
        page_rules: rules,
        expires_at: registrar.as_ref().and_then(|r| text(&r["expires_at"])),
        auto_renew: registrar.as_ref().and_then(|r| r["auto_renew"].as_bool()),
    })
}

/// The zone's traffic: by hour over the last 24 hours (`days` 1), else by day over `days` days.
#[tauri::command]
pub async fn cloudflare_analytics(
    store: State<'_, Store>,
    project_id: String,
    zone_id: String,
    days: u32,
) -> Result<Vec<Point>> {
    let cf = Cf::new(&store, &project_id)?;
    let now = chrono::Utc::now();
    let hourly = days <= 1;
    let (query, variables) = if hourly {
        (
            "query($zone: String!, $since: Time!, $until: Time!) { viewer { zones(filter: { zoneTag: $zone }) {
                groups: httpRequests1hGroups(limit: 48, filter: { datetime_geq: $since, datetime_lt: $until }, orderBy: [datetime_ASC]) {
                    dimensions { at: datetime } sum { requests cachedRequests bytes threats } } } } }",
            json!({
                "zone": zone_id,
                "since": (now - chrono::Duration::hours(24)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
                "until": now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            }),
        )
    } else {
        (
            "query($zone: String!, $since: Date!, $until: Date!) { viewer { zones(filter: { zoneTag: $zone }) {
                groups: httpRequests1dGroups(limit: 60, filter: { date_geq: $since, date_leq: $until }, orderBy: [date_ASC]) {
                    dimensions { at: date } sum { requests cachedRequests bytes threats } } } } }",
            json!({
                "zone": zone_id,
                "since": (now - chrono::Duration::days(i64::from(days.min(60)) - 1)).format("%Y-%m-%d").to_string(),
                "until": now.format("%Y-%m-%d").to_string(),
            }),
        )
    };
    let data = cf.graphql(query, variables, ANALYTICS).await?;
    Ok(parse_points(&data))
}

/// Changes one of the settings the tab offers: `ssl` (`off`, `flexible`, `full`, `strict`), `always_use_https` or
/// `development_mode` (`on`, `off`).
#[tauri::command]
pub async fn cloudflare_set_setting(
    store: State<'_, Store>,
    project_id: String,
    zone_id: String,
    setting: String,
    value: String,
) -> Result<()> {
    let allowed: &[&str] = match setting.as_str() {
        "ssl" => &["off", "flexible", "full", "strict"],
        "always_use_https" | "development_mode" => &["on", "off"],
        _ => return Err(format!("AVA does not change {setting}.")),
    };
    if !allowed.contains(&value.as_str()) {
        return Err(format!("{value} is not a value of {setting}."));
    }
    let cf = Cf::new(&store, &project_id)?;
    cf.send(
        reqwest::Method::PATCH,
        &format!("/zones/{zone_id}/settings/{setting}"),
        Some(json!({ "value": value })),
        SETTINGS,
    )
    .await?;
    Ok(())
}

/// Purges the zone's cache: these URLs, or everything when there are none.
#[tauri::command]
pub async fn cloudflare_purge(
    store: State<'_, Store>,
    project_id: String,
    zone_id: String,
    urls: Vec<String>,
) -> Result<()> {
    let urls: Vec<String> = urls
        .into_iter()
        .map(|u| u.trim().to_owned())
        .filter(|u| !u.is_empty())
        .collect();
    let body = if urls.is_empty() {
        json!({ "purge_everything": true })
    } else {
        json!({ "files": urls })
    };
    let cf = Cf::new(&store, &project_id)?;
    cf.send(
        reqwest::Method::POST,
        &format!("/zones/{zone_id}/purge_cache"),
        Some(body),
        PURGE,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn cloudflare_dns(store: State<'_, Store>, project_id: String, zone_id: String) -> Result<Vec<DnsRecord>> {
    let cf = Cf::new(&store, &project_id)?;
    let mut records = Vec::new();
    for page in 1..=20 {
        let (result, info) = cf
            .get(&format!("/zones/{zone_id}/dns_records?per_page=500&page={page}"), DNS)
            .await?;
        records.extend(result.as_array().into_iter().flatten().filter_map(parse_record));
        if info["total_pages"].as_u64().is_none_or(|total| page >= total) {
            break;
        }
    }
    Ok(records)
}

/// Adds a record, or edits the one `record.id` names.
#[tauri::command]
pub async fn cloudflare_dns_save(
    store: State<'_, Store>,
    project_id: String,
    zone_id: String,
    record: DnsInput,
) -> Result<DnsRecord> {
    let mut body = json!({
        "type": record.kind,
        "name": record.name.trim(),
        "content": record.content.trim(),
        "ttl": record.ttl.max(1),
        "comment": record.comment.filter(|c| !c.trim().is_empty()),
    });
    if PROXIABLE.contains(&record.kind.as_str()) {
        body["proxied"] = json!(record.proxied);
    }
    if let Some(priority) = record
        .priority
        .filter(|_| matches!(record.kind.as_str(), "MX" | "SRV" | "URI"))
    {
        body["priority"] = json!(priority);
    }
    let cf = Cf::new(&store, &project_id)?;
    let (method, path) = match &record.id {
        Some(id) => (reqwest::Method::PATCH, format!("/zones/{zone_id}/dns_records/{id}")),
        None => (reqwest::Method::POST, format!("/zones/{zone_id}/dns_records")),
    };
    let (result, _) = cf.send(method, &path, Some(body), DNS).await?;
    parse_record(&result).ok_or_else(|| "Cloudflare sent back no record.".into())
}

#[tauri::command]
pub async fn cloudflare_dns_delete(
    store: State<'_, Store>,
    project_id: String,
    zone_id: String,
    record_id: String,
) -> Result<()> {
    let cf = Cf::new(&store, &project_id)?;
    cf.send(
        reqwest::Method::DELETE,
        &format!("/zones/{zone_id}/dns_records/{record_id}"),
        None,
        DNS,
    )
    .await?;
    Ok(())
}

/// The account's buckets, with their objects and size from the analytics when the token reads them.
#[tauri::command]
pub async fn cloudflare_buckets(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
) -> Result<Vec<Bucket>> {
    let cf = Cf::new(&store, &project_id)?;
    let mut buckets = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..20 {
        let mut url = cf.url(&["accounts", &account_id, "r2", "buckets"]);
        url.query_pairs_mut().append_pair("per_page", "1000");
        if let Some(cursor) = &cursor {
            url.query_pairs_mut().append_pair("cursor", cursor);
        }
        let (result, info) = cf.request(cf.client.get(url), R2).await?;
        buckets.extend(parse_buckets(&result));
        cursor = text(&info["cursor"]);
        if cursor.is_none() || result["buckets"].as_array().is_none_or(Vec::is_empty) {
            break;
        }
    }
    let since = (chrono::Utc::now() - chrono::Duration::days(2)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let sizes = cf
        .graphql(
            "query($account: String!, $since: Time!) { viewer { accounts(filter: { accountTag: $account }) {
                r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $since }) {
                    dimensions { bucketName } max { objectCount payloadSize metadataSize } } } } }",
            json!({ "account": account_id, "since": since }),
            ANALYTICS,
        )
        .await;
    if let Ok(data) = sizes {
        add_sizes(&mut buckets, &data);
    }
    buckets.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(buckets)
}

#[tauri::command]
pub async fn cloudflare_bucket_create(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    name: String,
    location: Option<String>,
) -> Result<Bucket> {
    let name = name.trim().to_owned();
    if !valid_bucket(&name) {
        return Err("A bucket's name is 3 to 63 lowercase letters, digits and hyphens, not at either end.".into());
    }
    let mut body = json!({ "name": name });
    if let Some(location) = location.filter(|l| !l.is_empty()) {
        body["locationHint"] = json!(location);
    }
    let cf = Cf::new(&store, &project_id)?;
    let (result, _) = cf
        .send(
            reqwest::Method::POST,
            &format!("/accounts/{account_id}/r2/buckets"),
            Some(body),
            R2,
        )
        .await?;
    Ok(parse_bucket(&result).unwrap_or(Bucket {
        name,
        location: None,
        created_at: None,
        storage_class: None,
        objects: Some(0),
        size: Some(0),
    }))
}

/// The bucket's public address, its custom domain or else its r2.dev one, when it has one switched on.
#[tauri::command]
pub async fn cloudflare_bucket_url(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    bucket: String,
) -> Result<Option<String>> {
    let cf = Cf::new(&store, &project_id)?;
    let base = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains");
    let custom = cf.get(&format!("{base}/custom"), R2).await.ok().map(|(r, _)| r);
    let managed = cf.get(&format!("{base}/managed"), R2).await.ok().map(|(r, _)| r);
    Ok(public_url(custom.as_ref(), managed.as_ref()))
}

/// One page of a bucket's objects under `prefix`, folded into folders at `/`.
#[tauri::command]
pub async fn cloudflare_objects(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    bucket: String,
    prefix: String,
    cursor: Option<String>,
) -> Result<ObjectPage> {
    let cf = Cf::new(&store, &project_id)?;
    let mut url = cf.url(&["accounts", &account_id, "r2", "buckets", &bucket, "objects"]);
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("per_page", "100").append_pair("delimiter", "/");
        if !prefix.is_empty() {
            query.append_pair("prefix", &prefix);
        }
        if let Some(cursor) = &cursor {
            query.append_pair("cursor", cursor);
        }
    }
    let (result, info) = cf.request(cf.client.get(url), R2).await?;
    Ok(parse_objects(&result, &info, &prefix))
}

/// Puts a file dropped on the bucket, sent as base64.
#[tauri::command]
pub async fn cloudflare_object_upload(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    bucket: String,
    key: String,
    data: String,
    content_type: Option<String>,
) -> Result<()> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("The file did not arrive whole: {e}"))?;
    if bytes.len() > MAX_UPLOAD {
        return Err("Files past 100 MB go through Cloudflare's dashboard or Wrangler.".into());
    }
    let cf = Cf::new(&store, &project_id)?;
    let url = cf.object_url(&account_id, &bucket, &key);
    let request = cf
        .client
        .put(url)
        .timeout(Duration::from_secs(600))
        .header(
            reqwest::header::CONTENT_TYPE,
            content_type
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| "application/octet-stream".into()),
        )
        .body(bytes);
    cf.request(request, R2).await?;
    Ok(())
}

/// Saves an object in `~/Downloads` under its own name (numbered when taken) and gives back where.
#[tauri::command]
pub async fn cloudflare_object_download(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    bucket: String,
    key: String,
) -> Result<String> {
    let cf = Cf::new(&store, &project_id)?;
    let url = cf.object_url(&account_id, &bucket, &key);
    let response = cf
        .client
        .get(url)
        .bearer_auth(&cf.token)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| format!("Could not reach Cloudflare: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        read_envelope(status.as_u16(), &body, R2)?;
        return Err(format!("Cloudflare answered {status}."));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("The download stopped: {e}"))?;
    let home = std::env::var_os("HOME").ok_or("No home folder.")?;
    let dir = std::path::PathBuf::from(home).join("Downloads");
    let name = key.rsplit('/').find(|s| !s.is_empty()).unwrap_or("object");
    let path = free_path(&dir, name);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, &bytes).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn cloudflare_object_delete(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    bucket: String,
    key: String,
) -> Result<()> {
    let cf = Cf::new(&store, &project_id)?;
    let url = cf.object_url(&account_id, &bucket, &key);
    cf.request(cf.client.delete(url), R2).await?;
    Ok(())
}

/// The account's Pages projects (the zone's first) and the Workers on the zone's routes and custom domains.
#[tauri::command]
pub async fn cloudflare_workers(
    store: State<'_, Store>,
    project_id: String,
    account_id: String,
    zone_id: String,
    zone_name: String,
) -> Result<Deployments> {
    let cf = Cf::new(&store, &project_id)?;
    let pages = cf.get(&format!("/accounts/{account_id}/pages/projects"), WORKERS).await;
    let routes = cf.get(&format!("/zones/{zone_id}/workers/routes"), WORKERS).await;
    let domains = cf
        .get(
            &format!("/accounts/{account_id}/workers/domains?zone_id={zone_id}"),
            WORKERS,
        )
        .await;
    let scripts = cf
        .get(&format!("/accounts/{account_id}/workers/scripts"), WORKERS)
        .await;
    if let (Err(e), Err(_), Err(_)) = (&pages, &routes, &scripts) {
        return Err(e.clone());
    }
    let pages = pages
        .map(|(r, _)| parse_pages(&r, &account_id, &zone_name))
        .unwrap_or_default();
    let workers = parse_workers(
        routes.ok().map(|(r, _)| r).as_ref(),
        domains.ok().map(|(r, _)| r).as_ref(),
        scripts.ok().map(|(r, _)| r).as_ref(),
        &account_id,
    );
    Ok(Deployments { pages, workers })
}

/// Record types Cloudflare can proxy.
const PROXIABLE: [&str; 3] = ["A", "AAAA", "CNAME"];

/// The token and a client: one per command.
#[derive(Clone)]
struct Cf {
    client: reqwest::Client,
    token: String,
}

impl Cf {
    fn new(store: &Store, project_id: &str) -> Result<Self> {
        Ok(Self {
            client: client()?,
            token: token(store, project_id)?,
        })
    }

    fn url(&self, segments: &[&str]) -> reqwest::Url {
        let mut url = reqwest::Url::parse(API).expect("the API's address");
        url.path_segments_mut()
            .expect("an address with a path")
            .extend(segments);
        url
    }

    /// An object's address: the key's `/` stay folders, the rest is escaped.
    fn object_url(&self, account: &str, bucket: &str, key: &str) -> reqwest::Url {
        let mut url = self.url(&["accounts", account, "r2", "buckets", bucket, "objects"]);
        url.path_segments_mut()
            .expect("an address with a path")
            .extend(key.split('/'));
        url
    }

    async fn get(&self, path: &str, need: Need) -> Result<(Value, Value)> {
        self.send(reqwest::Method::GET, path, None, need).await
    }

    async fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        need: Need,
    ) -> Result<(Value, Value)> {
        let mut request = self.client.request(method, format!("{API}{path}"));
        if let Some(body) = body {
            request = request.json(&body);
        }
        self.request(request, need).await
    }

    async fn request(&self, request: reqwest::RequestBuilder, need: Need) -> Result<(Value, Value)> {
        let response = request
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| format!("Could not reach Cloudflare: {e}"))?;
        let status = response.status().as_u16();
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        read_envelope(status, &body, need)
    }

    async fn graphql(&self, query: &str, variables: Value, need: Need) -> Result<Value> {
        let response = self
            .client
            .post(format!("{API}/graphql"))
            .bearer_auth(&self.token)
            .json(&json!({ "query": query, "variables": variables }))
            .send()
            .await
            .map_err(|e| format!("Could not reach Cloudflare: {e}"))?;
        let status = response.status().as_u16();
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        read_graphql(status, &body, need)
    }
}

fn token(store: &Store, project_id: &str) -> Result<String> {
    crate::integrations::resolved_key(store, project_id, "cloudflare", KEY).ok_or_else(|| NOT_CONNECTED.to_owned())
}

/// Cloudflare's envelope (`success`, `errors`, `result`, `result_info`): the result and its page, or a sentence.
fn read_envelope(status: u16, body: &Value, need: Need) -> Result<(Value, Value)> {
    let errors = body["errors"].as_array().cloned().unwrap_or_default();
    let codes: Vec<i64> = errors.iter().filter_map(|e| e["code"].as_i64()).collect();
    // Invalid, expired or revoked tokens.
    if status == 401 || codes.iter().any(|c| matches!(c, 1000 | 6003 | 6111 | 9106 | 9107)) {
        return Err("Cloudflare rejected the token: paste a new one in Settings › Integrations.".into());
    }
    if status == 403 || codes.iter().any(|c| matches!(c, 9109 | 10000)) {
        return Err(format!("The Cloudflare token cannot {}: give it {}.", need.0, need.1));
    }
    let ok = body["success"].as_bool().unwrap_or((200..300).contains(&status));
    if ok && (200..300).contains(&status) {
        return Ok((body["result"].clone(), body["result_info"].clone()));
    }
    match errors.first().and_then(|e| e["message"].as_str()) {
        Some(message) => Err(format!("Cloudflare: {message}")),
        None => Err(format!("Cloudflare answered {status}.")),
    }
}

fn read_graphql(status: u16, body: &Value, need: Need) -> Result<Value> {
    if status == 401 {
        return Err("Cloudflare rejected the token: paste a new one in Settings › Integrations.".into());
    }
    let data = body.get("data").filter(|d| !d.is_null());
    let message = body["errors"][0]["message"].as_str();
    match (data, message) {
        (Some(data), None) => Ok(data.clone()),
        (_, Some(m)) if m.contains("not authorized") || m.contains("does not have access") || status == 403 => {
            Err(format!("The Cloudflare token cannot {}: give it {}.", need.0, need.1))
        }
        (_, Some(m)) => Err(format!("Cloudflare: {m}")),
        (None, None) => Err(format!("Cloudflare answered {status}.")),
    }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// A number Cloudflare sends as a number or a string.
fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn parse_zone(z: &Value) -> Option<Zone> {
    Some(Zone {
        id: text(&z["id"])?,
        name: text(&z["name"])?,
        status: text(&z["status"]).unwrap_or_else(|| "unknown".into()),
        plan: text(&z["plan"]["name"]),
        name_servers: z["name_servers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(text)
            .collect(),
        original_registrar: text(&z["original_registrar"]),
        paused: z["paused"].as_bool().unwrap_or(false),
        account_id: text(&z["account"]["id"]).unwrap_or_default(),
        account_name: text(&z["account"]["name"]),
    })
}

/// The hosts a project goes by: its website's, and those of services named like a domain.
fn hosts_of(project: &Project) -> Vec<String> {
    let mut hosts: Vec<String> = project.website.iter().filter_map(|w| host(w)).collect();
    hosts.extend(
        project
            .services
            .iter()
            .filter(|s| s.name.contains('.') && !s.name.contains(' '))
            .filter_map(|s| host(&s.name)),
    );
    hosts
}

fn host(url: &str) -> Option<String> {
    let url = url.trim();
    let with_scheme = if url.contains("://") {
        url.to_owned()
    } else {
        format!("https://{url}")
    };
    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    let host = parsed.host_str()?.trim_end_matches('.').to_lowercase();
    host.contains('.').then_some(host)
}

/// The zone a host belongs to: its own name or a parent's, the most precise one winning.
fn match_zone<'a>(hosts: &[String], zones: &'a [Zone]) -> Option<&'a Zone> {
    hosts.iter().find_map(|host| {
        zones
            .iter()
            .filter(|z| {
                let name = z.name.to_lowercase();
                *host == name || host.ends_with(&format!(".{name}"))
            })
            .max_by_key(|z| z.name.len())
    })
}

fn parse_points(data: &Value) -> Vec<Point> {
    data["viewer"]["zones"][0]["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|g| {
            let sum = &g["sum"];
            Point {
                at: text(&g["dimensions"]["at"]).unwrap_or_default(),
                requests: number(&sum["requests"]).unwrap_or(0),
                cached: number(&sum["cachedRequests"]).unwrap_or(0),
                bytes: number(&sum["bytes"]).unwrap_or(0),
                threats: number(&sum["threats"]).unwrap_or(0),
            }
        })
        .collect()
}

fn parse_record(r: &Value) -> Option<DnsRecord> {
    Some(DnsRecord {
        id: text(&r["id"])?,
        kind: text(&r["type"])?,
        name: text(&r["name"])?,
        content: r["content"].as_str().unwrap_or_default().to_owned(),
        proxied: r["proxied"].as_bool().unwrap_or(false),
        proxiable: r["proxiable"].as_bool().unwrap_or(false),
        ttl: number(&r["ttl"]).unwrap_or(1),
        priority: number(&r["priority"]),
        comment: text(&r["comment"]),
    })
}

fn parse_bucket(b: &Value) -> Option<Bucket> {
    Some(Bucket {
        name: text(&b["name"])?,
        location: text(&b["location"]),
        created_at: text(&b["creation_date"]),
        storage_class: text(&b["storage_class"]),
        objects: None,
        size: None,
    })
}

fn parse_buckets(result: &Value) -> Vec<Bucket> {
    result["buckets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(parse_bucket)
        .collect()
}

/// The objects and size of each bucket, from the latest storage figures.
fn add_sizes(buckets: &mut [Bucket], data: &Value) {
    let groups = data["viewer"]["accounts"][0]["r2StorageAdaptiveGroups"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for bucket in buckets.iter_mut() {
        let mine = groups
            .iter()
            .filter(|g| g["dimensions"]["bucketName"].as_str() == Some(bucket.name.as_str()));
        for group in mine {
            let max = &group["max"];
            bucket.objects = Some(
                bucket
                    .objects
                    .unwrap_or(0)
                    .max(number(&max["objectCount"]).unwrap_or(0)),
            );
            let size = number(&max["payloadSize"]).unwrap_or(0) + number(&max["metadataSize"]).unwrap_or(0);
            bucket.size = Some(bucket.size.unwrap_or(0).max(size));
        }
    }
}

fn valid_bucket(name: &str) -> bool {
    (3..=63).contains(&name.len())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
}

/// A custom domain switched on wins over the r2.dev address.
fn public_url(custom: Option<&Value>, managed: Option<&Value>) -> Option<String> {
    let custom = custom
        .and_then(|c| c["domains"].as_array())
        .into_iter()
        .flatten()
        .find(|d| d["enabled"].as_bool().unwrap_or(false))
        .and_then(|d| text(&d["domain"]));
    let managed = managed
        .filter(|m| m["enabled"].as_bool().unwrap_or(false))
        .and_then(|m| text(&m["domain"]));
    custom.or(managed).map(|d| format!("https://{d}"))
}

/// A page of objects: the folders come from Cloudflare's `delimited` prefixes, and from keys under deeper folders if
/// it sent the whole listing anyway.
fn parse_objects(result: &Value, info: &Value, prefix: &str) -> ObjectPage {
    let mut prefixes: Vec<String> = ["delimited", "prefixes", "common_prefixes"]
        .iter()
        .flat_map(|k| info[k].as_array().cloned().unwrap_or_default())
        .filter_map(|p| text(&p).or_else(|| text(&p["prefix"])))
        .collect();
    let mut objects = Vec::new();
    for o in result.as_array().into_iter().flatten() {
        let Some(key) = text(&o["key"]) else { continue };
        let rest = key.strip_prefix(prefix).unwrap_or(&key);
        if let Some(at) = rest.find('/') {
            prefixes.push(format!("{prefix}{}", &rest[..=at]));
            continue;
        }
        objects.push(R2Object {
            size: number(&o["size"]).unwrap_or(0),
            uploaded: text(&o["last_modified"]).or_else(|| text(&o["uploaded"])),
            key,
        });
    }
    prefixes.sort();
    prefixes.dedup();
    let truncated = info["is_truncated"]
        .as_bool()
        .or_else(|| info["is_truncated"].as_str().map(|s| s == "true"))
        .unwrap_or(false);
    ObjectPage {
        objects,
        prefixes,
        cursor: text(&info["cursor"]).filter(|_| truncated),
    }
}

fn parse_pages(result: &Value, account: &str, zone: &str) -> Vec<PagesProject> {
    let on = |domain: &str| domain == zone || domain.ends_with(&format!(".{zone}"));
    let mut pages: Vec<PagesProject> = result
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let name = text(&p["name"])?;
            let domains: Vec<String> = p["domains"].as_array().into_iter().flatten().filter_map(text).collect();
            let last = &p["latest_deployment"];
            let meta = &last["deployment_trigger"]["metadata"];
            Some(PagesProject {
                on_zone: domains.iter().any(|d| on(d)),
                url: domains
                    .iter()
                    .find(|d| on(d))
                    .or_else(|| domains.first())
                    .map(|d| format!("https://{d}"))
                    .or_else(|| text(&last["url"])),
                stage: text(&last["latest_stage"]["name"]),
                status: text(&last["latest_stage"]["status"]),
                branch: text(&meta["branch"]),
                commit: text(&meta["commit_message"]).map(|m| m.lines().next().unwrap_or_default().to_owned()),
                deployed_at: text(&last["created_on"]),
                dashboard: format!("https://dash.cloudflare.com/{account}/pages/view/{name}"),
                domains,
                name,
            })
        })
        .collect();
    pages.sort_by(|a, b| b.on_zone.cmp(&a.on_zone).then_with(|| a.name.cmp(&b.name)));
    pages
}

/// The Workers serving the zone: by its routes (`pattern` → `script`) and custom domains (`hostname` → `service`).
fn parse_workers(
    routes: Option<&Value>,
    domains: Option<&Value>,
    scripts: Option<&Value>,
    account: &str,
) -> Vec<Worker> {
    let mut workers: Vec<Worker> = Vec::new();
    let mut add = |name: Option<String>, route: Option<String>| {
        let (Some(name), Some(route)) = (name, route) else {
            return;
        };
        match workers.iter_mut().find(|w| w.name == name) {
            Some(w) => w.routes.push(route),
            None => workers.push(Worker {
                dashboard: format!("https://dash.cloudflare.com/{account}/workers/services/view/{name}/production"),
                name,
                routes: vec![route],
                modified_at: None,
            }),
        }
    };
    for r in routes.and_then(Value::as_array).into_iter().flatten() {
        add(text(&r["script"]), text(&r["pattern"]));
    }
    for d in domains.and_then(Value::as_array).into_iter().flatten() {
        add(text(&d["service"]), text(&d["hostname"]));
    }
    for worker in &mut workers {
        worker.modified_at = scripts
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|s| s["id"].as_str() == Some(worker.name.as_str()))
            .and_then(|s| text(&s["modified_on"]));
    }
    workers.sort_by(|a, b| a.name.cmp(&b.name));
    workers
}

/// `dir/name`, or `name (2)`, `name (3)`… when taken.
fn free_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .expect("a free name")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zone(id: &str, name: &str) -> Zone {
        parse_zone(&json!({ "id": id, "name": name, "account": { "id": "acc" } })).unwrap()
    }

    #[test]
    fn reads_a_zone() {
        let z = parse_zone(&json!({
            "id": "023e105f4ecef8ad9ca31a8372d0c353", "name": "halden.dev", "status": "active", "paused": false,
            "name_servers": ["ada.ns.cloudflare.com", "kirk.ns.cloudflare.com"], "original_registrar": "gandi sas",
            "plan": { "id": "0feeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "name": "Free Website" },
            "account": { "id": "01a7362d577a6c3019a474fd6f485823", "name": "Halden" }
        }))
        .unwrap();
        assert_eq!(z.plan.as_deref(), Some("Free Website"));
        assert_eq!(z.name_servers.len(), 2);
        assert_eq!(z.account_id, "01a7362d577a6c3019a474fd6f485823");
        assert!(parse_zone(&json!({ "id": "x" })).is_none());
    }

    #[test]
    fn matches_the_most_precise_zone() {
        let zones = [
            zone("1", "halden.dev"),
            zone("2", "store.halden.dev"),
            zone("3", "tidewater.surf"),
        ];
        let hosts = |s: &str| vec![host(s).unwrap()];
        assert_eq!(match_zone(&hosts("https://store.halden.dev/"), &zones).unwrap().id, "2");
        assert_eq!(match_zone(&hosts("https://docs.halden.dev"), &zones).unwrap().id, "1");
        assert_eq!(match_zone(&hosts("tidewater.surf"), &zones).unwrap().id, "3");
        // A suffix that is not a parent domain is no match.
        assert!(match_zone(&hosts("https://myhalden.dev"), &zones).is_none());
        assert!(match_zone(&[], &zones).is_none());
        assert_eq!(host("localhost"), None);
        assert_eq!(host("HTTPS://Store.Halden.dev./x"), Some("store.halden.dev".into()));
    }

    #[test]
    fn reads_the_envelope_and_its_errors() {
        let ok = json!({ "success": true, "errors": [], "result": [1], "result_info": { "total_pages": 1 } });
        let (result, info) = read_envelope(200, &ok, ZONES).unwrap();
        assert_eq!(result, json!([1]));
        assert_eq!(info["total_pages"], 1);
        let invalid = json!({ "success": false, "errors": [{ "code": 1000, "message": "Invalid API Token" }] });
        assert!(
            read_envelope(400, &invalid, ZONES)
                .unwrap_err()
                .contains("rejected the token")
        );
        let denied = json!({ "success": false, "errors": [{ "code": 10000, "message": "Authentication error" }] });
        let message = read_envelope(403, &denied, DNS).unwrap_err();
        assert!(
            message.contains("cannot edit DNS records") && message.contains("DNS › Edit"),
            "{message}"
        );
        let other = json!({ "success": false, "errors": [{ "code": 81057, "message": "Record already exists." }] });
        assert_eq!(
            read_envelope(400, &other, DNS).unwrap_err(),
            "Cloudflare: Record already exists."
        );
        assert_eq!(
            read_envelope(502, &Value::Null, DNS).unwrap_err(),
            "Cloudflare answered 502."
        );
    }

    #[test]
    fn reads_dns_records() {
        let r = parse_record(&json!({
            "id": "372e67954025e0ba6aaa6d586b9e0b59", "zone_id": "z", "zone_name": "halden.dev",
            "name": "store.halden.dev", "type": "CNAME", "content": "halden-store.pages.dev",
            "proxiable": true, "proxied": true, "ttl": 1, "comment": null, "tags": [],
            "created_on": "2026-03-14T09:12:00Z", "modified_on": "2026-03-14T09:12:00Z"
        }))
        .unwrap();
        assert_eq!(r.kind, "CNAME");
        assert!(r.proxied && r.proxiable);
        assert_eq!((r.ttl, r.priority, r.comment), (1, None, None));
        let mx = parse_record(&json!({ "id": "m", "type": "MX", "name": "halden.dev", "content": "route1.mx.cloudflare.net", "priority": 12, "ttl": 300 })).unwrap();
        assert_eq!(mx.priority, Some(12));
        assert!(!mx.proxied);
    }

    #[test]
    fn reads_analytics() {
        let data = json!({ "viewer": { "zones": [{ "groups": [
            { "dimensions": { "at": "2026-12-10" }, "sum": { "requests": 1200, "cachedRequests": 800, "bytes": 5_000_000, "threats": 3 } },
            { "dimensions": { "at": "2026-12-11" }, "sum": { "requests": 900, "cachedRequests": 450, "bytes": 4_000_000, "threats": 0 } }
        ] }] } });
        let points = parse_points(&data);
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].cached, 800);
        assert_eq!(points[1].at, "2026-12-11");
        assert!(parse_points(&json!({ "viewer": { "zones": [] } })).is_empty());
        let denied = json!({ "data": null, "errors": [{ "message": "not authorized for that account" }] });
        assert!(
            read_graphql(200, &denied, ANALYTICS)
                .unwrap_err()
                .contains("Analytics › Read")
        );
    }

    #[test]
    fn reads_buckets_with_their_sizes() {
        let mut buckets = parse_buckets(&json!({ "buckets": [
            { "name": "store-media", "creation_date": "2026-02-01T10:00:00.000Z", "location": "WEUR", "storage_class": "Standard" },
            { "name": "store-backups", "creation_date": "2026-04-11T10:00:00.000Z", "location": "WEUR" }
        ] }));
        add_sizes(
            &mut buckets,
            &json!({ "viewer": { "accounts": [{ "r2StorageAdaptiveGroups": [
                { "dimensions": { "bucketName": "store-media" }, "max": { "objectCount": 1830, "payloadSize": 2_000_000, "metadataSize": 1000 } }
            ] }] } }),
        );
        assert_eq!(buckets[0].objects, Some(1830));
        assert_eq!(buckets[0].size, Some(2_001_000));
        assert_eq!(buckets[1].objects, None);
        assert_eq!(buckets[1].location.as_deref(), Some("WEUR"));
    }

    #[test]
    fn reads_objects_and_folders() {
        let result = json!([
            { "key": "products/", "size": 0, "last_modified": "2026-12-01T10:00:00Z" },
            { "key": "products/linen-shirt.webp", "size": 81_234, "last_modified": "2026-12-01T10:00:00Z" },
            { "key": "products/2026/x.webp", "size": "120", "last_modified": "2026-12-01T10:00:00Z" }
        ]);
        let info = json!({ "cursor": "abc", "is_truncated": true, "delimited": ["products/2026/"] });
        let page = parse_objects(&result, &info, "products/");
        assert_eq!(page.prefixes, vec!["products/2026/".to_owned()]);
        assert_eq!(page.objects.len(), 2);
        assert_eq!(page.objects[1].size, 81_234);
        assert_eq!(page.cursor.as_deref(), Some("abc"));
        let last = parse_objects(&json!([]), &json!({ "cursor": "abc", "is_truncated": "false" }), "");
        assert_eq!(last.cursor, None);
    }

    #[test]
    fn finds_the_public_url() {
        let managed = json!({ "bucketId": "b", "domain": "pub-1a2b.r2.dev", "enabled": true });
        let custom = json!({ "domains": [{ "domain": "media.halden.dev", "enabled": true }] });
        assert_eq!(
            public_url(Some(&custom), Some(&managed)).as_deref(),
            Some("https://media.halden.dev")
        );
        assert_eq!(
            public_url(None, Some(&managed)).as_deref(),
            Some("https://pub-1a2b.r2.dev")
        );
        let off = json!({ "domain": "pub-1a2b.r2.dev", "enabled": false });
        assert_eq!(public_url(Some(&json!({ "domains": [] })), Some(&off)), None);
    }

    #[test]
    fn reads_pages_and_workers() {
        let pages = parse_pages(
            &json!([
                { "name": "zeta", "domains": ["zeta.pages.dev"] },
                { "name": "halden-store", "domains": ["halden-store.pages.dev", "store.halden.dev"],
                  "latest_deployment": { "url": "https://4f1c.halden-store.pages.dev", "created_on": "2026-12-10T16:02:00Z",
                    "latest_stage": { "name": "deploy", "status": "success" },
                    "deployment_trigger": { "metadata": { "branch": "main", "commit_message": "Checkout in one page\n\nbody" } } } }
            ]),
            "acc",
            "halden.dev",
        );
        assert_eq!(pages[0].name, "halden-store");
        assert!(pages[0].on_zone);
        assert_eq!(pages[0].url.as_deref(), Some("https://store.halden.dev"));
        assert_eq!(pages[0].commit.as_deref(), Some("Checkout in one page"));
        assert_eq!(pages[1].status, None);
        let workers = parse_workers(
            Some(
                &json!([{ "id": "r", "pattern": "store.halden.dev/api/*", "script": "store-edge" }, { "id": "n", "pattern": "x/*" }]),
            ),
            Some(
                &json!([{ "hostname": "img.halden.dev", "service": "image-resizer" }, { "hostname": "edge.halden.dev", "service": "store-edge" }]),
            ),
            Some(&json!([{ "id": "store-edge", "modified_on": "2026-12-09T08:00:00Z" }])),
            "acc",
        );
        assert_eq!(workers.len(), 2);
        assert_eq!(workers[1].name, "store-edge");
        assert_eq!(workers[1].routes.len(), 2);
        assert_eq!(workers[1].modified_at.as_deref(), Some("2026-12-09T08:00:00Z"));
    }

    #[test]
    fn checks_bucket_names() {
        assert!(valid_bucket("store-media"));
        assert!(!valid_bucket("St"));
        assert!(!valid_bucket("-media"));
        assert!(!valid_bucket("media_files"));
    }
}
