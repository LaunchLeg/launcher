//! Download sites that need the user: a "verify you're human" check, or a
//! page whose download button they click.
//!
//! The launcher never gets past either on its own. It opens the site in a
//! window of its own and waits for the user there:
//!
//! - `solve_challenge`: some sites behind Cloudflare answer a plain download
//!   with a challenge page in place of the file. Once the user passed it, the
//!   session the site grants goes with the next try of the download, and
//!   with later ones from that host. `asks_check` tells ahead whether a site
//!   would answer so, to ask the user before anything downloads.
//! - `pick_download`: a "page" download (a file host such as VikingFile)
//!   only gives its file through a button, often behind a check of its own.
//!   The user does both; the file the button starts is the one downloaded.
//!
//! Either way the file is fetched by providers::https, into the instance folder,
//! with its checksum checked, carrying the site's cookies and the user agent
//! the window had (a session only holds with both). The window saves nothing.
//!
//! The window loads a page from a registry, so it gets nothing of the
//! launcher's: no capability names its label (remote pages reach no command
//! without one), it may only go to https pages, and it opens no others (file
//! hosts open ads in them). On a known host's page it stays on that host:
//! with its popups denied, an ad script moves the window itself to the ad,
//! often one posing as a check that asks to allow notifications. The file may
//! come from another site too, so what the window was sent to is asked for
//! first: a file is the download, and a page is left alone (see `look_at`).

use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewWindowBuilder},
    Url, WebviewUrl, WindowEvent,
};
use tokio::sync::mpsc;

use crate::{
    download::{wait_cancelled, DownloadCancels},
    error::CommandError,
    providers::{
        https::{http_client, http_client_for},
        page::hosts::{ad_filter, file_referer, general_ad_filter, host_of},
    },
};

/// The site answered with a challenge page in place of the file
pub(crate) const CHALLENGE: &str = "errors.download.challenge";
const CANCELLED: &str = "errors.download.cancelled";
const FAILED: &str = "errors.download.challenge_failed";

// The cookie Cloudflare sets once the check is passed
const CLEARANCE_COOKIE: &str = "cf_clearance";
// How often the window's cookies are read while the user is on the page
const POLL_EVERY: Duration = Duration::from_millis(750);
// How long a site has to answer when asked ahead whether it has a check
const ASK_TIMEOUT: Duration = Duration::from_secs(10);

// Each window gets its own label: two downloads may wait on a site at once
static WINDOW: AtomicU64 = AtomicU64::new(0);

// The hosts that aren't known whose window the user closed with no file: the
// general ad filter may have kept out what the page needs, so it opens without
// it from then on, until the launcher closes
static UNFILTERED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// The ad filter for the window of `url`: a known host's own, else the general
/// one, for a page the user downloads from
fn filter_for(url: &Url, wait: Wait) -> Option<String> {
    if host_of(url).is_some() {
        return ad_filter(url);
    }
    let general =
        matches!(wait, Wait::Download(_)) && !UNFILTERED.lock().unwrap().contains(url.host_str()?);
    general.then(general_ad_filter).flatten()
}

/// Leaves the general ad filter out the next time the window of `url` opens
fn leave_unfiltered(url: &Url) {
    if let Some(host) = url.host_str().filter(|_| host_of(url).is_none()) {
        UNFILTERED.lock().unwrap().insert(host.to_string());
    }
}

/// Whether `response` is a challenge page rather than the file. Cloudflare
/// marks its own with this header.
pub(crate) fn is_challenge(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get("cf-mitigated")
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"challenge"))
}

/// The session a site granted the user. It only holds with the user agent the
/// window had, from the same address. The page keeps a check's until the
/// launcher closes, for that host's other files (lib/download/https), and
/// the downloader keeps none. (The window's own cookies stay in the
/// launcher's webview profile, like any site's.)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clearance {
    // The host the cookies are for, which may be another than the
    // registry's URL redirects to. They go to no other.
    pub host: String,
    // `name=value` pairs
    pub cookies: Vec<String>,
    pub user_agent: String,
    // The window's `Accept-Language`: a host may tie a file's address to it
    // and the user agent (DataVaults does)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accept_language: Option<String>,
    // The page download's `referer`, or the one its host is known to want,
    // sent as the Referer header: a host may give its files only to requests
    // from a given page
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub referer: Option<String>,
}

