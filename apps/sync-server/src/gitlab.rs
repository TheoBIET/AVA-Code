//! Signing in with GitLab, on gitlab.com or a self-hosted instance, as with GitHub: OAuth's device flow through the
//! instance's application set on the server (`AVA_SYNC_GITLAB_URL`, `AVA_SYNC_GITLAB_CLIENT_ID`, a non-confidential
//! application with the device grant), scopes `openid read_user` only. The person's own GitLab token never reaches the
//! server, and the server's never reaches AVA: AVA gets the server's session token, as with GitHub.
//!
//! The grant GitLab answers (an access token good for two hours, and a refresh token) is kept with the member's
//! session, in place of GitHub's token, written `gitlab:{json}`. It only reads who the person is and the groups they
//! are in (OpenID Connect's `userinfo`), for the allowlist's `group:<path>` entries; it is refreshed when it expires.
//! A GitLab account's login on the server is `username@host` (`alice@gitlab.com`): it cannot be taken for a GitHub
//! login, which has no `@`.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;

/// How a stored GitLab grant starts, where a GitHub token would be.
pub const PREFIX: &str = "gitlab:";
/// Who the person is and their groups (`openid`), and their username (`read_user`): nothing of their projects.
pub const SCOPE: &str = "openid read_user";
/// A grant is refreshed this long before GitLab says it expires.
const MARGIN_MS: u64 = 60_000;

/// What GitLab granted the server: kept with the member's session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grant {
    pub access: String,
    #[serde(default)]
    pub refresh: Option<String>,
    /// When the access token expires, in milliseconds since the epoch.
    pub expires: u64,
}

impl Grant {
    pub fn encode(&self) -> String {
        format!("{PREFIX}{}", serde_json::to_string(self).unwrap_or_default())
    }

    pub fn decode(text: &str) -> Option<Self> {
        serde_json::from_str(text.strip_prefix(PREFIX)?).ok()
    }

    pub fn expired(&self, now: u64) -> bool {
        now + MARGIN_MS >= self.expires
    }
}

/// Whether a stored token is a GitLab grant (not a GitHub token).
pub fn is_grant(token: &str) -> bool {
    token.starts_with(PREFIX)
}

/// The grant in a token endpoint's answer, `None` without an access token.
pub fn grant_of(answer: &Value, now: u64) -> Option<Grant> {
    let access = answer["access_token"].as_str().filter(|t| !t.is_empty())?;
    let lasts = answer["expires_in"].as_u64().unwrap_or(7200);
    Some(Grant {
        access: access.to_owned(),
        refresh: answer["refresh_token"].as_str().map(str::to_owned),
        expires: now + lasts * 1000,
    })
}

/// The instance's host, as logins name it: `https://gitlab.example.com/` → `gitlab.example.com`.
pub fn host_of(web: &str) -> String {
    let web = web.trim().trim_end_matches('/');
    web.strip_prefix("https://")
        .or_else(|| web.strip_prefix("http://"))
        .unwrap_or(web)
        .to_lowercase()
}

/// A GitLab account's login on the server: `username@host`.
pub fn login_of(username: &str, host: &str) -> String {
    format!("{}@{host}", username.to_lowercase())
}

/// Whether someone in `groups` (full paths, as GitLab's `groups` claim lists them) is in the allowlist's `group`: the
/// group itself, or one of its subgroups.
pub fn in_group(groups: &[String], group: &str) -> bool {
    let group = group.trim_matches('/').to_lowercase();
    !group.is_empty()
        && groups.iter().any(|g| {
            let g = g.to_lowercase();
            g == group || g.strip_prefix(&group).is_some_and(|rest| rest.starts_with('/'))
        })
}

/// `application/x-www-form-urlencoded`, as OAuth's endpoints take it.
fn form(pairs: &[(&str, &str)]) -> String {
    let encode = |text: &str| {
        let mut out = String::with_capacity(text.len());
        for byte in text.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                out.push(byte as char);
            } else {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
        out
    };
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

async fn post_form(s: &AppState, path: &str, pairs: &[(&str, &str)]) -> Option<Value> {
    let response = s
        .http
        .post(format!("{}{path}", s.access.gitlab_web.trim_end_matches('/')))
        .header("accept", "application/json")
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form(pairs))
        .send()
        .await
        .ok()?;
    response.json().await.ok()
}

