//! Cloning a service's repository into the project's folder: `gh` for GitHub; for a GitLab, `glab repo clone` when
//! glab clones over SSH from that host, then HTTPS with glab's token (given to git for that one command, never written
//! anywhere); `git` as it is otherwise. Every way tried is told in the error, with what it said and a hint for the
//! causes known, so that a failure can be read and copied.

use std::path::{Path, PathBuf};

use crate::repo::{Provider, Repo};
use crate::wsl::Command;

type Result<T> = std::result::Result<T, String>;

/// A credential helper that answers git with glab's token from the environment, for `AVA_GIT_HOST` alone: `get` only,
/// so nothing is stored or erased. Run by git through `sh` with the operation after it.
const TOKEN_HELPER: &str = r#"!f() { test "$1" = get || exit 0; h=; while read -r l; do case "$l" in host=*) h="${l#host=}";; esac; done; test -n "$AVA_GIT_HOST" && test "$h" = "$AVA_GIT_HOST" || exit 0; echo username=oauth2; echo "password=$AVA_GIT_TOKEN"; }; f"#;

/// glab's token for an HTTP(S) remote on a host glab is signed in to (by its own key, the port included: never sent
/// to a host it only looks like), given to one git command at a time: the vault's pushes and pulls on a GitLab.
pub(crate) struct GlabToken {
    /// `host[:port]`, as git asks its credential helper for it.
    host: String,
    token: String,
}

impl GlabToken {
    /// For `remote`; `None` for an SSH remote, or a host glab has no login for (git then uses the user's own setup).
    pub(crate) fn for_remote(remote: &str) -> Option<Self> {
        let remote = remote.trim();
        if !is_http(remote) {
            return None;
        }
        let host = authority(remote)?.to_owned();
        let config = crate::gitlab::config();
        let login = crate::gitlab::match_host(&config.hosts, &host)?;
        let token = crate::gitlab::token_of(login)?;
        Some(Self { host, token })
    }

    /// The options that go before git's subcommand, and the environment that goes with them: the user's helpers
    /// dropped for this command, so that none stores the token.
    pub(crate) fn apply<'a>(&self, command: &'a mut Command) -> &'a mut Command {
        command
            .args(["-c", "credential.helper=", "-c"])
            .arg(format!("credential.helper={TOKEN_HELPER}"))
            .env("AVA_GIT_HOST", &self.host)
            .env("AVA_GIT_TOKEN", &self.token)
            .env("GIT_ASKPASS", "")
    }

    /// `text` with the token blanked out.
    pub(crate) fn hide(&self, text: &str) -> String {
        if self.token.is_empty() {
            text.to_owned()
        } else {
            text.replace(&self.token, "***")
        }
    }
}

/// A way to clone.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Method {
    /// `gh repo clone owner/repo`.
    Gh { path: String },
    /// `glab repo clone group/repo` with `GITLAB_HOST`: over SSH, as glab is set up for the host.
    Glab { path: String, host: String },
    /// `git clone` of an HTTPS URL, glab's token for the host given through a credential helper.
    HttpsToken { url: String, host: String },
    /// `git clone` as is: the user's SSH key or credential helper, if any.
    Git { url: String },
}

/// What glab has for the repository's host.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Login {
    /// The host's key in glab's config (`gitlab.acme.lan:8443`).
    host: String,
    /// `ssh` or `https`.
    git_protocol: String,
    /// `http` when glab talks to the host without TLS.
    insecure: bool,
    /// The host matched only loosely (`acme.lan` for `gitlab.acme.lan`): the HTTPS URL is made on glab's host.
    loose: bool,
}

/// What the plan is made from, found on this machine.
struct Machine {
    gh: Option<PathBuf>,
    glab: Option<PathBuf>,
    git: PathBuf,
    /// glab's login for the host, and its token.
    login: Option<(Login, String)>,
}

/// A way tried, as the error tells it.
#[derive(Debug, Clone)]
struct Attempt {
    method: Method,
    /// The command run, without a secret.
    command: String,
    /// What it printed (stderr, else stdout), the token blanked out.
    output: String,
}

