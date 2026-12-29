//! Images a registry lists by https address (an app's logo, background and
//! card), kept while the game is installed so they show offline and load at
//! once. A game that isn't installed shows them from their addresses; the
//! page names an installed game's images (`sync_assets`) and the rest are
//! dropped, so uninstalling a game removes its images.
//!
//! Each is kept in `<config>/registries/<registry>/assets/<app>/` as
//! `<key>-<hash>.<ext>`, named after a hash of its contents. What the server
//! said about each (its address, ETag and Last-Modified) is in one index per
//! registry, `<config>/registries/<registry>/assets.json`, read once per sync
//! rather than a file per image. Older builds kept that record in
//! `<key>.json` next to the image; such a record is taken into the index and
//! its file removed.
//!
//! A refresh asks the server whether the image changed since (a conditional
//! request, answered with 304 when it didn't), so a changed image is picked
//! up without fetching unchanged ones every time. A changed image gets a new
//! file name, so the webview, which caches by address, shows the new one;
//! the old file is removed. When an image can't be fetched, offline or from
//! an address that moved, the copy kept for its key keeps showing.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use reqwest::{
    header::{ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED},
    StatusCode,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime};
use tokio::{
    sync::{Mutex, Semaphore},
    task::JoinSet,
};

use crate::{
    download::checksum::sha256_hex, files::confine::is_plain_name, providers::https::http_client,
};

const FAILED: &str = "errors.registry.asset_failed";
const UNSAFE: &str = "errors.registry.asset_unsafe";

// An image bigger than this is not one a launcher should keep
const MAX_SIZE: usize = 32 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(60);
// How many are fetched at once
const MAX_REQUESTS: usize = 6;
// How much of a file is read to tell its format
const HEAD_SIZE: usize = 64 * 1024;

const INDEX_FILE: &str = "assets.json";

// One sync at a time writes an index
static SYNC: Mutex<()> = Mutex::const_new(());

/// What is kept about an image
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Kept {
    /// The address it was fetched from
    url: String,
    /// Its file name in the app's assets folder
    file: String,
    etag: Option<String>,
    last_modified: Option<String>,
}

/// A registry's kept images: by app id, then by asset key
#[derive(Serialize, Deserialize, Debug, Default, PartialEq)]
struct Index {
    #[serde(default)]
    apps: BTreeMap<String, BTreeMap<String, Kept>>,
}

/// An image the page wants kept
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WantedAsset {
    app_id: String,
    key: String,
    url: String,
}

impl WantedAsset {
    /// Whether its names can name files and its address may be fetched
    fn is_safe(&self) -> bool {
        is_plain_name(&self.app_id)
            && is_key(&self.key)
            && reqwest::Url::parse(&self.url).is_ok_and(|url| url.scheme() == "https")
    }
}

/// Which images `sync_assets` asks the servers for
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Ask {
    /// None: only what is kept already
    Nothing,
    /// Those without a kept copy
    Missing,
    /// Those too whose kept copy may have changed
    All,
}

/// A fresh copy of the image from the server
struct Fetched {
    body: Vec<u8>,
    etag: Option<String>,
    last_modified: Option<String>,
    /// Its format's (`image_extension`)
    ext: &'static str,
}

/// An asset key names files: only lowercase letters, digits and underscores,
/// so `<key>-` and `<key>.` never match another key's files
fn is_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

/// `kept` when its file is there in `dir`
fn present(dir: &Path, kept: &Kept) -> bool {
    is_plain_name(&kept.file) && dir.join(&kept.file).is_file()
}

/// The record an older build kept for `key` in `<key>.json`, when its file
/// is there
fn legacy_kept(dir: &Path, key: &str) -> Option<Kept> {
    let text = fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    let kept: Kept = serde_json::from_str(&text).ok()?;
    present(dir, &kept).then_some(kept)
}

