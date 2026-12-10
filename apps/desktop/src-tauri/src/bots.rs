//! The workforce: bots, identities that do not depend on the agent running them (a Developer, a Reviewer…), the
//! project teams they join as members, and the messages members, Hermes and the user send each other.
//!
//! A global bot lives at AVA's root (`Data::workforce`) and joins any number of projects; a private bot lives in its
//! project (`Team::bots`) and goes with it. A member references its bot, never copies it: editing the bot changes every
//! member, while each member keeps its runtime, its own instructions and its own memory in the vault.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::agents::AgentKind;
use crate::projects::{find, not_found, now, required, slug};
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// Messages kept per project: the oldest go first.
const MESSAGES_KEPT: usize = 500;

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
    /// An emoji on a tinted squircle.
    #[serde(default)]
    pub emoji: String,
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
    /// A disabled member keeps its memory and history, and AVA refuses its writes.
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
    Ok(BotInput {
        id: input.id,
        name,
        role: input.role.trim().to_owned(),
        emoji: input.emoji.trim().to_owned(),
        color: input.color.trim().to_owned(),
        description: input.description.trim().to_owned(),
        instructions: input.instructions.trim().to_owned(),
        skills,
        runtimes,
        model: input.model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty()),
    })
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
        bot.color = input.color;
        bot.description = input.description;
        bot.instructions = input.instructions;
        bot.skills = input.skills;
        bot.runtimes = input.runtimes;
        bot.model = input.model;
        return Ok(bot.clone());
    }
    let bot = Bot {
        id: Uuid::new_v4().to_string(),
        slug: free_slug(&taken, &input.name),
        name: input.name,
        role: input.role,
        emoji: input.emoji,
        color: input.color,
        description: input.description,
        instructions: input.instructions,
        skills: input.skills,
        runtimes: input.runtimes,
        model: input.model,
        created_at: now(),
    };
    list.push(bot.clone());
    Ok(bot)
}