impl Clearance {
    /// The cookies, for a client that sends them only to the host, however
    /// the download is redirected
    pub(crate) fn jar(&self) -> Option<reqwest::cookie::Jar> {
        let site = Url::parse(&format!("https://{}/", self.host)).ok()?;
        let jar = reqwest::cookie::Jar::default();
        for cookie in &self.cookies {
            jar.add_cookie_str(cookie, &site);
        }
        Some(jar)
    }
}

/// The file the user started from a download page
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedDownload {
    pub url: String,
    pub clearance: Clearance,
}

/// What the launcher's own page sends as a browser, which the window, of the
/// same webview, sends too
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Browser {
    user_agent: String,
    accept_language: String,
}

/// What the window waits for
#[derive(Clone, Copy, PartialEq)]
enum Wait {
    // A passed check: a new clearance cookie, or the download starting
    Check,
    // The download starting: a passed check is only the first step. With the
    // file's size, when the host says it.
    Download(Option<u64>),
}

/// What happened in the window
enum Outcome {
    // The page sent the window to another site, where it did not go
    Left(Url),
    // The page started the download of this file
    Download(Url),
    // A file from another site turned out to be the one to download
    Found(Url),
    // The user closed the window
    Closed,
}

/// Whether the site answers a plain download of `url` with a challenge page
/// in place of the file. Only the headers are read. A site that can't be
/// reached counts as having none: the download itself then says what's wrong.
#[tauri::command]
pub async fn asks_check(url: String) -> Result<bool, CommandError> {
    let url = site_url(&url)?;
    let client = http_client().map_err(|_| FAILED)?;
    // Dropped right after the headers arrive, which ends the transfer
    let response = tokio::time::timeout(ASK_TIMEOUT, client.get(url).send()).await;
    Ok(matches!(response, Ok(Ok(response)) if is_challenge(&response)))
}

/// Opens `url` in a window for the user to pass the site's check, and
/// resolves with the session the site then grants. `browser` is what
/// the launcher's own page sends, as the window does too. Fails as
/// cancelled when the user closes the window or `cancel_download` stops it.
#[tauri::command]
pub async fn solve_challenge(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    download_id: String,
    url: String,
    browser: Browser,
) -> Result<Clearance, CommandError> {
    let url = site_url(&url)?;
    let (run, mut cancel) = state.register(&download_id);
    let result = wait_for_user(&app, &url, &browser, None, Wait::Check, &mut cancel).await;
    state.release(&download_id, run);
    result.map(|(_, clearance)| clearance)
}

/// Opens a download page in a window and resolves with the file the user
/// starts there (by its download button), and the session to fetch it with.
/// `size` is the file's as the host says it, maybe rounded, to tell it from
/// the ones ads start.
/// Fails as cancelled like `solve_challenge`.
#[tauri::command]
pub async fn pick_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadCancels>,
    download_id: String,
    url: String,
    browser: Browser,
    size: Option<u64>,
    referer: Option<String>,
) -> Result<PickedDownload, CommandError> {
    let url = site_url(&url)?;
    let referer = referer
        .map(|referer| site_url(&referer).map(String::from))
        .transpose()?;
    let (run, mut cancel) = state.register(&download_id);
    let wait = Wait::Download(size);
    let result = wait_for_user(&app, &url, &browser, referer, wait, &mut cancel).await;
    state.release(&download_id, run);
    let (file, clearance) = result?;
    Ok(PickedDownload {
        url: file.to_string(),
        clearance,
    })
}

/// `url` when it is an https:// address with a host
fn site_url(url: &str) -> Result<Url, CommandError> {
    match Url::parse(url) {
        Ok(url) if url.scheme() == "https" && url.host_str().is_some() => Ok(url),
        _ => Err(FAILED.into()),
    }
}

/// Whether an answer is a file, rather than a page or whatever else an ad
/// answers with, which a browser would show
fn is_file(status: reqwest::StatusCode, headers: &reqwest::header::HeaderMap) -> bool {
    use reqwest::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
    let of = |name| {
        headers
            .get(name)
            .and_then(|value: &reqwest::header::HeaderValue| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase())
    };
    if status != reqwest::StatusCode::OK {
        return false;
    }
    if of(CONTENT_DISPOSITION).is_some_and(|value| value.starts_with("attachment")) {
        return true;
    }
    of(CONTENT_TYPE).is_some_and(|value| {
        value.starts_with("application/")
            && ![
                "application/xhtml",
                "application/json",
                "application/javascript",
            ]
            .iter()
            .any(|shown| value.starts_with(shown))
    })
}

/// What to do with a file a page started
#[derive(Debug, PartialEq)]
enum Verdict {
    Take,
    // It may be an ad's: only its size tells
    Compare,
    Refuse,
}

