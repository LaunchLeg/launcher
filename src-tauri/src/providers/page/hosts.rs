//! What a file host says about the file behind a download page: its name and
//! size, so a page download can show how much it takes before the user opens
//! the page (see lib/download/hosts). Only information: the file itself still
//! comes from the page, through the user.
//!
//! Known hosts:
//! - VikingFile: `https://vikingfile.com/f/<hash>`, on any of its domains.
//!   Its free `api/check-file` takes up to 100 hashes, with no account.
//! - FilesYard: `https://filesyard.com/f/<id>`. It has no API: its public
//!   download page names the file and gives its size, rounded (so only an
//!   estimate).
//! - Mocha: `https://mocha.my/share/<token>`. Its pages ask the public
//!   `api/shares/<token>` for the file, which gives its exact size.
//! - AkiraBox: `https://akirabox.com/<id>/file`, on any of its domains. Its
//!   public `api/files` takes a page's address, with no account, and gives
//!   the size rounded.
//! - DataVaults: `https://datavaults.co/<id>`, maybe with a name after it.
//!   Its page names the file and gives its size, rounded.
//! - Pixeldrain: `https://pixeldrain.com/u/<id>`, on any of its domains. Its
//!   public `api/file/<id>/info` gives the exact size.
//! - FileKeeper and DataNodes: `https://<host>/<id>`, maybe with a name after
//!   it. Every file's page is the one `download` address, which a cookie
//!   tells the file. It names the file and gives its size, rounded.
//! - FileQ: `https://fileq.net/<id>`, maybe with `.html` or a name after it.
//!   Its page gives the size, rounded, and the name unless it is a long one.
//! - Buzzheavier: `https://buzzheavier.com/<id>`, on any of its domains. Its
//!   page names the file and gives its size, rounded, when it shows without a
//!   check.
//!
//! - MegaDB: `https://megadb.net/<id>`. Its page only opens for a visitor who
//!   came from a site it approved (the download's `referer`), and its files
//!   come from `megadb.xyz`. Its size is read off the page like any other's.
//!
//! Any other page is read as it comes, for a size it shows (see
//! `shown_file_size`): only the size, as an estimate, and only when the page
//! shows it without a check. The name stays unknown: a guess would be what
//! the file is saved as.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use regex::Regex;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::{files::confine::is_plain_name, providers::https::http_client};

// The domains VikingFile serves its pages from: it moves to new ones
const VIKINGFILE_HOSTS: &[&str] = &["vikingfile.com", "vik1ngf1le.online"];
const VIKINGFILE_CHECK: &str = "https://vikingfile.com/api/check-file";
// The most hashes one check takes
const VIKINGFILE_BATCH: usize = 100;
// It rate limits a visitor who downloads over more
const VIKINGFILE_CONNECTIONS: usize = 4;

const FILESYARD_HOSTS: &[&str] = &["filesyard.com"];
const MOCHA_HOSTS: &[&str] = &["mocha.my"];
// The .com one redirects to the .to one
const AKIRABOX_HOSTS: &[&str] = &["akirabox.to", "akirabox.com"];
const DATAVAULTS_HOSTS: &[&str] = &["datavaults.co"];
const PIXELDRAIN_HOSTS: &[&str] = &[
    "pixeldrain.com",
    "pixeldrain.net",
    "pixeldrain.dev",
    "pixeldra.in",
];
const FILEKEEPER_HOSTS: &[&str] = &["filekeeper.net"];
const FILEQ_HOSTS: &[&str] = &["fileq.net"];
const BUZZHEAVIER_HOSTS: &[&str] = &["buzzheavier.com", "bzzhr.co", "bzzhr.to"];
const DATANODES_HOSTS: &[&str] = &["datanodes.to"];
// The ids of the hosts that put them first in an address are all this long,
// which their other pages' addresses are not
const ID: usize = 12;
// A page that takes longer is left without its file's details
const PAGE_TIMEOUT: Duration = Duration::from_secs(15);

// The most pages read at once, over every lookup: a host asked for dozens at
// the same time turns the launcher away
static READS: Semaphore = Semaphore::const_new(4);

// The most of another host's page that is read for a size
const PAGE_LIMIT: usize = 4 << 20;

/// The file behind a download page
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PageFile {
    // Not known from another host's page
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub size: Option<u64>,
    // The size is rounded, as the host shows it
    pub estimated: bool,
}

/// A download page of a known host
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Page {
    // The file's hash
    VikingFile(String),
    // The page itself, which is read
    FilesYard(String),
    // The share's token
    Mocha(String),
    // The file's id
    AkiraBox(String),
    // The page itself, which is read
    DataVaults(String),
    // The file's id
    Pixeldrain(String),
    // The file's id
    FileKeeper(String),
    // The file's id
    DataNodes(String),
    // The page itself, which is read
    FileQ(String),
    // The page itself, which is read
    Buzzheavier(String),
    // Another host's page, which is read for a size
    Other(String),
}

/// A host whose download pages are known
pub(crate) struct Host {
    // Its own, with their subdomains: the window stays on them
    domains: &'static [&'static str],
    // Where its files come from besides those, when that is known. A file
    // from elsewhere is then an ad's, often named like the real one.
    files: Option<&'static [&'static str]>,
    // What its pages need from other sites, their checks and libraries, when
    // they are known to work with everything else kept out
    needs: Option<&'static [&'static str]>,
    // Whether its file comes in a frame from a domain that changes, so that
    // no frame can be refused
    any_frame: bool,
}

const TURNSTILE: &str = "https://challenges.cloudflare.com";
const JQUERY: &str = "https://code.jquery.com";

// Whose scripts a page of a host that isn't known may load besides its own:
// the checks, the libraries pages are made with, and the domains that big
// sites keep their own scripts on
const GENERAL_NEEDS: &[&str] = &[
    TURNSTILE,
    "https://hcaptcha.com",
    "https://*.hcaptcha.com",
    "https://www.google.com/recaptcha/",
    "https://www.recaptcha.net/recaptcha/",
    "https://www.gstatic.com",
    JQUERY,
    "https://ajax.googleapis.com",
    "https://ajax.aspnetcdn.com",
    "https://cdnjs.cloudflare.com",
    "https://cdn.jsdelivr.net",
    "https://unpkg.com",
    "https://cdn.tailwindcss.com",
    "https://*.bootstrapcdn.com",
    "https://*.fontawesome.com",
    "https://*.dropboxstatic.com",
    "https://*.fsdn.com",
    "https://*.githubassets.com",
    "https://*.gjcdn.net",
    "https://*.gracza.pl",
    "https://*.mega.co.nz",
    "https://*.utdstc.com",
    // Scripts and workers that the allowed ones make
    "blob:",
];

