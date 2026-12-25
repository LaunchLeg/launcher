//! Request downloads: a file whose address an https:// request answers
//! with, in a key of its JSON. This only fetches that answer and reads the
//! address (and the file's hash and size, when asked to) out of it; the file itself is then fetched like any HTTPS
//! download (providers::https).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::release::Pattern;
use crate::{download::checksum::normalize, error::CommandError, providers::https::http_client};

const FAILED: &str = "errors.download.request_failed";

// An answer that names a file is a few KB at most
const MAX_BODY: usize = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);

async fn fetch_json(url: &reqwest::Url) -> Result<Value, ()> {
    let mut response = http_client()
        .map_err(|_| ())?
        .get(url.clone())
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            return Err(());
        }
    }
    serde_json::from_slice(&body).map_err(|_| ())
}

/// Which item of a list in the answer holds the file
#[derive(Deserialize)]
pub struct ItemMatch {
    /// The key of the list; the answer itself when not given
    list: Option<String>,
    /// The key in each item that is compared
    field: String,
    /// What it has to be, as a release's file is picked (see `Pattern`)
    value: String,
}

/// Where the answer says what about a file. With `item`, the keys are read
/// from the first item it matches.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileKeys {
    key: String,
    #[serde(rename = "match")]
    item: Option<ItemMatch>,
    checksum_key: Option<String>,
    size_key: Option<String>,
}

/// What the answer says about a file
#[derive(Debug, PartialEq, Serialize)]
pub struct RequestFile {
    url: String,
    /// `sha256:<hex>`
    #[serde(skip_serializing_if = "Option::is_none")]
    checksum: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
}

/// The value at `key`: keys separated by `.`, a number picking from a list
fn pick<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    key.split('.').try_fold(value, |value, part| match value {
        Value::Object(map) => map.get(part),
        Value::Array(list) => part.parse::<usize>().ok().and_then(|index| list.get(index)),
        _ => None,
    })
}

/// The https:// address at `key`, a relative one taken from `base`
fn download_url(value: &Value, key: &str, base: &reqwest::Url) -> Option<String> {
    let url = base.join(pick(value, key)?.as_str()?.trim()).ok()?;
    (url.scheme() == "https").then(|| url.to_string())
}

/// The first item of the list that `wanted` matches
fn find_item<'a>(value: &'a Value, wanted: &ItemMatch) -> Option<&'a Value> {
    let list = match &wanted.list {
        Some(key) => pick(value, key)?,
        None => value,
    };
    let pattern = Pattern::parse(&wanted.value);
    list.as_array()?.iter().find(|item| {
        pick(item, &wanted.field)
            .and_then(Value::as_str)
            .is_some_and(|text| pattern.matches(text))
    })
}

/// The file `keys` names in the answer; `None` without an address
fn read_file(value: &Value, keys: &FileKeys, base: &reqwest::Url) -> Option<RequestFile> {
    let value = match &keys.item {
        Some(wanted) => find_item(value, wanted)?,
        None => value,
    };
    let at = |key: &Option<String>| pick(value, key.as_deref()?);
    Some(RequestFile {
        url: download_url(value, &keys.key, base)?,
        checksum: at(&keys.checksum_key)
            .and_then(Value::as_str)
            .and_then(normalize)
            .map(|hash| format!("sha256:{hash}")),
        // Some APIs write numbers as text; 0 is a size they don't know
        size: at(&keys.size_key)
            .and_then(|size| size.as_u64().or_else(|| size.as_str()?.trim().parse().ok()))
            .filter(|size| *size > 0),
    })
}