/// Judges a file that `page` started by where it comes from. Ads start files
/// too, named like the real one. `size` is what the host says the real one's
/// is. Nothing is sure of a host that isn't known, whose size is only read off
/// its page: its files are taken.
fn judge(page: &Url, file: &Url, size: Option<u64>) -> Verdict {
    match host_of(page) {
        Some(host) if host.serves(file) => Verdict::Take,
        Some(_) if size.is_some() => Verdict::Compare,
        Some(host) if host.knows_files() => Verdict::Refuse,
        _ => Verdict::Take,
    }
}

/// Whether a file of `size` bytes may be the one its host says is `expected`:
/// an ad's is a few megabytes. Hosts round, and count in 1000s or 1024s.
fn fits(size: u64, expected: u64) -> bool {
    size >= expected / 2 && size / 2 <= expected
}

/// Asks for an address on another site than the page's, and says whether it
/// is the file to download rather than an ad or its file: a file, of about
/// the `expected` size when the host says one. `None` when the site does not
/// tell. Only the headers are read.
async fn is_the_file(url: &Url, clearance: Clearance, expected: Option<u64>) -> Option<bool> {
    let client = http_client_for(Some(&clearance)).ok()?;
    let answer = client.get(url.clone()).send();
    let response = tokio::time::timeout(ASK_TIMEOUT, answer).await.ok()?.ok()?;
    if !response.status().is_success() {
        return None;
    }
    if !is_file(response.status(), response.headers()) {
        return Some(false);
    }
    match expected {
        Some(expected) => response.content_length().map(|size| fits(size, expected)),
        None => Some(true),
    }
}

