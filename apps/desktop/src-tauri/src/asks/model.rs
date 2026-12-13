//! The ask model: what an agent asks the user (a questionnaire or a design review), the rules a new ask and its answer
//! follow, and how an answer is read back (to the blocking call, to `ask_answer`, to a terminal). Pure: no I/O.

use crate::agents::AgentKind;
use crate::design::canvas::{Anchor, Canvas, Page};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::Path;

pub const MAX_QUESTIONS: usize = 6;
pub const OPTIONS: std::ops::RangeInclusive<usize> = 2..=4;
pub const MAX_OPEN: usize = 20;
pub const KEEP_SETTLED_MS: u64 = 7 * 24 * 3600 * 1000;
pub const MAX_SETTLED: usize = 200;
pub const DELIVERY_CHARS: usize = 1500;
pub const MAX_SECTIONS: usize = 6;
pub const MAX_CAPTURES: usize = 6;
pub const MAX_LABEL: usize = 80;
pub const MAX_DESCRIPTION: usize = 200;
pub const MAX_QUESTION: usize = 500;
pub const MAX_HEADER: usize = 24;
pub const MAX_TITLE: usize = 120;
pub const MAX_CONTEXT: usize = 4000;
pub const MAX_PROMPT: usize = 2000;
pub const MAX_OTHER: usize = 2000;
pub const MAX_NOTE: usize = 10_000;
/// Why the agent withdrew its ask (`ask_cancel`).
pub const MAX_REASON: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    pub project_id: String,
    /// The asker's copy of the project: a session's worktree or the main root.
    pub folder: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentKind>,
    /// The terminal that asked (`<run nonce>-<pty id>`): where a late answer is typed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub at: u64,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    pub body: AskBody,
    pub status: AskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Answer>,
    /// The blocking call gave up or the client left; absent while a call still holds the ask.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub returned_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered: Option<Delivery>,
    /// Why the agent withdrew it, when it said (`ask_cancel`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Who asked, as `ask_answer` and `ask_cancel` know the caller again. An ask from before it was kept is its
    /// project's agents' ([`asker`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_by: Option<Asker>,
}

/// Who made an ask: the one caller that may read its answer (`ask_answer`) and withdraw it (`ask_cancel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Asker {
    /// An agent AVA launched in the project `id` (its bearer token), whichever project it asked in.
    Project { id: String },
    /// The lead: the user's agent in Home's chat.
    Lead,
    /// An agent started outside AVA.
    Outside,
}

/// Who made `ask`: its own record, else (an ask kept before AVA recorded it) its project's agents.
pub fn asker(ask: &Ask) -> Asker {
    ask.asked_by.clone().unwrap_or_else(|| Asker::Project {
        id: ask.project_id.clone(),
    })
}

