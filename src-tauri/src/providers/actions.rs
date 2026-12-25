//! Actions downloads: an artifact of the newest successful GitHub Actions
//! build of a branch. This only asks GitHub's API which artifact that is
//! (its id, name, size and SHA-256); the file itself is then fetched like
//! any HTTPS download (providers::https).
//!
//! GitHub gives artifacts only to signed-in users, so the file comes from
//! nightly.link, which passes them on as they are. It is somebody else's
//! server: an artifact without a hash from GitHub to check it against is
//! never picked.

use std::time::Duration;

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::release::{self, repo_parts, Api, Pattern};
use crate::{download::checksum::normalize, error::CommandError, files::confine::is_plain_name};

const FAILED: &str = "errors.download.actions_failed";
const NOT_FOUND: &str = "errors.download.actions_not_found";

const TIMEOUT: Duration = Duration::from_secs(20);
// Some are left out (see `is_own`)
const RUNS_ASKED: &str = "20";
// Builds looked into for an artifact: some, of documentation say, have none, and each costs one of the 60 requests an hour GitHub allows
const RUNS_READ: usize = 3;

// What starts a build of the repository's own branch. Pull requests build
// anybody's code, and a workflow_run can follow one.
const EVENTS: &[&str] = &[
    "push",
    "schedule",
    "workflow_dispatch",
    "repository_dispatch",
    "release",
];

