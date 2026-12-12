//! The workforce: bots, identities that do not depend on the agent running them (a Developer, a Reviewer…), the
//! project teams they join as members, and the messages members, Hermes and the user send each other.
//!
//! Bots are AVA's: an identity any agent can run (Claude Code, Codex…), and Hermes can run them too. A global bot lives
//! at AVA's root (`Data::workforce`) and is a member of every project, on unless the project turns it off; a private
//! bot lives in its project (`Team::bots`) and goes with it. A member references its bot, never copies it: editing the
//! bot changes every member, while each member keeps its runtime, its own instructions and its own memory in the vault.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::agents::AgentKind;
use crate::projects::{find, not_found, now, required, slug};
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// Messages kept per project: the oldest go first.
const MESSAGES_KEPT: usize = 500;

/// The faces the UI draws from a seed (`components/team/botFaces.tsx`).
pub const AVATAR_STYLES: &[&str] = &["bot", "face", "pixel", "shapes"];

/// The avatar of a bot shown as its emoji: every other bot has a face or a picture.
pub const EMOJI_AVATAR: &str = "emoji";

/// An uploaded avatar is a small picture (the UI makes it 128 px): this keeps `ava.json` small.
const AVATAR_MAX: usize = 400_000;

/// An identity, independent of the agent that runs it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub id: String,
    /// Its folder in the memory vault (`agents/<slug>/`), set once: renaming the bot keeps its memory.
    pub slug: String,
    pub name: String,
    /// One line: "Fullstack developer".
    #[serde(default)]
    pub role: String,
    /// An emoji on a tinted squircle, when it has no other avatar.
    #[serde(default)]
    pub emoji: String,
    /// Its face: `<style>:<seed>` for a face drawn by the UI from a seed (see `AVATAR_STYLES`), an uploaded image as
    /// a `data:image/…` URL, or `emoji` for its emoji. Empty or unknown, it gets a drawn face (`default_face`).
    #[serde(default)]
    pub avatar: String,
    /// One of the cover colours (`blue`, `teal`…).
    #[serde(default)]
    pub color: String,
    /// Markdown: who it is.
    #[serde(default)]
    pub description: String,
    /// Markdown: how it works, given to the agent that runs it.
    #[serde(default)]
    pub instructions: String,
    /// What it is good at: `TypeScript`, `code review`…
    #[serde(default)]
    pub skills: Vec<String>,
    /// The agents that may run it, the first by default.
    #[serde(default)]
    pub runtimes: Vec<AgentKind>,
    /// A model for its runtime (`opus`, `gpt-5.5`…); `None` keeps the runtime's own.
    #[serde(default)]
    pub model: Option<String>,
    pub created_at: u64,
}

/// How far a member goes without asking, when AVA starts it on its own (headless runs).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Autonomy {
    /// Asks before editing or running anything.
    #[default]
    Ask,
    /// Edits files in its session's folder; asks before commands.
    Edits,
    /// Edits and runs commands in its session's folder without asking.
    Full,
}

/// A bot in a project's team: the bot instance.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: String,
    pub bot_id: String,
    /// The agent that runs it here; `None`, the bot's first.
    #[serde(default)]
    pub runtime: Option<AgentKind>,
    /// A model for this project; `None`, the bot's.
    #[serde(default)]
    pub model: Option<String>,
    /// Markdown: what it must know in this project, on top of the bot's instructions.
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub autonomy: Autonomy,
    /// A disabled member keeps its memory and history, and AVA refuses its writes. A global bot is turned off in a
    /// project this way: it stays a member, so it is not added back.
    #[serde(default = "yes")]
    pub enabled: bool,
    pub created_at: u64,
}

fn yes() -> bool {
    true
}

/// A project's team: its private bots, the members (global or private bots) working on it, and the people tasks are
/// assigned to besides the user.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    #[serde(default)]
    pub bots: Vec<Bot>,
    #[serde(default)]
    pub members: Vec<Member>,
    #[serde(default)]
    pub people: Vec<crate::assignees::Person>,
}

/// AVA's own part of the workforce: the global bots and every project's messages.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workforce {
    #[serde(default)]
    pub bots: Vec<Bot>,
    #[serde(default)]
    pub messages: Vec<Message>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MessageKind {
    #[default]
    Message,
    /// Asks the recipient to review a task.
    Review,
    /// Hands a task over to the recipient.
    Handoff,
    /// The sender is stuck.
    Blocker,
    /// Gives the recipient a task to do.
    Delegation,
    /// What came out of a task.
    Result,
}

/// A message in a project, kept and shown in AVA.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub project_id: String,
    pub at: u64,
    /// A member's id, `hermes` or `you`.
    pub from: String,
    /// `member:<id>`, `bot:<id>` (every member of that bot), `team`, `hermes` or `you`.
    pub to: String,
    #[serde(default)]
    pub kind: MessageKind,
    #[serde(default)]
    pub task_id: Option<String>,
    /// Markdown.
    pub body: String,
    /// Who has read it: member ids, `hermes`, `you`.
    #[serde(default)]
    pub read_by: Vec<String>,
}

/// A bot as the UI or an agent sends it: no id makes a new one.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub emoji: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub runtimes: Vec<AgentKind>,
    #[serde(default)]
    pub model: Option<String>,
}

/// A member's editable fields.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberFields {
    pub id: String,
    #[serde(default)]
    pub runtime: Option<AgentKind>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub autonomy: Autonomy,
    pub enabled: bool,
}

/// Who `hermes` and `you` are in messages and activity.
pub const HERMES: &str = "hermes";
pub const YOU: &str = "you";
/// The project's orchestrator session: the agent on main that leads the project's board and team.
pub const ORCHESTRATOR: &str = "orchestrator";

// ---- Reading -------------------------------------------------------------------------------------------------------

/// A bot a project may use: its private ones, then the global ones.
pub(crate) fn bot<'a>(data: &'a Data, project: &'a Project, bot_id: &str) -> Option<&'a Bot> {
    project
        .team
        .bots
        .iter()
        .chain(&data.workforce.bots)
        .find(|b| b.id == bot_id)
}

/// A bot by id, slug or name (case aside), among the project's private bots and the global ones.
pub(crate) fn find_bot<'a>(data: &'a Data, project: Option<&'a Project>, key: &str) -> Option<&'a Bot> {
    let key = key.trim();
    let private = project.map(|p| p.team.bots.as_slice()).unwrap_or_default();
    private
        .iter()
        .chain(&data.workforce.bots)
        .find(|b| b.id == key || b.slug == key || b.name.eq_ignore_ascii_case(key))
}

/// A project's member by its id, or by its bot's id, slug or name.
pub(crate) fn find_member<'a>(data: &'a Data, project: &'a Project, key: &str) -> Option<&'a Member> {
    let key = key.trim().trim_start_matches("member:");
    project.team.members.iter().find(|m| m.id == key).or_else(|| {
        let bot = find_bot(data, Some(project), key)?;
        project.team.members.iter().find(|m| m.bot_id == bot.id)
    })
}