/// The registry's index; empty when there is none or it can't be read
fn read_index(registry_dir: &Path) -> Index {
    fs::read_to_string(registry_dir.join(INDEX_FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_index(registry_dir: &Path, index: &Index) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(index).map_err(std::io::Error::other)?;
    write_whole(&registry_dir.join(INDEX_FILE), &json)
}

/// What is kept for `key` of `app_id` when its file is there, from whichever
/// address: from the index, else from an older build's record
fn kept_any(registry_dir: &Path, index: &Index, app_id: &str, key: &str) -> Option<Kept> {
    let dir = registry_dir.join("assets").join(app_id);
    index
        .apps
        .get(app_id)
        .and_then(|keys| keys.get(key))
        .filter(|kept| present(&dir, kept))
        .cloned()
        .or_else(|| legacy_kept(&dir, key))
}

/// The extension of the image format `bytes` start as, or None when they are
/// no image a webview shows. Told from the contents alone: an address may end
/// in anything, and a server may answer with a page in the image's place. The
/// asset protocol names an SVG's type by this extension.
fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else if is_avif(bytes) {
        Some("avif")
    } else if bytes.starts_with(b"BM") && bytes.get(6..10) == Some(&[0; 4]) {
        Some("bmp")
    } else if bytes.starts_with(&[0, 0, 1, 0]) {
        Some("ico")
    } else if is_svg(bytes) {
        Some("svg")
    } else {
        None
    }
}

/// Whether `bytes` start with a file type box that names AVIF among its brands
fn is_avif(bytes: &[u8]) -> bool {
    let Some((size, rest)) = bytes.split_first_chunk::<4>() else {
        return false;
    };
    let brands = (u32::from_be_bytes(*size) as usize).saturating_sub(4);
    rest.starts_with(b"ftyp")
        && rest[4..brands.clamp(4, rest.len())]
            .as_chunks::<4>()
            .0
            .iter()
            .any(|brand| brand == b"avif" || brand == b"avis")
}

/// Whether the first element in `bytes` is an `<svg>`, after what XML allows
/// before it
fn is_svg(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(HEAD_SIZE)]);
    let mut text = text.trim_start_matches('\u{feff}');
    loop {
        text = text.trim_start();
        let end = if text.starts_with("<?") {
            "?>"
        } else if text.starts_with("<!--") {
            "-->"
        } else if text.starts_with("<!DOCTYPE") {
            // One with entities of its own has them in brackets
            match (text.find('['), text.find('>')) {
                (Some(open), Some(close)) if open < close => "]>",
                _ => ">",
            }
        } else {
            break;
        };
        match text.split_once(end) {
            Some((_, rest)) => text = rest,
            None => return false,
        }
    }
    ["<svg", "<svg:svg"].iter().any(|tag| {
        text.strip_prefix(tag)
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_whitespace() || c == '>'))
    })
}

/// Whether the kept file is an image under its format's name. Older builds
/// kept whatever the server sent, named after the address.
fn is_sound(dir: &Path, kept: &Kept) -> bool {
    let mut head = Vec::new();
    let read = fs::File::open(dir.join(&kept.file))
        .and_then(|file| file.take(HEAD_SIZE as u64).read_to_end(&mut head));
    let named_svg = kept.file.ends_with(".svg");
    read.is_ok() && image_extension(&head).is_some_and(|ext| (ext == "svg") == named_svg)
}

/// Writes `bytes` to `path` through a temporary file, so a failed write never
/// leaves half a file under the real name
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    fs::write(&part, bytes)?;
    fs::rename(&part, path).inspect_err(|_| {
        let _ = fs::remove_file(&part);
    })
}

/// Writes a fresh copy of `key` into `dir` and returns its record. Earlier
/// copies are removed by `prune`.
fn store(dir: &Path, key: &str, url: &str, fetched: Fetched) -> std::io::Result<Kept> {
    let mut hasher = Sha256::new();
    hasher.update(&fetched.body);
    let hash = sha256_hex(hasher);
    let file = format!("{key}-{}.{}", &hash[..16], fetched.ext);
    // The same image under the same name is already there when only its
    // headers changed
    let path = dir.join(&file);
    if !path.is_file() {
        write_whole(&path, &fetched.body)?;
    }
    Ok(Kept {
        url: url.to_string(),
        file,
        etag: fetched.etag,
        last_modified: fetched.last_modified,
    })
}

