//! Pull requests through the person's own GitHub CLI and sign-in.
use crate::{
    error::{AppError, Result},
    git,
};
use serde::Serialize;
use std::{
    path::Path,
    process::{Command, Output},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    pub passed: u32,
    pub failed: u32,
    pub running: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u32,
    pub title: String,
    pub url: String,
    pub state: String,
    pub checks: Checks,
}

fn gh() -> Command {
    let mut c = Command::new("gh");
    c.env("GH_PROMPT_DISABLED", "1")
        .env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000 | 0x8000);
    }
    c
}

fn gh_missing(e: &std::io::Error) -> Option<String> {
    if e.kind() == std::io::ErrorKind::NotFound {
        Some("GitHub CLI is not installed. Commit and push still work.".into())
    } else {
        None
    }
}

fn signed_in() -> std::result::Result<(), String> {
    match gh().args(["auth", "status"]).output() {
        Ok(out) if out.status.success() => Ok(()),
        Ok(_) => Err("GitHub CLI is not signed in. Commit and push still work.".into()),
        Err(e) => Err(gh_missing(&e).unwrap_or_else(|| {
            "GitHub CLI could not be started. Commit and push still work.".into()
        })),
    }
}

fn parse_pr(raw: &str) -> Option<PullRequest> {
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    let number = v.get("number")?.as_u64()? as u32;
    let title = v.get("title")?.as_str()?.to_string();
    let url = v.get("url")?.as_str()?.to_string();
    let draft = v.get("isDraft").and_then(|x| x.as_bool()).unwrap_or(false);
    let state = match v.get("state").and_then(|x| x.as_str()).unwrap_or("OPEN") {
        "MERGED" => "merged",
        "CLOSED" => "closed",
        _ if draft => "draft",
        _ => "open",
    };
    Some(PullRequest {
        number,
        title,
        url,
        state: state.into(),
        checks: checks_of(&v),
    })
}

fn checks_of(v: &serde_json::Value) -> Checks {
    let mut checks = Checks {
        passed: 0,
        failed: 0,
        running: 0,
    };
    let Some(list) = v.get("statusCheckRollup").and_then(|x| x.as_array()) else {
        return checks;
    };
    for item in list {
        let state = item
            .get("state")
            .or_else(|| item.get("conclusion"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_ascii_uppercase();
        match state.as_str() {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => checks.passed += 1,
            "FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" => {
                checks.failed += 1
            }
            _ => checks.running += 1,
        }
    }
    checks
}

/// The pull request of this branch, if `gh` can see one. Never fails the rest of the state.
pub fn of_branch(folder: &Path, branch: Option<&str>) -> (Option<PullRequest>, Option<String>) {
    if branch.is_none() {
        return (None, None);
    }
    if let Err(reason) = signed_in() {
        return (None, Some(reason));
    }
    let mut c = gh();
    c.current_dir(crate::files::plain(folder)).args([
        "pr",
        "view",
        "--json",
        "number,title,url,state,isDraft,statusCheckRollup",
    ]);
    match c.output() {
        Ok(out) if out.status.success() => (parse_pr(&String::from_utf8_lossy(&out.stdout)), None),
        Ok(_) => (None, None),
        Err(e) => (None, gh_missing(&e)),
    }
}

pub fn create(
    folder: &Path,
    title: &str,
    body: &str,
    base: Option<&str>,
    draft: bool,
) -> Result<PullRequest> {
    signed_in().map_err(AppError::Unavailable)?;
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::Invalid(
            "Write a title for the pull request.".into(),
        ));
    }
    // A pull request needs the branch on the server.
    let pushed = git::user_command(folder)
        .args(["rev-parse", "--abbrev-ref", "@{upstream}"])
        .output()
        .map_err(git::missing)?;
    if !pushed.status.success() {
        return Err(AppError::Invalid(
            "Push the branch first, then create the pull request.".into(),
        ));
    }
    let mut c = gh();
    c.current_dir(crate::files::plain(folder))
        .args(["pr", "create", "--title", title, "--body", body]);
    if let Some(base) = base.filter(|b| !b.is_empty()) {
        c.args(["--base", base]);
    }
    if draft {
        c.arg("--draft");
    }
    let out = c
        .output()
        .map_err(|e| AppError::Unavailable(gh_missing(&e).unwrap_or_else(|| e.to_string())))?;
    if !out.status.success() {
        return Err(AppError::Unavailable(said(&out)));
    }
    of_branch(folder, Some("HEAD")).0.ok_or_else(|| {
        AppError::Unavailable(
            "The pull request was created, but GitHub CLI did not show it. Open GitHub to see it."
                .into(),
        )
    })
}

fn said(out: &Output) -> String {
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let text = text.trim();
    if text.is_empty() {
        "The pull request could not be created.".into()
    } else {
        text.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_checks_from_github_json() {
        let raw = r#"{
          "number": 12,
          "title": "Harbour names",
          "url": "https://github.com/example/app/pull/12",
          "state": "OPEN",
          "isDraft": false,
          "statusCheckRollup": [
            {"state": "SUCCESS"},
            {"conclusion": "FAILURE"},
            {"state": "PENDING"}
          ]
        }"#;
        let pr = parse_pr(raw).unwrap();
        assert_eq!(pr.number, 12);
        assert_eq!(pr.checks.passed, 1);
        assert_eq!(pr.checks.failed, 1);
        assert_eq!(pr.checks.running, 1);
    }
}