/// The agent a member runs on.
pub(crate) fn runtime(member: &Member, bot: Option<&Bot>) -> AgentKind {
    member
        .runtime
        .or_else(|| bot.and_then(|b| b.runtimes.first().copied()))
        .unwrap_or(AgentKind::Claude)
}

/// The name shown for a member, Hermes or the user, in activity logs and messages.
pub(crate) fn display_name(data: &Data, project: &Project, who: &str) -> String {
    match who {
        HERMES => "Hermes".into(),
        ORCHESTRATOR => "Orchestrator".into(),
        YOU => "You".into(),
        id => project
            .team
            .members
            .iter()
            .find(|m| m.id == id)
            .and_then(|m| bot(data, project, &m.bot_id))
            .map_or_else(|| "An agent".into(), |b| b.name.clone()),
    }
}

/// Whether a message is for this member (directly, through its bot, or to the whole team from someone else).
pub(crate) fn is_for(message: &Message, member: &Member) -> bool {
    message.to == format!("member:{}", member.id)
        || message.to == format!("bot:{}", member.bot_id)
        || (message.to == "team" && message.from != member.id)
}

// ---- Changing ------------------------------------------------------------------------------------------------------

fn clean(input: BotInput) -> Result<BotInput> {
    let name = required(input.name, "bot name")?;
    let mut skills: Vec<String> = Vec::new();
    for skill in input.skills {
        let skill = skill.trim().to_owned();
        if !skill.is_empty() && !skills.iter().any(|s| s.eq_ignore_ascii_case(&skill)) {
            skills.push(skill);
        }
    }
    let mut runtimes: Vec<AgentKind> = Vec::new();
    for kind in input.runtimes {
        if !runtimes.contains(&kind) {
            runtimes.push(kind);
        }
    }
    if runtimes.is_empty() {
        runtimes.push(AgentKind::Claude);
    }
    let avatar = input.avatar.trim().to_owned();
    if !avatar.is_empty() && !valid_avatar(&avatar) {
        return Err("This avatar is not one AVA can show: pick a face, an emoji or an image.".into());
    }
    if avatar.len() > AVATAR_MAX {
        return Err("This image is too large for an avatar.".into());
    }
    Ok(BotInput {
        id: input.id,
        name,
        role: input.role.trim().to_owned(),
        emoji: input.emoji.trim().to_owned(),
        avatar,
        color: input.color.trim().to_owned(),
        description: input.description.trim().to_owned(),
        instructions: input.instructions.trim().to_owned(),
        skills,
        runtimes,
        model: input.model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty()),
    })
}

/// A face AVA can draw, a picture, or the emoji.
fn valid_avatar(avatar: &str) -> bool {
    let drawn = avatar
        .split_once(':')
        .is_some_and(|(style, seed)| AVATAR_STYLES.contains(&style) && !seed.is_empty() && seed.len() <= 64);
    let image = avatar.starts_with("data:image/") && avatar.contains(";base64,");
    drawn || image || avatar == EMOJI_AVATAR
}

/// The robot face a bot gets when it has none: drawn from `key` (its id), so it stays the same on every load.
pub(crate) fn default_face(key: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in key.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    let mut seed = String::new();
    for _ in 0..6 {
        seed.push(char::from_digit(hash % 36, 36).unwrap_or('a'));
        hash /= 36;
    }
    format!("bot:{seed}")
}

/// Gives every bot without an avatar it can show (older files: an emoji only, or nothing) its drawn face. Run when AVA
/// loads its data; the faces are written with the next save. The number of bots changed.
pub(crate) fn backfill_avatars(data: &mut Data) -> usize {
    let mut changed = 0;
    let bots = data
        .workforce
        .bots
        .iter_mut()
        .chain(data.projects.iter_mut().flat_map(|p| p.team.bots.iter_mut()));
    for bot in bots {
        if !valid_avatar(bot.avatar.trim()) || bot.avatar.len() > AVATAR_MAX {
            bot.avatar = default_face(if bot.id.is_empty() { &bot.name } else { &bot.id });
            changed += 1;
        }
    }
    changed
}

/// Every bot's slug, global and private, so a new one takes a free folder in the vault.
fn slugs(data: &Data) -> Vec<String> {
    data.workforce
        .bots
        .iter()
        .chain(data.projects.iter().flat_map(|p| &p.team.bots))
        .map(|b| b.slug.clone())
        .collect()
}

fn free_slug(taken: &[String], name: &str) -> String {
    let stem = match slug(name) {
        s if s.is_empty() => "bot".to_owned(),
        // `hermes` is the orchestrator's own folder.
        s if s == HERMES => "hermes-bot".to_owned(),
        s => s,
    };
    (1..)
        .map(|i| if i == 1 { stem.clone() } else { format!("{stem}-{i}") })
        .find(|s| !taken.contains(s))
        .unwrap_or(stem)
}

/// Creates or changes a bot: global when `project_id` is `None`, else private to that project.
pub(crate) fn save(data: &mut Data, project_id: Option<&str>, input: BotInput) -> Result<Bot> {
    let input = clean(input)?;
    let taken = slugs(data);
    let list = match project_id {
        Some(id) => &mut find(data, id)?.team.bots,
        None => &mut data.workforce.bots,
    };
    if let Some(id) = input.id.as_deref().filter(|id| !id.is_empty()) {
        let bot = list
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or("This bot is gone, or belongs elsewhere.")?;
        bot.name = input.name;
        bot.role = input.role;
        bot.emoji = input.emoji;
        if !input.avatar.is_empty() {
            bot.avatar = input.avatar;
        }
        bot.color = input.color;
        bot.description = input.description;
        bot.instructions = input.instructions;
        bot.skills = input.skills;
        bot.runtimes = input.runtimes;
        bot.model = input.model;
        return Ok(bot.clone());
    }
    let id = Uuid::new_v4().to_string();
    let avatar = if input.avatar.is_empty() {
        default_face(&id)
    } else {
        input.avatar
    };
    let bot = Bot {
        slug: free_slug(&taken, &input.name),
        name: input.name,
        role: input.role,
        emoji: input.emoji,
        avatar,
        id,
        color: input.color,
        description: input.description,
        instructions: input.instructions,
        skills: input.skills,
        runtimes: input.runtimes,
        model: input.model,
        created_at: now(),
    };
    list.push(bot.clone());
    if project_id.is_none() {
        join_globals(data);
    }
    Ok(bot)
}

/// Makes every global bot a member of every project, on, unless it already is one (on or turned off). Run when AVA
/// loads its data, so older projects get them, and when a project or a global bot is made. The projects it changed.
pub(crate) fn join_globals(data: &mut Data) -> Vec<String> {
    let globals: Vec<String> = data.workforce.bots.iter().map(|b| b.id.clone()).collect();
    let mut changed = Vec::new();
    for project in &mut data.projects {
        for bot_id in &globals {
            if project.team.members.iter().any(|m| &m.bot_id == bot_id) {
                continue;
            }
            project.team.members.push(Member {
                id: Uuid::new_v4().to_string(),
                bot_id: bot_id.clone(),
                runtime: None,
                model: None,
                instructions: String::new(),
                autonomy: Autonomy::default(),
                enabled: true,
                created_at: now(),
            });
            if !changed.contains(&project.id) {
                changed.push(project.id.clone());
            }
        }
    }
    changed
}