fn header(response: &reqwest::Response, name: reqwest::header::HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

/// The image, or None when the server says the kept copy is still current. An
/// answer that is no image, like a site's page for what it no longer has,
/// fails.
async fn fetch(
    client: &reqwest::Client,
    url: &str,
    kept: Option<&Kept>,
) -> Result<Option<Fetched>, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| UNSAFE.to_string())?;
    if parsed.scheme() != "https" {
        return Err(UNSAFE.into());
    }
    let mut request = client.get(parsed);
    if let Some(kept) = kept {
        if let Some(etag) = &kept.etag {
            request = request.header(IF_NONE_MATCH, etag);
        }
        if let Some(date) = &kept.last_modified {
            request = request.header(IF_MODIFIED_SINCE, date);
        }
    }
    let mut response = request.send().await.map_err(|_| FAILED.to_string())?;
    if response.status() == StatusCode::NOT_MODIFIED && kept.is_some() {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(FAILED.into());
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_SIZE as u64)
    {
        return Err(FAILED.into());
    }
    let etag = header(&response, ETAG);
    let last_modified = header(&response, LAST_MODIFIED);
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED.to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_SIZE {
            return Err(FAILED.into());
        }
    }
    let ext = image_extension(&body).ok_or(FAILED)?;
    Ok(Some(Fetched {
        body,
        etag,
        last_modified,
        ext,
    }))
}

fn registries_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("registries"))
}

/// The address the image kept for `key` of `app_id` was fetched from, for
/// what needs the image's own address rather than the copy (Discord fetches
/// it itself, see presence.rs). App ids are unique across registries, so any
/// registry's will do.
pub(crate) fn kept_url<R: Runtime>(app: &AppHandle<R>, app_id: &str, key: &str) -> Option<String> {
    if !is_plain_name(app_id) || !is_key(key) {
        return None;
    }
    fs::read_dir(registries_dir(app)?)
        .ok()?
        .flatten()
        .find_map(|registry| {
            let dir = registry.path();
            kept_any(&dir, &read_index(&dir), app_id, key).map(|kept| kept.url)
        })
}