const HOSTS: &[Host] = &[
    Host {
        domains: VIKINGFILE_HOSTS,
        files: Some(&[]),
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
    Host {
        domains: FILESYARD_HOSTS,
        files: Some(&[]),
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
    Host {
        domains: MOCHA_HOSTS,
        files: Some(&["mochaproxy.app"]),
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
    Host {
        domains: AKIRABOX_HOSTS,
        // Its file servers, such as eufb.akirabox.xyz
        files: Some(&["akirabox.xyz"]),
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
    Host {
        domains: DATAVAULTS_HOSTS,
        files: Some(&[]),
        needs: Some(&[
            "https://www.google.com/recaptcha/",
            "https://www.gstatic.com/recaptcha/",
            "https://www.recaptcha.net/recaptcha/",
            JQUERY,
        ]),
        any_frame: false,
    },
    Host {
        domains: &["gofile.io"],
        files: Some(&[]),
        needs: Some(&[]),
        any_frame: false,
    },
    Host {
        domains: &["itsfileditchfiles.st"],
        // From a domain that changes
        files: None,
        // Its browser check; its ads come from beside it
        needs: Some(&["https://fileditchassets.b-cdn.net/pow/"]),
        any_frame: true,
    },
    Host {
        domains: PIXELDRAIN_HOSTS,
        files: Some(&[]),
        needs: Some(&[]),
        any_frame: false,
    },
    Host {
        domains: FILEKEEPER_HOSTS,
        files: Some(&["fetchio.cc"]),
        // What its page is laid out with
        needs: Some(&["https://cdn.tailwindcss.com"]),
        any_frame: false,
    },
    Host {
        domains: FILEQ_HOSTS,
        files: Some(&[]),
        needs: Some(&[TURNSTILE, JQUERY]),
        any_frame: false,
    },
    Host {
        domains: BUZZHEAVIER_HOSTS,
        files: Some(&[]),
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
    Host {
        domains: &["megadb.net"],
        // Its files come from numbered servers on a domain of their own
        files: Some(&["megadb.xyz"]),
        // Its ads are scripts of other sites; its timer and its jQuery are its own
        needs: Some(&[]),
        any_frame: false,
    },
    Host {
        domains: DATANODES_HOSTS,
        files: None,
        needs: Some(&[TURNSTILE]),
        any_frame: false,
    },
];

impl Host {
    /// Whether `url` is on the domains its pages are on
    pub(crate) fn shows(&self, url: &reqwest::Url) -> bool {
        is_on(url, self.domains)
    }

    /// Whether `url` is the host's own, a page or a file
    pub(crate) fn serves(&self, url: &reqwest::Url) -> bool {
        self.shows(url) || self.files.is_some_and(|files| is_on(url, files))
    }

    /// Whether it is known where all its files come from
    pub(crate) fn knows_files(&self) -> bool {
        self.files.is_some()
    }
}

/// The known host whose page `url` is, when it is one's
pub(crate) fn host_of(url: &reqwest::Url) -> Option<&'static Host> {
    HOSTS.iter().find(|host| host.shows(url))
}

/// The Referer a host's file servers ask for, when they refuse a request
/// without one: what a browser sends by itself from the page of `url`
pub(crate) fn file_referer(url: &reqwest::Url) -> Option<String> {
    is_on(url, AKIRABOX_HOSTS).then(|| format!("https://{}/", AKIRABOX_HOSTS[0]))
}

/// How many connections a file from `url` may come over, for a host that
/// limits a visitor who opens many
pub(crate) fn max_connections(url: &reqwest::Url) -> Option<usize> {
    is_on(url, VIKINGFILE_HOSTS).then_some(VIKINGFILE_CONNECTIONS)
}

/// A script for the window of `url` that keeps its ads from loading, on the
/// hosts whose pages are known to work without any other site's scripts
pub(crate) fn ad_filter(url: &reqwest::Url) -> Option<String> {
    let host = host_of(url)?;
    let needs = host.needs?;
    // The host's other domains and subdomains count as its own
    let sources: Vec<String> = host
        .domains
        .iter()
        .flat_map(|domain| [format!("https://{domain}"), format!("https://*.{domain}")])
        .chain(needs.iter().map(|source| source.to_string()))
        .collect();
    no_ads(Some(host.domains), &sources, host.any_frame)
}

/// The same for the pages of a host that isn't known. It may keep out a
/// script such a page needs, so the user must have a way to open the page
/// without it.
pub(crate) fn general_ad_filter() -> Option<String> {
    no_ads(None, GENERAL_NEEDS, true)
}

/// `no_ads.js` with its lists filled in. Without `domains` it is for any page.
fn no_ads<S: Serialize>(
    domains: Option<&[&str]>,
    sources: &[S],
    any_frame: bool,
) -> Option<String> {
    Some(
        include_str!("no_ads.js")
            .replace("__DOMAINS__", &serde_json::to_string(&domains).ok()?)
            .replace("__SOURCES__", &serde_json::to_string(sources).ok()?)
            .replace("__ANY_FRAME__", &any_frame.to_string()),
    )
}

/// Whether `url` is on one of `domains`, or a subdomain of one
pub(crate) fn is_on(url: &reqwest::Url, domains: &[&str]) -> bool {
    url.host_str().is_some_and(|host| {
        domains.iter().any(|domain| {
            host.strip_suffix(domain)
                .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        })
    })
}

/// Which known host's page `url` is (see `known_page_of`), else another host's
fn page_of(url: &str) -> Option<Page> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return None;
    }
    Some(known_page_of(url).unwrap_or_else(|| Page::Other(url.to_string())))
}

/// Which known host's page `url` is, each in its host's own form:
/// `<host>/f/<id>`, Mocha's `<host>/share/<token>`, AkiraBox's
/// `<host>/<id>/file`, Pixeldrain's `<host>/u/<id>`, or `<host>/<id>` with
/// maybe a name after it for the others
fn known_page_of(url: &str) -> Option<Page> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    let host = host.strip_prefix("www.").unwrap_or(host);
    let mut segments = parsed
        .path_segments()?
        .filter(|segment| !segment.is_empty());
    let (first, second) = match (segments.next(), segments.next(), segments.next()) {
        (Some(first), second, None) => (first, second),
        _ => return None,
    };
    let is_alphanumeric = |id: &str| id.bytes().all(|b| b.is_ascii_alphanumeric());
    let by_id: Option<fn(&str, &str) -> Page> = if DATAVAULTS_HOSTS.contains(&host) {
        Some(|host, id| Page::DataVaults(format!("https://{host}/{id}")))
    } else if FILEQ_HOSTS.contains(&host) {
        Some(|host, id| Page::FileQ(format!("https://{host}/{id}")))
    } else if BUZZHEAVIER_HOSTS.contains(&host) {
        Some(|host, id| Page::Buzzheavier(format!("https://{host}/{id}")))
    } else if FILEKEEPER_HOSTS.contains(&host) {
        Some(|_, id| Page::FileKeeper(id.to_string()))
    } else if DATANODES_HOSTS.contains(&host) {
        Some(|_, id| Page::DataNodes(id.to_string()))
    } else {
        None
    };
    if let Some(page) = by_id {
        let id = first.strip_suffix(".html").unwrap_or(first);
        return (id.len() == ID && is_alphanumeric(id)).then(|| page(host, id));
    }
    if AKIRABOX_HOSTS.contains(&host) {
        return (second == Some("file") && is_alphanumeric(first))
            .then(|| Page::AkiraBox(first.to_string()));
    }
    let (kind, id) = (first, second?);
    let alphanumeric = is_alphanumeric(id);
    // Mocha's tokens are base64url
    let token = id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    match kind {
        "f" if alphanumeric && VIKINGFILE_HOSTS.contains(&host) => {
            Some(Page::VikingFile(id.to_string()))
        }
        "f" if alphanumeric && FILESYARD_HOSTS.contains(&host) => {
            Some(Page::FilesYard(format!("https://{host}/f/{id}")))
        }
        "u" if alphanumeric && PIXELDRAIN_HOSTS.contains(&host) => {
            Some(Page::Pixeldrain(id.to_string()))
        }
        "share" if token && MOCHA_HOSTS.contains(&host) => Some(Page::Mocha(id.to_string())),
        _ => None,
    }
}

#[derive(Deserialize)]
struct VikingFileEntry {
    #[serde(default)]
    exist: bool,
    hash: Option<String>,
    name: Option<String>,
    size: Option<u64>,
}

/// The files VikingFile found, by hash
fn files_of(entries: Vec<VikingFileEntry>) -> Vec<(String, PageFile)> {
    entries
        .into_iter()
        .filter(|entry| entry.exist)
        .filter_map(|entry| {
            // Saved under it: only a plain file name, never a path
            let name = entry.name.filter(|name| is_plain_name(name))?;
            Some((
                entry.hash?,
                PageFile {
                    name: Some(name),
                    size: entry.size,
                    estimated: false,
                },
            ))
        })
        .collect()
}

/// The files of `hashes`, by hash. One that does not exist is left out.
async fn vikingfile_files(
    client: &reqwest::Client,
    hashes: &[String],
) -> Result<Vec<(String, PageFile)>, reqwest::Error> {
    let body = hashes
        .iter()
        .map(|hash| format!("hash%5B%5D={hash}"))
        .collect::<Vec<_>>()
        .join("&");
    let entries: Vec<VikingFileEntry> = client
        .post(VIKINGFILE_CHECK)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(files_of(entries))
}

/// Text from an HTML attribute or element, with its entities decoded
fn html_text(text: &str) -> String {
    text.trim()
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#039;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// A size as a page shows it ("2.07 GB"), in bytes. Hosts count in 1024s.
fn shown_size(number: &str, unit: &str) -> Option<u64> {
    let number: f64 = number.replace(',', "").parse().ok()?;
    let power = match unit.to_ascii_uppercase().as_str() {
        "B" => 0,
        "KB" => 1,
        "MB" => 2,
        "GB" => 3,
        "TB" => 4,
        _ => return None,
    };
    (number.is_finite() && number >= 0.0).then(|| (number * 1024f64.powi(power)).round() as u64)
}

/// The file a FilesYard download page offers: its button carries the name,
/// and the page shows the size
fn filesyard_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"data-file-name="([^"]+)""#).unwrap());
    static SIZE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"class="dlx-file-size">\s*([\d.,]+)\s*([KMGT]?B)\s*<"#).unwrap()
    });
    let name = html_text(NAME.captures(html)?.get(1)?.as_str());
    // Saved under it: only a plain file name, never a path
    if !is_plain_name(&name) {
        return None;
    }
    let size = SIZE
        .captures(html)
        .and_then(|found| shown_size(&found[1], &found[2]));
    Some(PageFile {
        name: Some(name),
        size,
        estimated: true,
    })
}

/// The host does not answer the launcher, whichever page it asks for
#[derive(Debug, PartialEq)]
struct Refused;

/// Whether an answer turns the launcher away, rather than say something of
/// the one page: too many requests, or a check before it (which Cloudflare
/// marks)
fn turns_away(status: StatusCode, headers: &reqwest::header::HeaderMap) -> bool {
    matches!(
        status,
        StatusCode::TOO_MANY_REQUESTS | StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE
    ) || headers.contains_key("cf-mitigated")
}

/// Asks a host for an address: none when that one is not there
async fn ask(client: &reqwest::Client, url: &str) -> Result<Option<reqwest::Response>, Refused> {
    answer_to(client.get(url)).await
}

async fn answer_to(request: reqwest::RequestBuilder) -> Result<Option<reqwest::Response>, Refused> {
    let response = match request.timeout(PAGE_TIMEOUT).send().await {
        Ok(response) => response,
        Err(err) => {
            eprintln!("Reading a download page failed: {err}");
            return Err(Refused);
        }
    };
    let url = response.url().clone();
    let status = response.status();
    if turns_away(status, response.headers()) {
        eprintln!("The host of the download page {url} does not show it ({status})");
        return Err(Refused);
    }
    if !status.is_success() {
        eprintln!("Reading the download page {url} failed: {status}");
        return Ok(None);
    }
    Ok(Some(response))
}

/// Reads a known host's download page with `file_of`
async fn html_page(
    request: reqwest::RequestBuilder,
    file_of: fn(&str) -> Option<PageFile>,
) -> Result<Option<PageFile>, Refused> {
    let Some(response) = answer_to(request).await? else {
        return Ok(None);
    };
    Ok(response.text().await.ok().and_then(|html| file_of(&html)))
}

/// The page of file `id` on a host that shows every file's at one address,
/// and tells them apart by a cookie. It is sent by hand: a client that kept
/// cookies would mix up two files read at once.
fn by_cookie(client: &reqwest::Client, host: &str, id: &str) -> reqwest::RequestBuilder {
    client
        .get(format!("https://{host}/download"))
        .header(reqwest::header::COOKIE, format!("file_code={id}"))
}

/// The visible text of an HTML page: no scripts, styles or tags
fn page_text(html: &str) -> String {
    static HIDDEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?is)<script\b.*?</script\s*>|<style\b.*?</style\s*>|<noscript\b.*?</noscript\s*>|<!--.*?-->").unwrap()
    });
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());
    static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
    let text = HIDDEN.replace_all(html, " ");
    let text = TAG.replace_all(&text, " ");
    SPACE
        .replace_all(&html_text(&text).replace("&nbsp;", " "), " ")
        .into_owned()
}