/// Deletes a bot, and its members wherever it works: their tasks go back to nobody, their memory stays in the vault.
/// The projects whose team changed.
pub(crate) fn remove_bot(data: &mut Data, project_id: Option<&str>, bot_id: &str) -> Result<Vec<String>> {
    let list = match project_id {
        Some(id) => &mut find(data, id)?.team.bots,
        None => &mut data.workforce.bots,
    };
    let before = list.len();
    list.retain(|b| b.id != bot_id);
    if list.len() == before {
        return Err(not_found());
    }
    let mut changed = Vec::new();
    for project in &mut data.projects {
        let gone: Vec<String> = project
            .team
            .members
            .iter()
            .filter(|m| m.bot_id == bot_id)
            .map(|m| m.id.clone())
            .collect();
        for member in &gone {
            take_out(project, member);
        }
        if !gone.is_empty() {
            changed.push(project.id.clone());
        }
    }
    Ok(changed)
}

/// Adds a bot to a project's team: one member per bot.
pub(crate) fn add(data: &mut Data, project_id: &str, bot_id: &str, runtime: Option<AgentKind>) -> Result<Member> {
    let index = data
        .projects
        .iter()
        .position(|p| p.id == project_id)
        .ok_or_else(not_found)?;
    let project = &data.projects[index];
    let bot = bot(data, project, bot_id).ok_or("This bot is not available to this project.")?;
    if let Some(at) = project.team.members.iter().position(|m| m.bot_id == bot_id) {
        if project.team.members[at].enabled {
            return Err(format!("{} is already in the team.", bot.name));
        }
        // A bot turned off here is turned back on.
        let member = &mut data.projects[index].team.members[at];
        member.enabled = true;
        return Ok(member.clone());
    }
    if let Some(kind) = runtime
        && !bot.runtimes.contains(&kind)
    {
        return Err(format!("{} does not run on {}.", bot.name, kind.name()));
    }
    let member = Member {
        id: Uuid::new_v4().to_string(),
        bot_id: bot_id.to_owned(),
        runtime,
        model: None,
        instructions: String::new(),
        autonomy: Autonomy::default(),
        enabled: true,
        created_at: now(),
    };
    data.projects[index].team.members.push(member.clone());
    Ok(member)
}

pub(crate) fn update_member(data: &mut Data, project_id: &str, fields: MemberFields) -> Result<Member> {
    let index = data
        .projects
        .iter()
        .position(|p| p.id == project_id)
        .ok_or_else(not_found)?;
    let project = &data.projects[index];
    let member = project
        .team
        .members
        .iter()
        .find(|m| m.id == fields.id)
        .ok_or("This member is not in the team anymore.")?;
    let bot = bot(data, project, &member.bot_id);
    if let (Some(kind), Some(bot)) = (fields.runtime, bot)
        && !bot.runtimes.contains(&kind)
    {
        return Err(format!("{} does not run on {}.", bot.name, kind.name()));
    }
    let member = data.projects[index]
        .team
        .members
        .iter_mut()
        .find(|m| m.id == fields.id)
        .ok_or_else(not_found)?;
    member.runtime = fields.runtime;
    member.model = fields.model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty());
    member.instructions = fields.instructions.trim().to_owned();
    member.autonomy = fields.autonomy;
    member.enabled = fields.enabled;
    Ok(member.clone())
}

/// Takes a member out of the team; its tasks go back to nobody, its memory folder stays in the vault. A global bot's
/// member is turned off instead, as every project has its global bots: `true` when that is what happened.
pub(crate) fn remove_member(data: &mut Data, project_id: &str, member_id: &str) -> Result<bool> {
    let globals: Vec<String> = data.workforce.bots.iter().map(|b| b.id.clone()).collect();
    let project = find(data, project_id)?;
    let member = project
        .team
        .members
        .iter_mut()
        .find(|m| m.id == member_id)
        .ok_or_else(not_found)?;
    if globals.contains(&member.bot_id) {
        member.enabled = false;
        return Ok(true);
    }
    take_out(project, member_id);
    Ok(false)
}

fn take_out(project: &mut Project, member_id: &str) {
    project.team.members.retain(|m| m.id != member_id);
    for task in &mut project.tasks {
        task.assignees.retain(|a| a != member_id);
    }
    for session in &mut project.sessions {
        if session.member_id.as_deref() == Some(member_id) {
            session.member_id = None;
        }
    }
}

/// Checks a recipient against the project: `you`, `hermes`, `team`, `member:<id>` or `bot:<id>`. A bare member id, or a
/// bot's id, slug or name, is read as that member, or as every member of that bot.
pub(crate) fn recipient(data: &Data, project: &Project, to: &str) -> Result<String> {
    let to = to.trim();
    match to {
        YOU | "user" => return Ok(YOU.into()),
        HERMES => return Ok(HERMES.into()),
        ORCHESTRATOR => return Ok(ORCHESTRATOR.into()),
        "team" | "all" => return Ok("team".into()),
        _ => {}
    }
    if let Some(id) = to.strip_prefix("bot:") {
        let bot = find_bot(data, Some(project), id).ok_or("No bot is called that.")?;
        return Ok(format!("bot:{}", bot.id));
    }
    find_member(data, project, to)
        .map(|m| format!("member:{}", m.id))
        .ok_or_else(|| format!("{to} is not in {}'s team: see list_team.", project.name))
}

/// Adds a message to the project, keeping the last `MESSAGES_KEPT`.
pub(crate) fn post(
    data: &mut Data,
    project_id: &str,
    from: &str,
    to: &str,
    kind: MessageKind,
    task_id: Option<String>,
    body: &str,
) -> Result<Message> {
    let body = required(body.to_owned(), "message")?;
    let project = data
        .projects
        .iter()
        .find(|p| p.id == project_id)
        .ok_or_else(not_found)?;
    let to = recipient(data, project, to)?;
    if let Some(task) = &task_id
        && !project.tasks.iter().any(|t| &t.id == task)
    {
        return Err("No task has this id.".into());
    }
    let message = Message {
        id: Uuid::new_v4().to_string(),
        project_id: project_id.to_owned(),
        at: now(),
        from: from.to_owned(),
        to,
        kind,
        task_id,
        body: body.trim().to_owned(),
        read_by: vec![from.to_owned()],
    };
    let messages = &mut data.workforce.messages;
    messages.push(message.clone());
    let count = messages.iter().filter(|m| m.project_id == project_id).count();
    if count > MESSAGES_KEPT {
        let mut extra = count - MESSAGES_KEPT;
        messages.retain(|m| {
            if extra > 0 && m.project_id == project_id {
                extra -= 1;
                false
            } else {
                true
            }
        });
    }
    Ok(message)
}

