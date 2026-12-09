//! A project's agent skills: what the `skills-lock.json` of its folder lists, skills.sh search and security audits,
//! and adding or removing a skill with the `skills` CLI in that folder.

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agents;
use crate::github;
use crate::repo::{Provider, Repo};
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

const LOCK_FILE: &str = "skills-lock.json";
const SKILLS_SH: &str = "https://skills.sh";

/// The skills a project locks.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSkills {
    /// Where the list was read: `local` (the project's folder), `github` (its repository, when it has no folder) or
    /// `none` when there is no lock file.
    pub from: String,
    /// The repository read, when `from` is `github`.
    pub repo: Option<Repo>,
    pub skills: Vec<LockedSkill>,
    /// Why the list could not be read.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LockedSkill {
    pub name: String,
    /// Where it comes from, e.g. `vercel-labs/agent-skills`.
    pub source: String,
    pub source_type: String,
    pub skill_path: Option<String>,
    pub commit: Option<String>,
}

/// A skills.sh search result.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillHit {
    #[serde(default)]
    pub id: String,
    pub source: String,
    pub skill_id: String,
    pub name: String,
    #[serde(default)]
    pub installs: u64,
    /// Published by the tool's own makers, as skills.sh marks it.
    #[serde(default)]
    pub is_official: bool,
    /// On the hot list: installs since yesterday.
    #[serde(default)]
    pub change: Option<i64>,
}

