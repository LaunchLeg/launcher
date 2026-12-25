//! Steam downloads against Steam itself: a public depot, without an
//! account. Ignored by default (`cargo test providers::steam:: -- --ignored`).

use super::{
    depot::{open_depot, Source},
    download::run_download,
    manifest::fetch_manifest,
};
use crate::download::settings::SteamLimits;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};

// A CS:GO depot Steam serves without an account, and one small file of it
const APP: u32 = 730;
const DEPOT: u32 = 731;
const MANIFEST: &str = "5918888484837415109";
// A few small overview files
const FILE: &str = "regex:^csgo/resource/overviews/(de_library).*$";

#[tokio::test]
#[ignore = "talks to Steam"]
async fn a_public_manifest_needs_no_account() {
    let manifest = fetch_manifest(
        None,
        APP,
        DEPOT,
        None,
        MANIFEST.into(),
        Some(vec![FILE.into()]),
    )
    .await
    .unwrap();
    assert!(manifest
        .total_uncompressed_size
        .is_some_and(|size| size > 0));
}

#[tokio::test]
#[ignore = "talks to Steam"]
async fn downloads_from_one_manifest_open_it_once() {
    let source = Source {
        account: None,
        app_id: APP,
        depot_id: DEPOT,
        branch: None,
        manifest_id: MANIFEST.into(),
    };
    let dir = crate::files::confine::tests::scratch("steam-kept");
    let first = open_depot(&source).await.unwrap();
    let start = std::time::Instant::now();
    let events = download_events(&dir, FILE).await;
    println!("the download took {:?}", start.elapsed());
    assert!(completed_whole(&events) > 0);
    let again = open_depot(&source).await.unwrap();
    assert!(Arc::ptr_eq(&first, &again));
    std::fs::remove_dir_all(dir).unwrap();
}

/// Downloads the files `filter` picks into `dir` and returns the events
/// it sent
async fn download_events(dir: &std::path::Path, filter: &str) -> Vec<serde_json::Value> {
    download_events_at(dir, filter, SteamLimits::NORMAL).await
}

/// The same at a Steam speed of the user's choice
async fn download_events_at(
    dir: &std::path::Path,
    filter: &str,
    limits: SteamLimits,
) -> Vec<serde_json::Value> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            seen.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    });
    run_download(
        None,
        APP,
        DEPOT,
        None,
        MANIFEST.into(),
        Some(vec![filter.into()]),
        dir.to_str().unwrap().into(),
        None,
        limits,
        channel,
    )
    .await;
    let events = events.lock().unwrap();
    events.clone()
}

fn bytes_of(events: &[serde_json::Value], kinds: &[&str]) -> u64 {
    events
        .iter()
        .filter(|e| kinds.iter().any(|kind| e["event"] == *kind))
        .map(|e| e["data"]["bytes"].as_u64().unwrap())
        .sum()
}

#[tokio::test]
#[ignore = "talks to Steam"]
async fn a_public_file_downloads_without_an_account() {
    let dir = crate::files::confine::tests::scratch("steam-anonymous");
    let events = download_events(&dir, FILE).await;
    assert!(
        !events.iter().any(|e| e["event"] == "downloadFailed"),
        "{events:?}"
    );
    let arrived = std::fs::read_dir(dir.join("csgo/resource/overviews"))
        .map(|files| files.count())
        .unwrap_or(0);
    assert!(arrived > 1, "{events:?}");

    // The parts run as one download: one start, the end last, and the
    // progress adds up to the whole
    let starts: Vec<_> = events
        .iter()
        .filter(|e| e["event"] == "downloadStarted")
        .collect();
    assert_eq!(starts.len(), 1, "{events:?}");
    assert_eq!(events.last().unwrap()["event"], "downloadCompleted");
    let total = starts[0]["data"]["totalBytes"].as_u64().unwrap();
    assert_eq!(bytes_of(&events, &["chunkCompleted", "fileSkipped"]), total);

    // Again: every file is there already, skipped, and still adds up
    let again = download_events(&dir, FILE).await;
    assert_eq!(again.last().unwrap()["event"], "downloadCompleted");
    assert_eq!(bytes_of(&again, &["fileSkipped"]), total, "{again:?}");
    assert_eq!(bytes_of(&again, &["chunkCompleted"]), 0, "{again:?}");
    std::fs::remove_dir_all(dir).unwrap();
}

/// The overviews of the defuse maps: dozens of files, the radars of two
/// chunks,
/// enough for every part
const MANY: &str = "regex:^csgo/resource/overviews/de_.*$";

/// How many files a run said it checks
fn checked(events: &[serde_json::Value]) -> u64 {
    events
        .iter()
        .filter(|e| e["event"] == "fileChecking")
        .count() as u64
}

/// Checks a run that should have ended well, and returns its total bytes
fn completed_whole(events: &[serde_json::Value]) -> u64 {
    assert!(
        !events.iter().any(|e| e["event"] == "downloadFailed"),
        "{events:?}"
    );
    let starts: Vec<_> = events
        .iter()
        .filter(|e| e["event"] == "downloadStarted")
        .collect();
    assert_eq!(starts.len(), 1, "{events:?}");
    assert_eq!(events.last().unwrap()["event"], "downloadCompleted");
    let total = starts[0]["data"]["totalBytes"].as_u64().unwrap();
    assert_eq!(bytes_of(events, &["chunkCompleted", "fileSkipped"]), total);
    total
}