// ---- Identity ------------------------------------------------------------------------------------------------------

/// Where a member's memory lives in the vault, made when missing.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberMemory {
    pub vault: PathBuf,
    /// `agents/<bot>/`, shared by every member of a global bot; `None` for a private bot.
    pub bot: Option<PathBuf>,
    /// `projects/<project>/`.
    pub project: PathBuf,
    /// `projects/<project>/agents/<bot>/`, this member's own.
    pub member: PathBuf,
}

impl MemberMemory {
    /// The folders the agent may reach: its own levels, and the vault's shared ones.
    pub(crate) fn folders(&self) -> Vec<PathBuf> {
        let mut out = vec![self.member.clone(), self.project.clone()];
        out.extend(self.bot.clone());
        for shared in ["shared", "journal", "inbox"] {
            out.push(self.vault.join(shared));
        }
        out
    }
}

/// What a member is told when it starts: who it is, its team, how it works with AVA, and its memory.
pub(crate) fn identity(data: &Data, project: &Project, member: &Member, memory: Option<&MemberMemory>) -> String {
    let bot = bot(data, project, &member.bot_id);
    let name = bot.map_or("an agent", |b| b.name.as_str());
    let mut out = format!("You are {name}");
    if let Some(role) = bot.map(|b| b.role.as_str()).filter(|r| !r.is_empty()) {
        out.push_str(&format!(", {role}"));
    }
    out.push_str(&format!(
        ", a member of the team of the project {} in AVA Code. Your member id is {}: AVA's boards MCP server \
         (ava-boards) knows you by it.\n",
        project.name, member.id
    ));
    if let Some(text) = bot.map(|b| b.description.trim()).filter(|t| !t.is_empty()) {
        out.push_str(&format!("\n## Who you are\n\n{text}\n"));
    }
    if let Some(skills) = bot.filter(|b| !b.skills.is_empty()).map(|b| b.skills.join(", ")) {
        out.push_str(&format!("\nYour skills: {skills}.\n"));
    }
    if let Some(text) = bot.map(|b| b.instructions.trim()).filter(|t| !t.is_empty()) {
        out.push_str(&format!("\n## How you work\n\n{text}\n"));
    }
    if !member.instructions.trim().is_empty() {
        out.push_str(&format!("\n## In {}\n\n{}\n", project.name, member.instructions.trim()));
    }
    out.push_str("\n## Your team\n\n");
    for other in &project.team.members {
        let other_bot = self::bot(data, project, &other.bot_id);
        let mut line = format!(
            "- {} ({}), member {}, on {}",
            other_bot.map_or("?", |b| b.name.as_str()),
            other_bot.map_or("", |b| b.role.as_str()),
            other.id,
            runtime(other, other_bot).name()
        );
        if other.id != member.id && !other.enabled {
            // Turned off in this project: not someone to work with.
            continue;
        }
        if other.id == member.id {
            line.push_str(": you");
        }
        out.push_str(&line);
        out.push('\n');
    }
    out.push_str("- Hermes, the orchestrator (`hermes`), and the user (`you`) review and decide.\n");
    out.push_str(
        "\n## How the team works\n\n\
         The project's board in AVA (the ava-boards server) is the team's shared state: the tasks, who holds each \
         one, and the messages between members, Hermes and the user, who reads them too. Hold a task on the board \
         before working on it, so no one else does the same work, and keep its status true as you go. Messages can \
         arrive while you work: read them between pieces of work.\n\n\
         A task is finished when it does what its description asks and the project's own checks pass; then send its \
         result, which puts it in the user's review. Moving it to done, merging and pushing are the user's: commit in \
         this session's folder, a git worktree on a branch of its own, and leave branches and remotes alone.\n\n\
         Give a piece of work to another member only when it can go on in parallel and they can do it without your \
         context; otherwise do it yourself. When you are stuck, need a decision, or something in the environment is \
         wrong (a missing file, a credential that fails, a tool that fails silently), say so as a blocker, after \
         trying what you can: run it and read the error.\n",
    );
    if let Some(memory) = memory {
        let path = |p: &std::path::Path| p.display().to_string();
        out.push_str(&format!(
            "\n## Memory\n\nYour memory is in the Obsidian vault {} (rules in its AGENTS.md; everything you write there \
             is in English):\n\
             - Your own memory, for this project only: {} (MEMORY.md is its index, notes/, journal/). Read its index \
             first.\n\
             - The project's memory, shared by its team: {} (read MEMORY.md; write notes/ and one line per notable \
             action in log/YYYY-MM-DD.md).\n",
            path(&memory.vault),
            path(&memory.member),
            path(&memory.project),
        ));
        if let Some(global) = &memory.bot {
            out.push_str(&format!(
                "- {name}'s memory, shared by every project you work in: {}. Only lessons that hold in any project \
                 go there, never a project's details.\n",
                path(global)
            ));
        }
        out.push_str(
            "- Write only in the folders above; other members' memory is yours to read.\n\
             - A fact true for every project: a proposal in inbox/.\n",
        );
    }
    out
}

// ---- Commands ------------------------------------------------------------------------------------------------------

/// The global bots.
#[tauri::command]
pub fn list_bots(store: State<'_, Store>) -> Vec<Bot> {
    store.read(|d| d.workforce.bots.clone())
}

/// Creates or changes a global bot; the global bots as they now are. A new one joins every project.
#[tauri::command]
pub fn save_bot(app: AppHandle, store: State<'_, Store>, bot: BotInput) -> Result<Vec<Bot>> {
    let new = bot.id.as_deref().is_none_or(str::is_empty);
    let (bots, changed) = store.write(|d| {
        save(d, None, bot)?;
        let changed: Vec<Project> = if new { d.projects.clone() } else { Vec::new() };
        Ok((d.workforce.bots.clone(), changed))
    })?;
    projects_changed(&app, &changed);
    workforce_changed(&app);
    Ok(bots)
}

/// Deletes a global bot, and its members in every project.
#[tauri::command]
pub fn delete_bot(app: AppHandle, store: State<'_, Store>, bot_id: String) -> Result<Vec<Bot>> {
    let (bots, changed) = store.write(|d| {
        let ids = remove_bot(d, None, &bot_id)?;
        let changed: Vec<Project> = d.projects.iter().filter(|p| ids.contains(&p.id)).cloned().collect();
        Ok((d.workforce.bots.clone(), changed))
    })?;
    projects_changed(&app, &changed);
    workforce_changed(&app);
    Ok(bots)
}

/// Creates or changes a bot private to the project.
#[tauri::command]
pub fn save_project_bot(store: State<'_, Store>, project_id: String, bot: BotInput) -> Result<Project> {
    store.write(|d| {
        save(d, Some(&project_id), bot)?;
        Ok(find(d, &project_id)?.clone())
    })
}

#[tauri::command]
pub fn delete_project_bot(store: State<'_, Store>, project_id: String, bot_id: String) -> Result<Project> {
    store.write(|d| {
        remove_bot(d, Some(&project_id), &bot_id)?;
        Ok(find(d, &project_id)?.clone())
    })
}