/// A number as a page shows it, with a decimal point or comma ("2,07") and
/// maybe thousands separated ("1,024.5")
fn shown_number(number: &str) -> String {
    match (number.find('.'), number.rfind(',')) {
        (Some(_), _) => number.replace(',', ""),
        // "1,024" groups thousands, "2,07" is a decimal comma
        (None, Some(comma)) if number.len() - comma - 1 != 3 => number.replace(',', "."),
        _ => number.replace(',', ""),
    }
}

/// The size another host's page shows for its file, in bytes: the one after
/// a "Size" label, else the only one it shows. Sizes said of something
/// else (a limit, a plan) are passed over, and so is a page showing
/// different sizes with none labelled.
fn shown_file_size(html: &str) -> Option<u64> {
    static SIZE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:^|[^\w.,])(\d{1,4}(?:[.,]\d{1,3})?)\s?([KMGT])i?B\b").unwrap()
    });
    // In the languages file hosts tend to come in
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:size|filesize|rozmiar|größe|grösse|taille|tamaño|tamanho|dimensione|grootte|velikost|méret|boyut|размер|розмір)\b\W*$")
            .unwrap()
    });
    static ELSE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:up\s+to|max|maximum|limit|upload|uploads|free|storage|quota|plan|premium|per|bandwidth|traffic|space)\b")
            .unwrap()
    });
    let text = page_text(html);
    let mut labelled = None;
    let mut shown = Vec::new();
    let mut earlier = 0;
    for found in SIZE.captures_iter(&text) {
        let start = found.get(1)?.start();
        // What comes before it, back to the size before it at most
        let from = text
            .floor_char_boundary(start.saturating_sub(30))
            .max(earlier);
        let before = &text[from..start];
        earlier = found.get(0)?.end();
        if ELSE.is_match(before) {
            continue;
        }
        let Some(size) = shown_size(&shown_number(&found[1]), &format!("{}B", &found[2])) else {
            continue;
        };
        if LABEL.is_match(before) {
            labelled.get_or_insert(size);
        }
        shown.push(size);
    }
    shown.dedup();
    let only = match shown.as_slice() {
        [size] => Some(*size),
        _ => None,
    };
    labelled.or(only)
}