#[tokio::test]
#[ignore = "talks to Steam"]
async fn every_steam_speed_downloads_a_depot_whole() {
    use crate::download::settings::SteamSpeed;
    for speed in [SteamSpeed::Low, SteamSpeed::High] {
        let dir = crate::files::confine::tests::scratch(&format!("steam-{speed:?}"));
        let events = download_events_at(&dir, MANY, speed.limits()).await;
        let total = completed_whole(&events);
        let files: u64 = events
            .iter()
            .find(|e| e["event"] == "downloadStarted")
            .and_then(|e| e["data"]["totalFiles"].as_u64())
            .unwrap();
        // More files than parts, so every part had some
        assert!(files >= speed.limits().jobs as u64, "only {files} files");
        assert_eq!(checked(&events), files, "{events:?}");
        println!("{speed:?}: {files} files, {total} bytes");
    }
}

/// The download limit holds a Steam download back. A chunk is only
/// handed on once its bytes fit under the limit, so past the bucket's
/// first second the download takes as long as the limit says.
#[tokio::test]
#[ignore = "talks to Steam"]
async fn a_steam_download_keeps_to_the_speed_limit() {
    use crate::download::settings::set_steam_limit;
    use std::num::NonZeroU32;
    const LIMIT: u32 = 1024 * 1024;
    let timed = |name: &'static str| async move {
        let dir = crate::files::confine::tests::scratch(name);
        let before = crate::download::activity::received();
        let start = std::time::Instant::now();
        let events = download_events(&dir, MANY).await;
        completed_whole(&events);
        let wire = crate::download::activity::received() - before;
        (wire, start.elapsed().as_secs_f64())
    };
    let (_, free) = timed("steam-unlimited").await;
    set_steam_limit(NonZeroU32::new(LIMIT));
    let (wire, took) = timed("steam-limited").await;
    set_steam_limit(None);
    // The wire size is estimated from the chunks (download::activity)
    let least = 0.8 * wire.saturating_sub(u64::from(LIMIT)) as f64 / f64::from(LIMIT);
    println!("{wire} bytes: {free:.1} s free, {took:.1} s limited, at least {least:.1} s");
    assert!(least > 2.0, "too little to tell: {wire} bytes");
    assert!(took >= least, "took {took:.1} s, at least {least:.1} s");
}

#[tokio::test]
#[ignore = "talks to Steam"]
async fn the_parts_of_a_depot_download_side_by_side_and_resume() {
    let dir = crate::files::confine::tests::scratch("steam-parts");
    let events = download_events(&dir, MANY).await;
    let total = completed_whole(&events);
    let files: u64 = events
        .iter()
        .find(|e| e["event"] == "downloadStarted")
        .and_then(|e| e["data"]["totalFiles"].as_u64())
        .unwrap();
    assert!(
        files >= SteamLimits::NORMAL.jobs as u64 * 4,
        "only {files} files"
    );
    println!("{files} files, {total} bytes");
    // Each file was checked once written
    assert_eq!(checked(&events), files, "{events:?}");
    // Every staged file was moved into place
    let staging = dir.join(".DepotDownloader/staging");
    let left = std::fs::read_dir(&staging).map_or(0, |entries| entries.count());
    assert_eq!(left, 0, "left in {}", staging.display());

    // Damage the two largest files: one in its middle, one cut short
    let overviews = dir.join("csgo/resource/overviews");
    let mut sizes: Vec<(u64, std::path::PathBuf)> = std::fs::read_dir(&overviews)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            (entry.metadata().unwrap().len(), entry.path())
        })
        .collect();
    sizes.sort();
    let (largest_size, largest) = sizes.pop().unwrap();
    let (second_size, second) = sizes.pop().unwrap();
    assert!(largest_size > 1 << 20, "no file of several chunks");
    let mut bytes = std::fs::read(&largest).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle..middle + 64].fill(0);
    std::fs::write(&largest, bytes).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&second)
        .unwrap()
        .set_len(second_size / 2)
        .unwrap();

    // Again: the rest is skipped, the good chunks of the damaged files
    // are kept, and it still adds up to the whole
    let again = download_events(&dir, MANY).await;
    assert_eq!(completed_whole(&again), total);
    let mended = bytes_of(&again, &["chunkCompleted"]);
    assert!(mended >= largest_size / 2, "{mended}");
    assert!(mended < total, "{mended}");

    // And once more: every file matches the manifest (a file is only
    // skipped when its SHA-1 does), so nothing is fetched
    let last = download_events(&dir, MANY).await;
    assert_eq!(completed_whole(&last), total);
    assert_eq!(bytes_of(&last, &["chunkCompleted"]), 0, "{last:?}");
    // Each was checked on disk before it was skipped
    assert_eq!(checked(&last), files, "{last:?}");
    std::fs::remove_dir_all(dir).unwrap();
}