#[derive(Deserialize)]
struct Runs {
    workflow_runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Run {
    id: u64,
    run_number: u64,
    event: String,
    head_branch: Option<String>,
    head_repository: Option<Repository>,
}

#[derive(Deserialize)]
struct Repository {
    full_name: String,
}

#[derive(Deserialize)]
struct Artifacts {
    artifacts: Vec<ApiArtifact>,
}

#[derive(Deserialize)]
struct ApiArtifact {
    id: u64,
    name: String,
    size_in_bytes: u64,
    #[serde(default)]
    digest: Option<String>,
    #[serde(default)]
    expired: bool,
}

/// One artifact, as a download takes it
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Artifact {
    /// The file's name: the artifact's, ending in `.zip`
    pub name: String,
    pub url: String,
    pub size: u64,
    /// `sha256:<hex>`
    pub digest: String,
    /// The number of the build it is from
    pub run: u64,
}

fn api_url(repo: [&str; 2], path: &[&str], query: &[(&str, &str)]) -> reqwest::Url {
    let mut url = reqwest::Url::parse("https://api.github.com").unwrap();
    // Each pushed as one segment, whatever it holds
    url.path_segments_mut()
        .unwrap()
        .extend(["repos", repo[0], repo[1], "actions"])
        .extend(path);
    url.query_pairs_mut().extend_pairs(query);
    url
}

async fn fetch<T: DeserializeOwned>(url: reqwest::Url) -> Result<T, String> {
    let value = release::fetch_json(Api::GitHub, url).await.map_err(|key| {
        if key == release::NOT_FOUND {
            NOT_FOUND
        } else {
            FAILED
        }
    })?;
    serde_json::from_value(value).map_err(|_| FAILED.into())
}

/// Whether a run built the repository's own `branch`. A fork's pull request
/// can come from a branch of the same name.
fn is_own(run: &Run, repo: [&str; 2], branch: &str) -> bool {
    EVENTS.contains(&run.event.as_str())
        && run.head_branch.as_deref() == Some(branch)
        && run
            .head_repository
            .as_ref()
            .is_some_and(|head| head.full_name.eq_ignore_ascii_case(&repo.join("/")))
}

/// The first artifact of a build that `pattern` matches and can be used
fn match_artifact(
    artifacts: &[ApiArtifact],
    pattern: &str,
    repo: [&str; 2],
    run: u64,
) -> Option<Artifact> {
    let pattern = Pattern::parse(pattern);
    artifacts
        .iter()
        .filter(|artifact| !artifact.expired && is_plain_name(&artifact.name))
        .filter(|artifact| pattern.matches(&artifact.name))
        .find_map(|artifact| {
            let hash = normalize(artifact.digest.as_deref()?)?;
            let name = &artifact.name;
            Some(Artifact {
                name: if name.to_ascii_lowercase().ends_with(".zip") {
                    name.clone()
                } else {
                    format!("{name}.zip")
                },
                url: format!(
                    "https://nightly.link/{}/{}/actions/artifacts/{}.zip",
                    repo[0], repo[1], artifact.id
                ),
                size: artifact.size_in_bytes,
                digest: format!("sha256:{hash}"),
                run,
            })
        })
}

async fn resolve(
    repo: &str,
    workflow: &str,
    branch: &str,
    artifacts: &[String],
) -> Result<Vec<Option<Artifact>>, String> {
    let repo = repo_parts(repo).map_err(|_| NOT_FOUND.to_string())?;
    let runs: Runs = fetch(api_url(
        repo,
        &["workflows", workflow, "runs"],
        &[
            ("branch", branch),
            ("status", "success"),
            ("per_page", RUNS_ASKED),
        ],
    ))
    .await?;
    let mut runs = runs.workflow_runs;
    runs.retain(|run| is_own(run, repo, branch));
    runs.truncate(RUNS_READ);
    if runs.is_empty() {
        return Err(NOT_FOUND.into());
    }
    let mut found = vec![None; artifacts.len()];
    for run in runs {
        let list: Artifacts = fetch(api_url(
            repo,
            &["runs", &run.id.to_string(), "artifacts"],
            &[("per_page", "100")],
        ))
        .await?;
        for (slot, pattern) in found.iter_mut().zip(artifacts) {
            if slot.is_none() {
                *slot = match_artifact(&list.artifacts, pattern, repo, run.run_number);
            }
        }
        if found.iter().all(Option::is_some) {
            break;
        }
    }
    Ok(found)
}

/// Looks up the newest successful builds of `branch` by `workflow` (its file
/// name) and picks an artifact for each of `artifacts`, patterns as for a
/// release's files: from the newest of the last few builds that has it,
/// `None` when none does. One call per workflow and branch, however many
/// downloads take an artifact from it.
#[tauri::command]
pub async fn resolve_actions(
    repo: String,
    workflow: String,
    branch: String,
    artifacts: Vec<String>,
) -> Result<Vec<Option<Artifact>>, CommandError> {
    let lookup = resolve(&repo, &workflow, &branch, &artifacts);
    tokio::time::timeout(TIMEOUT, lookup)
        .await
        .unwrap_or_else(|_| Err(FAILED.into()))
        .map_err(|key| {
            CommandError::new(&key)
                .with("repo", &repo)
                .with("workflow", &workflow)
                .with("branch", &branch)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const REPO: [&str; 2] = ["owner", "name"];

    #[test]
    fn takes_only_builds_of_the_repositorys_own_branch() {
        let own = |event: &str, branch: &str, head: serde_json::Value| {
            let run = serde_json::from_value(json!({
                "id": 1, "run_number": 2, "event": event,
                "head_branch": branch, "head_repository": head
            }))
            .unwrap();
            is_own(&run, REPO, "main")
        };
        let ours = || json!({ "full_name": "Owner/Name" });
        assert!(own("push", "main", ours()));
        assert!(own("schedule", "main", ours()));
        assert!(!own("push", "other", ours()));
        assert!(!own("pull_request", "main", ours()));
        assert!(!own("pull_request_target", "main", ours()));
        assert!(!own("workflow_run", "main", ours()));
        assert!(!own("push", "main", json!({ "full_name": "evil/name" })));
        assert!(!own("push", "main", json!(null)));
    }

    #[test]
    fn picks_an_artifact_that_can_be_checked() {
        let hash = "ab".repeat(32);
        let list: Artifacts = serde_json::from_value(json!({ "artifacts": [
            { "id": 1, "name": "app-win-old", "size_in_bytes": 5, "digest": format!("sha256:{hash}"), "expired": true },
            { "id": 2, "name": "app-win-bare", "size_in_bytes": 5, "digest": null },
            { "id": 3, "name": "../app-win", "size_in_bytes": 5, "digest": format!("sha256:{hash}") },
            { "id": 4, "name": "app-win-new", "size_in_bytes": 5, "digest": format!("sha256:{hash}") },
            { "id": 5, "name": "Linux.zip", "size_in_bytes": 6, "digest": format!("sha256:{hash}") }
        ] }))
        .unwrap();
        let pick = |pattern| match_artifact(&list.artifacts, pattern, REPO, 9);
        assert_eq!(
            pick("regex:app-win"),
            Some(Artifact {
                name: "app-win-new.zip".into(),
                url: "https://nightly.link/owner/name/actions/artifacts/4.zip".into(),
                size: 5,
                digest: format!("sha256:{hash}"),
                run: 9,
            })
        );
        assert_eq!(pick("linux.zip").unwrap().name, "Linux.zip");
        assert_eq!(pick("app-win-bare"), None);
        assert_eq!(pick("macos"), None);
    }

    #[test]
    fn keeps_a_branch_and_workflow_in_their_place() {
        let url = api_url(
            REPO,
            &["workflows", "a/../b.yml", "runs"],
            &[("branch", "feature/a&b")],
        );
        assert_eq!(
            url.as_str(),
            "https://api.github.com/repos/owner/name/actions/workflows/a%2F..%2Fb.yml/runs?branch=feature%2Fa%26b"
        );
    }

    // Network: cargo test actions:: -- --ignored
    #[test]
    #[ignore]
    fn reads_the_newest_build_and_gets_the_file_github_hashed() {
        use sha2::{Digest, Sha256};
        tauri::async_runtime::block_on(async {
            let found = resolve_actions(
                "AdrianCassar/xenia-canary".into(),
                "Orchestrator.yml".into(),
                "netplay_canary_experimental".into(),
                vec!["regex:windows".into(), "no-such-artifact".into()],
            )
            .await
            .unwrap();
            assert_eq!(found[1], None);
            let artifact = found[0].clone().unwrap();
            let client = crate::providers::https::http_client().unwrap();
            let response = client.get(&artifact.url).send().await.unwrap();
            let body = response.bytes().await.unwrap();
            assert_eq!(body.len() as u64, artifact.size);
            let hash = crate::download::checksum::sha256_hex(Sha256::new_with_prefix(&body));
            assert_eq!(format!("sha256:{hash}"), artifact.digest);
        });
    }
}