/// Fetches `url` and reads a file from its JSON answer for each of `files`,
/// in order: `None` where the answer has no address for it, or not an
/// https:// one. One call per address, however many downloads read from it.
#[tauri::command]
pub async fn resolve_request(
    url: String,
    files: Vec<FileKeys>,
) -> Result<Vec<Option<RequestFile>>, CommandError> {
    let failed = || CommandError::new(FAILED).with("url", &url);
    let base = reqwest::Url::parse(&url).map_err(|_| failed())?;
    if base.scheme() != "https" {
        return Err(failed());
    }
    let value = tokio::time::timeout(TIMEOUT, fetch_json(&base))
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    Ok(files
        .iter()
        .map(|keys| read_file(&value, keys, &base))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> reqwest::Url {
        reqwest::Url::parse("https://example.com/api/latest").unwrap()
    }

    #[test]
    fn reads_nested_keys_and_list_items() {
        let value = json!({
            "url": "https://example.com/a.zip",
            "data": { "files": [{ "url": "https://cdn.example.com/b.zip" }] }
        });
        assert_eq!(
            download_url(&value, "url", &base()).as_deref(),
            Some("https://example.com/a.zip")
        );
        assert_eq!(
            download_url(&value, "data.files.0.url", &base()).as_deref(),
            Some("https://cdn.example.com/b.zip")
        );
        assert_eq!(download_url(&value, "data.files.1.url", &base()), None);
        assert_eq!(download_url(&value, "data.files.x", &base()), None);
        assert_eq!(download_url(&value, "missing", &base()), None);
    }

    #[test]
    fn takes_relative_addresses_from_the_request() {
        let value = json!({ "path": "/files/c.zip", "name": "d.zip" });
        assert_eq!(
            download_url(&value, "path", &base()).as_deref(),
            Some("https://example.com/files/c.zip")
        );
        assert_eq!(
            download_url(&value, "name", &base()).as_deref(),
            Some("https://example.com/api/d.zip")
        );
    }

    fn keys(value: Value) -> FileKeys {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn finds_a_file_in_a_list_wherever_it_is() {
        let hash = "AB".repeat(32);
        let win = json!({
            "name": "App-Windows-1a2b.zip",
            "size": 10,
            "digest": format!("sha256:{hash}"),
            "file": { "url": "/win.zip" }
        });
        let linux = json!({ "name": "App-Linux-1a2b.AppImage", "file": { "url": "/linux" } });
        let wanted = |list: Value, value: &str| {
            keys(json!({
                "key": "file.url",
                "match": { "list": list, "field": "name", "value": value },
                "checksumKey": "digest",
                "sizeKey": "size"
            }))
        };
        let expected = RequestFile {
            url: "https://example.com/win.zip".into(),
            checksum: Some(format!("sha256:{}", hash.to_lowercase())),
            size: Some(10),
        };
        for list in [json!([win, linux]), json!([linux, win])] {
            let regex = "regex:^App-Windows-.*[.]zip$";
            assert_eq!(
                read_file(&list, &wanted(Value::Null, regex), &base()).as_ref(),
                Some(&expected)
            );
            let nested = json!({ "data": { "assets": list } });
            let name = wanted(json!("data.assets"), "app-windows-1a2b.zip");
            assert_eq!(read_file(&nested, &name, &base()).as_ref(), Some(&expected));
            // No such item, and no list at all
            let missing = wanted(json!("data.assets"), "regex:macOS");
            assert_eq!(read_file(&nested, &missing, &base()), None);
            let no_list = wanted(json!("data"), regex);
            assert_eq!(read_file(&nested, &no_list, &base()), None);
        }
    }

    #[test]
    fn leaves_out_a_hash_or_size_it_cannot_use() {
        let read = |digest: Value, size: Value| {
            let answer = json!({ "url": "/a.zip", "digest": digest, "size": size });
            let keys = keys(json!({ "key": "url", "checksumKey": "digest", "sizeKey": "size" }));
            let file = read_file(&answer, &keys, &base()).unwrap();
            (file.checksum.is_some(), file.size)
        };
        assert_eq!(read(json!("ab".repeat(32)), json!("12")), (true, Some(12)));
        assert_eq!(read(json!("md5:abc"), json!(0)), (false, None));
        assert_eq!(read(Value::Null, json!(-1)), (false, None));
    }

    // Network: cargo test request:: -- --ignored
    #[test]
    #[ignore]
    fn reads_a_nightly_build_by_its_name() {
        let files = tauri::async_runtime::block_on(resolve_request(
            "https://nightly.eden-emu.dev/latest/release.json".into(),
            vec![keys(json!({
                "key": "browser_download_url",
                "match": {
                    "list": "assets",
                    "field": "name",
                    "value": "regex:^Eden-Windows-.*-amd64-msvc-standard[.]zip$"
                },
                "checksumKey": "digest",
                "sizeKey": "size"
            }))],
        ))
        .unwrap();
        let file = files[0].as_ref().unwrap();
        assert!(file.url.ends_with("-amd64-msvc-standard.zip"));
        assert!(file.checksum.is_some() && file.size.is_some());
    }

    #[test]
    fn takes_only_https_strings() {
        let value = json!({
            "http": "http://example.com/a.zip",
            "file": "file:///etc/passwd",
            "number": 3,
            "object": { "url": "https://example.com/a.zip" }
        });
        for key in ["http", "file", "number", "object"] {
            assert_eq!(download_url(&value, key, &base()), None, "{key}");
        }
    }
}