#[tauri::command]
pub fn add_member(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    bot_id: String,
    runtime: Option<AgentKind>,
) -> Result<Project> {
    let project = store.write(|d| {
        add(d, &project_id, &bot_id, runtime)?;
        Ok(find(d, &project_id)?.clone())
    })?;
    memory_for_all(&app, &store, &project);
    Ok(project)
}

#[tauri::command]
pub fn save_member(store: State<'_, Store>, project_id: String, member: MemberFields) -> Result<Project> {
    store.write(|d| {
        update_member(d, &project_id, member)?;
        Ok(find(d, &project_id)?.clone())
    })
}

/// Takes a member out of the team, or turns a global bot off in the project.
#[tauri::command]
pub fn delete_member(store: State<'_, Store>, project_id: String, member_id: String) -> Result<Project> {
    store.write(|d| {
        remove_member(d, &project_id, &member_id)?;
        Ok(find(d, &project_id)?.clone())
    })
}

/// A project's messages, oldest first.
#[tauri::command]
pub fn project_messages(store: State<'_, Store>, project_id: String) -> Vec<Message> {
    store.read(|d| {
        d.workforce
            .messages
            .iter()
            .filter(|m| m.project_id == project_id)
            .cloned()
            .collect()
    })
}

/// The user writes to a member, a bot's members, the team or Hermes.
#[tauri::command]
pub fn send_message(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    to: String,
    body: String,
    task_id: Option<String>,
) -> Result<Vec<Message>> {
    let message = store.write(|d| post(d, &project_id, YOU, &to, MessageKind::Message, task_id, &body))?;
    told(&app, &message);
    Ok(project_messages(store, project_id))
}

/// The user has seen the project's messages.
#[tauri::command]
pub fn read_messages(store: State<'_, Store>, project_id: String) -> Result<()> {
    store.write(|d| {
        for message in d.workforce.messages.iter_mut().filter(|m| m.project_id == project_id) {
            if !message.read_by.iter().any(|r| r == YOU) {
                message.read_by.push(YOU.into());
            }
        }
        Ok(())
    })
}

/// Where a member's memory is, made when missing; `None` without a vault.
#[tauri::command]
pub fn member_memory(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    member_id: String,
) -> Option<MemberMemory> {
    memory_of(&app, &store, &project_id, &member_id)
}

pub(crate) fn memory_of(app: &AppHandle, store: &Store, project_id: &str, member_id: &str) -> Option<MemberMemory> {
    let settings = app.try_state::<crate::user_settings::SettingsPath>()?;
    let (name, slug, global) = store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == project_id)?;
        let member = project.team.members.iter().find(|m| m.id == member_id)?;
        let bot = bot(d, project, &member.bot_id)?;
        let global = d.workforce.bots.iter().any(|b| b.id == bot.id);
        Some((project.name.clone(), bot.slug.clone(), global))
    })?;
    crate::memory::member_memory(&settings.0, &name, &slug, global)
}

/// Every member's folders in the vault, after the team changed.
fn memory_for_all(app: &AppHandle, store: &Store, project: &Project) {
    for member in &project.team.members {
        let _ = memory_of(app, store, &project.id, &member.id);
    }
}

pub(crate) fn workforce_changed(app: &AppHandle) {
    let _ = app.emit("workforce-changed", ());
}

/// Projects whose team changed outside their own view: the UI replaces them.
fn projects_changed(app: &AppHandle, projects: &[Project]) {
    for project in projects {
        let _ = app.emit("project-changed", project);
    }
}

/// A message was posted: the UI hears of it, and the event stream records it.
pub(crate) fn told(app: &AppHandle, message: &Message) {
    let _ = app.emit("message-posted", message);
    let kind = match message.kind {
        MessageKind::Blocker => "blocked",
        MessageKind::Review => "reviewRequested",
        MessageKind::Handoff => "handoff",
        MessageKind::Delegation => "delegated",
        MessageKind::Result => "result",
        MessageKind::Message => "message",
    };
    let member =
        (message.from != YOU && message.from != HERMES && message.from != ORCHESTRATOR).then(|| message.from.clone());
    let mut detail: String = message.body.chars().take(140).collect();
    if detail.len() < message.body.len() {
        detail.push('…');
    }
    crate::events::record(
        app,
        crate::events::NewEvent {
            project_id: Some(message.project_id.clone()),
            member_id: member,
            kind: kind.into(),
            detail: Some(detail),
            task_id: message.task_id.clone(),
            to: Some(message.to.clone()),
            ..Default::default()
        },
    );
}

// ---- Import from Hermes --------------------------------------------------------------------------------------------

/// A bot found in a Hermes install or an old Hermes project: one of its profiles, read from its `SOUL.md`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundBot {
    pub bot: BotInput,
    /// Where it was found: `ava-hermes · profiles/backend`.
    pub source: String,
    /// Why it is not ticked at first: already in AVA, or Hermes's own role.
    pub note: Option<String>,
}

/// Profiles that are Hermes itself, the orchestrator, rather than a bot it leads.
const LEADS: &[&str] = &["default", "orchestrator", "hermes"];

/// The colours an imported bot gets, one per name.
const IMPORT_COLORS: &[&str] = &["blue", "teal", "green", "yellow", "orange", "red", "pink", "purple"];

/// Reads a profile's `SOUL.md`: a front matter (`name`, `description`), a `# Name: Role` title, then how it works.
fn from_soul(text: &str, folder: &str) -> Option<BotInput> {
    let text = text.replace("\r\n", "\n");
    let (front, body) = match text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---")) {
        Some((front, body)) => (front, body.trim_start_matches('-').trim()),
        None => ("", text.trim()),
    };
    let field = |key: &str| {
        front.lines().find_map(|line| {
            let (k, v) = line.split_once(':')?;
            let v = v.trim().trim_matches(['"', '\'']).trim();
            (k.trim() == key && !v.is_empty()).then(|| v.to_owned())
        })
    };
    let title = body.lines().find_map(|l| l.strip_prefix("# ")).map(str::trim);
    let (title_name, title_role) = match title.and_then(|t| t.split_once(':')) {
        Some((n, r)) => (Some(n.trim()), Some(r.trim())),
        None => (title, None),
    };
    let description = field("description").unwrap_or_default();
    let name = field("name")
        .or_else(|| title_name.filter(|n| !n.is_empty()).map(str::to_owned))
        .unwrap_or_else(|| {
            let mut name: Vec<char> = folder.replace(['-', '_'], " ").chars().collect();
            if let Some(first) = name.first_mut() {
                *first = first.to_ascii_uppercase();
            }
            name.into_iter().collect()
        });
    let role = title_role
        .filter(|r| !r.is_empty())
        .map(str::to_owned)
        .or_else(|| description.split('.').next().map(|r| r.trim().to_owned()))
        .map(|r| {
            let mut chars = r.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().chain(chars).collect())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let instructions: String = body
        .lines()
        .skip_while(|l| l.trim().is_empty())
        .enumerate()
        .filter(|(i, l)| !(*i == 0 && l.starts_with("# ")))
        .map(|(_, l)| l)
        .collect::<Vec<_>>()
        .join("\n");
    if name.trim().is_empty() || (instructions.trim().is_empty() && description.is_empty()) {
        return None;
    }
    let hash = name
        .bytes()
        .fold(0usize, |h, b| h.wrapping_mul(31).wrapping_add(b as usize));
    Some(BotInput {
        id: None,
        avatar: format!("face:{}", slug(&name)),
        color: IMPORT_COLORS[hash % IMPORT_COLORS.len()].to_owned(),
        name,
        role,
        emoji: String::new(),
        description,
        instructions: instructions.trim().to_owned(),
        skills: Vec::new(),
        runtimes: vec![AgentKind::Claude, AgentKind::Codex],
        model: None,
    })
}