/// Clones the repository at `target`, which does not exist yet (its parents are made).
pub(crate) fn clone_into(target: &Path, repo: Option<&Repo>, remote: Option<&str>) -> Result<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Could not create {}: {e}. Check that the project's folder is yours and writable.",
                parent.display()
            )
        })?;
    }
    let machine = find_machine(repo);
    let methods = plan(
        repo,
        remote,
        machine.gh.is_some(),
        machine.glab.is_some(),
        machine.login.as_ref().map(|(l, _)| l),
    );
    if methods.is_empty() {
        return Err("This service has no repository to clone.".into());
    }
    let token = machine.login.as_ref().map(|(_, t)| t.as_str());
    let mut attempts = Vec::new();
    for method in methods {
        let (ok, attempt) = run(&machine, &method, target, token);
        if ok {
            return Ok(());
        }
        attempts.push(attempt);
        // A clone that failed halfway leaves its folder: the next way needs it gone. It did not exist before.
        if target.exists() {
            let _ = std::fs::remove_dir_all(target);
        }
    }
    let host = repo
        .map(|r| r.host.as_str())
        .or(remote.and_then(host_of))
        .unwrap_or("its host");
    Err(report(
        repo,
        remote,
        target,
        host,
        machine.login.as_ref().map(|(l, _)| l),
        machine.glab.is_some(),
        &attempts,
    ))
}

/// Whether the repository is a GitLab's: saved as one, or on a host glab is signed in to whatever was saved (a GitLab
/// once taken for a GitHub Enterprise). github.com never is.
fn is_gitlab(repo: &Repo) -> bool {
    !repo.host.eq_ignore_ascii_case("github.com")
        && (repo.provider == Provider::Gitlab || crate::repo::is_known_gitlab(&repo.host))
}

fn find_machine(repo: Option<&Repo>) -> Machine {
    let git = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let github = repo.is_some_and(|r| r.provider == Provider::Github);
    let gitlab = repo.filter(|r| is_gitlab(r));
    let login = gitlab.and_then(|repo| {
        let config = crate::gitlab::config();
        let strict = crate::gitlab::match_host(&config.hosts, &repo.host).is_some();
        let host = crate::gitlab::match_host_loosely(&config.hosts, &repo.host)?;
        let token = crate::gitlab::token_of(host)?;
        let login = Login {
            host: host.host.clone(),
            git_protocol: config.git_protocol(&host.host).to_ascii_lowercase(),
            insecure: host.api_protocol.as_deref() == Some("http"),
            loose: !strict,
        };
        Some((login, token))
    });
    Machine {
        gh: github.then(crate::github::gh_path).flatten(),
        glab: gitlab.and_then(|_| crate::gitlab::glab_path()),
        git,
        login,
    }
}

/// The ways to try, in order.
fn plan(repo: Option<&Repo>, remote: Option<&str>, gh: bool, glab: bool, login: Option<&Login>) -> Vec<Method> {
    let mut out = Vec::new();
    let Some(repo) = repo else {
        if let Some(remote) = remote {
            out.push(Method::Git {
                url: crate::repos::without_credentials(remote.trim()),
            });
        }
        return out;
    };
    if repo.provider == Provider::Github && gh {
        out.push(Method::Gh {
            path: repo.path.clone(),
        });
        return out;
    }
    let https = https_url(repo, remote);
    if is_gitlab(repo)
        && let Some(login) = login
    {
        if login.git_protocol != "https" && glab && !login.loose {
            out.push(Method::Glab {
                path: repo.path.clone(),
                host: login.host.clone(),
            });
        }
        let url = token_url(&https, &repo.path, login);
        let host = authority(&url).unwrap_or(&login.host).to_owned();
        out.push(Method::HttpsToken { url, host });
        return out;
    }
    // No login AVA can use: the remote as it is (an SSH one with the user's key), then HTTPS (their credential helper).
    if let Some(remote) = remote.filter(|r| !is_http(r)) {
        out.push(Method::Git { url: remote.to_owned() });
    }
    out.push(Method::Git { url: https });
    out
}

/// The repository's HTTPS URL: its remote when that is one (a port or a sub-path kept), else its web page's.
fn https_url(repo: &Repo, remote: Option<&str>) -> String {
    remote
        .filter(|r| is_http(r))
        .map(|r| crate::repos::without_credentials(r.trim()))
        .unwrap_or_else(|| repo.url.clone())
}