/// Reads another host's page for its file's size. A page that is not
/// there, or a check before it, gives none.
async fn other_page(
    client: &reqwest::Client,
    page: &str,
    referer: Option<&str>,
) -> Result<Option<PageFile>, Refused> {
    // A host may show its page only to a visitor from a given site
    let mut request = client.get(page);
    if let Some(referer) = referer {
        request = request.header(reqwest::header::REFERER, referer);
    }
    let Some(mut response) = answer_to(request).await? else {
        return Ok(None);
    };
    let html = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .is_some_and(|kind| kind.starts_with("text/html"));
    if !html {
        return Ok(None);
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => body.extend_from_slice(&chunk),
            Ok(None) => break,
            // Half a page may show another size first
            Err(_) => return Ok(None),
        }
        if body.len() >= PAGE_LIMIT {
            break;
        }
    }
    let size = shown_file_size(&String::from_utf8_lossy(&body));
    Ok(size.map(|size| PageFile {
        name: None,
        size: Some(size),
        estimated: true,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MochaShare {
    original_name: Option<String>,
    file_size: Option<u64>,
    #[serde(default)]
    is_folder: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MochaAnswer {
    share: Option<MochaShare>,
    public_share: Option<MochaShare>,
}

/// The file a Mocha share holds: none for a folder
fn mocha_file(answer: MochaAnswer) -> Option<PageFile> {
    let share = answer.public_share.or(answer.share)?;
    if share.is_folder {
        return None;
    }
    // Saved under it: only a plain file name, never a path
    let name = share.original_name.filter(|name| is_plain_name(name))?;
    Some(PageFile {
        name: Some(name),
        size: share.file_size,
        estimated: false,
    })
}

/// Asks Mocha about a share
async fn mocha_share(client: &reqwest::Client, token: &str) -> Result<Option<PageFile>, Refused> {
    let Some(answer) = ask(client, &format!("https://mocha.my/api/shares/{token}")).await? else {
        return Ok(None);
    };
    Ok(answer.json().await.ok().and_then(mocha_file))
}

#[derive(Deserialize)]
struct AkiraBoxAnswer {
    name: Option<String>,
    // As its page shows it: "2.07 GB"
    size: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

/// The file an AkiraBox page offers: none for anything but a file
fn akirabox_file(answer: AkiraBoxAnswer) -> Option<PageFile> {
    if answer.kind.as_deref() != Some("file") {
        return None;
    }
    // Saved under it: only a plain file name, never a path
    let name = answer.name.filter(|name| is_plain_name(name))?;
    let size = answer.size.and_then(|size| {
        let (number, unit) = size.trim().split_once(' ')?;
        shown_size(number, unit)
    });
    Some(PageFile {
        name: Some(name),
        size,
        estimated: true,
    })
}

/// Asks AkiraBox about a file
async fn akirabox_page(client: &reqwest::Client, id: &str) -> Result<Option<PageFile>, Refused> {
    let host = AKIRABOX_HOSTS[0];
    let url = format!("https://{host}/api/files?url=https://{host}/{id}/file");
    let Some(answer) = ask(client, &url).await? else {
        return Ok(None);
    };
    Ok(answer.json().await.ok().and_then(akirabox_file))
}

/// The file a DataVaults page offers: its form carries the name, and the page
/// shows the size, among those of the host's plans
fn datavaults_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"name="fname"\s+value="([^"]+)""#).unwrap());
    static SIZE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r">Size:</span>\s*([\d.,]+)\s*([KMGT]?B)\b").unwrap());
    let name = html_text(NAME.captures(html)?.get(1)?.as_str());
    // Saved under it: only a plain file name, never a path
    if !is_plain_name(&name) {
        return None;
    }
    let size = SIZE
        .captures(html)
        .and_then(|found| shown_size(&found[1], &found[2]));
    Some(PageFile {
        name: Some(name),
        size,
        estimated: true,
    })
}

#[derive(Deserialize)]
struct PixeldrainFile {
    name: Option<String>,
    size: Option<u64>,
}

/// The file Pixeldrain says an id is of
fn pixeldrain_file(answer: PixeldrainFile) -> Option<PageFile> {
    // Saved under it: only a plain file name, never a path
    let name = answer.name.filter(|name| is_plain_name(name))?;
    Some(PageFile {
        name: Some(name),
        size: answer.size,
        estimated: false,
    })
}

/// Asks Pixeldrain about a file
async fn pixeldrain_info(client: &reqwest::Client, id: &str) -> Result<Option<PageFile>, Refused> {
    let url = format!("https://{}/api/file/{id}/info", PIXELDRAIN_HOSTS[0]);
    let Some(answer) = ask(client, &url).await? else {
        return Ok(None);
    };
    Ok(answer.json().await.ok().and_then(pixeldrain_file))
}

/// The file whose name and size (number and unit) `name` and `size` find on a
/// page. The size alone will do: a page may cut a long name short.
fn shown_file(html: &str, name: &Regex, size: &Regex) -> Option<PageFile> {
    let name = name
        .captures(html)
        .map(|found| html_text(&found[1]))
        // Saved under it: only a whole, plain file name, never a path
        .filter(|name| {
            !["&#133;", "&hellip;", "\u{2026}", "\u{85}", "..."]
                .iter()
                .any(|cut| name.ends_with(cut))
                && is_plain_name(name)
        });
    let size = size
        .captures(html)
        .and_then(|found| shown_size(&found[1], &found[2]));
    (name.is_some() || size.is_some()).then_some(PageFile {
        name,
        size,
        estimated: true,
    })
}

/// The file a FileKeeper page offers
fn filekeeper_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#">File name</p>\s*<p [^>]*title="([^"]+)""#).unwrap());
    static SIZE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r">File size</p>\s*<p [^>]*>\s*([\d.,]+)\s*([KMGT]?B)\s*<").unwrap()
    });
    shown_file(html, &NAME, &SIZE)
}