/// A `SOUL.md` found: its folder's name, its text, and where it was.
type Soul = (String, String, String);

/// The profiles under `root`: `*/SOUL.md` in it, and in its `agents/`, `profiles/` and `obsidian/agents/` folders.
fn souls_in(root: &std::path::Path, label: &str, out: &mut Vec<Soul>) {
    for sub in ["", "agents", "profiles", "obsidian/agents", "vault/agents"] {
        let dir = if sub.is_empty() {
            root.to_path_buf()
        } else {
            root.join(sub)
        };
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut folders: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        folders.sort();
        for folder in folders {
            let Ok(text) = std::fs::read_to_string(folder.join("SOUL.md")) else {
                continue;
            };
            let name = folder
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let at = if sub.is_empty() {
                name.clone()
            } else {
                format!("{sub}/{name}")
            };
            out.push((name, text, format!("{label} · {at}")));
        }
    }
}

/// The profiles of the Hermes containers running in Docker, read with `cat`: nothing in them changes.
fn docker_souls() -> Vec<Soul> {
    let Ok(list) = crate::docker::docker(&["ps", "--format", "{{.Names}}\t{{.Image}}"]) else {
        return Vec::new();
    };
    let script = r#"for f in /opt/data/profiles/*/SOUL.md; do [ -f "$f" ] && printf '\n@@ava-soul %s\n' "$f" && cat "$f"; done; true"#;
    let mut out = Vec::new();
    for (name, image) in list.lines().filter_map(|l| l.split_once('\t')) {
        if !image.contains("hermes") {
            continue;
        }
        let Ok(text) = crate::docker::docker(&["exec", name, "sh", "-c", script]) else {
            continue;
        };
        for chunk in text.split("\n@@ava-soul ").skip(1) {
            let (path, soul) = chunk.split_once('\n').unwrap_or((chunk, ""));
            let folder = path.trim_end_matches("/SOUL.md").rsplit('/').next().unwrap_or_default();
            out.push((
                folder.to_owned(),
                soul.to_owned(),
                format!("{name} · profiles/{folder}"),
            ));
        }
    }
    out
}

/// The bots in what was found, once each, with why some are not ticked at first.
fn found(souls: Vec<Soul>, known: &[String]) -> Vec<FoundBot> {
    let mut out: Vec<FoundBot> = Vec::new();
    for (folder, text, source) in souls {
        let Some(bot) = from_soul(&text, &folder) else { continue };
        if out.iter().any(|f| f.bot.name.eq_ignore_ascii_case(&bot.name)) {
            continue;
        }
        let note = if known.iter().any(|k| k.eq_ignore_ascii_case(&bot.name)) {
            Some("Already in AVA".to_owned())
        } else if LEADS.contains(&folder.as_str()) {
            Some("Hermes’s own role: Hermes leads the bots".to_owned())
        } else {
            None
        };
        out.push(FoundBot { bot, source, note });
    }
    out
}

/// The bots Hermes knows: the profiles of the Hermes containers in Docker, of `~/.hermes` and of the memory vault; or,
/// with `pick`, of a folder the user chooses (an old Hermes project, its vault). `None` when the choice is cancelled.
#[tauri::command]
pub async fn find_hermes_bots(app: AppHandle, pick: bool) -> Result<Option<Vec<FoundBot>>> {
    let vault = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|s| crate::memory::vault(&s.0));
    let known: Vec<String> = app
        .state::<Store>()
        .read(|d| d.workforce.bots.iter().map(|b| b.name.clone()).collect());
    crate::github::blocking(move || {
        let mut souls = Vec::new();
        if pick {
            let Some(folder) = crate::folders::choose_folder(&crate::folders::default_root()) else {
                return Ok(None);
            };
            let folder = PathBuf::from(folder);
            let label = folder
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            souls_in(&folder, &label, &mut souls);
        } else {
            souls.extend(docker_souls());
            souls_in(&crate::agents::home().join(".hermes"), "~/.hermes", &mut souls);
            if let Some(vault) = vault {
                souls_in(&vault, "Vault", &mut souls);
            }
        }
        Ok(Some(found(souls, &known)))
    })
    .await
}

/// Adds the bots the user ticked as global bots: each joins every project.
#[tauri::command]
pub fn import_bots(app: AppHandle, store: State<'_, Store>, bots: Vec<BotInput>) -> Result<Vec<Bot>> {
    let (list, changed) = store.write(|d| {
        for bot in bots {
            save(d, None, BotInput { id: None, ..bot })?;
        }
        Ok((d.workforce.bots.clone(), d.projects.clone()))
    })?;
    projects_changed(&app, &changed);
    workforce_changed(&app);
    Ok(list)
}

// ---- Avatars drawn by Codex ----------------------------------------------------------------------------------------

/// Image generation takes about a minute; past this, Codex is stopped.
const DRAW_TIMEOUT: Duration = Duration::from_secs(300);

/// The largest picture read back from Codex: the UI makes it 128 px.
const DRAWN_MAX: u64 = 25_000_000;

/// What Codex is asked: a square avatar for the bot, saved where AVA reads it back.
fn draw_prompt(name: &str, role: &str) -> String {
    let who = if role.is_empty() {
        format!("\"{name}\"")
    } else {
        format!("\"{name}\", whose role is \"{role}\"")
    };
    format!(
        "Create a square avatar image for a software team bot named {who}. Use your image generation tool: a \
         friendly, simple flat illustration, one character or emblem centred, on a plain soft background, no text, \
         no letters, no border. Save the final image as {DRAWN_FILE} in the current directory (copy it here if your \
         tool saved it elsewhere). Change nothing else. Reply with the file's path only."
    )
}

const DRAWN_FILE: &str = "avatar.png";

/// The picture Codex left in `dir`: `avatar.png`, else the first image there, with its type.
fn drawn_picture(dir: &Path) -> Option<(&'static str, PathBuf)> {
    let kind = |path: &Path| match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    };
    let named = dir.join(DRAWN_FILE);
    if named.is_file() {
        return Some(("image/png", named));
    }
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && kind(p).is_some())
        .collect();
    found.sort();
    let path = found.into_iter().next()?;
    Some((kind(&path)?, path))
}