/// The HTTPS URL glab's token goes with: on glab's host when it matched only loosely or names a port the URL does not
/// (an SSH URL keeps none), over HTTP when glab talks HTTP to it.
fn token_url(https: &str, path: &str, login: &Login) -> String {
    let url_host = authority(https).unwrap_or_default();
    let glab_port = login.host.contains(':');
    let url = if login.loose || (glab_port && !url_host.contains(':')) {
        format!("https://{}/{}", login.host, path)
    } else {
        https.to_owned()
    };
    if login.insecure {
        url.replacen("https://", "http://", 1)
    } else {
        url
    }
}

fn is_http(url: &str) -> bool {
    let url = url.trim();
    url.starts_with("https://") || url.starts_with("http://")
}

/// `host[:port]` of an `http(s)` URL.
fn authority(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split('/').next()?;
    let authority = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    (!authority.is_empty()).then_some(authority)
}

/// The host of any remote URL, for the error.
fn host_of(remote: &str) -> Option<&str> {
    authority(remote).or_else(|| {
        let rest = remote.split_once('@').map_or(remote, |(_, r)| r);
        rest.split(':').next().filter(|h| !h.is_empty())
    })
}

fn run(machine: &Machine, method: &Method, target: &Path, token: Option<&str>) -> (bool, Attempt) {
    let shown = target.display().to_string();
    let (mut command, display) = match method {
        Method::Gh { path } => {
            let mut c = Command::new(machine.gh.as_deref().unwrap_or(Path::new("gh")));
            c.args(["repo", "clone", path]).arg(target);
            (c, format!("gh repo clone {path} {shown}"))
        }
        Method::Glab { path, host } => {
            let mut c = Command::new(machine.glab.as_deref().unwrap_or(Path::new("glab")));
            // By its path on the host, so that glab clones it with the protocol it was set up with; a full URL would
            // go to git as is.
            c.args(["repo", "clone", path]).arg(target).env("GITLAB_HOST", host);
            (c, format!("GITLAB_HOST={host} glab repo clone {path} {shown}"))
        }
        Method::HttpsToken { url, host } => {
            let mut c = Command::new(&machine.git);
            // `-c` before `clone`: for this command only, never written into the clone's config. The first, empty,
            // drops the user's helpers, so that none stores the token.
            c.args(["-c", "credential.helper=", "-c"])
                .arg(format!("credential.helper={TOKEN_HELPER}"))
                .args(["clone", "--quiet", "--", url])
                .arg(target)
                .env("AVA_GIT_HOST", host)
                .env("AVA_GIT_TOKEN", token.unwrap_or_default())
                .env("GIT_ASKPASS", "");
            (
                c,
                format!("git -c credential.helper=<glab's token for {host}> clone {url} {shown}"),
            )
        }
        Method::Git { url } => {
            let mut c = Command::new(&machine.git);
            // `--`: a URL is never taken for an option.
            c.args(["clone", "--quiet", "--", url]).arg(target);
            (c, format!("git clone {url} {shown}"))
        }
    };
    let output = command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .output();
    let (ok, text) = match output {
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_owned();
            let text = if err.is_empty() {
                String::from_utf8_lossy(&o.stdout).trim().to_owned()
            } else {
                err
            };
            let text = if text.is_empty() && !o.status.success() {
                format!("It stopped with {} and said nothing.", o.status)
            } else {
                text
            };
            (o.status.success(), text)
        }
        Err(e) => (false, format!("Could not run it: {e}")),
    };
    let text = match token.filter(|t| !t.is_empty()) {
        Some(t) => text.replace(t, "***"),
        None => text,
    };
    (
        ok,
        Attempt {
            method: method.clone(),
            command: display,
            output: text,
        },
    )
}

fn label(method: &Method) -> String {
    match method {
        Method::Gh { .. } => "GitHub CLI (gh)".into(),
        Method::Glab { host, .. } => format!("GitLab CLI over SSH (glab's git_protocol for {host})"),
        Method::HttpsToken { host, .. } => format!("HTTPS with glab's login for {host}"),
        Method::Git { url } if is_http(url) => "HTTPS without a login (git's own credential helper, if any)".into(),
        Method::Git { .. } => "git over SSH (this machine's SSH key)".into(),
    }
}