/// The file a DataNodes page offers: its title for links is "name (size)".
/// The fields of its form are no help, as it puts a false name among them.
fn datanodes_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"property="og:title" content="([^"]+) \([\d.,]+ ?[KMGT]?B\)""#).unwrap()
    });
    static SIZE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"property="og:title" content="[^"]+ \(([\d.,]+) ?([KMGT]?B)\)""#).unwrap()
    });
    shown_file(html, &NAME, &SIZE)
}

/// The file a FileQ page offers
fn fileq_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"<h1 class="download-title[^>]*>\s*<div[^>]*>([^<]+)</div>"#).unwrap()
    });
    static SIZE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)class="download-meta.*?<span>([\d.,]+)\s*([KMGT]?B)</span>"#).unwrap()
    });
    shown_file(html, &NAME, &SIZE)
}

/// The file a Buzzheavier page offers
fn buzzheavier_file(html: &str) -> Option<PageFile> {
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"class="file-name">([^<]+)<"#).unwrap());
    static SIZE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"class="size">\s*([\d.,]+)\s*([KMGT]?B)\s*<"#).unwrap());
    shown_file(html, &NAME, &SIZE)
}

/// Reads one page, unless its host turned the launcher away already
async fn read_page(
    client: &reqwest::Client,
    page: &Page,
    referer: Option<&str>,
    refused: &Mutex<HashSet<String>>,
) -> Option<PageFile> {
    let host = match page {
        Page::FilesYard(url)
        | Page::DataVaults(url)
        | Page::FileQ(url)
        | Page::Buzzheavier(url)
        | Page::Other(url) => reqwest::Url::parse(url).ok()?.host_str()?.to_string(),
        Page::Mocha(_) => MOCHA_HOSTS[0].to_string(),
        Page::AkiraBox(_) => AKIRABOX_HOSTS[0].to_string(),
        Page::Pixeldrain(_) => PIXELDRAIN_HOSTS[0].to_string(),
        Page::FileKeeper(_) => FILEKEEPER_HOSTS[0].to_string(),
        Page::DataNodes(_) => DATANODES_HOSTS[0].to_string(),
        // Asked for in batches, see page_files
        Page::VikingFile(_) => return None,
    };
    let _turn = READS.acquire().await.ok()?;
    if refused.lock().unwrap().contains(&host) {
        return None;
    }
    let read = match page {
        Page::FilesYard(url) => html_page(client.get(url), filesyard_file).await,
        Page::Mocha(token) => mocha_share(client, token).await,
        Page::AkiraBox(id) => akirabox_page(client, id).await,
        Page::DataVaults(url) => html_page(client.get(url), datavaults_file).await,
        Page::FileQ(url) => html_page(client.get(url), fileq_file).await,
        Page::Buzzheavier(url) => html_page(client.get(url), buzzheavier_file).await,
        Page::Pixeldrain(id) => pixeldrain_info(client, id).await,
        Page::FileKeeper(id) => html_page(by_cookie(client, &host, id), filekeeper_file).await,
        Page::DataNodes(id) => html_page(by_cookie(client, &host, id), datanodes_file).await,
        Page::Other(url) => other_page(client, url, referer).await,
        Page::VikingFile(_) => Ok(None),
    };
    match read {
        Ok(file) => file,
        Err(Refused) => {
            refused.lock().unwrap().insert(host);
            None
        }
    }
}

