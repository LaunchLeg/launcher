//! Release downloads: a file attached to a release on GitHub, Gitea or
//! Forgejo. This only asks the forge's API which file that is (its address,
//! name, size and, on GitHub, its SHA-256); the file itself is then fetched
//! like any HTTPS download (providers::https).
//!
//! Gitea and Forgejo share one API (`/api/v1`), GitHub has its own
//! (api.github.com, or `/api/v3` on a GitHub Enterprise server). Both list
//! a release's files as `assets` with `name`, `browser_download_url` and
//! `size`; GitHub adds `digest`, as `sha256:<hex>`, for files uploaded since
//! mid-2025.

use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::{
    download::checksum::normalize, error::CommandError, files::confine::is_plain_name,
    providers::https::http_client,
};

const FAILED: &str = "errors.download.release_failed";
pub(super) const NOT_FOUND: &str = "errors.download.release_not_found";
const BAD_SOURCE: &str = "errors.download.release_bad_source";

// A release with its notes is a few KB; a list of them, a few hundred
const MAX_BODY: usize = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);
// Releases looked at for the latest pre-release: the newest come first
const LIST_SIZE: &str = "10";
// Releases looked at for older ones that have the files
const OLDER_LIST_SIZE: &str = "30";

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Api {
    GitHub,
    Gitea,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    digest: Option<String>,
}

/// One file of a release, as a download takes it
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// `sha256:<hex>`, when the forge gives one
    #[serde(skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
}

/// The release a download takes its files from, and the file each of its
/// patterns picked from it
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseMatch {
    pub tag: String,
    /// One per pattern asked for, in order; `None` when no file matched
    pub assets: Vec<Option<ReleaseAsset>>,
}

impl ReleaseMatch {
    fn is_whole(&self) -> bool {
        self.assets.iter().all(Option::is_some)
    }
}

/// The API's base address for a provider and host
fn api_base(provider: &str, host: Option<&str>) -> Result<(Api, reqwest::Url), String> {
    let api = match provider {
        "github" => Api::GitHub,
        "gitea" | "forgejo" => Api::Gitea,
        _ => return Err(BAD_SOURCE.into()),
    };
    let host = host.map(str::trim).filter(|host| !host.is_empty());
    let Some(host) = host else {
        return match api {
            Api::GitHub => Ok((api, reqwest::Url::parse("https://api.github.com").unwrap())),
            // There is no default Gitea
            Api::Gitea => Err(BAD_SOURCE.into()),
        };
    };
    let address = if host.contains("://") {
        host.to_string()
    } else {
        format!("https://{host}")
    };
    let mut url = reqwest::Url::parse(&address).map_err(|_| BAD_SOURCE.to_string())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(BAD_SOURCE.into());
    }
    if api == Api::GitHub && url.host_str() == Some("github.com") && url.path() == "/" {
        return Ok((api, reqwest::Url::parse("https://api.github.com").unwrap()));
    }
    let suffix: &[&str] = match api {
        Api::GitHub => &["api", "v3"],
        Api::Gitea => &["api", "v1"],
    };
    url.path_segments_mut()
        .map_err(|_| BAD_SOURCE.to_string())?
        .pop_if_empty()
        .extend(suffix);
    Ok((api, url))
}

/// `owner/name`, when the repository is given as one
pub(super) fn repo_parts(repo: &str) -> Result<[&str; 2], String> {
    let valid = |part: &str| {
        !part.is_empty()
            && !part.bytes().all(|byte| byte == b'.')
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    };
    match repo.trim().split_once('/') {
        Some((owner, name)) if valid(owner) && valid(name) => Ok([owner, name]),
        _ => Err(BAD_SOURCE.into()),
    }
}