/// The error: what failed, each way tried with what it said, then what to do.
fn report(
    repo: Option<&Repo>,
    remote: Option<&str>,
    target: &Path,
    host: &str,
    login: Option<&Login>,
    glab: bool,
    attempts: &[Attempt],
) -> String {
    let what = repo.map_or_else(|| remote.unwrap_or("the repository").to_owned(), |r| r.path.clone());
    let mut out = format!("Could not clone {what} from {host} into {}.\n", target.display());
    for (i, a) in attempts.iter().enumerate() {
        out.push_str(&format!("\n{}. {}\n   $ {}\n", i + 1, label(&a.method), a.command));
        for line in a.output.lines() {
            out.push_str("   ");
            out.push_str(line);
            out.push('\n');
        }
    }
    let hints = hints(repo, host, login, glab, attempts);
    if !hints.is_empty() {
        out.push('\n');
        for hint in hints {
            out.push_str("Hint: ");
            out.push_str(&hint);
            out.push('\n');
        }
    }
    out.trim_end().to_owned()
}

/// What to do, by what the ways tried said.
fn hints(repo: Option<&Repo>, host: &str, login: Option<&Login>, glab: bool, attempts: &[Attempt]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |hint: String| {
        if !out.contains(&hint) {
            out.push(hint);
        }
    };
    let said = |a: &Attempt, words: &[&str]| {
        let text = a.output.to_ascii_lowercase();
        words.iter().any(|w| text.contains(w))
    };
    let ssh_refused = [
        "permission denied (publickey",
        "host key verification failed",
        "no supported authentication methods",
        "could not read from remote repository",
    ];
    let auth = [
        "could not read username",
        "could not read password",
        "authentication failed",
        "access denied",
        "terminal prompts disabled",
        "http basic",
        "returned error: 401",
        "returned error: 403",
    ];
    let gitlab = repo.is_some_and(is_gitlab);
    for (i, a) in attempts.iter().enumerate() {
        let retried = i + 1 < attempts.len();
        let over_ssh =
            matches!(&a.method, Method::Glab { .. }) || matches!(&a.method, Method::Git { url } if !is_http(url));
        if over_ssh && said(a, &ssh_refused) {
            add(if retried {
                format!("{host} refused this machine's SSH key (or has none it knows): AVA retried over HTTPS, below.")
            } else {
                format!("{host} refused this machine's SSH key (or has none it knows): add one to your account there.")
            });
        }
        if said(
            a,
            &[
                "could not resolve host",
                "name or service not known",
                "temporary failure in name resolution",
            ],
        ) {
            add(format!(
                "{host} could not be found from this machine: check its name, your VPN or your DNS."
            ));
        } else if said(
            a,
            &[
                "connection refused",
                "timed out",
                "failed to connect",
                "no route to host",
            ],
        ) {
            add(format!(
                "{host} could not be reached from this machine: check your network, VPN or proxy (and the port)."
            ));
        }
        if said(
            a,
            &[
                "ssl certificate",
                "certificate verify",
                "self signed certificate",
                "self-signed certificate",
                "server certificate verification failed",
            ],
        ) {
            add(format!(
                "git does not trust {host}'s certificate (a company's own authority?): add it to this machine's trusted certificates, or point git's http.sslCAInfo to it."
            ));
        }
        if said(
            a,
            &[
                "not found",
                "could not be found",
                "does not exist",
                "returned error: 404",
                "could not find repository",
            ],
        ) && !said(a, &["command not found"])
        {
            add(format!(
                "The repository was not found on {host}: check the service's repository URL, and that your account there can see it."
            ));
        }
        if matches!(&a.method, Method::HttpsToken { .. }) && said(a, &auth) {
            add(format!(
                "{host} refused glab's login: run `glab auth login --hostname {}` again (its token may have expired or lack the read_repository scope).",
                login.map_or(host, |l| l.host.as_str())
            ));
        }
        if matches!(&a.method, Method::Git { url } if is_http(url)) && said(a, &auth) && gitlab && login.is_none() {
            add(format!(
                "AVA has no GitLab login for {host}: run `glab auth login --hostname {host}` in a terminal, then link it in Settings → GitHub & GitLab."
            ));
        }
    }
    if gitlab && login.is_none() && !glab {
        add("The GitLab CLI (glab) was not found on this machine: install it to clone private repositories with your login.".into());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gitlab(url: &str) -> Repo {
        crate::repo::parse(url).unwrap()
    }

    fn login(host: &str, protocol: &str) -> Login {
        Login {
            host: host.into(),
            git_protocol: protocol.into(),
            insecure: false,
            loose: false,
        }
    }

    #[test]
    fn tries_glab_over_ssh_then_https_with_its_token() {
        let repo = gitlab("https://gitlab.acme.lan/platform/billing/api");
        let methods = plan(Some(&repo), None, false, true, Some(&login("gitlab.acme.lan", "ssh")));
        assert_eq!(
            methods,
            vec![
                Method::Glab {
                    path: "platform/billing/api".into(),
                    host: "gitlab.acme.lan".into()
                },
                Method::HttpsToken {
                    url: "https://gitlab.acme.lan/platform/billing/api".into(),
                    host: "gitlab.acme.lan".into()
                },
            ]
        );
        // glab set to HTTPS for the host: straight to HTTPS.
        let methods = plan(Some(&repo), None, false, true, Some(&login("gitlab.acme.lan", "https")));
        assert!(matches!(methods.as_slice(), [Method::HttpsToken { .. }]));
        // No glab binary, a token from its config file: HTTPS.
        let methods = plan(Some(&repo), None, false, false, Some(&login("gitlab.acme.lan", "ssh")));
        assert!(matches!(methods.as_slice(), [Method::HttpsToken { .. }]));
    }

    #[test]
    fn makes_the_https_url_on_glabs_host() {
        // An SSH remote names no port: glab's host has one.
        let repo = gitlab("ssh://git@gitlab.acme.lan:2222/team/api.git");
        let methods = plan(
            Some(&repo),
            Some("ssh://git@gitlab.acme.lan:2222/team/api.git"),
            false,
            false,
            Some(&login("gitlab.acme.lan:8443", "ssh")),
        );
        assert_eq!(
            methods,
            vec![Method::HttpsToken {
                url: "https://gitlab.acme.lan:8443/team/api".into(),
                host: "gitlab.acme.lan:8443".into()
            }]
        );
        // An HTTPS remote under a sub-path keeps it, without its credentials.
        let remote = "https://oauth2:old@code.acme.io:8443/gitlab/team/api.git";
        let repo = gitlab(remote);
        let methods = plan(
            Some(&repo),
            Some(remote),
            false,
            false,
            Some(&login("code.acme.io:8443", "https")),
        );
        assert_eq!(
            methods,
            vec![Method::HttpsToken {
                url: "https://code.acme.io:8443/gitlab/team/api.git".into(),
                host: "code.acme.io:8443".into()
            }]
        );
        // A loose match: on glab's host, never glab's SSH clone of another host.
        let repo = gitlab("https://acme.lan/team/api");
        let loose = Login {
            loose: true,
            ..login("gitlab.acme.lan", "ssh")
        };
        let methods = plan(Some(&repo), None, false, true, Some(&loose));
        assert_eq!(
            methods,
            vec![Method::HttpsToken {
                url: "https://gitlab.acme.lan/team/api".into(),
                host: "gitlab.acme.lan".into()
            }]
        );
        // glab over plain HTTP.
        let insecure = Login {
            insecure: true,
            ..login("gitlab.acme.lan", "https")
        };
        let repo = gitlab("https://gitlab.acme.lan/team/api");
        assert_eq!(
            plan(Some(&repo), None, false, false, Some(&insecure)),
            vec![Method::HttpsToken {
                url: "http://gitlab.acme.lan/team/api".into(),
                host: "gitlab.acme.lan".into()
            }]
        );
    }

    #[test]
    fn without_a_login_tries_the_remote_then_https() {
        let repo = gitlab("git@gitlab.acme.lan:team/api.git");
        let methods = plan(Some(&repo), Some("git@gitlab.acme.lan:team/api.git"), false, true, None);
        assert_eq!(
            methods,
            vec![
                Method::Git {
                    url: "git@gitlab.acme.lan:team/api.git".into()
                },
                Method::Git {
                    url: "https://gitlab.acme.lan/team/api".into()
                },
            ]
        );
        let github = crate::repo::parse("https://github.com/acme/api").unwrap();
        assert_eq!(
            plan(Some(&github), None, true, false, None),
            vec![Method::Gh {
                path: "acme/api".into()
            }]
        );
        assert_eq!(
            plan(Some(&github), None, false, false, None),
            vec![Method::Git {
                url: "https://github.com/acme/api".into()
            }]
        );
        assert!(plan(None, None, false, false, None).is_empty());
        // A GitLab once taken for a GitHub Enterprise is still no GitHub: never gh.
        let mut stale = gitlab("https://gitlab.acme.lan/team/api");
        stale.provider = Provider::GithubEnterprise;
        assert!(!plan(Some(&stale), None, true, false, None).contains(&Method::Gh {
            path: "team/api".into()
        }));
    }

    fn attempt(method: Method, output: &str) -> Attempt {
        Attempt {
            method,
            command: "…".into(),
            output: output.into(),
        }
    }

    #[test]
    fn says_what_failed_and_what_to_do() {
        let repo = gitlab("https://gitlab.acme.lan/team/api");
        let l = login("gitlab.acme.lan", "ssh");
        let attempts = [
            attempt(
                Method::Glab {
                    path: "team/api".into(),
                    host: "gitlab.acme.lan".into(),
                },
                "git@gitlab.acme.lan: Permission denied (publickey).\nfatal: Could not read from remote repository.",
            ),
            attempt(
                Method::HttpsToken {
                    url: "https://gitlab.acme.lan/team/api".into(),
                    host: "gitlab.acme.lan".into(),
                },
                "remote: HTTP Basic: Access denied.\nfatal: Authentication failed for 'https://gitlab.acme.lan/team/api/'",
            ),
        ];
        let text = report(
            Some(&repo),
            None,
            Path::new("/home/jules/acme/api"),
            "gitlab.acme.lan",
            Some(&l),
            true,
            &attempts,
        );
        assert!(text.starts_with("Could not clone team/api from gitlab.acme.lan into /home/jules/acme/api."));
        assert!(text.contains("1. GitLab CLI over SSH"));
        assert!(text.contains("   git@gitlab.acme.lan: Permission denied (publickey)."));
        assert!(text.contains("2. HTTPS with glab's login for gitlab.acme.lan"));
        assert!(text.contains("AVA retried over HTTPS"));
        assert!(text.contains("refused glab's login: run `glab auth login --hostname gitlab.acme.lan` again"));

        // No login at all.
        let attempts = [attempt(
            Method::Git {
                url: "https://gitlab.acme.lan/team/api".into(),
            },
            "fatal: could not read Username for 'https://gitlab.acme.lan': terminal prompts disabled",
        )];
        let hints = hints(Some(&repo), "gitlab.acme.lan", None, true, &attempts);
        assert_eq!(hints.len(), 1);
        assert!(hints[0].contains("Settings → GitHub & GitLab"));
        let hints = super::hints(Some(&repo), "gitlab.acme.lan", None, false, &attempts);
        assert!(hints.iter().any(|h| h.contains("glab) was not found")));

        let unreachable = [attempt(
            Method::Git {
                url: "https://gitlab.acme.lan/team/api".into(),
            },
            "fatal: unable to access 'https://gitlab.acme.lan/team/api/': Could not resolve host: gitlab.acme.lan",
        )];
        assert!(super::hints(Some(&repo), "gitlab.acme.lan", Some(&l), true, &unreachable)[0].contains("VPN"));
        let cert = [attempt(
            Method::Git {
                url: "https://gitlab.acme.lan/team/api".into(),
            },
            "fatal: unable to access 'https://gitlab.acme.lan/team/api/': SSL certificate problem: self-signed certificate in certificate chain",
        )];
        assert!(super::hints(Some(&repo), "gitlab.acme.lan", Some(&l), true, &cert)[0].contains("sslCAInfo"));
    }

    #[test]
    fn reads_hosts_of_remotes() {
        assert_eq!(
            authority("https://u:p@git.acme.lan:8443/a/b"),
            Some("git.acme.lan:8443")
        );
        assert_eq!(host_of("git@git.acme.lan:a/b.git"), Some("git.acme.lan"));
        assert_eq!(
            host_of("ssh://git@git.acme.lan:2222/a/b.git"),
            Some("git.acme.lan:2222")
        );
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(status.status.success(), "{}", String::from_utf8_lossy(&status.stderr));
    }

    #[test]
    fn clones_a_local_repository_and_explains_a_missing_one() {
        let root = std::env::temp_dir().join(format!("ava-clone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let source = root.join("source");
        std::fs::create_dir_all(&source).unwrap();
        git(&source, &["init", "--quiet", "-b", "main"]);
        std::fs::write(source.join("README.md"), "hi").unwrap();
        git(&source, &["add", "."]);
        git(
            &source,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "--quiet",
                "-m",
                "first",
            ],
        );
        let remote = format!("file://{}", source.display());
        let target = root.join("projects/acme/api");
        clone_into(&target, None, Some(&remote)).unwrap();
        assert!(target.join("README.md").exists());

        // The token helper answers its own host alone, and only `get`.
        let ask = |host: &str, op: &str| {
            let mut child = std::process::Command::new("sh")
                .args(["-c", &format!("{} {op}", &TOKEN_HELPER[1..])])
                .env("AVA_GIT_HOST", "gitlab.acme.lan:8443")
                .env("AVA_GIT_TOKEN", "glpat-secret")
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            use std::io::Write;
            let mut stdin = child.stdin.take().unwrap();
            write!(stdin, "protocol=https\nhost={host}\n\n").unwrap();
            drop(stdin);
            String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
        };
        assert_eq!(
            ask("gitlab.acme.lan:8443", "get"),
            "username=oauth2\npassword=glpat-secret\n"
        );
        assert_eq!(ask("evil.example", "get"), "");
        assert_eq!(ask("gitlab.acme.lan:8443", "store"), "");

        let missing = format!("file://{}", root.join("nowhere").display());
        let gone = root.join("projects/acme/gone");
        let error = clone_into(&gone, None, Some(&missing)).unwrap_err();
        assert!(error.starts_with("Could not clone"), "{error}");
        assert!(error.contains("$ git clone file://"), "{error}");
        assert!(!gone.exists(), "a failed clone leaves no folder");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A private project on a live self-hosted GitLab, saved with its SSH URL and its port (`ssh://git@host:2224/…`)
    /// as a clone of it would be: cloned over SSH when this machine's key is let in, else over HTTPS with glab's
    /// token, on the host with its port. Run with `--ignored` and `AVA_TEST_GITLAB_HOST` (see `gitlab::live`), once
    /// with glab's `git_protocol` at `ssh` and once at `https`.
    #[test]
    #[ignore = "a live GitLab: AVA_TEST_GITLAB_HOST, glab signed in to it"]
    fn clones_a_private_project_from_a_live_self_hosted_gitlab() {
        use crate::gitlab::live;
        let name = live::fresh_name("ava-clone-test");
        let created = live::api(&[
            "-X",
            "POST",
            "projects",
            "-f",
            &format!("name={name}"),
            "-f",
            "visibility=private",
            "-f",
            "initialize_with_readme=true",
        ])
        .unwrap();
        let web = created["web_url"].as_str().unwrap().to_owned();
        let ssh = created["ssh_url_to_repo"].as_str().unwrap().to_owned();
        let repo = crate::repo::parse(&ssh).unwrap();
        let root = std::env::temp_dir().join(format!("ava-live-clone-{}", uuid::Uuid::new_v4()));
        let by_ssh = clone_into(&root.join("from-ssh"), Some(&repo), Some(&ssh));
        // Its web page as the service's repository, no remote saved.
        let by_page = clone_into(&root.join("from-page"), Some(&crate::repo::parse(&web).unwrap()), None);
        live::delete_project(&name);
        by_ssh.unwrap();
        by_page.unwrap();
        for clone in ["from-ssh", "from-page"] {
            assert!(root.join(clone).join("README.md").exists(), "{clone}");
            let config = std::fs::read_to_string(root.join(clone).join(".git/config")).unwrap();
            assert!(!config.contains("glpat-"), "no token kept in the clone's config");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