/// Deletes a bot no member uses.
pub(crate) fn remove_bot(data: &mut Data, project_id: Option<&str>, bot_id: &str) -> Result<()> {
    let users: Vec<&str> = data
        .projects
        .iter()
        .filter(|p| p.team.members.iter().any(|m| m.bot_id == bot_id))
        .map(|p| p.name.as_str())
        .collect();
    if !users.is_empty() {
        return Err(format!(
            "This bot works in {}: take it out of {} first.",
            users.join(", "),
            if users.len() == 1 { "that team" } else { "those teams" }
        ));
    }
    let list = match project_id {
        Some(id) => &mut find(data, id)?.team.bots,
        None => &mut data.workforce.bots,
    };
    let before = list.len();
    list.retain(|b| b.id != bot_id);
    if list.len() == before { Err(not_found()) } else { Ok(()) }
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
    if project.team.members.iter().any(|m| m.bot_id == bot_id) {
        return Err(format!("{} is already in the team.", bot.name));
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

/// Takes a member out of the team; its tasks go back to nobody, its memory folder stays in the vault.
pub(crate) fn remove_member(project: &mut Project, member_id: &str) -> Result<()> {
    let before = project.team.members.len();
    project.team.members.retain(|m| m.id != member_id);
    if project.team.members.len() == before {
        return Err(not_found());
    }
    for task in &mut project.tasks {
        task.assignees.retain(|a| a != member_id);
    }
    for session in &mut project.sessions {
        if session.member_id.as_deref() == Some(member_id) {
            session.member_id = None;
        }
    }
    Ok(())
}

/// Checks a recipient against the project: `you`, `hermes`, `team`, `member:<id>` or `bot:<id>`. A bare member id, or a
/// bot's id, slug or name, is read as that member, or as every member of that bot.
pub(crate) fn recipient(data: &Data, project: &Project, to: &str) -> Result<String> {
    let to = to.trim();
    match to {
        YOU | "user" => return Ok(YOU.into()),
        HERMES => return Ok(HERMES.into()),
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
        if other.id == member.id {
            line.push_str(": you");
        } else if !other.enabled {
            line.push_str(", disabled");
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

// ---- Templates -----------------------------------------------------------------------------------------------------

fn template(name: &str, role: &str, emoji: &str, color: &str, skills: &[&str], instructions: &str) -> BotInput {
    BotInput {
        id: None,
        name: name.into(),
        role: role.into(),
        emoji: emoji.into(),
        color: color.into(),
        description: String::new(),
        instructions: instructions.into(),
        skills: skills.iter().map(|s| (*s).to_owned()).collect(),
        runtimes: vec![AgentKind::Claude, AgentKind::Codex],
        model: None,
    }
}

/// Bots to start from.
pub fn templates() -> Vec<BotInput> {
    vec![
        template(
            "Developer",
            "Fullstack developer",
            "🛠️",
            "blue",
            &["TypeScript", "React", "Node.js", "Rust", "SQL"],
            "- Read the task and the code around it before changing anything; follow the repository's AGENTS.md.\n\
             - Small, focused changes with tests; run the project's checks before saying it is done.\n\
             - Commit with clear messages in your session's branch.",
        ),
        template(
            "Frontend Developer",
            "Interfaces and design systems",
            "🎨",
            "pink",
            &["React", "CSS", "accessibility", "design systems"],
            "- Follow the project's DESIGN.md and its tokens; no raw colours.\n\
             - Check the change in the running app or the web build, light and dark.\n\
             - Keep components small and accessible (labels, focus, keyboard).",
        ),
        template(
            "Backend Developer",
            "APIs, data and services",
            "🗄️",
            "teal",
            &["APIs", "databases", "Rust", "Node.js"],
            "- Keep old data loading: new fields have defaults, migrations are explicit.\n\
             - Validate input at the edges; errors say what to do.\n\
             - Cover the change with tests that hit the real behaviour.",
        ),
        template(
            "Code Reviewer",
            "Reviews changes before they merge",
            "🔍",
            "yellow",
            &["code review", "security", "testing"],
            "- Review the diff of the session or pull request you are asked about, against the task.\n\
             - Report real problems first (bugs, regressions, missing tests), then simplifications; no style nits.\n\
             - Answer the review request with a result message and comment on the task; change nothing yourself.",
        ),
        template(
            "QA Engineer",
            "Tests what was built",
            "🧪",
            "green",
            &["testing", "Playwright", "bug reports"],
            "- Try the change as a user would, then the edge cases.\n\
             - Write a failing test for each bug you find, and report it as a task with the steps.\n\
             - Say clearly what you tried and what you did not.",
        ),
        template(
            "Architect",
            "Designs before building",
            "📐",
            "purple",
            &["architecture", "planning", "trade-offs"],
            "- Read the existing architecture first and reuse it; no second source of truth.\n\
             - Split work into tasks with dependencies (blocked_by) small enough for one session each.\n\
             - Write decisions down in the project's memory (notes/), with the trade-offs.",
        ),
        template(
            "DevOps Engineer",
            "Builds, releases and infrastructure",
            "🚀",
            "orange",
            &["CI", "Docker", "releases"],
            "- Never change a production setting or push a release without the user saying so.\n\
             - Keep pipelines reproducible; pin versions.\n\
             - Explain what each change does to the build or the deploy.",
        ),
        template(
            "Technical Writer",
            "Docs, READMEs and release notes",
            "✍️",
            "gray",
            &["documentation", "release notes"],
            "- Write for the person using the product, in plain words, present tense.\n\
             - Keep docs next to the code they describe and in step with it.",
        ),
        template(
            "Security Auditor",
            "Finds what could go wrong",
            "🛡️",
            "red",
            &["security", "threat modelling", "dependencies"],
            "- Look for secrets, injection, unsafe defaults, missing checks and risky dependencies.\n\
             - Rank findings by impact, with a way to reproduce and a fix; change nothing yourself.",
        ),
    ]
}

// ---- Commands ------------------------------------------------------------------------------------------------------

/// The global bots.
#[tauri::command]
pub fn list_bots(store: State<'_, Store>) -> Vec<Bot> {
    store.read(|d| d.workforce.bots.clone())
}

#[tauri::command]
pub fn bot_templates() -> Vec<BotInput> {
    templates()
}

/// Creates or changes a global bot; the global bots as they now are.
#[tauri::command]
pub fn save_bot(app: AppHandle, store: State<'_, Store>, bot: BotInput) -> Result<Vec<Bot>> {
    let bots = store.write(|d| {
        save(d, None, bot)?;
        Ok(d.workforce.bots.clone())
    })?;
    workforce_changed(&app);
    Ok(bots)
}

#[tauri::command]
pub fn delete_bot(app: AppHandle, store: State<'_, Store>, bot_id: String) -> Result<Vec<Bot>> {
    let bots = store.write(|d| {
        remove_bot(d, None, &bot_id)?;
        Ok(d.workforce.bots.clone())
    })?;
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

#[tauri::command]
pub fn delete_member(store: State<'_, Store>, project_id: String, member_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        remove_member(project, &member_id)?;
        Ok(project.clone())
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
    let member = (message.from != YOU && message.from != HERMES).then(|| message.from.clone());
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
        let a = add(&mut d, "a", &bot.id, None).unwrap();
        let b = add(&mut d, "b", &bot.id, Some(AgentKind::Claude)).unwrap();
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
        assert!(remove_bot(&mut d, None, &bot.id).is_err(), "still in teams");
    }

    #[test]
    fn runtimes_are_checked() {
        let mut d = data();
        let bot = save(
            &mut d,
            None,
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
        remove_member(&mut d.projects[0], &member.id).unwrap();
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
        let reviewer = save(
            &mut d,
            None,
            BotInput {
                name: "Code Reviewer".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let m1 = add(&mut d, "a", &dev.id, None).unwrap();
        let m2 = add(&mut d, "a", &reviewer.id, None).unwrap();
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
    fn old_files_load_without_a_workforce() {
        let d = data();
        assert!(d.workforce.bots.is_empty());
        assert!(d.projects[0].team.members.is_empty());
        let member: Member = serde_json::from_str(r#"{"id":"m","botId":"b","createdAt":1}"#).unwrap();
        assert!(member.enabled);
        assert_eq!(member.autonomy, Autonomy::Ask);
    }

    #[test]
    fn templates_are_complete() {
        for t in templates() {
            assert!(clean(t.clone()).is_ok(), "{}", t.name);
            assert!(!t.instructions.is_empty() && !t.emoji.is_empty() && !t.role.is_empty());
        }
    }
}