/// The asks of `ava.json`, each that reads: one of a kind a newer AVA added is left out rather than stopping the
/// store from loading (stable and experimental share the file).
pub fn lenient<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Ask>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Array(items) => items
            .into_iter()
            .filter_map(|v| serde_json::from_value(v).ok())
            .collect(),
        _ => Vec::new(),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AskBody {
    Questionnaire {
        questions: Vec<Question>,
    },
    Review {
        /// The page id of the canvas the sections are on.
        page: String,
        /// Section ids.
        sections: Vec<String>,
        /// The sections' names when the ask was made, in the same order: a refusal names a section that is gone.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        section_names: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub text: String,
    pub options: Vec<Choice>,
    #[serde(default)]
    pub multiple: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub recommended: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AskStatus {
    Open,
    Answered,
    Skipped,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Answer {
    Questionnaire {
        answers: Vec<QuestionAnswer>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    Review {
        picks: Vec<ReviewPick>,
        comments: Vec<ReviewComment>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    Skipped {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
}

/// One question's answer. In a reply `question` is the question's id (or its text); once settled it is its text, so
/// the agent reads it without the questionnaire at hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionAnswer {
    pub question: String,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPick {
    pub section: NamedRef,
    pub frame: Option<PickedFrame>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFrame {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    pub id: String,
    pub frame: NamedRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    pub body: String,
    /// Absolute path of the screenshot taken with the comment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture: Option<String>,
    /// The thread's replies, oldest first: a review sends an agent's comment the user replied to with its replies.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replies: Vec<ThreadReply>,
}

/// A reply in a review comment's thread, as the agent reads it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadReply {
    pub author: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub by: DeliveredBy,
    pub at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeliveredBy {
    Call,
    Tool,
    Terminal,
}

/// What the UI sends. A review's picks are read from the canvas when it settles; the comments are the ids it includes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Questionnaire {
        answers: Vec<QuestionAnswer>,
        #[serde(default)]
        note: Option<String>,
    },
    Review {
        #[serde(default)]
        comments: Vec<String>,
        #[serde(default)]
        note: Option<String>,
    },
}

/// Where an ask comes from.
#[derive(Debug, Clone, PartialEq)]
pub struct Origin {
    pub project_id: String,
    /// What the user calls the project: refusals name it.
    pub project_name: String,
    pub folder: String,
    pub branch: String,
    pub member_id: Option<String>,
    pub agent: Option<AgentKind>,
    pub terminal: Option<String>,
    pub task_id: Option<String>,
    pub asked_by: Asker,
}

fn count(s: &str) -> usize {
    s.chars().count()
}

/// The first `max` characters of `s`, ending in `…` when it was cut.
fn cut(s: &str, max: usize) -> String {
    if count(s) <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn blank_to_none(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// An optional text field: absent, null or blank is `None`; a non-string or one over `max` characters is refused.
fn opt_text(v: &Value, key: &str, label: &str, max: usize) -> Result<Option<String>, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let s = s.trim();
            if count(s) > max {
                return Err(format!(
                    "{label} is {} characters: keep it to {max} or fewer.",
                    count(s)
                ));
            }
            Ok(Some(s.to_string()).filter(|s| !s.is_empty()))
        }
        Some(_) => Err(format!("{label} must be text.")),
    }
}

fn req_text(v: &Value, key: &str, label: &str, max: usize) -> Result<String, String> {
    opt_text(v, key, label, max)?.ok_or_else(|| format!("{label} is required: give it some text."))
}

fn opt_bool(v: &Value, key: &str, label: &str) -> Result<bool, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(format!("{label} must be true or false.")),
    }
}

fn parse_option(n: usize, v: &Value, labels: &mut Vec<String>) -> Result<Choice, String> {
    // A bare string is a label.
    let (label, description, recommended) = if let Some(s) = v.as_str() {
        (s.trim().to_string(), None, false)
    } else if v.is_object() {
        (
            req_text(v, "label", &format!("Question {n}: an option's label"), MAX_LABEL)?,
            opt_text(
                v,
                "description",
                &format!("Question {n}: an option's description"),
                MAX_DESCRIPTION,
            )?,
            opt_bool(v, "recommended", &format!("Question {n}: an option's recommended"))?,
        )
    } else {
        return Err(format!("Question {n}: each option is an object with a label."));
    };
    if label.is_empty() || count(&label) > MAX_LABEL {
        return Err(format!(
            "Question {n}: the label {label:?} is {} characters: give it 1 to {MAX_LABEL}.",
            count(&label)
        ));
    }
    if labels.contains(&label) {
        return Err(format!(
            "Question {n} has the label {label:?} twice: labels must be unique."
        ));
    }
    labels.push(label.clone());
    Ok(Choice {
        label,
        description,
        recommended,
    })
}

fn parse_questions(args: &Value) -> Result<Vec<Question>, String> {
    let list = match args.get("questions") {
        Some(Value::Array(list)) => list.as_slice(),
        _ => &[],
    };
    if list.is_empty() || list.len() > MAX_QUESTIONS {
        return Err(format!(
            "Give 1 to {MAX_QUESTIONS} questions in `questions`, not {}.",
            list.len()
        ));
    }
    let mut out: Vec<Question> = Vec::new();
    for (i, v) in list.iter().enumerate() {
        let n = i + 1;
        if !v.is_object() {
            return Err(format!("Question {n} must be an object with `question` and `options`."));
        }
        let text = req_text(v, "question", &format!("Question {n}: `question`"), MAX_QUESTION)?;
        let header = opt_text(v, "header", &format!("Question {n}: `header`"), MAX_HEADER)?;
        let options = match v.get("options") {
            Some(Value::Array(o)) => o.as_slice(),
            _ => &[],
        };
        if !OPTIONS.contains(&options.len()) {
            return Err(format!(
                "Question {n} ({text:?}): give 2 to 4 options, not {}. The user can always write their own answer.",
                options.len()
            ));
        }
        let mut labels = Vec::new();
        let options = options
            .iter()
            .map(|o| parse_option(n, o, &mut labels))
            .collect::<Result<Vec<_>, _>>()?;
        let id = opt_text(v, "id", &format!("Question {n}: `id`"), MAX_HEADER)?.unwrap_or_else(|| format!("q{n}"));
        if out.iter().any(|q| q.id == id) {
            return Err(format!("Two questions have the id {id:?}: ids must be unique."));
        }
        let multiple = opt_bool(v, "multiple", &format!("Question {n}: `multiple`"))?;
        out.push(Question {
            id,
            header,
            text,
            options,
            multiple,
        });
    }
    Ok(out)
}

fn section_name(page: &Page, id: &str) -> Option<String> {
    page.sections.iter().find(|s| s.id == id).map(|s| s.name.clone())
}

/// A section named by id or by name, on `page` or, when there is none, anywhere on the canvas.
fn find_section<'a>(canvas: &'a Canvas, page: Option<&'a Page>, key: &str) -> Option<(&'a Page, String)> {
    let pages: Vec<&Page> = match page {
        Some(p) => vec![p],
        None => canvas.pages.iter().collect(),
    };
    for by_id in [true, false] {
        for p in &pages {
            if let Some(s) = p
                .sections
                .iter()
                .find(|s| if by_id { s.id == key } else { s.name == key })
            {
                return Some((p, s.id.clone()));
            }
        }
    }
    None
}

fn parse_review(args: &Value, canvas: Option<&Canvas>, folder: &str) -> Result<(AskBody, String), String> {
    let review = args
        .get("review")
        .filter(|r| r.is_object())
        .ok_or("A review needs `review`: { sections: [section ids or names], page?, prompt? }.")?;
    let canvas = canvas.ok_or_else(|| format!("The canvas of {folder} couldn't be read."))?;
    let keys: Vec<String> = match review.get("sections") {
        Some(Value::Array(a)) => a
            .iter()
            .enumerate()
            .map(|(i, v)| match v.as_str().map(str::trim) {
                Some("") => Err(format!(
                    "`review.sections` entry {} is blank: give a section id or name.",
                    i + 1
                )),
                Some(s) => Ok(s.to_string()),
                None => Err(format!(
                    "`review.sections` holds section ids or names as text: entry {} is {v}.",
                    i + 1
                )),
            })
            .collect::<Result<_, _>>()?,
        _ => vec![],
    };
    if keys.is_empty() || keys.len() > MAX_SECTIONS {
        return Err(format!(
            "Give 1 to {MAX_SECTIONS} sections (ids or names) in `review.sections`, not {}.",
            keys.len()
        ));
    }
    let prompt = opt_text(review, "prompt", "`review.prompt`", MAX_PROMPT)?;
    let missing = |key: &str| format!("There is no section {key:?} on the canvas: design_frames lists them.");
    let asked_page = match opt_text(review, "page", "`review.page`", MAX_TITLE)? {
        Some(key) => Some(
            canvas
                .pages
                .iter()
                .find(|p| p.id == key)
                .or_else(|| canvas.pages.iter().find(|p| p.name == key))
                .ok_or_else(|| format!("There is no page {key:?} on the canvas: design_frames lists them."))?,
        ),
        None => None,
    };
    let page = match asked_page {
        Some(p) => p,
        None => find_section(canvas, None, &keys[0]).ok_or_else(|| missing(&keys[0]))?.0,
    };
    let mut ids: Vec<String> = Vec::new();
    let mut elsewhere: Vec<&str> = Vec::new();
    for key in &keys {
        if let Some((_, id)) = find_section(canvas, Some(page), key) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        } else if find_section(canvas, None, key).is_some() {
            elsewhere.push(key);
        } else {
            return Err(missing(key));
        }
    }
    if !elsewhere.is_empty() {
        let all: Vec<String> = keys.iter().map(|k| format!("{k:?}")).collect();
        return Err(format!(
            "Sections {} are on different pages: ask one review per page.",
            all.join(", ")
        ));
    }
    let mut names = Vec::new();
    for id in &ids {
        let name = section_name(page, id).unwrap_or_else(|| id.clone());
        if !page.frames.iter().any(|f| f.section.as_deref() == Some(id)) {
            return Err(format!(
                "Section {name:?} has no frames: place the variants first (design_frame_add)."
            ));
        }
        names.push(name);
    }
    Ok((
        AskBody::Review {
            page: page.id.clone(),
            sections: ids,
            section_names: names.clone(),
            prompt,
        },
        format!("Review {}", names.join(" · ")),
    ))
}

/// A new, open ask from the arguments of `ask_user`, parsed field by field so each refusal names the fix.
pub fn new_ask(
    id: String,
    args: &Value,
    origin: Origin,
    canvas: Option<&Canvas>,
    open_in_project: usize,
    now: u64,
) -> Result<Ask, String> {
    let kind = args.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind != "questionnaire" && kind != "review" {
        return Err(format!("`kind` must be questionnaire or review, not {kind:?}."));
    }
    if open_in_project >= MAX_OPEN {
        return Err(format!(
            "You have {MAX_OPEN} open asks in {}: wait for the answers, or ask_cancel some; the user can skip them in \
             AVA's inbox.",
            origin.project_name
        ));
    }
    let title = opt_text(args, "title", "`title`", MAX_TITLE)?;
    let context = opt_text(args, "context", "`context`", MAX_CONTEXT)?;
    let (body, default_title) = if kind == "questionnaire" {
        let questions = parse_questions(args)?;
        let title = cut(&questions[0].text, MAX_TITLE);
        (AskBody::Questionnaire { questions }, title)
    } else {
        let (body, title) = parse_review(args, canvas, &origin.folder)?;
        (body, cut(&title, MAX_TITLE))
    };
    Ok(Ask {
        id,
        project_id: origin.project_id,
        folder: origin.folder,
        branch: origin.branch,
        member_id: origin.member_id,
        agent: origin.agent,
        terminal: origin.terminal,
        task_id: origin.task_id,
        at: now,
        title: title.unwrap_or(default_title),
        context,
        body,
        status: AskStatus::Open,
        settled_at: None,
        answer: None,
        returned_at: None,
        delivered: None,
        reason: None,
        asked_by: Some(origin.asked_by),
    })
}