/// Which of a repository's releases to ask for
#[derive(Debug, Clone, Copy, PartialEq)]
enum Wanted<'a> {
    Latest,
    Tag(&'a str),
    /// The newest ones, this many
    List(&'static str),
}

/// Where the API gives the release, or the list of them
fn release_url(
    api: Api,
    base: &reqwest::Url,
    [owner, name]: [&str; 2],
    wanted: Wanted,
) -> Result<reqwest::Url, String> {
    let mut url = base.clone();
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| BAD_SOURCE.to_string())?;
        segments.extend(["repos", owner, name, "releases"]);
        match wanted {
            Wanted::Latest => {
                segments.push("latest");
            }
            // Pushed as one segment: a tag with a slash stays one
            Wanted::Tag(tag) => {
                segments.extend(["tags", tag]);
            }
            Wanted::List(_) => {}
        }
    }
    if let Wanted::List(count) = wanted {
        let size = match api {
            Api::GitHub => "per_page",
            Api::Gitea => "limit",
        };
        url.query_pairs_mut().append_pair(size, count);
    }
    Ok(url)
}

pub(super) async fn fetch_json(api: Api, url: reqwest::Url) -> Result<serde_json::Value, String> {
    let client = http_client()?;
    let request = match api {
        Api::GitHub => client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28"),
        Api::Gitea => client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/json"),
    };
    let mut response = request.send().await.map_err(|_| FAILED.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(NOT_FOUND.into());
    }
    // Rate limits (403, 429) end up here too
    if !response.status().is_success() {
        return Err(FAILED.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED.to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            return Err(FAILED.into());
        }
    }
    serde_json::from_slice(&body).map_err(|_| FAILED.to_string())
}

/// The releases in what the API answered: the release itself, or a list's
/// without the drafts, newest first
fn read_releases(value: serde_json::Value) -> Result<Vec<ApiRelease>, String> {
    match value {
        serde_json::Value::Array(list) => Ok(list
            .into_iter()
            .filter_map(|item| serde_json::from_value::<ApiRelease>(item).ok())
            .filter(|release| !release.draft)
            .collect()),
        value => serde_json::from_value(value)
            .map(|release| vec![release])
            .map_err(|_| FAILED.to_string()),
    }
}

/// A file pattern: a name matched whole in any case, or `regex:` and a
/// regex tested against the name (case-sensitive, not anchored)
pub(super) enum Pattern {
    Name(String),
    Regex(Regex),
    Invalid,
}

impl Pattern {
    pub(super) fn parse(pattern: &str) -> Self {
        match pattern.strip_prefix("regex:") {
            Some(regex) => Regex::new(regex).map_or(Pattern::Invalid, Pattern::Regex),
            None => Pattern::Name(pattern.trim().to_lowercase()),
        }
    }

    pub(super) fn matches(&self, name: &str) -> bool {
        match self {
            Pattern::Name(wanted) => name.to_lowercase() == *wanted,
            Pattern::Regex(regex) => regex.is_match(name),
            Pattern::Invalid => false,
        }
    }
}

/// The file each pattern picks: the first the release lists that matches.
/// A file whose name could not be a file name, or whose address is not
/// https, is never picked.
fn match_assets(assets: &[ApiAsset], patterns: &[String]) -> Vec<Option<ReleaseAsset>> {
    let usable: Vec<&ApiAsset> = assets
        .iter()
        .filter(|asset| {
            is_plain_name(&asset.name)
                && reqwest::Url::parse(&asset.browser_download_url)
                    .is_ok_and(|url| url.scheme() == "https")
        })
        .collect();
    patterns
        .iter()
        .map(|pattern| {
            let pattern = Pattern::parse(pattern);
            usable
                .iter()
                .find(|asset| pattern.matches(&asset.name))
                .map(|asset| ReleaseAsset {
                    name: asset.name.clone(),
                    url: asset.browser_download_url.clone(),
                    size: asset.size,
                    digest: asset
                        .digest
                        .as_deref()
                        .filter(|digest| {
                            digest
                                .get(..7)
                                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("sha256:"))
                        })
                        .and_then(normalize)
                        .map(|hash| format!("sha256:{hash}")),
                })
        })
        .collect()
}

/// What a download's patterns pick from the first of `releases` that has a
/// file for each of them, so its parts never come from two; from the first
/// of all when none does. `None` without releases.
fn match_release(releases: &[ApiRelease], patterns: &[String]) -> Option<ReleaseMatch> {
    let pick = |release: &ApiRelease| ReleaseMatch {
        tag: release.tag_name.clone(),
        assets: match_assets(&release.assets, patterns),
    };
    releases
        .iter()
        .map(pick)
        .find(ReleaseMatch::is_whole)
        .or_else(|| releases.first().map(pick))
}