/// The clearance cookie's value among `cookies`
fn clearance_of(cookies: &[tauri::webview::Cookie<'static>]) -> Option<String> {
    cookies
        .iter()
        .find(|cookie| cookie.name() == CLEARANCE_COOKIE)
        .map(|cookie| cookie.value().to_string())
}

/// Resolves with the address that ended the wait (the file, or with a check
/// the page that passed it) and the session for it
async fn wait_for_user(
    app: &tauri::AppHandle,
    url: &Url,
    browser: &Browser,
    referer: Option<String>,
    wait: Wait,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<(Url, Clearance), CommandError> {
    let (tx, mut outcome) = mpsc::unbounded_channel();
    let label = format!("site-{}", WINDOW.fetch_add(1, Ordering::Relaxed));
    let on_download = tx.clone();
    let on_leave = tx.clone();
    let looked_at = tx.clone();
    // Only Windows tells the window's own moves from those of the frames in
    // it, which a check comes in
    let host = host_of(url);
    let stays_on = host.filter(|_| cfg!(windows));
    // Until its first page is there, a host may send the window on to a
    // domain it moved to
    let free = Arc::new(AtomicBool::new(true));
    let loaded = Arc::clone(&free);
    // A host may refuse its page to a visitor who did not come from a given
    // site, and a window cannot be opened with a Referer. So it opens on that
    // site, which sends it on to the page the moment it starts: the browser
    // then sends the site as the Referer.
    let start = referer
        .as_deref()
        .and_then(|referer| Url::parse(referer).ok())
        .filter(|referer| referer.scheme() == "https");
    // No parent: a minimised launcher would hide the window with it
    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(start.clone().unwrap_or_else(|| url.clone())),
    )
    .title(url.host_str().unwrap_or_default())
    .inner_size(560.0, 720.0)
    .center()
    .focused(true)
    .user_agent(&browser.user_agent)
    // Only web pages: never a file, a custom scheme or plain http
    .on_navigation(move |url| {
        if !matches!(url.scheme(), "https" | "about") {
            return false;
        }
        let stays = url.scheme() == "about"
            || free.load(Ordering::Relaxed)
            || stays_on.is_none_or(|host| host.serves(url));
        if !stays {
            let _ = on_leave.send(Outcome::Left(url.clone()));
        }
        stays
    })
    .on_page_load(move |_, page| {
        // On a domain not known yet, the window stays free to move
        if page.event() == PageLoadEvent::Started
            && stays_on.is_some_and(|host| host.shows(page.url()))
        {
            loaded.store(false, Ordering::Relaxed);
        }
    })
    // No popups: on file hosts they are ads
    .on_new_window(|_, _| NewWindowResponse::Deny)
    // The file is the launcher's to fetch: the window saves nothing
    .on_download(move |_, event| {
        if let DownloadEvent::Requested { url, .. } = event {
            let _ = on_download.send(Outcome::Download(url));
        }
        false
    });
    if let Some(start) = &start {
        // Once: a page that sends the window back must not start it over
        let script = format!(
            "(() => {{ if (location.href !== {start} || sessionStorage.getItem('__referred')) return; sessionStorage.setItem('__referred', '1'); location.replace({url}); }})();",
            start = serde_json::to_string(start.as_str()).map_err(|_| FAILED)?,
            url = serde_json::to_string(url.as_str()).map_err(|_| FAILED)?,
        );
        builder = builder.initialization_script(script);
    }
    if let Some(script) = filter_for(url, wait) {
        builder = builder.initialization_script(script);
    }
    if matches!(wait, Wait::Download(_)) {
        builder = builder.initialization_script(include_str!("one_click.js"));
    }
    let window = builder.build().map_err(|_| FAILED)?;
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = tx.send(Outcome::Closed);
        }
    });

    // A session from an earlier check may already be there: only a new one
    // means this check was passed. Cookies are read here, never in a
    // window's event handler, where reading them deadlocks on Windows.
    let before: Vec<String> = window
        .cookies()
        .unwrap_or_default()
        .iter()
        .filter(|cookie| cookie.name() == CLEARANCE_COOKIE)
        .map(|cookie| cookie.value().to_string())
        .collect();
    let cookies_for = |site: &Url| window.cookies_for_url(site.clone()).unwrap_or_default();
    let file_referer = referer.clone().or_else(|| file_referer(url));
    let session_for = |site: &Url| {
        Some(Clearance {
            host: site.host_str()?.to_string(),
            cookies: cookies_for(site)
                .iter()
                .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
                .collect(),
            user_agent: browser.user_agent.clone(),
            accept_language: Some(browser.accept_language.clone()),
            referer: file_referer.clone(),
        })
    };

    let size = match wait {
        Wait::Download(size) => size,
        Wait::Check => None,
    };
    let knows_files = host.is_some_and(|host| host.knows_files());
    // Asks about an address on another site, while the user goes on with the
    // page. `unless_told` is whether to take it when the site does not tell.
    let compare = |file: Url, unless_told: bool| {
        let Some(session) = session_for(&file) else {
            return;
        };
        let looked_at = looked_at.clone();
        tauri::async_runtime::spawn(async move {
            let told = is_the_file(&file, session, size).await;
            if told.unwrap_or(unless_told) {
                let _ = looked_at.send(Outcome::Found(file));
            } else {
                let site = file.host_str().unwrap_or_default();
                eprintln!("A download page led to {site}, which is not its file ({told:?})");
            }
        });
    };

    let mut poll = tokio::time::interval(POLL_EVERY);
    let ended = loop {
        tokio::select! {
            _ = poll.tick(), if wait == Wait::Check => {
                let Ok(page) = window.url() else { continue };
                if page.scheme() != "https" {
                    continue;
                }
                if clearance_of(&cookies_for(&page)).is_some_and(|now| !before.contains(&now)) {
                    break Some(page);
                }
            }
            event = outcome.recv() => match event {
                Some(Outcome::Found(file)) => break Some(file),
                Some(Outcome::Download(file)) => match judge(url, &file, size) {
                    Verdict::Take => break Some(file),
                    Verdict::Compare => compare(file, !knows_files),
                    Verdict::Refuse => eprintln!(
                        "A download page started a file from {}, which is not its host's",
                        file.host_str().unwrap_or_default()
                    ),
                },
                // With nothing to tell the file by, it is an ad: the window
                // goes to a host's own file domains by itself
                Some(Outcome::Left(site)) => {
                    if size.is_some() || !knows_files {
                        compare(site, false);
                    }
                }
                Some(Outcome::Closed) => {
                    if matches!(wait, Wait::Download(_)) {
                        leave_unfiltered(url);
                    }
                    break None;
                }
                None => break None,
            },
            _ = wait_cancelled(cancel) => break None,
        }
    };

    let result = ended.and_then(|site| {
        let clearance = session_for(&site)?;
        Some((site, clearance))
    });
    let _ = window.destroy();
    match result {
        // Only an https file: the downloader refuses anything else
        Some((site, _)) if site.scheme() != "https" => Err(FAILED.into()),
        Some(found) => Ok(found),
        None => Err(CANCELLED.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::cookie::CookieStore;

    fn clearance() -> Clearance {
        Clearance {
            host: "files.example.com".into(),
            cookies: vec!["cf_clearance=abc".into(), "lang=en".into()],
            user_agent: "Agent/1".into(),
            accept_language: None,
            referer: None,
        }
    }

    fn sent_to(url: &str) -> Option<String> {
        let jar = clearance().jar().unwrap();
        jar.cookies(&Url::parse(url).unwrap())
            .map(|header| header.to_str().unwrap().to_string())
    }

    #[test]
    fn the_cookies_go_to_their_own_host() {
        let sent = sent_to("https://files.example.com/games/game.zip").unwrap();
        assert!(sent.contains("cf_clearance=abc"));
        assert!(sent.contains("lang=en"));
    }

    #[test]
    fn the_cookies_go_to_no_other_host() {
        assert_eq!(sent_to("https://other.example.com/game.zip"), None);
        assert_eq!(sent_to("https://example.com/game.zip"), None);
    }

    #[test]
    fn reads_the_clearance_from_the_frontend() {
        let parsed: Clearance = serde_json::from_value(serde_json::json!({
            "host": "files.example.com",
            "cookies": ["cf_clearance=abc", "lang=en"],
            "userAgent": "Agent/1",
        }))
        .unwrap();
        assert_eq!(parsed, clearance());
    }

    #[test]
    fn judges_a_file_by_where_it_comes_from() {
        let judged = |page: &str, file: &str, size: Option<u64>| {
            judge(&Url::parse(page).unwrap(), &Url::parse(file).unwrap(), size)
        };
        let ad = "https://fake.example/game.rar";
        let mocha = "https://mocha.my/share/abc";
        let own = "https://s1.mochaproxy.app/game.rar";
        assert_eq!(judged(mocha, own, Some(1)), Verdict::Take);
        assert_eq!(judged(mocha, ad, None), Verdict::Refuse);
        assert_eq!(judged(mocha, ad, Some(1)), Verdict::Compare);
        // Where its files come from changes
        let fileditch = "https://itsfileditchfiles.st/a/b/game.rar";
        assert_eq!(judged(fileditch, ad, None), Verdict::Take);
        // A host that isn't known
        let other = "https://www.example.com/game";
        assert_eq!(judged(other, ad, Some(1)), Verdict::Take);
        assert_eq!(judged(other, ad, None), Verdict::Take);
    }

    #[test]
    fn tells_a_files_size_from_an_ads() {
        let gb = 1 << 30;
        assert!(fits(gb, gb));
        // Rounded, or counted in 1000s
        assert!(fits(1_000_000_000, gb));
        assert!(fits(gb + gb / 3, gb));
        assert!(!fits(5 << 20, gb));
        assert!(!fits(5 * gb, gb));
    }

    #[test]
    fn tells_a_file_from_an_ad() {
        use reqwest::{
            header::{HeaderMap, HeaderValue, CONTENT_DISPOSITION, CONTENT_TYPE},
            StatusCode,
        };
        let of = |kind: &'static str| {
            HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static(kind))])
        };
        assert!(is_file(StatusCode::OK, &of("application/octet-stream")));
        assert!(is_file(StatusCode::OK, &of("application/zip")));
        assert!(!is_file(StatusCode::OK, &of("text/html; charset=UTF-8")));
        assert!(!is_file(StatusCode::OK, &of("application/json")));
        assert!(!is_file(StatusCode::OK, &of("image/gif")));
        assert!(!is_file(StatusCode::OK, &HeaderMap::new()));
        assert!(!is_file(StatusCode::FORBIDDEN, &of("application/zip")));
        // Sent as a download, whatever its type
        let mut sent = of("text/plain");
        sent.insert(
            CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename=\"game.zip\""),
        );
        assert!(is_file(StatusCode::OK, &sent));
    }

    #[test]
    fn a_closed_page_opens_without_the_general_filter() {
        let page = Url::parse("https://closed.example/file").unwrap();
        let wait = Wait::Download(None);
        assert!(filter_for(&page, wait).is_some());
        // A check alone needs no filter
        assert!(filter_for(&page, Wait::Check).is_none());
        leave_unfiltered(&page);
        assert!(filter_for(&page, wait).is_none());
        // A known host's page is known to work with its own
        let known = Url::parse("https://mocha.my/share/abc").unwrap();
        leave_unfiltered(&known);
        assert!(filter_for(&known, wait).is_some());
    }

    #[test]
    fn only_https_sites_open() {
        assert!(site_url("https://vikingfile.com/f/abc").is_ok());
        assert!(site_url("http://vikingfile.com/f/abc").is_err());
        assert!(site_url("file:///C:/game.exe").is_err());
        assert!(site_url("not a url").is_err());
    }
}