fn ensure_open(ask: &Ask) -> Result<(), String> {
    match ask.status {
        AskStatus::Open => Ok(()),
        AskStatus::Answered => Err("This ask was already answered.".into()),
        AskStatus::Skipped => Err("This ask was already skipped.".into()),
        AskStatus::Cancelled => Err("This ask was already withdrawn by the agent.".into()),
    }
}

fn settle_questions(questions: &[Question], answers: &[QuestionAnswer]) -> Result<Vec<QuestionAnswer>, String> {
    for a in answers {
        if !questions.iter().any(|q| q.id == a.question || q.text == a.question) {
            return Err(format!("{:?} isn't a question of this ask.", a.question));
        }
    }
    let mut out = Vec::new();
    for q in questions {
        let given = answers.iter().find(|a| a.question == q.id || a.question == q.text);
        let mut choices: Vec<String> = Vec::new();
        let mut other = None;
        if let Some(a) = given {
            for c in &a.choices {
                if !q.options.iter().any(|o| &o.label == c) {
                    return Err(format!(
                        "{c:?} isn't an option of {:?}: pick one of its labels.",
                        q.text
                    ));
                }
                if !choices.contains(c) {
                    choices.push(c.clone());
                }
            }
            other = blank_to_none(a.other.as_deref());
            if let Some(o) = &other
                && count(o) > MAX_OTHER
            {
                return Err(format!(
                    "An answer of your own is {} characters: keep it to {MAX_OTHER}.",
                    count(o)
                ));
            }
            if !q.multiple && choices.len() + usize::from(other.is_some()) > 1 {
                return Err(format!(
                    "{:?} takes one option or an answer of your own, not both or several.",
                    q.text
                ));
            }
        }
        out.push(QuestionAnswer {
            question: q.text.clone(),
            choices,
            other,
        });
    }
    Ok(out)
}

fn note_of(note: Option<String>) -> Result<Option<String>, String> {
    let note = blank_to_none(note.as_deref());
    match &note {
        Some(n) if count(n) > MAX_NOTE => Err(format!("The note is {} characters: keep it to {MAX_NOTE}.", count(n))),
        _ => Ok(note),
    }
}

fn settle_review(
    page: &str,
    sections: &[String],
    names: &[String],
    comment_ids: &[String],
    canvas: Option<&Canvas>,
    root: &Path,
    folder: &str,
) -> Result<(Vec<ReviewPick>, Vec<ReviewComment>), String> {
    let canvas = canvas.ok_or_else(|| format!("The canvas of {folder} couldn't be read."))?;
    let gone = |name: &str| {
        format!("The section {name:?} isn't on the canvas anymore: skip this review, or ask the agent for a new one.")
    };
    let page = canvas.pages.iter().find(|p| p.id == page);
    let mut picks = Vec::new();
    for (i, id) in sections.iter().enumerate() {
        let known = names.get(i).unwrap_or(id);
        let p = page.ok_or_else(|| gone(known))?;
        let name = section_name(p, id).ok_or_else(|| gone(known))?;
        let frame = canvas
            .picks
            .get(id)
            .and_then(|fid| p.frames.iter().find(|f| &f.id == fid))
            .map(|f| PickedFrame {
                id: f.id.clone(),
                name: f.name.clone(),
                url: f.url.clone(),
                variant: f.variant.clone(),
            });
        picks.push(ReviewPick {
            section: NamedRef { id: id.clone(), name },
            frame,
        });
    }
    let mut comments = Vec::new();
    for cid in comment_ids {
        let c = canvas
            .comments
            .iter()
            .find(|c| &c.id == cid)
            .ok_or("A comment of this review was deleted: reopen the review.")?;
        let name = canvas
            .pages
            .iter()
            .flat_map(|p| &p.frames)
            .find(|f| f.id == c.frame)
            .map_or_else(|| c.frame.clone(), |f| f.name.clone());
        comments.push(ReviewComment {
            id: c.id.clone(),
            frame: NamedRef {
                id: c.frame.clone(),
                name,
            },
            anchor: c.anchor.clone(),
            body: c.body.clone(),
            capture: c.capture.as_ref().map(|p| root.join(p).to_string_lossy().into_owned()),
            replies: c
                .replies
                .iter()
                .map(|r| ThreadReply {
                    author: r.author.clone(),
                    body: r.body.clone(),
                })
                .collect(),
        });
    }
    Ok((picks, comments))
}

/// The user's reply to an open ask: validated against the ask (and the canvas for a review), then kept as its answer.
pub fn settle(ask: &mut Ask, reply: Reply, canvas: Option<&Canvas>, root: &Path, now: u64) -> Result<(), String> {
    ensure_open(ask)?;
    let answer = match (&ask.body, reply) {
        (AskBody::Questionnaire { questions }, Reply::Questionnaire { answers, note }) => {
            let note = note_of(note)?;
            let answers = settle_questions(questions, &answers)?;
            if note.is_none() && answers.iter().all(|a| a.choices.is_empty() && a.other.is_none()) {
                return Err("Give at least one answer or write a note before sending.".into());
            }
            Answer::Questionnaire { answers, note }
        }
        (
            AskBody::Review {
                page,
                sections,
                section_names,
                ..
            },
            Reply::Review { comments, note },
        ) => {
            let note = note_of(note)?;
            let (picks, comments) = settle_review(page, sections, section_names, &comments, canvas, root, &ask.folder)?;
            if note.is_none() && comments.is_empty() && picks.iter().all(|p| p.frame.is_none()) {
                return Err("A review reply is empty: pick a frame, add a comment or write a note.".into());
            }
            Answer::Review { picks, comments, note }
        }
        _ => {
            return Err(
                "This reply doesn't fit this ask: a questionnaire takes answers, a review takes comments.".into(),
            );
        }
    };
    ask.status = AskStatus::Answered;
    ask.answer = Some(answer);
    ask.settled_at = Some(now);
    Ok(())
}

pub fn skip(ask: &mut Ask, note: Option<String>, now: u64) -> Result<(), String> {
    ensure_open(ask)?;
    let note = note_of(note)?;
    ask.status = AskStatus::Skipped;
    ask.answer = Some(Answer::Skipped { note });
    ask.settled_at = Some(now);
    Ok(())
}

/// The agent withdraws its ask.
pub fn cancel(ask: &mut Ask, now: u64) -> Result<(), String> {
    ensure_open(ask)?;
    ask.status = AskStatus::Cancelled;
    ask.settled_at = Some(now);
    Ok(())
}