/// Which release to look in, and which others may stand in for it
#[derive(Clone, Copy)]
struct Lookup<'a> {
    release: &'a str,
    prerelease: bool,
    older: bool,
}

async fn resolve(
    provider: &str,
    host: Option<&str>,
    repo: &str,
    lookup: Lookup<'_>,
    downloads: &[Vec<String>],
) -> Result<Vec<ReleaseMatch>, String> {
    let (api, base) = api_base(provider, host)?;
    let repo = repo_parts(repo)?;
    let fetch = |wanted| {
        let url = release_url(api, &base, repo, wanted);
        async move { read_releases(fetch_json(api, url?).await?) }
    };
    let latest = lookup.release.eq_ignore_ascii_case("latest");
    let mut releases = fetch(match (latest, lookup.prerelease, lookup.older) {
        (false, ..) => Wanted::Tag(lookup.release),
        (true, false, _) => Wanted::Latest,
        (true, true, false) => Wanted::List(LIST_SIZE),
        (true, true, true) => Wanted::List(OLDER_LIST_SIZE),
    })
    .await?;
    // Only the list's first counts, unless older ones may
    if !lookup.older {
        releases.truncate(1);
    }
    let pick = |releases: &[ApiRelease]| {
        downloads
            .iter()
            .map(|patterns| match_release(releases, patterns))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| NOT_FOUND.to_string())
    };
    let found = pick(&releases)?;
    // The list was not needed so far, and only is when a file is missing
    if latest && lookup.older && !lookup.prerelease && !found.iter().all(ReleaseMatch::is_whole) {
        let list = fetch(Wanted::List(OLDER_LIST_SIZE)).await?;
        releases.extend(list.into_iter().filter(|release| !release.prerelease));
        return pick(&releases);
    }
    Ok(found)
}