/// Removes from `assets_dir` (a registry's `assets` folder) every app folder
/// `index` doesn't list, and from the others every file it doesn't name:
/// earlier copies, older builds' records and files an interrupted write left
fn prune(assets_dir: &Path, index: &Index) {
    let Ok(apps) = fs::read_dir(assets_dir) else {
        return;
    };
    for app in apps.flatten() {
        let path = app.path();
        let name = app.file_name();
        let keys = name.to_str().and_then(|name| index.apps.get(name));
        let Some(keys) = keys.filter(|keys| !keys.is_empty()) else {
            if app.file_type().is_ok_and(|kind| kind.is_dir()) {
                let _ = fs::remove_dir_all(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
            continue;
        };
        let files: HashSet<&str> = keys.values().map(|kept| kept.file.as_str()).collect();
        let Ok(entries) = fs::read_dir(&path) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let named = name.to_str().is_some_and(|name| files.contains(name));
            if !named && entry.file_type().is_ok_and(|kind| kind.is_file()) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

/// Keeps the images in `wanted` for `registry_id` and drops every other one
/// it kept (an uninstalled game's). Returns the kept files' paths by app id,
/// then key. `ask` says which images the servers are asked for; with
/// `Ask::Nothing` it never waits on the network. An image whose address isn't
/// https is not kept, and the others are. When an image can't be fetched the
/// copy kept for its key is used, even one from an earlier address: a
/// registry that moved an image to an address that doesn't answer still
/// shows the last one. That copy's record is left as it is, so the next
/// refresh fetches the new address again. An image with no copy that can't
/// be fetched is left out, and loads from its server.
#[tauri::command]
pub async fn sync_assets(
    app: AppHandle,
    registry_id: String,
    wanted: Vec<WantedAsset>,
    ask: Ask,
) -> Result<HashMap<String, HashMap<String, String>>, String> {
    if !is_plain_name(&registry_id) {
        return Err(UNSAFE.into());
    }
    let wanted: Vec<_> = wanted.into_iter().filter(WantedAsset::is_safe).collect();
    let registry_dir = registries_dir(&app).ok_or(FAILED)?.join(&registry_id);
    let assets_dir = registry_dir.join("assets");
    let _sync = SYNC.lock().await;

    let index = {
        let dir = registry_dir.clone();
        tauri::async_runtime::spawn_blocking(move || read_index(&dir))
            .await
            .map_err(|_| FAILED.to_string())?
    };

    // Any copy kept for each key, and which ones to ask the server about.
    // Only a copy from the same address sends its ETag and date: another
    // address's could be answered with 304 and keep the old image, as could
    // one that is no image.
    let client = http_client()?;
    let slots = Arc::new(Semaphore::new(MAX_REQUESTS));
    let mut next = Index::default();
    let mut requests = JoinSet::new();
    for (position, asset) in wanted.iter().enumerate() {
        let local = kept_any(&registry_dir, &index, &asset.app_id, &asset.key);
        if let Some(kept) = &local {
            next.apps
                .entry(asset.app_id.clone())
                .or_default()
                .insert(asset.key.clone(), kept.clone());
        }
        if ask == Ask::Nothing || (ask == Ask::Missing && local.is_some()) {
            continue;
        }
        let dir = assets_dir.join(&asset.app_id);
        let current = local.filter(|kept| kept.url == asset.url && is_sound(&dir, kept));
        let client = client.clone();
        let slots = slots.clone();
        let url = asset.url.clone();
        requests.spawn(async move {
            // Its time starts with its turn
            let _slot = slots.acquire().await;
            let fetched =
                tokio::time::timeout(TIMEOUT, fetch(&client, &url, current.as_ref())).await;
            // None when the kept copy is current (a 304 comes only for a
            // request that named it), or when the image couldn't be fetched
            // and the kept copy, if any, stands
            (position, fetched.ok().and_then(Result::ok).flatten())
        });
    }

    // Each is written as it comes, not held until the last one is there
    while let Some(result) = requests.join_next().await {
        let Ok((position, Some(fetched))) = result else {
            continue;
        };
        let WantedAsset { app_id, key, url } = wanted[position].clone();
        let dir = assets_dir.join(&app_id);
        let stored = {
            let key = key.clone();
            tauri::async_runtime::spawn_blocking(move || {
                fs::create_dir_all(&dir).and_then(|()| store(&dir, &key, &url, fetched))
            })
            .await
        };
        // A copy that can't be written leaves the one before
        if let Ok(Ok(kept)) = stored {
            next.apps.entry(app_id).or_default().insert(key, kept);
        }
    }

    let paths = tauri::async_runtime::spawn_blocking(move || {
        next.apps.retain(|_, keys| !keys.is_empty());
        // The index first: a file it names is never one that is gone
        let written = write_index(&registry_dir, &next);
        if written.is_ok() {
            prune(&assets_dir, &next);
        }
        next.apps
            .iter()
            .map(|(app_id, keys)| {
                let dir = assets_dir.join(app_id);
                let files = keys
                    .iter()
                    .map(|(key, kept)| {
                        (
                            key.clone(),
                            dir.join(&kept.file).to_string_lossy().into_owned(),
                        )
                    })
                    .collect();
                (app_id.clone(), files)
            })
            .collect::<HashMap<_, _>>()
    })
    .await
    .map_err(|_| FAILED.to_string())?;
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("launchleg-assets-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fetched(body: &[u8], etag: &str) -> Fetched {
        Fetched {
            body: body.to_vec(),
            etag: Some(etag.into()),
            last_modified: None,
            ext: "png",
        }
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn keys_are_plain_words() {
        assert!(is_key("logo"));
        assert!(is_key("hero_2"));
        assert!(!is_key(""));
        assert!(!is_key("Logo"));
        assert!(!is_key("a-b"));
        assert!(!is_key("../x"));
    }

    #[test]
    fn a_format_is_told_from_the_contents() {
        for (bytes, ext) in [
            (&b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"[..], "png"),
            (b"\xff\xd8\xff\xe0", "jpg"),
            (b"GIF89a", "gif"),
            (b"RIFF\x04\0\0\0WEBPVP8 ", "webp"),
            (b"\0\0\0\x18ftypavif\0\0\0\0mif1avif", "avif"),
            (b"\0\0\0\x18ftypmif1\0\0\0\0mif1avif", "avif"),
            (b"BM\x46\0\0\0\0\0\0\0\x36\0\0\0", "bmp"),
            (b"\0\0\x01\0\x01\0", "ico"),
            (b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>", "svg"),
            (
                b"\xef\xbb\xbf<?xml version=\"1.0\"?>\n<!-- a > b -->\n<!DOCTYPE svg [\n<!ENTITY a \"b\">\n]>\n<svg>",
                "svg",
            ),
        ] {
            assert_eq!(image_extension(bytes), Some(ext));
        }
    }

    #[test]
    fn a_page_is_no_image() {
        for bytes in [
            &b""[..],
            b"\0\0",
            b"<!DOCTYPE html><html><body><svg></svg></body></html>",
            b"<html>",
            b"<?xml version=\"1.0\"",
            b"<svgs>",
            b"{\"error\":\"gone\"}",
            b"RIFF\x04\0\0\0WAVE",
            b"\0\0\0\x18ftypmp42\0\0\0\0isommp42",
            b"\xff\xff\xff\xffftyp",
        ] {
            assert_eq!(image_extension(bytes), None);
        }
    }

    #[test]
    fn a_kept_file_that_is_no_image_or_misnamed_is_not_sound() {
        let dir = scratch("sound");
        let sound = |file: &str, bytes: &[u8]| {
            fs::write(dir.join(file), bytes).unwrap();
            let kept = Kept {
                url: "https://cdn.example/logo".into(),
                file: file.into(),
                etag: None,
                last_modified: None,
            };
            is_sound(&dir, &kept)
        };
        assert!(sound("logo-1.svg", b"<svg>"));
        assert!(sound("logo-1.jpeg", b"\xff\xd8\xff\xe0"));
        assert!(!sound("logo-1.php", b"<svg>"));
        assert!(!sound("logo-1.png", b"<!DOCTYPE html><html>"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_an_https_address_and_plain_names_are_safe() {
        let safe = |app_id: &str, key: &str, url: &str| {
            WantedAsset {
                app_id: app_id.into(),
                key: key.into(),
                url: url.into(),
            }
            .is_safe()
        };
        assert!(safe("game.a", "logo", "https://cdn.example/logo.png"));
        assert!(!safe("game.a", "logo", "http://cdn.example/logo.png"));
        assert!(!safe("game.a", "logo", "https://"));
        assert!(!safe("../a", "logo", "https://cdn.example/logo.png"));
        assert!(!safe("game.a", "../x", "https://cdn.example/logo.png"));
    }

    #[test]
    fn a_changed_image_gets_a_new_name() {
        let dir = scratch("store");
        let url = "https://cdn.example/logo.png";
        let first = store(&dir, "logo", url, fetched(b"one", "\"1\"")).unwrap();
        assert_eq!(fs::read(dir.join(&first.file)).unwrap(), b"one");
        assert_eq!(first.etag.as_deref(), Some("\"1\""));
        // The same image again keeps its name
        let same = store(&dir, "logo", url, fetched(b"one", "\"1b\"")).unwrap();
        assert_eq!(same.file, first.file);
        let second = store(&dir, "logo", url, fetched(b"two", "\"2\"")).unwrap();
        assert_ne!(second.file, first.file);
        assert_eq!(fs::read(dir.join(&second.file)).unwrap(), b"two");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_index_is_read_back_and_a_missing_file_is_not_kept() {
        let root = scratch("index");
        let dir = root.join("assets").join("game.a");
        fs::create_dir_all(&dir).unwrap();
        let kept = store(
            &dir,
            "logo",
            "https://cdn.example/logo.png",
            fetched(b"one", "e"),
        )
        .unwrap();
        let mut index = Index::default();
        index
            .apps
            .entry("game.a".into())
            .or_default()
            .insert("logo".into(), kept.clone());
        write_index(&root, &index).unwrap();
        let read = read_index(&root);
        assert_eq!(read, index);
        assert_eq!(kept_any(&root, &read, "game.a", "logo"), Some(kept.clone()));
        assert!(kept_any(&root, &read, "game.a", "card").is_none());
        fs::remove_file(dir.join(&kept.file)).unwrap();
        assert!(kept_any(&root, &read, "game.a", "logo").is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_older_builds_record_is_still_found() {
        let root = scratch("legacy");
        let dir = root.join("assets").join("game.a");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("logo-0123456789abcdef.png"), b"one").unwrap();
        fs::write(
            dir.join("logo.json"),
            r#"{"url":"https://cdn.example/logo.png","file":"logo-0123456789abcdef.png","etag":"\"1\"","lastModified":null}"#,
        )
        .unwrap();
        let kept = kept_any(&root, &Index::default(), "game.a", "logo").unwrap();
        assert_eq!(kept.url, "https://cdn.example/logo.png");
        assert_eq!(kept.etag.as_deref(), Some("\"1\""));

        // Once in the index, the old record goes with the next prune
        let mut index = Index::default();
        index
            .apps
            .entry("game.a".into())
            .or_default()
            .insert("logo".into(), kept);
        prune(&root.join("assets"), &index);
        assert_eq!(names(&dir), vec!["logo-0123456789abcdef.png"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pruning_keeps_only_what_the_index_names() {
        let root = scratch("prune");
        let assets = root.join("assets");
        let installed = assets.join("game.a");
        let removed = assets.join("game.b");
        fs::create_dir_all(&installed).unwrap();
        fs::create_dir_all(&removed).unwrap();
        let url = "https://cdn.example/logo.png";
        let logo = store(&installed, "logo", url, fetched(b"one", "1")).unwrap();
        store(&installed, "logo", url, fetched(b"old", "0")).unwrap();
        store(&installed, "card", url, fetched(b"two", "2")).unwrap();
        fs::write(installed.join("card-0.png.part"), b"x").unwrap();
        store(&removed, "logo", url, fetched(b"one", "1")).unwrap();

        let mut index = Index::default();
        index
            .apps
            .entry("game.a".into())
            .or_default()
            .insert("logo".into(), logo.clone());
        prune(&assets, &index);
        assert!(!removed.exists());
        assert_eq!(names(&installed), vec![logo.file]);

        // An app with nothing kept goes as a whole
        prune(&assets, &Index::default());
        assert!(!installed.exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// Fetches a real image twice: the second request is conditional and
    /// should be answered with 304. Needs the network, so run it by hand:
    /// `cargo test assets -- --ignored`
    #[test]
    #[ignore]
    fn a_kept_image_is_revalidated_with_the_server() {
        let url = "https://www.rust-lang.org/static/images/rust-logo-blk.svg";
        tauri::async_runtime::block_on(async {
            let client = http_client().unwrap();
            let first = fetch(&client, url, None)
                .await
                .unwrap()
                .expect("a fresh copy");
            assert!(!first.body.is_empty());
            assert!(first.etag.is_some() || first.last_modified.is_some());
            let dir = scratch("live");
            let kept = store(&dir, "logo", url, first).unwrap();
            assert!(kept.file.ends_with(".svg"));
            assert!(fetch(&client, url, Some(&kept)).await.unwrap().is_none());
            let _ = fs::remove_dir_all(&dir);
        });
    }
}