/// What `ask_user` and `ask_answer` give back for the ask as it stands.
pub fn answer_json(ask: &Ask) -> Value {
    let mut out = Map::new();
    let status = match ask.status {
        AskStatus::Open => "pending",
        AskStatus::Answered => "answered",
        AskStatus::Skipped => "skipped",
        AskStatus::Cancelled => "cancelled",
    };
    out.insert("status".into(), json!(status));
    out.insert("id".into(), json!(ask.id));
    if ask.status == AskStatus::Cancelled
        && let Some(reason) = &ask.reason
    {
        out.insert("reason".into(), json!(reason));
    }
    if ask.status == AskStatus::Open || ask.status == AskStatus::Cancelled {
        return Value::Object(out);
    }
    if let Some(Value::Object(fields)) = ask.answer.as_ref().and_then(|a| serde_json::to_value(a).ok()) {
        out.extend(fields.into_iter().filter(|(k, _)| k != "kind"));
    }
    Value::Object(out)
}

/// The answer to a call that ran out of time: the ask is still open, and says how its answer will come.
pub fn pending_json(ask: &Ask) -> Value {
    let (delivery, next) = if ask.terminal.is_some() {
        (
            "terminal",
            "End your turn: AVA types the answer into this terminal once you are idle. You can also call ask_answer with this id.",
        )
    } else {
        (
            "ask_answer",
            "End your turn, or carry on with other work, then call ask_answer with this id to read the answer.",
        )
    };
    let mut v = answer_json(ask);
    v["delivery"] = json!(delivery);
    v["next"] = json!(next);
    v
}

/// The captures of a review's comments, absolute, at most [`MAX_CAPTURES`].
pub fn capture_files(ask: &Ask) -> Vec<String> {
    match &ask.answer {
        Some(Answer::Review { comments, .. }) => comments
            .iter()
            .filter_map(|c| c.capture.clone())
            .take(MAX_CAPTURES)
            .collect(),
        _ => vec![],
    }
}

/// What is typed into the asking terminal for a late answer: short, one line per question.
pub fn delivery_text(ask: &Ask) -> String {
    let skipped = ask.status == AskStatus::Skipped;
    let mut lines = vec![format!(
        "[AVA] The user {} your ask \"{}\" ({}):",
        if skipped { "skipped" } else { "answered" },
        ask.title,
        ask.id
    )];
    match (&ask.body, &ask.answer) {
        (AskBody::Questionnaire { questions }, Some(Answer::Questionnaire { answers, note })) => {
            for q in questions {
                let label = q.header.as_deref().unwrap_or(&q.text);
                let given = answers.iter().find(|a| a.question == q.text || a.question == q.id);
                let mut parts: Vec<String> = Vec::new();
                if let Some(a) = given {
                    if !a.choices.is_empty() {
                        parts.push(a.choices.join(", "));
                    }
                    if let Some(o) = &a.other {
                        parts.push(format!("other: \"{o}\""));
                    }
                }
                let text = if parts.is_empty() {
                    "no preference: your call".to_string()
                } else {
                    parts.join("; ")
                };
                lines.push(format!("\"{label}\": {text}"));
            }
            if let Some(n) = note {
                lines.push(format!("Note: {n}"));
            }
        }
        (_, Some(Answer::Review { picks, comments, note })) => {
            for p in picks {
                let frame = p.frame.as_ref().map_or("no pick", |f| f.name.as_str());
                lines.push(format!("{}: {frame}", p.section.name));
            }
            lines.push(format!(
                "{} comment{}",
                comments.len(),
                if comments.len() == 1 { "" } else { "s" }
            ));
            if let Some(n) = note {
                lines.push(format!("Note: {n}"));
            }
            lines.push(format!(
                "Call ask_answer with id {} for the comments and their captures.",
                ask.id
            ));
        }
        (_, Some(Answer::Skipped { note: Some(n) })) => lines.push(format!("Note: {n}")),
        _ => {}
    }
    cut(&lines.join("\n"), DELIVERY_CHARS)
}

/// One line for the inbox: what was asked while open, what came back after.
pub fn summary(ask: &Ask) -> String {
    match (&ask.status, &ask.answer) {
        (AskStatus::Open, _) => match &ask.body {
            AskBody::Questionnaire { questions } => {
                format!(
                    "{} question{}",
                    questions.len(),
                    if questions.len() == 1 { "" } else { "s" }
                )
            }
            AskBody::Review { sections, .. } => {
                format!(
                    "Review of {} section{}",
                    sections.len(),
                    if sections.len() == 1 { "" } else { "s" }
                )
            }
        },
        (AskStatus::Cancelled, _) => match &ask.reason {
            Some(reason) => format!("Withdrawn by the agent: {reason}"),
            None => "Withdrawn by the agent".into(),
        },
        (AskStatus::Skipped, _) => "Skipped".into(),
        (_, Some(Answer::Questionnaire { answers, .. })) => {
            let given: Vec<String> = answers
                .iter()
                .flat_map(|a| a.choices.iter().cloned().chain(a.other.clone()))
                .collect();
            if given.is_empty() {
                "Answered with a note".into()
            } else {
                given.join(" · ")
            }
        }
        (_, Some(Answer::Review { picks, comments, .. })) => {
            let n = picks.iter().filter(|p| p.frame.is_some()).count();
            format!(
                "{n} pick{}, {} comment{}",
                if n == 1 { "" } else { "s" },
                comments.len(),
                if comments.len() == 1 { "" } else { "s" }
            )
        }
        _ => "Answered".into(),
    }
}

/// Drops the settled asks that are old, and the oldest beyond [`MAX_SETTLED`]. Open asks stay.
pub fn prune(asks: &mut Vec<Ask>, now: u64) {
    let settled_at = |a: &Ask| a.settled_at.unwrap_or(a.at);
    asks.retain(|a| a.status == AskStatus::Open || now.saturating_sub(settled_at(a)) <= KEEP_SETTLED_MS);
    let mut settled: Vec<(usize, u64)> = asks
        .iter()
        .enumerate()
        .filter(|(_, a)| a.status != AskStatus::Open)
        .map(|(i, a)| (i, settled_at(a)))
        .collect();
    if settled.len() <= MAX_SETTLED {
        return;
    }
    settled.sort_by_key(|(_, t)| std::cmp::Reverse(*t));
    let drop: std::collections::HashSet<usize> = settled[MAX_SETTLED..].iter().map(|(i, _)| *i).collect();
    let mut i = 0;
    asks.retain(|_| {
        i += 1;
        !drop.contains(&(i - 1))
    });
}