/// A skills.sh leaderboard: `all` (all time), `trending` (24 hours) or `hot`, as its pages list them. skills.sh has no
/// API for them: the page's own data is read.
#[tauri::command]
pub async fn skill_leaderboard(board: String) -> Result<Vec<SkillHit>> {
    let path = match board.as_str() {
        "trending" => "/trending",
        "hot" => "/hot",
        _ => "/",
    };
    let response = http()?
        .get(format!("{SKILLS_SH}{path}"))
        .send()
        .await
        .map_err(|e| format!("skills.sh did not answer: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("skills.sh answered {}.", response.status()));
    }
    let page = response.text().await.map_err(|e| e.to_string())?;
    let hits = leaderboard_of(&page);
    if hits.is_empty() {
        return Err("skills.sh's leaderboard could not be read: its page changed.".into());
    }
    Ok(hits)
}

/// The skills a leaderboard page carries (`{"source":…,"skillId":…}` in its escaped data), in order, each once.
fn leaderboard_of(page: &str) -> Vec<SkillHit> {
    const START: &str = r#"{\"source\":\""#;
    let mut seen = std::collections::HashSet::new();
    let mut hits = vec![];
    let mut rest = page;
    while let Some(at) = rest.find(START) {
        rest = &rest[at..];
        let Some(end) = rest.find('}') else { break };
        let object = rest[..=end].replace(r#"\""#, "\"");
        rest = &rest[end..];
        let Ok(mut hit) = serde_json::from_str::<SkillHit>(&object) else {
            continue;
        };
        hit.id = format!("{}/{}", hit.source, hit.skill_id);
        if seen.insert(hit.id.clone()) {
            hits.push(hit);
        }
    }
    hits
}

/// What the security scanners skills.sh runs said about a skill.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillAudit {
    /// The skill's page on skills.sh.
    pub url: String,
    pub audits: Vec<Audit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Audit {
    pub provider: String,
    pub slug: String,
    /// `pass`, `warn` or `fail`.
    pub status: String,
    #[serde(default)]
    pub summary: Option<String>,
    /// `NONE`, `SAFE`, `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`.
    #[serde(default)]
    pub risk_level: Option<String>,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub audited_at: Option<String>,
}

#[tauri::command]
pub async fn project_skills(store: State<'_, Store>, project_id: String) -> Result<ProjectSkills> {
    let project = project(&store, &project_id)?;
    let mut out = ProjectSkills {
        from: "none".to_owned(),
        repo: None,
        skills: Vec::new(),
        error: None,
    };
    let text = if let Some(dir) = &project.path {
        let file = PathBuf::from(dir).join(LOCK_FILE);
        let text = fs::read_to_string(&file).ok();
        if text.is_some() {
            out.from = "local".to_owned();
        }
        text
    } else {
        // No folder yet: the lock file of its first GitHub repository, to read only.
        let repo = project
            .services
            .iter()
            .filter_map(|s| s.repo.clone())
            .find(|r| r.provider == Provider::Github);
        match repo {
            Some(repo) => match remote_file(&repo, LOCK_FILE).await {
                Ok(text) => {
                    if text.is_some() {
                        out.from = "github".to_owned();
                        out.repo = Some(repo);
                    }
                    text
                }
                Err(e) => {
                    out.error = Some(e);
                    None
                }
            },
            None => None,
        }
    };
    if let Some(text) = text {
        match parse_lock(&text) {
            Some(skills) => out.skills = skills,
            None => out.error = Some(format!("{LOCK_FILE} could not be read.")),
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn search_skills(query: String) -> Result<Vec<SkillHit>> {
    #[derive(Deserialize)]
    struct Response {
        skills: Vec<SkillHit>,
    }
    let query = query.trim().to_owned();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let response = http()?
        .get(format!(
            "{SKILLS_SH}/api/search?q={}",
            encode(&query).replace('/', "%2F")
        ))
        .send()
        .await
        .map_err(|e| format!("skills.sh did not answer: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("skills.sh answered {}.", response.status()));
    }
    let body: Response = response
        .json()
        .await
        .map_err(|e| format!("skills.sh sent something unexpected: {e}"))?;
    Ok(body.skills)
}

#[tauri::command]
pub async fn skill_audit(source: String, skill: String) -> Result<SkillAudit> {
    #[derive(Deserialize)]
    struct Response {
        #[serde(default)]
        audits: Vec<Audit>,
    }
    let url = format!("{SKILLS_SH}/{}/{}", source, encode(&skill));
    let response = http()?
        .get(format!(
            "{SKILLS_SH}/api/v1/skills/audit/{}/{}",
            encode(&source),
            encode(&skill)
        ))
        .send()
        .await
        .map_err(|e| format!("skills.sh did not answer: {e}"))?;
    // A skill skills.sh has not scanned has no report.
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(SkillAudit {
            url,
            audits: Vec::new(),
        });
    }
    if !response.status().is_success() {
        return Err(format!("skills.sh answered {}.", response.status()));
    }
    let body: Response = response
        .json()
        .await
        .map_err(|e| format!("skills.sh sent something unexpected: {e}"))?;
    Ok(SkillAudit {
        url,
        audits: body.audits,
    })
}

/// Opens Terminal in the project's folder on `npx skills add <source> --skill <skill>`: the CLI asks which agents to
/// install it for and shows its own security check.
#[tauri::command]
pub fn add_skill(store: State<'_, Store>, project_id: String, source: String, skill: String) -> Result<()> {
    let dir = folder(&project(&store, &project_id)?)?;
    agents::run_in_terminal(
        &store.dir(),
        &dir,
        &npx()?,
        &["-y", "skills", "add", &source, "--skill", &skill],
    )
}

#[tauri::command]
pub fn remove_skill(store: State<'_, Store>, project_id: String, skill: String) -> Result<()> {
    let dir = folder(&project(&store, &project_id)?)?;
    agents::run_in_terminal(&store.dir(), &dir, &npx()?, &["-y", "skills", "remove", &skill])
}

pub(crate) fn project(store: &Store, id: &str) -> Result<Project> {
    store
        .read(|d| d.projects.iter().find(|p| p.id == id).cloned())
        .ok_or_else(crate::projects::not_found)
}

pub(crate) fn folder(project: &Project) -> Result<PathBuf> {
    let dir = project
        .path
        .as_ref()
        .map(PathBuf::from)
        .ok_or("Choose the project's folder first.")?;
    if dir.is_dir() {
        Ok(dir)
    } else {
        Err(format!("{} does not exist anymore.", dir.display()))
    }
}

fn npx() -> Result<PathBuf> {
    agents::find_program("npx").ok_or_else(|| "npx was not found: install Node.js to add skills.".to_owned())
}

pub(crate) fn http() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("ava-desktop")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())
}

/// Percent-encodes one path segment.
pub(crate) fn encode(segment: &str) -> String {
    segment
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b'/' => "/".to_owned(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// A file of the repository's default branch; `None` when it has none.
pub(crate) async fn remote_file(repo: &Repo, name: &str) -> Result<Option<String>> {
    #[derive(Deserialize)]
    struct File {
        content: String,
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let file: std::result::Result<File, String> =
        github::get(&client, &token, &format!("/repos/{}/contents/{name}", repo.path)).await;
    let Ok(file) = file else {
        return Ok(None);
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(file.content.replace('\n', ""))
        .map_err(|e| e.to_string())?;
    Ok(Some(String::from_utf8(bytes).map_err(|e| e.to_string())?))
}

fn parse_lock(text: &str) -> Option<Vec<LockedSkill>> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let skills = value.get("skills")?.as_object()?;
    let field = |entry: &serde_json::Value, key: &str| entry.get(key).and_then(|v| v.as_str()).map(str::to_owned);
    let mut out: Vec<LockedSkill> = skills
        .iter()
        .map(|(name, entry)| LockedSkill {
            name: name.clone(),
            source: field(entry, "source").unwrap_or_default(),
            source_type: field(entry, "sourceType").unwrap_or_default(),
            skill_path: field(entry, "skillPath"),
            commit: field(entry, "commit"),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_leaderboard_page() {
        let page = r#"x [{\"source\":\"vercel-labs/skills\",\"skillId\":\"find-skills\",\"name\":\"find-skills\",\"installs\":4740569,\"weeklyInstalls\":[1,2],\"isOfficial\":true},{\"source\":\"a/b\",\"skillId\":\"c\",\"name\":\"c\",\"installs\":9,\"installsYesterday\":0,\"change\":9}] then again {\"source\":\"a/b\",\"skillId\":\"c\",\"name\":\"c\",\"installs\":9}"#;
        let hits = leaderboard_of(page);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].id, "vercel-labs/skills/find-skills");
        assert!(hits[0].is_official);
        assert_eq!(hits[1].change, Some(9));
    }

    #[test]
    fn parses_a_lock_file() {
        let text = r#"{"skills":{"zeta":{"source":"a/b","sourceType":"github","skillPath":"skills/zeta/SKILL.md","commit":"abc"},"alpha":{"source":"c/d","sourceType":"github"}}}"#;
        let skills = parse_lock(text).unwrap();
        assert_eq!(
            skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["alpha", "zeta"]
        );
        assert_eq!(skills[1].skill_path.as_deref(), Some("skills/zeta/SKILL.md"));
        assert!(parse_lock("{}").is_none());
    }

    #[test]
    fn encodes_path_segments() {
        assert_eq!(encode("react:components"), "react%3Acomponents");
        assert_eq!(encode("vercel-labs/agent-skills"), "vercel-labs/agent-skills");
    }
}