/// Looks up a release and picks a file from it for each pattern of each of
/// `downloads`, in the registry's format (see `Pattern`). One call per
/// release, however many downloads take files from it: unauthenticated
/// GitHub allows 60 an hour. `provider` is github (the default), gitea or
/// forgejo; `release` is "latest" (the default) or a tag. With `older`, a
/// download the latest release lacks a file for takes all of its files from
/// the newest one that has them.
#[tauri::command]
// Each is a field of the registry's
#[allow(clippy::too_many_arguments)]
pub async fn resolve_release(
    provider: Option<String>,
    host: Option<String>,
    repo: String,
    release: Option<String>,
    prerelease: Option<bool>,
    older: Option<bool>,
    downloads: Vec<Vec<String>>,
) -> Result<Vec<ReleaseMatch>, CommandError> {
    let release = release
        .as_deref()
        .map(str::trim)
        .filter(|release| !release.is_empty())
        .unwrap_or("latest");
    let lookup = resolve(
        provider.as_deref().unwrap_or("github"),
        host.as_deref(),
        &repo,
        Lookup {
            release,
            prerelease: prerelease.unwrap_or(false),
            older: older.unwrap_or(false),
        },
        &downloads,
    );
    match tokio::time::timeout(TIMEOUT, lookup).await {
        Ok(Ok(found)) => Ok(found),
        Ok(Err(key)) => Err(CommandError::new(&key)
            .with("repo", &repo)
            .with("release", release)),
        Err(_) => Err(CommandError::new(FAILED)
            .with("repo", &repo)
            .with("release", release)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str, digest: Option<&str>) -> ApiAsset {
        ApiAsset {
            name: name.into(),
            browser_download_url: format!("https://example.com/download/v1/{name}"),
            size: Some(10),
            digest: digest.map(Into::into),
        }
    }

    #[test]
    fn finds_the_api_of_each_provider() {
        let base = |provider, host| api_base(provider, host).map(|(_, url)| url.to_string());
        assert_eq!(base("github", None).unwrap(), "https://api.github.com/");
        assert_eq!(
            base("github", Some("github.com")).unwrap(),
            "https://api.github.com/"
        );
        assert_eq!(
            base("github", Some("git.corp.example")).unwrap(),
            "https://git.corp.example/api/v3"
        );
        assert_eq!(
            base("forgejo", Some("codeberg.org")).unwrap(),
            "https://codeberg.org/api/v1"
        );
        assert_eq!(
            base("gitea", Some("https://example.com/git/")).unwrap(),
            "https://example.com/git/api/v1"
        );
        assert!(base("gitea", None).is_err());
        assert!(base("gitea", Some("http://example.com")).is_err());
        assert!(base("gitea", Some("https://user@example.com")).is_err());
        assert!(base("gitlab", Some("gitlab.com")).is_err());
    }

    #[test]
    fn builds_release_addresses() {
        let (api, base) = api_base("github", None).unwrap();
        let repo = repo_parts("owner/name").unwrap();
        let url = |wanted| release_url(api, &base, repo, wanted).unwrap().to_string();
        assert_eq!(
            url(Wanted::Latest),
            "https://api.github.com/repos/owner/name/releases/latest"
        );
        assert_eq!(
            url(Wanted::List("10")),
            "https://api.github.com/repos/owner/name/releases?per_page=10"
        );
        // A tag stays one segment, whatever it holds
        assert_eq!(
            url(Wanted::Tag("release/1.0 beta")),
            "https://api.github.com/repos/owner/name/releases/tags/release%2F1.0%20beta"
        );
        let (api, base) = api_base("forgejo", Some("codeberg.org")).unwrap();
        assert_eq!(
            release_url(api, &base, repo, Wanted::List("10"))
                .unwrap()
                .to_string(),
            "https://codeberg.org/api/v1/repos/owner/name/releases?limit=10"
        );
    }

    #[test]
    fn takes_only_owner_and_name() {
        assert!(repo_parts("BepInEx/BepInEx").is_ok());
        assert!(repo_parts("a.b/c-d_e").is_ok());
        assert!(repo_parts("owner").is_err());
        assert!(repo_parts("owner/name/more").is_err());
        assert!(repo_parts("../name").is_err());
        assert!(repo_parts("owner/..").is_err());
        assert!(repo_parts("owner/na me").is_err());
    }

    #[test]
    fn picks_files_by_name_or_regex() {
        let assets = [
            asset("Mod-1.2.zip", None),
            asset("mod.dll", Some(&format!("SHA256:{}", "AB".repeat(32)))),
            asset("mod-linux.zip", None),
        ];
        let found = match_assets(
            &assets,
            &[
                "MOD.DLL".into(),
                "regex:^Mod-.*[.]zip$".into(),
                "regex:zip".into(),
                "regex:(".into(),
                "missing.zip".into(),
            ],
        );
        let names: Vec<_> = found
            .iter()
            .map(|asset| asset.as_ref().map(|asset| asset.name.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                Some("mod.dll"),
                Some("Mod-1.2.zip"),
                // The first that matches
                Some("Mod-1.2.zip"),
                None,
                None
            ]
        );
        let dll = found[0].as_ref().unwrap();
        assert_eq!(dll.digest, Some(format!("sha256:{}", "ab".repeat(32))));
        assert_eq!(found[1].as_ref().unwrap().digest, None);
    }

    #[test]
    fn never_picks_an_unsafe_file() {
        let mut bad_url = asset("plain.zip", None);
        bad_url.browser_download_url = "http://example.com/plain.zip".into();
        let assets = [asset("../evil.zip", None), bad_url];
        assert_eq!(match_assets(&assets, &["regex:zip".into()]), vec![None]);
    }

    #[test]
    fn takes_the_newest_release_that_is_not_a_draft() {
        let list = serde_json::json!([
            { "tag_name": "v3", "draft": true, "assets": [] },
            { "tag_name": "v2-beta", "prerelease": true, "assets": [] },
            { "tag_name": "v1", "assets": [] },
        ]);
        let tags = |value| {
            let releases = read_releases(value).unwrap();
            releases.into_iter().map(|r| r.tag_name).collect::<Vec<_>>()
        };
        assert_eq!(tags(list), ["v2-beta", "v1"]);
        let one = serde_json::json!({ "tag_name": "v1", "assets": [] });
        assert_eq!(tags(one), ["v1"]);
        assert!(tags(serde_json::json!([])).is_empty());
        assert!(read_releases(serde_json::json!({})).is_err());
    }

    #[test]
    fn takes_every_file_of_a_download_from_one_release() {
        let release = |tag: &str, names: &[&str]| ApiRelease {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: names.iter().map(|name| asset(name, None)).collect(),
        };
        let releases = [
            release("v3", &["mac.zip", "game.part1.rar"]),
            release("v2", &["win.zip", "game.part2.rar"]),
            release("v1", &["win.zip", "game.part1.rar", "game.part2.rar"]),
        ];
        let found = |names: &[&str]| {
            let patterns: Vec<String> = names.iter().map(|name| name.to_string()).collect();
            let found = match_release(&releases, &patterns).unwrap();
            (found.is_whole(), found.tag)
        };
        assert_eq!(found(&["mac.zip"]), (true, "v3".into()));
        assert_eq!(found(&["win.zip"]), (true, "v2".into()));
        assert_eq!(
            found(&["game.part1.rar", "game.part2.rar"]),
            (true, "v1".into())
        );
        // None has it: the latest says what is missing
        assert_eq!(found(&["linux.zip"]), (false, "v3".into()));
        assert!(match_release(&[], &["mac.zip".into()]).is_none());
    }

    // Network: cargo test release:: -- --ignored
    fn lookup(
        provider: &str,
        host: Option<&str>,
        repo: &str,
        release: &str,
        files: &[&str],
    ) -> ReleaseMatch {
        let files: Vec<String> = files.iter().map(|file| file.to_string()).collect();
        let lookup = Lookup {
            release,
            prerelease: false,
            older: true,
        };
        tauri::async_runtime::block_on(resolve(provider, host, repo, lookup, &[files]))
            .unwrap()
            .remove(0)
    }

    #[test]
    #[ignore]
    fn finds_a_file_in_an_older_github_release() {
        // Some of its releases have only a macOS build
        let found = lookup(
            "github",
            None,
            "KytyPS5/KytyPS5",
            "latest",
            &["regex:-Linux-x86_64[.]tar[.]gz$"],
        );
        assert!(found.is_whole());
    }

    #[test]
    #[ignore]
    fn reads_a_github_release() {
        let found = lookup(
            "github",
            None,
            "BepInEx/BepInEx",
            "v5.4.23.2",
            &["regex:^BepInEx_win_x64_.*[.]zip$"],
        );
        assert_eq!(found.tag, "v5.4.23.2");
        let asset = found.assets[0].as_ref().unwrap();
        assert!(asset
            .url
            .starts_with("https://github.com/BepInEx/BepInEx/releases/download/"));
        assert!(asset.size.unwrap_or(0) > 0);
    }

    #[test]
    #[ignore]
    fn reads_the_latest_github_release_with_digests() {
        let found = lookup("github", None, "cli/cli", "latest", &["regex:checksums"]);
        let asset = found.assets[0].as_ref().unwrap();
        assert!(asset
            .digest
            .as_deref()
            .is_some_and(|d| d.starts_with("sha256:")));
    }

    #[test]
    #[ignore]
    fn reads_a_forgejo_release() {
        let found = lookup(
            "forgejo",
            Some("codeberg.org"),
            "forgejo/forgejo",
            "latest",
            &["regex:linux-amd64$"],
        );
        let asset = found.assets[0].as_ref().unwrap();
        assert!(asset.url.starts_with("https://codeberg.org/"));
        assert!(asset.size.unwrap_or(0) > 0);
    }

    #[test]
    #[ignore]
    fn reads_a_forgejo_release_whose_files_are_links_elsewhere() {
        // Eden's files are on stable.eden-emu.dev; the forge lists them
        // with a size of 0
        let found = lookup(
            "forgejo",
            Some("git.eden-emu.dev"),
            "eden-emu/eden",
            "latest",
            &["regex:^Eden-Windows-.*-amd64-msvc-standard[.]zip$"],
        );
        let asset = found.assets[0].as_ref().unwrap();
        assert!(asset.url.starts_with("https://"), "{}", asset.url);
        assert!(asset.name.ends_with(".zip"));
    }
}