pub fn open_in(asks: &[Ask], project_id: &str) -> usize {
    asks.iter()
        .filter(|a| a.project_id == project_id && a.status == AskStatus::Open)
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Data;
    use serde_json::json;

    fn origin() -> Origin {
        Origin {
            project_id: "proj".into(),
            project_name: "Halden Store".into(),
            folder: "/r".into(),
            branch: "main".into(),
            member_id: None,
            agent: Some(AgentKind::Claude),
            terminal: Some("ab12cd34-7".into()),
            task_id: None,
            asked_by: Asker::Project { id: "proj".into() },
        }
    }

    fn canvas() -> Canvas {
        serde_json::from_value(json!({
            "pages": [
                {
                    "id": "p1", "name": "Checkout",
                    "sections": [
                        { "id": "sec-a", "name": "Checkout · 3 variants" },
                        { "id": "sec-e", "name": "Empty" },
                        { "id": "sec-b", "name": "Receipt" }
                    ],
                    "frames": [
                        { "id": "f-a", "name": "A · Cart", "url": "/variants/a", "section": "sec-a", "variant": "A" },
                        { "id": "f-b", "name": "B · Steps", "url": "/variants/b", "section": "sec-a", "variant": "B" },
                        { "id": "f-r", "name": "Receipt", "url": "/receipt", "section": "sec-b" }
                    ]
                },
                {
                    "id": "p2", "name": "Other",
                    "sections": [{ "id": "sec-o", "name": "Other" }],
                    "frames": [{ "id": "f-o", "name": "O", "url": "/o", "section": "sec-o" }]
                }
            ],
            "picks": { "sec-a": "f-b" },
            "comments": [
                { "id": "c1", "frame": "f-b", "body": "Too tight", "capture": ".ava/design/captures/c1.png" },
                { "id": "c2", "frame": "f-a", "body": "Wrong copy" },
                { "id": "c3", "frame": "f-a", "author": "Claude", "body": "Is the copy final?", "replies": [
                    { "id": "r1", "author": "you", "body": "No: Finance rewrites it.", "at": 30 }
                ] }
            ]
        }))
        .unwrap()
    }

    fn questionnaire() -> Ask {
        new_ask(
            "ask-1".into(),
            &json!({ "kind": "questionnaire", "questions": [
                { "question": "Where does a partial refund go?", "options": [{ "label": "Original card" }, { "label": "Store credit" }] },
                { "id": "ship", "header": "Shipping", "question": "Refund shipping?", "options": [{ "label": "Never" }, { "label": "Pro rata" }], "multiple": true },
            ]}),
            origin(),
            None,
            0,
            1000,
        )
        .unwrap()
    }

    fn review() -> Ask {
        new_ask(
            "ask-r".into(),
            &json!({ "kind": "review", "review": { "sections": ["sec-a", "Receipt"], "prompt": "Pick one" } }),
            origin(),
            Some(&canvas()),
            0,
            1000,
        )
        .unwrap()
    }

    fn reply_q1(label: &str) -> Reply {
        Reply::Questionnaire {
            answers: vec![QuestionAnswer {
                question: "q1".into(),
                choices: vec![label.into()],
                other: None,
            }],
            note: None,
        }
    }

    fn err(args: Value) -> String {
        new_ask("ask-x".into(), &args, origin(), Some(&canvas()), 0, 1).unwrap_err()
    }

    fn q(options: Value) -> Value {
        json!({ "kind": "questionnaire", "questions": [{ "question": "Which?", "options": options }] })
    }

    #[test]
    fn a_questionnaire_gets_ids_a_title_and_validates() {
        let ask = questionnaire();
        let AskBody::Questionnaire { questions } = &ask.body else {
            panic!()
        };
        assert_eq!((questions[0].id.as_str(), questions[1].id.as_str()), ("q1", "ship"));
        assert_eq!(ask.title, "Where does a partial refund go?");
        assert_eq!(ask.status, AskStatus::Open);
        assert_eq!(ask.at, 1000);
        assert!(questions[1].multiple && !questions[0].multiple);
        assert_eq!(questions[1].header.as_deref(), Some("Shipping"));
    }

    #[test]
    fn malformed_questions_are_refused_with_the_fix() {
        assert!(err(q(json!([{ "label": "A" }]))).contains("2 to 4 options"));
        let five = json!([{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"}]);
        assert!(err(q(five)).contains("2 to 4 options"));
        assert!(err(q(json!([{ "label": "Same" }, { "label": "Same" }]))).contains("Same"));
        let long = "x".repeat(81);
        assert!(err(q(json!([{ "label": long }, { "label": "B" }]))).contains("80"));
        let seven: Vec<Value> = (0..7)
            .map(|i| json!({ "question": format!("Q{i}?"), "options": [{ "label": "A" }, { "label": "B" }] }))
            .collect();
        assert!(err(json!({ "kind": "questionnaire", "questions": seven })).contains('6'));
        assert!(err(json!({ "kind": "poll" })).contains("questionnaire or review"));
        assert!(err(json!({ "kind": "questionnaire", "questions": [] })).contains("1 to 6"));
        let dup = json!({ "kind": "questionnaire", "questions": [
            { "id": "a", "question": "One?", "options": [{ "label": "A" }, { "label": "B" }] },
            { "id": "a", "question": "Two?", "options": [{ "label": "A" }, { "label": "B" }] }] });
        assert!(err(dup).contains("\"a\""));
    }

    #[test]
    fn the_twenty_first_open_ask_is_refused() {
        let args = q(json!([{ "label": "A" }, { "label": "B" }]));
        let e = new_ask("ask-x".into(), &args, origin(), None, 20, 1).unwrap_err();
        assert!(e.contains("20 open asks in Halden Store:"), "{e}");
        assert!(!e.contains("proj"), "the project by its name, not its id: {e}");
        assert!(e.contains("ask_cancel"));
        assert!(e.contains("the user can skip them in AVA's inbox"), "{e}");
        assert!(new_ask("ask-x".into(), &args, origin(), None, 19, 1).is_ok());
    }

    #[test]
    fn a_review_resolves_sections_by_name_on_one_page() {
        let c = canvas();
        let ok = |sections: Value| {
            new_ask(
                "ask-r".into(),
                &json!({ "kind": "review", "review": { "sections": sections } }),
                origin(),
                Some(&c),
                0,
                1,
            )
        };
        let ask = ok(json!(["Checkout · 3 variants"])).unwrap();
        let AskBody::Review {
            page,
            sections,
            section_names,
            prompt,
        } = &ask.body
        else {
            panic!()
        };
        assert_eq!(
            (page.as_str(), sections.as_slice(), prompt),
            ("p1", &["sec-a".to_string()][..], &None)
        );
        assert_eq!(section_names, &["Checkout · 3 variants".to_string()]);
        assert_eq!(ask.title, "Review Checkout · 3 variants");
        let two = ok(json!(["sec-a", "Receipt"])).unwrap();
        assert_eq!(two.title, "Review Checkout · 3 variants · Receipt");
        assert!(
            ok(json!(["Checkout · 3 variants", "Other"]))
                .unwrap_err()
                .contains("different pages")
        );
        assert!(ok(json!(["Empty"])).unwrap_err().contains("has no frames"));
        assert!(ok(json!(["Nope"])).unwrap_err().contains("design_frames"));
        assert!(ok(json!([])).is_err());
        // Entries that are not section ids or names are refused, not dropped.
        let e = ok(json!(["sec-a", 3])).unwrap_err();
        assert!(
            e.contains("review.sections") && e.contains("entry 2") && e.contains('3'),
            "{e}"
        );
        let e = ok(json!(["sec-a", "  "])).unwrap_err();
        assert!(
            e.contains("review.sections") && e.contains("entry 2") && e.contains("blank"),
            "{e}"
        );
        let e = ok(json!([null])).unwrap_err();
        assert!(e.contains("entry 1"), "{e}");
        let no_canvas = new_ask(
            "a".into(),
            &json!({ "kind": "review", "review": { "sections": ["sec-a"] } }),
            origin(),
            None,
            0,
            1,
        );
        assert!(no_canvas.unwrap_err().contains("couldn't be read"));
        let by_page = new_ask(
            "a".into(),
            &json!({ "kind": "review", "review": { "page": "Other", "sections": ["Other"] }, "title": "Mine" }),
            origin(),
            Some(&c),
            0,
            1,
        )
        .unwrap();
        assert_eq!(by_page.title, "Mine");
        assert!(matches!(&by_page.body, AskBody::Review { page, .. } if page == "p2"));
    }

    #[test]
    fn a_single_choice_takes_one_option_or_other_and_multiple_takes_several() {
        let ans = |question: &str, choices: &[&str], other: Option<&str>| Reply::Questionnaire {
            answers: vec![QuestionAnswer {
                question: question.into(),
                choices: choices.iter().map(|c| c.to_string()).collect(),
                other: other.map(String::from),
            }],
            note: None,
        };
        let go = |r: Reply| settle(&mut questionnaire(), r, None, Path::new("/r"), 5);
        assert!(go(ans("q1", &["Store credit"], None)).is_ok());
        assert!(go(ans("q1", &[], Some("Gift card"))).is_ok());
        assert!(
            go(ans("q1", &["Store credit", "Original card"], None))
                .unwrap_err()
                .contains("one option")
        );
        assert!(
            go(ans("q1", &["Store credit"], Some("Gift card")))
                .unwrap_err()
                .contains("one option")
        );
        assert!(go(ans("q1", &["Bitcoin"], None)).unwrap_err().contains("Bitcoin"));
        assert!(go(ans("nope", &["Never"], None)).unwrap_err().contains("nope"));
        assert!(go(ans("ship", &["Never", "Pro rata"], Some("Case by case"))).is_ok());
        let long = "x".repeat(2001);
        assert!(go(ans("q1", &[], Some(&long))).unwrap_err().contains("2000"));
    }

    #[test]
    fn a_reply_needs_one_answer_or_a_note() {
        let empty = Reply::Questionnaire {
            answers: vec![],
            note: None,
        };
        assert!(
            settle(&mut questionnaire(), empty, None, Path::new("/r"), 5)
                .unwrap_err()
                .contains("at least one answer")
        );
        let blank = Reply::Questionnaire {
            answers: vec![QuestionAnswer {
                question: "q1".into(),
                choices: vec![],
                other: Some("  ".into()),
            }],
            note: Some("  ".into()),
        };
        assert!(settle(&mut questionnaire(), blank, None, Path::new("/r"), 5).is_err());
        let note = Reply::Questionnaire {
            answers: vec![],
            note: Some("Ask finance".into()),
        };
        let mut ask = questionnaire();
        settle(&mut ask, note, None, Path::new("/r"), 5).unwrap();
        let Some(Answer::Questionnaire { answers, note }) = &ask.answer else {
            panic!()
        };
        assert_eq!(note.as_deref(), Some("Ask finance"));
        assert_eq!(answers.len(), 2);
        assert!(answers.iter().all(|a| a.choices.is_empty() && a.other.is_none()));
    }

    #[test]
    fn an_ask_settles_once() {
        let mut ask = questionnaire();
        settle(&mut ask, reply_q1("Store credit"), None, Path::new("/r"), 5).unwrap();
        assert_eq!((ask.status, ask.settled_at), (AskStatus::Answered, Some(5)));
        assert!(
            settle(&mut ask, reply_q1("Store credit"), None, Path::new("/r"), 6)
                .unwrap_err()
                .contains("already answered")
        );
        assert!(skip(&mut ask, None, 7).is_err());
        assert!(cancel(&mut ask, 8).is_err());
        let mut skipped = questionnaire();
        skip(&mut skipped, Some("later".into()), 5).unwrap();
        assert!(skip(&mut skipped, None, 6).unwrap_err().contains("already skipped"));
        let mut gone = questionnaire();
        cancel(&mut gone, 5).unwrap();
        assert!(cancel(&mut gone, 6).unwrap_err().contains("withdrawn by the agent"));
        assert_eq!(gone.status, AskStatus::Cancelled);
    }

    #[test]
    fn a_review_reply_snapshots_picks_and_the_given_comments() {
        let mut ask = review();
        let c = canvas();
        let reply = Reply::Review {
            comments: vec!["c1".into()],
            note: None,
        };
        settle(&mut ask, reply, Some(&c), Path::new("/r"), 9).unwrap();
        let Some(Answer::Review { picks, comments, .. }) = &ask.answer else {
            panic!()
        };
        assert_eq!(picks.len(), 2);
        assert_eq!(
            picks[0].section,
            NamedRef {
                id: "sec-a".into(),
                name: "Checkout · 3 variants".into()
            }
        );
        assert_eq!(
            picks[0].frame,
            Some(PickedFrame {
                id: "f-b".into(),
                name: "B · Steps".into(),
                url: "/variants/b".into(),
                variant: Some("B".into())
            })
        );
        assert_eq!(picks[1].section.name, "Receipt");
        assert_eq!(picks[1].frame, None);
        assert_eq!(comments.len(), 1);
        assert_eq!(
            comments[0].frame,
            NamedRef {
                id: "f-b".into(),
                name: "B · Steps".into()
            }
        );
        assert_eq!(comments[0].body, "Too tight");
        assert_eq!(comments[0].capture.as_deref(), Some("/r/.ava/design/captures/c1.png"));
        assert_eq!(capture_files(&ask), vec!["/r/.ava/design/captures/c1.png".to_string()]);
        assert_eq!(ask.settled_at, Some(9));
        assert!(comments[0].replies.is_empty());
        assert!(
            !answer_json(&ask)["comments"][0]
                .as_object()
                .unwrap()
                .contains_key("replies")
        );
    }

    /// An agent's comment the user replied to goes with its replies: the user's words are in them.
    #[test]
    fn a_review_sends_a_thread_you_replied_to_with_its_replies() {
        let mut ask = review();
        let reply = Reply::Review {
            comments: vec!["c3".into()],
            note: None,
        };
        settle(&mut ask, reply, Some(&canvas()), Path::new("/r"), 9).unwrap();
        let v = answer_json(&ask);
        assert_eq!(v["comments"][0]["body"], "Is the copy final?");
        assert_eq!(
            v["comments"][0]["replies"],
            json!([{ "author": "you", "body": "No: Finance rewrites it." }])
        );
    }

    #[test]
    fn a_review_reply_cannot_be_empty() {
        let mut empty_canvas = canvas();
        empty_canvas.picks.clear();
        let mut ask = review();
        let reply = Reply::Review {
            comments: vec![],
            note: Some("  ".into()),
        };
        let e = settle(&mut ask, reply, Some(&empty_canvas), Path::new("/r"), 9).unwrap_err();
        assert!(e.contains("pick") && e.contains("comment") && e.contains("note"), "{e}");
        assert_eq!(ask.status, AskStatus::Open);
        // A note alone, a comment alone, or a pick alone are each enough.
        let note = Reply::Review {
            comments: vec![],
            note: Some("None of them".into()),
        };
        assert!(settle(&mut review(), note, Some(&empty_canvas), Path::new("/r"), 9).is_ok());
        let comment = Reply::Review {
            comments: vec!["c2".into()],
            note: None,
        };
        assert!(settle(&mut review(), comment, Some(&empty_canvas), Path::new("/r"), 9).is_ok());
        let pick = Reply::Review {
            comments: vec![],
            note: None,
        };
        assert!(settle(&mut review(), pick, Some(&canvas()), Path::new("/r"), 9).is_ok());
        assert!(
            settle(
                &mut review(),
                Reply::Review {
                    comments: vec![],
                    note: None
                },
                None,
                Path::new("/r"),
                9
            )
            .unwrap_err()
            .contains("couldn't be read")
        );
        let unknown = Reply::Review {
            comments: vec!["zz".into()],
            note: None,
        };
        assert!(
            settle(&mut review(), unknown, Some(&canvas()), Path::new("/r"), 9)
                .unwrap_err()
                .contains("deleted")
        );
    }

    #[test]
    fn a_review_reply_names_a_section_that_is_gone() {
        let mut c = canvas();
        c.pages[0].sections.retain(|s| s.id != "sec-a");
        let mut ask = review();
        let reply = Reply::Review {
            comments: vec![],
            note: Some("x".into()),
        };
        let e = settle(&mut ask, reply, Some(&c), Path::new("/r"), 9).unwrap_err();
        // Named as it was when the ask was made: the section is gone, and its name with it.
        assert!(
            e.contains("\"Checkout · 3 variants\"") && e.contains("isn't on the canvas anymore"),
            "{e}"
        );
        assert_eq!(ask.status, AskStatus::Open);
        // An ask stored before the names were kept still names the section, by its id.
        let mut old = review();
        if let AskBody::Review { section_names, .. } = &mut old.body {
            section_names.clear();
        }
        let reply = Reply::Review {
            comments: vec![],
            note: Some("x".into()),
        };
        let e = settle(&mut old, reply, Some(&c), Path::new("/r"), 9).unwrap_err();
        assert!(e.contains("\"sec-a\""), "{e}");
    }

    #[test]
    fn answer_json_reads_back_each_status() {
        let mut ask = questionnaire();
        assert_eq!(answer_json(&ask), json!({ "status": "pending", "id": "ask-1" }));
        let reply = Reply::Questionnaire {
            answers: vec![QuestionAnswer {
                question: "q1".into(),
                choices: vec![],
                other: Some("Gift card".into()),
            }],
            note: Some("thanks".into()),
        };
        settle(&mut ask, reply, None, Path::new("/r"), 5).unwrap();
        let v = answer_json(&ask);
        assert_eq!(v["status"], "answered");
        assert_eq!(v["id"], "ask-1");
        assert_eq!(v["note"], "thanks");
        assert_eq!(v["answers"][0]["question"], "Where does a partial refund go?");
        assert_eq!(v["answers"][0]["choices"], json!([]));
        assert_eq!(v["answers"][0]["other"], "Gift card");
        let mut skipped = questionnaire();
        skip(&mut skipped, Some("later".into()), 5).unwrap();
        assert_eq!(
            answer_json(&skipped),
            json!({ "status": "skipped", "id": "ask-1", "note": "later" })
        );
        let mut gone = questionnaire();
        cancel(&mut gone, 5).unwrap();
        assert_eq!(answer_json(&gone), json!({ "status": "cancelled", "id": "ask-1" }));
        gone.reason = Some("Decided myself".into());
        assert_eq!(
            answer_json(&gone),
            json!({ "status": "cancelled", "id": "ask-1", "reason": "Decided myself" })
        );
        assert_eq!(summary(&gone), "Withdrawn by the agent: Decided myself");
        let mut r = review();
        settle(
            &mut r,
            Reply::Review {
                comments: vec!["c1".into()],
                note: None,
            },
            Some(&canvas()),
            Path::new("/r"),
            5,
        )
        .unwrap();
        let v = answer_json(&r);
        assert_eq!(v["picks"][0]["frame"]["name"], "B · Steps");
        assert_eq!(v["picks"][1]["frame"], Value::Null);
        assert_eq!(v["comments"][0]["capture"], "/r/.ava/design/captures/c1.png");
    }

    #[test]
    fn pending_json_says_how_the_answer_will_come() {
        let ask = questionnaire();
        let v = pending_json(&ask);
        assert_eq!(
            (v["status"].as_str(), v["delivery"].as_str()),
            (Some("pending"), Some("terminal"))
        );
        assert_eq!(v["id"], "ask-1");
        assert!(v["next"].as_str().unwrap().contains("terminal"));
        let mut loose = questionnaire();
        loose.terminal = None;
        let v = pending_json(&loose);
        assert_eq!(v["delivery"], "ask_answer");
        assert!(v["next"].as_str().unwrap().contains("ask_answer"));
    }

    #[test]
    fn delivery_text_lists_answers_and_stays_short() {
        let mut ask = questionnaire();
        settle(&mut ask, reply_q1("Store credit"), None, Path::new("/r"), 5).unwrap();
        let t = delivery_text(&ask);
        assert!(
            t.starts_with("[AVA] The user answered your ask \"Where does a partial refund go?\" (ask-1):"),
            "{t}"
        );
        assert!(t.contains("\"Where does a partial refund go?\": Store credit"), "{t}");
        assert!(t.contains("\"Shipping\": no preference: your call"), "{t}");
        let mut skipped = questionnaire();
        skip(&mut skipped, Some("busy".into()), 5).unwrap();
        let t = delivery_text(&skipped);
        assert!(t.contains("skipped your ask") && t.contains("Note: busy"), "{t}");
        let mut r = review();
        settle(
            &mut r,
            Reply::Review {
                comments: vec!["c1".into(), "c2".into()],
                note: Some("ok".into()),
            },
            Some(&canvas()),
            Path::new("/r"),
            5,
        )
        .unwrap();
        let t = delivery_text(&r);
        assert!(
            t.contains("Checkout · 3 variants: B · Steps") && t.contains("Receipt: no pick"),
            "{t}"
        );
        assert!(
            t.contains("2 comments") && t.contains("Call ask_answer with id ask-r"),
            "{t}"
        );
        let many: Vec<Value> = (0..6)
            .map(|i| json!({ "question": format!("Question {i}?"), "options": [{ "label": "A" }, { "label": "B" }] }))
            .collect();
        let mut big = new_ask(
            "ask-b".into(),
            &json!({ "kind": "questionnaire", "questions": many }),
            origin(),
            None,
            0,
            1,
        )
        .unwrap();
        let answers = (1..=6)
            .map(|i| QuestionAnswer {
                question: format!("q{i}"),
                choices: vec![],
                other: Some("y".repeat(2000)),
            })
            .collect();
        settle(
            &mut big,
            Reply::Questionnaire { answers, note: None },
            None,
            Path::new("/r"),
            5,
        )
        .unwrap();
        let t = delivery_text(&big);
        assert!(t.chars().count() <= DELIVERY_CHARS, "{}", t.chars().count());
        assert!(t.ends_with('…'));
    }

    #[test]
    fn prune_keeps_open_asks_and_recent_settled_ones() {
        let now = 100 * KEEP_SETTLED_MS;
        let day = 24 * 3600 * 1000;
        let mk = |id: &str, status: AskStatus, settled: Option<u64>| {
            let mut a = questionnaire();
            a.id = id.into();
            a.status = status;
            a.settled_at = settled;
            a
        };
        let mut asks = vec![
            mk("open-old", AskStatus::Open, None),
            mk("old", AskStatus::Answered, Some(now - 8 * day)),
            mk("fresh", AskStatus::Skipped, Some(now - day)),
        ];
        asks[0].at = now - 30 * day;
        prune(&mut asks, now);
        assert_eq!(
            asks.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["open-old", "fresh"]
        );
        let mut many: Vec<Ask> = (0..250)
            .map(|i| mk(&format!("s{i}"), AskStatus::Answered, Some(now - 1000 + i)))
            .collect();
        many.push(mk("open", AskStatus::Open, None));
        prune(&mut many, now);
        assert_eq!(many.len(), MAX_SETTLED + 1);
        assert!(many.iter().any(|a| a.id == "open") && many.iter().any(|a| a.id == "s249"));
        assert!(!many.iter().any(|a| a.id == "s0") && !many.iter().any(|a| a.id == "s49"));
        assert!(many.iter().any(|a| a.id == "s50"));
    }

    #[test]
    fn open_in_counts_one_projects_open_asks() {
        let mut other = questionnaire();
        other.project_id = "else".into();
        let mut done = questionnaire();
        cancel(&mut done, 1).unwrap();
        assert_eq!(open_in(&[questionnaire(), questionnaire(), other, done], "proj"), 2);
    }

    #[test]
    fn serde_shapes_are_camel_case_and_tagged() {
        let v = serde_json::to_value(questionnaire()).unwrap();
        assert_eq!(v["projectId"], "proj");
        assert_eq!(v["status"], "open");
        assert_eq!(v["body"]["kind"], "questionnaire");
        assert_eq!(v["agent"], "claude");
        assert!(v.get("answer").is_none() && v.get("settledAt").is_none());
        let back: Ask = serde_json::from_value(v).unwrap();
        assert_eq!(back, questionnaire());
        let a: Answer = serde_json::from_value(json!({ "kind": "skipped" })).unwrap();
        assert_eq!(a, Answer::Skipped { note: None });
        let d = serde_json::to_value(Delivery {
            by: DeliveredBy::Terminal,
            at: 3,
        })
        .unwrap();
        assert_eq!(d, json!({ "by": "terminal", "at": 3 }));
    }

    #[test]
    fn an_old_file_without_asks_loads() {
        let d: Data = serde_json::from_str("{}").unwrap();
        assert!(d.asks.is_empty());
    }

    #[test]
    fn an_ask_of_a_kind_this_build_does_not_know_is_left_out_not_fatal() {
        let ask = |id: &str, kind: &str| {
            json!({
                "id": id, "projectId": "p1", "folder": "/r", "at": 1, "title": "T",
                "body": { "kind": kind, "questions": [{
                    "id": "q1", "text": "Q?", "options": [{ "label": "A" }, { "label": "B" }]
                }] },
                "status": "open"
            })
        };
        let mut future = ask("ask-2", "questionnaire");
        future["status"] = json!("deferred");
        let d: Data = serde_json::from_value(json!({
            "asks": [ask("ask-1", "questionnaire"), ask("ask-3", "poll"), future]
        }))
        .unwrap();
        let ids: Vec<&str> = d.asks.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["ask-1"]);
        let d: Data = serde_json::from_value(json!({ "asks": null })).unwrap();
        assert!(d.asks.is_empty());
    }

    #[test]
    fn an_ask_says_who_asked_and_an_old_one_is_its_projects() {
        let args = q(json!([{ "label": "A" }, { "label": "B" }]));
        let lead = Origin {
            asked_by: Asker::Lead,
            ..origin()
        };
        let ask = new_ask("ask-x".into(), &args, lead, None, 0, 1).unwrap();
        assert_eq!(asker(&ask), Asker::Lead);
        let v = serde_json::to_value(&ask).unwrap();
        assert_eq!(v["askedBy"], json!({ "kind": "lead" }));
        let mut old = v.clone();
        old.as_object_mut().unwrap().remove("askedBy");
        let old: Ask = serde_json::from_value(old).unwrap();
        assert_eq!(asker(&old), Asker::Project { id: "proj".into() });
        let linked = Asker::Project { id: "p2".into() };
        assert_eq!(
            serde_json::to_value(&linked).unwrap(),
            json!({ "kind": "project", "id": "p2" })
        );
    }

    /// The sentences the browser backend repeats (`questionnaireRefusal` in `lib/asks.ts`, tested with the same ones).
    #[test]
    fn a_questionnaire_reply_is_refused_with_the_sentences_the_ui_mirrors() {
        let refusal = |answers: Vec<(&str, Vec<&str>, Option<&str>)>, note: Option<&str>| {
            let reply = Reply::Questionnaire {
                answers: answers
                    .into_iter()
                    .map(|(q, choices, other)| QuestionAnswer {
                        question: q.into(),
                        choices: choices.into_iter().map(String::from).collect(),
                        other: other.map(String::from),
                    })
                    .collect(),
                note: note.map(String::from),
            };
            settle(&mut questionnaire(), reply, None, Path::new("/r"), 2).err()
        };
        let q1 = "Where does a partial refund go?";
        assert_eq!(
            refusal(vec![(q1, vec!["Original card", "Store credit"], None)], None).as_deref(),
            Some("\"Where does a partial refund go?\" takes one option or an answer of your own, not both or several.")
        );
        assert_eq!(
            refusal(vec![(q1, vec!["Store credit"], Some("Cash"))], None).as_deref(),
            Some("\"Where does a partial refund go?\" takes one option or an answer of your own, not both or several.")
        );
        assert_eq!(
            refusal(vec![(q1, vec!["Cash"], None)], None).as_deref(),
            Some("\"Cash\" isn't an option of \"Where does a partial refund go?\": pick one of its labels.")
        );
        assert_eq!(
            refusal(vec![("nope", vec![], None)], None).as_deref(),
            Some("\"nope\" isn't a question of this ask.")
        );
        assert_eq!(
            refusal(vec![(q1, vec![], Some("  "))], None).as_deref(),
            Some("Give at least one answer or write a note before sending.")
        );
        assert_eq!(refusal(vec![], Some("Ask Finance")), None);
        assert_eq!(
            refusal(vec![("ship", vec!["Never", "Pro rata"], Some("Half"))], None),
            None
        );
    }
}