/// What each page's host says about its file, in the order of `urls`: `None`
/// for a file that is gone, a host that did not answer, or another host's
/// page that shows no size. A few pages are read at a time, and no more of a
/// host that turns the launcher away.
#[tauri::command]
pub async fn page_files(urls: Vec<String>, referer: Option<String>) -> Vec<Option<PageFile>> {
    let pages: Vec<Option<Page>> = urls.iter().map(|url| page_of(url)).collect();
    let mut wanted: Vec<Page> = pages.iter().flatten().cloned().collect();
    wanted.sort_by_key(|page| format!("{page:?}"));
    wanted.dedup();
    let mut found = HashMap::new();
    let Ok(client) = (!wanted.is_empty()).then(http_client).transpose() else {
        return vec![None; urls.len()];
    };

    let hashes: Vec<String> = wanted
        .iter()
        .filter_map(|page| match page {
            Page::VikingFile(hash) => Some(hash.clone()),
            _ => None,
        })
        .collect();
    // One request per page for the others, while VikingFile is asked
    let refused = Arc::new(Mutex::new(HashSet::new()));
    let mut reads = tokio::task::JoinSet::new();
    for page in wanted {
        let Some(client) = client.clone() else { break };
        if matches!(page, Page::VikingFile(_)) {
            continue;
        }
        let refused = Arc::clone(&refused);
        let referer = referer.clone();
        reads.spawn(async move {
            let file = read_page(&client, &page, referer.as_deref(), &refused).await;
            (page, file)
        });
    }
    if let Some(client) = &client {
        for batch in hashes.chunks(VIKINGFILE_BATCH) {
            match vikingfile_files(client, batch).await {
                Ok(files) => found.extend(
                    files
                        .into_iter()
                        .map(|(hash, file)| (Page::VikingFile(hash), file)),
                ),
                Err(err) => eprintln!("Looking up VikingFile files failed: {err}"),
            }
        }
    }
    while let Some(read) = reads.join_next().await {
        if let Ok((page, Some(file))) = read {
            found.insert(page, file);
        }
    }
    pages
        .into_iter()
        .map(|page| found.get(&page?).cloned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vikingfile_gets_fewer_connections() {
        let limit = |url: &str| max_connections(&url.parse().unwrap());
        assert_eq!(limit("https://vikingfile.com/d/abc"), Some(4));
        assert_eq!(limit("https://cdn.vik1ngf1le.online/abc"), Some(4));
        assert_eq!(limit("https://pixeldrain.com/api/file/abc"), None);
    }

    #[test]
    fn reads_vikingfile_pages() {
        let hash = |url: &str| match page_of(url) {
            Some(Page::VikingFile(hash)) => Some(hash),
            _ => None,
        };
        assert_eq!(
            hash("https://vikingfile.com/f/AbCdEf1234"),
            Some("AbCdEf1234".into())
        );
        assert_eq!(
            hash("https://www.vikingfile.com/f/AbCdEf1234/"),
            Some("AbCdEf1234".into())
        );
        assert_eq!(
            hash("https://vik1ngf1le.online/f/AbCdEf1234?x=1"),
            Some("AbCdEf1234".into())
        );
    }

    #[test]
    fn leaves_other_pages_alone() {
        let hash = |url: &str| match page_of(url) {
            Some(Page::VikingFile(hash)) => Some(hash),
            _ => None,
        };
        assert_eq!(hash("http://vikingfile.com/f/AbCdEf1234"), None);
        assert_eq!(hash("https://vikingfile.com/api"), None);
        assert_eq!(hash("https://vikingfile.com/f/a/b"), None);
        assert_eq!(hash("https://vikingfile.com/f/a%2Fb"), None);
        assert_eq!(hash("https://notvikingfile.com/f/AbCdEf1234"), None);
        assert_eq!(hash("https://example.com/f/AbCdEf1234"), None);
    }

    #[test]
    fn reads_any_other_https_page() {
        assert_eq!(
            page_of("https://example.com/f/AbCdEf1234"),
            Some(Page::Other("https://example.com/f/AbCdEf1234".into()))
        );
        assert_eq!(page_of("http://example.com/file"), None);
        assert_eq!(page_of("magnet:?xt=urn:btih:x"), None);
    }

    #[test]
    fn reads_a_size_a_page_shows() {
        let gb = |n: f64| (n * 1024f64.powi(3)).round() as u64;
        // The only one shown, like VikingFile's page
        assert_eq!(
            shown_file_size("<h1>Download game.rar</h1><div>818.53 MB</div>"),
            Some((818.53 * 1024f64.powi(2)).round() as u64)
        );
        // Shown twice, the same
        assert_eq!(
            shown_file_size("<p>game.rar 2.07 GB</p><dt>Size</dt><dd>2.07 GB</dd>"),
            Some(gb(2.07))
        );
        // After a label, among others
        assert_eq!(
            shown_file_size("<p>Mirror 1.2 GB</p><td>Rozmiar:</td><td>2,5 GB</td>"),
            Some(gb(2.5))
        );
        // Not what the host says of its plans or limits
        assert_eq!(
            shown_file_size("<p>Upload files up to 10 GB</p><h2>game.rar</h2><b>3 GiB</b>"),
            Some(gb(3.0))
        );
        assert_eq!(shown_file_size("<p>Max upload size 5 GB</p>"), None);
        // Different sizes and no label: no telling which
        assert_eq!(shown_file_size("<p>1 GB</p><p>2 GB</p>"), None);
        // Scripts and styles are not shown
        assert_eq!(
            shown_file_size("<script>var s = '9 GB';</script><style>a{}</style><p>1,024 MB</p>"),
            Some(gb(1.0))
        );
        assert_eq!(shown_file_size("<p>Verifying your browser...</p>"), None);
    }

    #[test]
    fn tells_a_host_that_turns_the_launcher_away() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert!(turns_away(StatusCode::TOO_MANY_REQUESTS, &headers));
        assert!(turns_away(StatusCode::FORBIDDEN, &headers));
        // Only that page is gone
        assert!(!turns_away(StatusCode::NOT_FOUND, &headers));
        assert!(!turns_away(StatusCode::OK, &headers));
        headers.insert("cf-mitigated", "challenge".parse().unwrap());
        assert!(turns_away(StatusCode::OK, &headers));
    }

    // A host on this machine, so nothing leaves it: the launcher's client
    // takes https only, so the test has one of its own
    #[tokio::test]
    async fn stops_asking_a_host_that_turns_it_away() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let asked = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&asked);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                let mut request = [0; 1024];
                let _ = stream.read(&mut request).await;
                let _ = stream
                    .write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
            }
        });
        let client = reqwest::Client::new();
        let refused = Mutex::new(HashSet::new());
        for part in 0..5 {
            let page = Page::Other(format!("http://{address}/part{part}"));
            assert_eq!(read_page(&client, &page, None, &refused).await, None);
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn keeps_found_files_with_plain_names() {
        let entries: Vec<VikingFileEntry> = serde_json::from_value(serde_json::json!([
            { "exist": true, "hash": "a", "name": "game.zip", "size": 10 },
            { "exist": false, "hash": "b" },
            { "exist": true, "hash": "c", "name": "../evil.dll", "size": 1 },
            { "exist": true, "hash": "d", "name": "dir\\evil.dll" },
            { "exist": true, "hash": "e", "name": "" },
        ]))
        .unwrap();
        assert_eq!(
            files_of(entries),
            vec![(
                "a".to_string(),
                PageFile {
                    name: Some("game.zip".into()),
                    size: Some(10),
                    estimated: false,
                }
            )]
        );
    }

    #[test]
    fn reads_filesyard_pages() {
        assert_eq!(
            known_page_of("https://filesyard.com/f/D0e1F2g3H4"),
            Some(Page::FilesYard("https://filesyard.com/f/D0e1F2g3H4".into()))
        );
        assert_eq!(
            known_page_of("https://www.filesyard.com/f/D0e1F2g3H4/?ref=x"),
            Some(Page::FilesYard("https://filesyard.com/f/D0e1F2g3H4".into()))
        );
        assert_eq!(known_page_of("https://filesyard.com/dmca"), None);
    }

    #[test]
    fn reads_a_filesyard_file_from_its_page() {
        let html = r#"<h1 id="dl-name-1">Game &amp; Co.rar</h1>
            <span class="dlx-file-size">2.07 GB</span>
            <button class="download-button" data-file-id="1"
                data-file-name="Game &amp; Co.rar" data-file-link="x">"#;
        assert_eq!(
            filesyard_file(html),
            Some(PageFile {
                name: Some("Game & Co.rar".into()),
                size: Some(2_222_645_576),
                estimated: true,
            })
        );
        // No size shown: the name alone
        let bare = r#"<button data-file-name="game.zip">"#;
        assert_eq!(filesyard_file(bare).unwrap().size, None);
        // Never a path
        assert_eq!(filesyard_file(r#"data-file-name="../evil.dll""#), None);
        assert_eq!(filesyard_file("<html>no file</html>"), None);
    }

    #[test]
    fn converts_shown_sizes() {
        assert_eq!(shown_size("818.53", "MB"), Some(858_290_913));
        assert_eq!(shown_size("1", "KB"), Some(1024));
        assert_eq!(shown_size("12", "B"), Some(12));
        assert_eq!(shown_size("1,024", "KB"), Some(1_048_576));
        assert_eq!(shown_size("x", "GB"), None);
        assert_eq!(shown_size("1", "PB"), None);
    }

    #[test]
    fn reads_mocha_pages() {
        assert_eq!(
            known_page_of("https://mocha.my/share/_AbC-dEf123_xyz"),
            Some(Page::Mocha("_AbC-dEf123_xyz".into()))
        );
        assert_eq!(known_page_of("https://mocha.my/share/a.b"), None);
        assert_eq!(known_page_of("https://mocha.my/f/abc"), None);
        assert_eq!(known_page_of("https://mocha.my/share/abc/more"), None);
        assert_eq!(known_page_of("https://example.com/share/abc"), None);
        // Each host's own address form only
        assert_eq!(known_page_of("https://vikingfile.com/share/abc"), None);
    }

    #[test]
    fn reads_a_mocha_share() {
        let answer = |value: serde_json::Value| mocha_file(serde_json::from_value(value).unwrap());
        assert_eq!(
            answer(serde_json::json!({ "share": {
                "originalName": "game.rar", "fileSize": 2221341931_u64, "isActive": true
            } })),
            Some(PageFile {
                name: Some("game.rar".into()),
                size: Some(2_221_341_931),
                estimated: false,
            })
        );
        assert_eq!(
            answer(
                serde_json::json!({ "publicShare": { "isFolder": true, "originalName": "dir" } })
            ),
            None
        );
        assert_eq!(
            answer(serde_json::json!({ "share": { "originalName": "../evil.dll" } })),
            None
        );
        assert_eq!(
            answer(serde_json::json!({ "error": "Share not found" })),
            None
        );
    }

    #[test]
    fn tells_a_known_hosts_files() {
        let url = |url: &str| reqwest::Url::parse(url).unwrap();
        let from = |page: &str, file: &str| host_of(&url(page)).unwrap().serves(&url(file));
        let datavaults = "https://datavaults.co/abc";
        assert!(from(datavaults, "https://d1.datavaults.co/a.zip"));
        assert!(!from(datavaults, "https://datavaults.co.example.com/a.zip"));
        assert!(from(
            "https://akirabox.com/a/file",
            "https://akirabox.to/a/file"
        ));
        // Its files have a domain of their own, which shows no pages
        let mocha = "https://mocha.my/share/a";
        assert!(from(mocha, "https://s1.mochaproxy.app/a.rar"));
        assert!(!from(mocha, "https://fake.example/a.rar"));
        let megadb = "https://megadb.net/2d5c2ea7edf71545";
        assert!(from(
            megadb,
            "https://fs12.megadb.xyz/a/b.rar?download_token=x"
        ));
        assert!(!from(megadb, "https://ads.example/b.rar"));
        assert!(host_of(&url("https://s1.mochaproxy.app/a.rar")).is_none());
        assert!(host_of(&url("https://notdatavaults.co/abc")).is_none());
    }

    #[test]
    fn keeps_ads_off_the_hosts_known_to_work_without() {
        let of = |url: &str| ad_filter(&reqwest::Url::parse(url).unwrap());
        let script = of("https://datavaults.co/abc").unwrap();
        assert!(script.contains(r#"const domains = ["datavaults.co"];"#));
        assert!(script.contains(r#""https://*.datavaults.co""#));
        assert!(!script.contains("__"));
        assert!(script.contains("const anyFrame = false;"));
        for page in [
            "https://akirabox.com/abc/file",
            "https://vik1ngf1le.online/f/abc",
            "https://filesyard.com/f/abc",
            "https://mocha.my/share/abc",
            "https://gofile.io/d/abc",
            "https://pixeldrain.com/u/abc",
            "https://filekeeper.net/abc",
            "https://fileq.net/abc",
            "https://bzzhr.co/abc",
            "https://megadb.net/2d5c2ea7edf71545",
            "https://datanodes.to/abc",
        ] {
            assert!(of(page).is_some(), "{page}");
        }
        // Its file comes in a frame from a domain of its own
        let script = of("https://itsfileditchfiles.st/a/b/game.zip").unwrap();
        assert!(script.contains("const anyFrame = true;"));
        assert_eq!(of("https://example.com/abc"), None);
    }

    #[test]
    fn keeps_ads_off_any_other_page() {
        let script = general_ad_filter().unwrap();
        assert!(script.contains("const domains = null;"));
        assert!(script.contains(TURNSTILE));
        assert!(script.contains("const anyFrame = true;"));
        assert!(!script.contains("__"));
    }

    #[test]
    fn reads_pages_by_id() {
        let id = || "AbC123dEf456".to_string();
        let short = || "AbC123d".to_string();
        for (url, page) in [
            (
                "https://pixeldrain.com/u/AbC123d",
                Some(Page::Pixeldrain(short())),
            ),
            (
                "https://pixeldra.in/u/AbC123d",
                Some(Page::Pixeldrain(short())),
            ),
            // A list of files
            ("https://pixeldrain.com/l/AbC123d", None),
            (
                "https://filekeeper.net/AbC123dEf456",
                Some(Page::FileKeeper(id())),
            ),
            (
                "https://filekeeper.net/AbC123dEf456/a.rar",
                Some(Page::FileKeeper(id())),
            ),
            ("https://filekeeper.net/download", None),
            (
                "https://datanodes.to/AbC123dEf456/a.rar",
                Some(Page::DataNodes(id())),
            ),
            (
                "https://fileq.net/AbC123dEf456.html",
                Some(Page::FileQ("https://fileq.net/AbC123dEf456".into())),
            ),
            (
                "https://bzzhr.co/AbC123dEf456",
                Some(Page::Buzzheavier("https://bzzhr.co/AbC123dEf456".into())),
            ),
            ("https://buzzheavier.com/developers", None),
        ] {
            assert_eq!(known_page_of(url), page, "{url}");
        }
    }

    #[test]
    fn reads_files_shown_on_pages() {
        let file = |name: Option<&str>, size: f64| {
            Some(PageFile {
                name: name.map(Into::into),
                size: Some((size * 1024f64.powi(3)).round() as u64),
                estimated: true,
            })
        };
        assert_eq!(
            filekeeper_file(
                r#"<p class="a">File name</p>
                <p class="mt-1 truncate" title="game.part3.rar">game.part3.rar</p>
                <p class="a">File size</p> <p class="b">1.9 GB</p>"#
            ),
            file(Some("game.part3.rar"), 1.9)
        );
        assert_eq!(
            datanodes_file(
                r#"<meta property="og:title" content="Game (2) v1.zip (1.4 GB)">
                <input type="hidden" name="fname" value="Download">"#
            ),
            file(Some("Game (2) v1.zip"), 1.4)
        );
        assert_eq!(
            datanodes_file(r#"<meta property="og:title" content="File not found - DataNodes">"#),
            None
        );
        let fileq = |name: &str| {
            fileq_file(&format!(
                r#"<h1 class="download-title d-inline"> <div class="float-start">{name}</div></h1>
                <div class="download-meta mt-2"> <div><!--<span>ZIP</span>--> <span>1.0 GB</span></div>
                Max file size <span class="muted-val">3 GB</span>"#
            ))
        };
        assert_eq!(fileq("game.rar"), file(Some("game.rar"), 1.0));
        // A long name is cut short
        assert_eq!(fileq("A.very.long.ga&#133;"), file(None, 1.0));
        assert_eq!(
            buzzheavier_file(
                r#"<p class="file-name">Game [v1](a).zip</p>
                <a class="download-btn">Download File <span class="size">14.7GB</span></a>"#
            ),
            file(Some("Game [v1](a).zip"), 14.7)
        );
        assert_eq!(
            buzzheavier_file(r#"<p class="file-name">../evil.dll</p>"#),
            None
        );
    }

    #[test]
    fn reads_akirabox_pages() {
        for url in [
            "https://akirabox.com/AbC123dEf456/file",
            "https://www.akirabox.to/AbC123dEf456/file/?ref=x",
        ] {
            assert_eq!(
                known_page_of(url),
                Some(Page::AkiraBox("AbC123dEf456".into()))
            );
        }
        // What its page turns its address into, which says no file
        assert_eq!(known_page_of("https://akirabox.to/downloads"), None);
        assert_eq!(known_page_of("https://akirabox.to/a%26b/file"), None);
        assert_eq!(known_page_of("https://akirabox.to/abc/folder"), None);
        assert_eq!(known_page_of("https://example.com/abc/file"), None);
    }

    #[test]
    fn akirabox_files_are_asked_for_from_its_page() {
        let referer = |url: &str| file_referer(&reqwest::Url::parse(url).unwrap());
        // The .com page redirects to the .to one, which starts the file
        for page in [
            "https://akirabox.com/AbC123dEf456/file",
            "https://akirabox.to/AbC123dEf456/file",
        ] {
            assert_eq!(referer(page).as_deref(), Some("https://akirabox.to/"));
        }
        assert_eq!(referer("https://vikingfile.com/f/abc"), None);
        assert_eq!(referer("https://notakirabox.to/abc/file"), None);
    }

    #[test]
    fn reads_an_akirabox_answer() {
        let answer =
            |value: serde_json::Value| akirabox_file(serde_json::from_value(value).unwrap());
        assert_eq!(
            answer(serde_json::json!({
                "status": 200, "name": "game.zip", "size": "2.07 GB", "type": "file"
            })),
            Some(PageFile {
                name: Some("game.zip".into()),
                size: Some(2_222_645_576),
                estimated: true,
            })
        );
        assert_eq!(
            answer(serde_json::json!({ "name": "dir", "type": "folder" })),
            None
        );
        assert_eq!(
            answer(serde_json::json!({ "name": "../evil.dll", "type": "file" })),
            None
        );
        assert_eq!(
            answer(serde_json::json!({ "status": 404, "message": "File not found" })),
            None
        );
    }

    #[test]
    fn reads_datavaults_pages() {
        for url in [
            "https://datavaults.co/ab12cd34ef56/Some%20Game.zip",
            "https://www.datavaults.co/ab12cd34ef56",
        ] {
            assert_eq!(
                known_page_of(url),
                Some(Page::DataVaults(
                    "https://datavaults.co/ab12cd34ef56".into()
                ))
            );
        }
        assert_eq!(known_page_of("https://datavaults.co/premium/"), None);
        assert_eq!(known_page_of("https://datavaults.co/pages/faq/"), None);
        assert_eq!(known_page_of("https://example.com/ab12cd34ef56"), None);
    }

    #[test]
    fn reads_a_datavaults_file_from_its_page() {
        let html = r#"<div>Max upload file size</div><div><b>1 GB</b></div>
            <input type="hidden" name="fname" value="Game &amp; Co.zip">
            <span class="fs-6 fw-600">Size:</span> 2.07 GB<br />"#;
        assert_eq!(
            datavaults_file(html),
            Some(PageFile {
                name: Some("Game & Co.zip".into()),
                size: Some(2_222_645_576),
                estimated: true,
            })
        );
        assert_eq!(datavaults_file(r#"name="fname" value="../evil.dll""#), None);
        assert_eq!(datavaults_file("<h1>File Not Found</h1>"), None);
    }

    // Network: the hosts answer the launcher's own client about a file that is
    // not there, rather than turn it away. Made-up ids. Not Buzzheavier, which
    // shows a check at times.
    #[tokio::test]
    #[ignore]
    async fn hosts_answer_about_a_file() {
        let client = http_client().unwrap();
        let refused = Mutex::new(HashSet::new());
        for url in [
            "https://akirabox.com/ZzZzZzZzZz00/file",
            "https://datavaults.co/zzzzzzzzzz00",
            "https://pixeldrain.com/u/ZzZzZz00",
            "https://filekeeper.net/zzzzzzzzzz00",
            "https://datanodes.to/zzzzzzzzzz00",
            "https://fileq.net/zzzzzzzzzz00.html",
        ] {
            let page = known_page_of(url).unwrap();
            assert_eq!(
                read_page(&client, &page, None, &refused).await,
                None,
                "{url}"
            );
        }
        assert!(refused.lock().unwrap().is_empty(), "{refused:?}");
    }

    // Network: VikingFile answers the launcher's own client, without an
    // account. A made-up hash: no real upload is pinned here.
    #[tokio::test]
    #[ignore]
    async fn vikingfile_answers_a_check() {
        let client = http_client().unwrap();
        let files = vikingfile_files(&client, &["ZzZzZzZzZz0".into()])
            .await
            .expect("VikingFile answers");
        assert!(files.is_empty());
    }

    // Network: reads the size from VikingFile's page as from any other
    // host's, and none from FileDitch's, which checks the browser first.
    // Uploads of others, which may go.
    #[tokio::test]
    #[ignore]
    async fn reads_sizes_from_real_pages() {
        let client = http_client().unwrap();
        let viking = other_page(&client, "https://vikingfile.com/f/IQyeOXpdXr", None).await;
        assert!(viking
            .ok()
            .flatten()
            .and_then(|file| file.size)
            .is_some_and(|size| size > 1 << 20));
        let ditch = other_page(
            &client,
            "https://itsfileditchfiles.st/alpha39/1a4f31f54d3f9d2f2231/Terraria.v1.4.5.8.ZeiGames.com.rar",
            None,
        )
        .await;
        assert_eq!(ditch.ok().flatten(), None);
    }
}