/// Whether Codex is installed: the bot dialog then offers to have it draw the bot's avatar.
#[tauri::command]
pub async fn can_draw_bot_avatar() -> bool {
    tauri::async_runtime::spawn_blocking(|| crate::agents::find_command(AgentKind::Codex).is_some())
        .await
        .unwrap_or(false)
}

/// Asks Codex, with the account it launches with, to draw a square avatar for a bot from its name and role, in an
/// empty folder of its own. The picture as a data URL: the UI crops it to 128 px like an uploaded one.
#[tauri::command]
pub async fn draw_bot_avatar(store: State<'_, Store>, name: String, role: String) -> Result<String> {
    let name = required(name, "bot name")?;
    let (program, env) = crate::agents::active_launch(&store, AgentKind::Codex)?;
    crate::github::blocking(move || {
        let dir = std::env::temp_dir().join(format!("ava-avatar-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let drawn = draw(&program, &env, &dir, &draw_prompt(&name, role.trim()));
        let _ = std::fs::remove_dir_all(&dir);
        drawn
    })
    .await
}

fn draw(program: &Path, env: &[crate::agents::EnvChange], dir: &Path, prompt: &str) -> Result<String> {
    let mut command = Command::new(program);
    command.current_dir(dir);
    for (key, value) in env {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    // Its own folder, writable, nothing kept: the session is not one the user wants in Codex's history.
    command
        .args([
            "exec",
            "--skip-git-repo-check",
            "--ephemeral",
            "--sandbox",
            "workspace-write",
        ])
        .args(["--color", "never"])
        .arg(prompt);
    let output = crate::agents::run(&mut command, DRAW_TIMEOUT).ok_or("Codex took too long, or did not start.")?;
    let Some((mime, path)) = drawn_picture(dir) else {
        return Err(if output.status.success() {
            "Codex made no image: its image generation may be off for this account.".into()
        } else {
            "Codex stopped before it made the image.".into()
        });
    };
    if std::fs::metadata(&path).map_or(0, |m| m.len()) > DRAWN_MAX {
        return Err("Codex’s image is too large to use.".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> Data {
        serde_json::from_str(
            r#"{"projects":[{"id":"a","name":"Matepedia","createdAt":1},{"id":"b","name":"AVA Code","createdAt":1}]}"#,
        )
        .unwrap()
    }

    fn developer(data: &mut Data) -> Bot {
        save(
            data,
            None,
            BotInput {
                name: " Developer ".into(),
                role: "Fullstack developer".into(),
                runtimes: vec![AgentKind::Codex, AgentKind::Claude, AgentKind::Codex],
                skills: vec!["TypeScript".into(), "typescript".into(), " ".into()],
                ..Default::default()
            },
        )
        .unwrap()
    }

    #[test]
    fn one_bot_many_members() {
        let mut d = data();
        let bot = developer(&mut d);
        assert_eq!(bot.name, "Developer");
        assert_eq!(bot.slug, "developer");
        assert_eq!(bot.runtimes, vec![AgentKind::Codex, AgentKind::Claude]);
        assert_eq!(bot.skills, vec!["TypeScript"]);
        // A global bot is a member of every project at once.
        let a = d.projects[0].team.members[0].clone();
        let b = d.projects[1].team.members[0].clone();
        assert_eq!(
            (a.bot_id.as_str(), b.bot_id.as_str()),
            (bot.id.as_str(), bot.id.as_str())
        );
        assert_ne!(a.id, b.id);
        assert!(add(&mut d, "a", &bot.id, None).is_err(), "one member per bot");
        assert!(add(&mut d, "a", "nope", None).is_err());
        // Editing the bot changes every member's identity; a member's own instructions stay.
        update_member(
            &mut d,
            "a",
            MemberFields {
                id: a.id.clone(),
                runtime: None,
                model: None,
                instructions: "Cards come from TCG APIs.".into(),
                autonomy: Autonomy::Edits,
                enabled: true,
            },
        )
        .unwrap();
        save(
            &mut d,
            None,
            BotInput {
                id: Some(bot.id.clone()),
                name: "Senior Developer".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let p = &d.projects[0];
        let text = identity(&d, p, &p.team.members[0], None);
        assert!(text.starts_with("You are Senior Developer"));
        assert!(text.contains("Cards come from TCG APIs."));
        assert!(!identity(&d, &d.projects[1], &d.projects[1].team.members[0], None).contains("TCG"));
        // The slug stays: the memory folder does not move.
        assert_eq!(d.workforce.bots[0].slug, "developer");
        // Deleting the bot takes its members out of every team.
        assert_eq!(remove_bot(&mut d, None, &bot.id).unwrap(), vec!["a", "b"]);
        assert!(d.projects.iter().all(|p| p.team.members.is_empty()));
    }

    #[test]
    fn global_bots_join_every_project_and_can_be_turned_off() {
        let mut d = data();
        let bot = developer(&mut d);
        let member = d.projects[0].team.members[0].id.clone();
        // Taking a global bot out turns it off: it stays, and is not added back.
        assert!(remove_member(&mut d, "a", &member).unwrap());
        assert!(!d.projects[0].team.members[0].enabled);
        assert!(join_globals(&mut d).is_empty());
        assert_eq!(d.projects[0].team.members.len(), 1);
        // Adding it again turns it back on.
        assert_eq!(add(&mut d, "a", &bot.id, None).unwrap().id, member);
        assert!(d.projects[0].team.members[0].enabled);
        // A project made later, or one from an older file, gets it.
        d.projects[1].team.members.clear();
        assert_eq!(join_globals(&mut d), vec!["b"]);
    }

    #[test]
    fn avatars_are_checked() {
        let mut d = data();
        let mut input = BotInput {
            name: "Ada".into(),
            avatar: "face:ada-1".into(),
            ..Default::default()
        };
        assert_eq!(save(&mut d, None, input.clone()).unwrap().avatar, "face:ada-1");
        input.avatar = "data:image/png;base64,iVBORw0KGgo=".into();
        assert!(save(&mut d, None, input.clone()).is_ok());
        input.avatar = EMOJI_AVATAR.into();
        assert_eq!(save(&mut d, None, input.clone()).unwrap().avatar, "emoji");
        for wrong in ["https://example.com/a.png", "cats:1", "face:"] {
            input.avatar = wrong.into();
            assert!(save(&mut d, None, input.clone()).is_err(), "{wrong}");
        }
        // A new bot sent without an avatar gets its face.
        input.avatar = String::new();
        assert!(save(&mut d, None, input).unwrap().avatar.starts_with("bot:"));
    }

    #[test]
    fn bots_without_a_face_get_one_that_stays() {
        let mut d: Data = serde_json::from_str(
            r#"{"workforce":{"bots":[
                {"id":"b1","slug":"dev","name":"Dev","emoji":"🛠️","createdAt":1},
                {"id":"b2","slug":"qa","name":"QA","avatar":"cats:1","createdAt":1},
                {"id":"b3","slug":"ada","name":"Ada","avatar":"face:ada","createdAt":1},
                {"id":"b4","slug":"em","name":"Em","avatar":"emoji","createdAt":1}
            ]},"projects":[{"id":"a","name":"Matepedia","createdAt":1,
                "team":{"bots":[{"id":"p1","slug":"pay","name":"Pay","createdAt":1}]}}]}"#,
        )
        .unwrap();
        assert_eq!(backfill_avatars(&mut d), 3);
        let faces: Vec<&str> = d.workforce.bots.iter().map(|b| b.avatar.as_str()).collect();
        assert_eq!(faces[0], default_face("b1"));
        assert_eq!(faces[1], default_face("b2"));
        assert_eq!(&faces[2..], ["face:ada", "emoji"]);
        assert_eq!(d.projects[0].team.bots[0].avatar, default_face("p1"));
        assert_ne!(default_face("b1"), default_face("b2"));
        assert!(valid_avatar(&default_face("b1")));
        // The second load changes nothing.
        assert_eq!(backfill_avatars(&mut d), 0);
    }

    #[test]
    fn reads_a_hermes_profile() {
        let soul = "---\nname: Linus\nprofile: backend\ndescription: Backend developer. Implements the API.\n---\n\
                    # Linus: Backend developer\n\n## Identity\n\nYou are Linus.\n";
        let bot = from_soul(soul, "backend").unwrap();
        assert_eq!((bot.name.as_str(), bot.role.as_str()), ("Linus", "Backend developer"));
        assert_eq!(bot.description, "Backend developer. Implements the API.");
        assert_eq!(bot.instructions, "## Identity\n\nYou are Linus.");
        assert_eq!(bot.avatar, "face:linus");
        assert!(clean(bot).is_ok());
        let bare = from_soul("You review code.", "code-reviewer").unwrap();
        assert_eq!(bare.name, "Code reviewer");
        assert!(from_soul("", "empty").is_none());
        let list = found(
            vec![
                ("backend".into(), soul.into(), "x".into()),
                ("backend".into(), soul.into(), "y".into()),
                (
                    "orchestrator".into(),
                    "# Ava: orchestrator\n\nRoutes.".into(),
                    "x".into(),
                ),
            ],
            &["Grace".into()],
        );
        assert_eq!(list.len(), 2, "once each");
        assert!(list[0].note.is_none() && list[1].note.is_some());
    }

    #[test]
    fn runtimes_are_checked() {
        let mut d = data();
        let bot = save(
            &mut d,
            Some("a"),
            BotInput {
                name: "Writer".into(),
                runtimes: vec![AgentKind::Claude],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(add(&mut d, "a", &bot.id, Some(AgentKind::Codex)).is_err());
        let m = add(&mut d, "a", &bot.id, None).unwrap();
        assert_eq!(runtime(&m, Some(&bot)), AgentKind::Claude);
    }

    #[test]
    fn private_bots_stay_in_their_project() {
        let mut d = data();
        let bot = save(
            &mut d,
            Some("a"),
            BotInput {
                name: "TCG Specialist".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(d.workforce.bots.is_empty());
        assert!(add(&mut d, "b", &bot.id, None).is_err(), "not available elsewhere");
        let member = add(&mut d, "a", &bot.id, None).unwrap();
        let p = &d.projects[0];
        assert_eq!(find_member(&d, p, "tcg specialist").map(|m| &m.id), Some(&member.id));
        assert!(
            !remove_member(&mut d, "a", &member.id).unwrap(),
            "a private bot is taken out"
        );
        assert!(d.projects[0].team.members.is_empty());
        remove_bot(&mut d, Some("a"), &bot.id).unwrap();
        assert!(d.projects[0].team.bots.is_empty());
    }

    #[test]
    fn slugs_never_collide() {
        let mut d = data();
        let first = developer(&mut d);
        let second = developer(&mut d);
        assert_eq!(
            (first.slug.as_str(), second.slug.as_str()),
            ("developer", "developer-2")
        );
        let hermes = save(
            &mut d,
            None,
            BotInput {
                name: "Hermes".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(hermes.slug, "hermes-bot");
    }

    #[test]
    fn messages_reach_the_right_inboxes() {
        let mut d = data();
        let dev = developer(&mut d);
        save(
            &mut d,
            None,
            BotInput {
                name: "Code Reviewer".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let m1 = d.projects[0].team.members[0].clone();
        let m2 = d.projects[0].team.members[1].clone();
        let review = post(
            &mut d,
            "a",
            &m1.id,
            "Code Reviewer",
            MessageKind::Review,
            None,
            "Please look",
        )
        .unwrap();
        assert_eq!(review.to, format!("member:{}", m2.id));
        assert!(is_for(&review, &m2) && !is_for(&review, &m1));
        let all = post(&mut d, "a", &m1.id, "team", MessageKind::Message, None, "Done").unwrap();
        assert!(is_for(&all, &m2) && !is_for(&all, &m1), "not to its sender");
        let bot = post(
            &mut d,
            "a",
            YOU,
            &format!("bot:{}", dev.slug),
            MessageKind::Message,
            None,
            "Hi",
        )
        .unwrap();
        assert!(is_for(&bot, &m1));
        assert!(post(&mut d, "a", YOU, "nobody", MessageKind::Message, None, "x").is_err());
        assert!(post(&mut d, "a", YOU, "team", MessageKind::Message, None, "  ").is_err());
        assert!(post(&mut d, "a", YOU, "team", MessageKind::Message, Some("t".into()), "x").is_err());
        for _ in 0..MESSAGES_KEPT {
            post(&mut d, "a", YOU, "hermes", MessageKind::Message, None, "x").unwrap();
        }
        assert_eq!(d.workforce.messages.len(), MESSAGES_KEPT);
    }

    #[test]
    fn codex_is_asked_for_a_square_avatar_and_its_picture_is_found() {
        let prompt = draw_prompt("Ada", "Fullstack developer");
        assert!(prompt.contains("\"Ada\", whose role is \"Fullstack developer\""));
        assert!(prompt.contains("avatar.png") && prompt.contains("square"));
        assert!(draw_prompt("Ada", "").contains("named \"Ada\"."));
        let dir = std::env::temp_dir().join(format!("ava-drawn-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(drawn_picture(&dir).is_none());
        std::fs::write(dir.join("notes.txt"), "x").unwrap();
        std::fs::write(dir.join("ada.webp"), "x").unwrap();
        assert_eq!(drawn_picture(&dir).map(|(mime, _)| mime), Some("image/webp"));
        std::fs::write(dir.join("avatar.png"), "x").unwrap();
        assert_eq!(drawn_picture(&dir).map(|(_, p)| p), Some(dir.join("avatar.png")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn old_files_load_without_a_workforce() {
        let d = data();
        assert!(d.workforce.bots.is_empty());
        assert!(d.projects[0].team.members.is_empty());
        let member: Member = serde_json::from_str(r#"{"id":"m","botId":"b","createdAt":1}"#).unwrap();
        assert!(member.enabled);
        assert_eq!(member.autonomy, Autonomy::Ask);
    }
}