/// A device code from GitLab: `(device_code, user_code, where to enter it, interval, expires in)`.
pub struct Started {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub interval: Duration,
    pub expires_in: Duration,
}

/// Asks GitLab for a device code; `None` when it did not give one.
pub async fn start(s: &AppState) -> Option<Started> {
    let answer = post_form(
        s,
        "/oauth/authorize_device",
        &[("client_id", &s.access.gitlab_client_id), ("scope", SCOPE)],
    )
    .await?;
    let text = |key: &str| answer[key].as_str().filter(|t| !t.is_empty()).map(str::to_owned);
    Some(Started {
        device_code: text("device_code")?,
        user_code: text("user_code")?,
        // The page with the code filled in, when GitLab gives it: the person only approves.
        verification_uri: text("verification_uri_complete").or_else(|| text("verification_uri"))?,
        interval: Duration::from_secs(answer["interval"].as_u64().unwrap_or(5)),
        expires_in: Duration::from_secs(answer["expires_in"].as_u64().unwrap_or(900)),
    })
}

/// GitLab's answer to a device code: a grant, or `error` (`authorization_pending`, `slow_down`, `access_denied`,
/// `expired_token`); `None` when it did not answer.
pub async fn poll(s: &AppState, device_code: &str) -> Option<Value> {
    post_form(
        s,
        "/oauth/token",
        &[
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("device_code", device_code),
            ("client_id", &s.access.gitlab_client_id),
        ],
    )
    .await
}

/// A new grant for an expired one; `None` when GitLab refused it (revoked) or did not answer.
pub async fn refresh(s: &AppState, grant: &Grant, now: u64) -> Option<Grant> {
    let refresh = grant.refresh.as_deref()?;
    let answer = post_form(
        s,
        "/oauth/token",
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &s.access.gitlab_client_id),
        ],
    )
    .await?;
    grant_of(&answer, now)
}

/// Who the grant's account is, and the groups they are in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    pub username: String,
    pub groups: Vec<String>,
}

/// What OpenID Connect's `userinfo` says.
#[derive(Debug, Deserialize)]
struct UserInfo {
    #[serde(default)]
    preferred_username: Option<String>,
    #[serde(default)]
    nickname: Option<String>,
    #[serde(default)]
    groups: Vec<String>,
}

/// The account and its groups; `None` when GitLab did not accept the token or did not answer.
pub async fn person(s: &AppState, access: &str) -> Option<Person> {
    let response = s
        .http
        .get(format!("{}/oauth/userinfo", s.access.gitlab_web.trim_end_matches('/')))
        .bearer_auth(access)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let info: UserInfo = response.json().await.ok()?;
    let username = info
        .preferred_username
        .or(info.nickname)
        .filter(|u| !u.trim().is_empty())?;
    Some(Person {
        username,
        groups: info.groups,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn grants_are_kept_and_read_back() {
        let grant = grant_of(
            &json!({ "access_token": "a1", "refresh_token": "r1", "expires_in": 7200, "token_type": "Bearer" }),
            1_000,
        )
        .unwrap();
        assert_eq!(grant.expires, 7_201_000);
        let kept = grant.encode();
        assert!(is_grant(&kept));
        assert_eq!(Grant::decode(&kept), Some(grant.clone()));
        assert!(!grant.expired(1_000));
        assert!(grant.expired(7_150_000), "refreshed a minute early");
        assert!(grant_of(&json!({ "error": "authorization_pending" }), 0).is_none());
        assert!(!is_grant("gho_abc"));
    }

    #[test]
    fn names_accounts_by_host() {
        assert_eq!(host_of("https://GitLab.Halden.dev/"), "gitlab.halden.dev");
        assert_eq!(login_of("Alice.M", "gitlab.com"), "alice.m@gitlab.com");
    }

    #[test]
    fn groups_take_their_subgroups() {
        let groups = vec!["halden/platform".to_owned(), "oss".to_owned()];
        assert!(in_group(&groups, "halden/platform"));
        assert!(in_group(&groups, "Halden"), "a subgroup is in its group");
        assert!(in_group(&groups, "oss"));
        assert!(!in_group(&groups, "halden/platform/infra"));
        assert!(!in_group(&groups, "hal"));
        assert!(!in_group(&groups, ""));
    }

    #[test]
    fn encodes_forms() {
        assert_eq!(
            form(&[("scope", "openid read_user"), ("x", "a/b")]),
            "scope=openid%20read_user&x=a%2Fb"
        );
    }
}
