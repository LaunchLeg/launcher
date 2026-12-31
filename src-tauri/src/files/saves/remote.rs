//! Backups on their way to and from the cloud (crate::cloud): which ones it
//! lacks, which it has that this computer doesn't, and taking one in.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{
    blocking, store,
    store::{date_name, is_newer, Backup},
    SavesRequest,
};
use crate::error::CommandError;

/// How many of a version's newest backups are sent, for each Steam account
/// that has its own, besides the locked ones:
/// older ones would only be made room for
const SENT: usize = 5;

/// A backup in the cloud, as the server lists it
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub id: String,
    pub app_id: String,
    pub instance_id: String,
    pub size: u64,
    pub sha256: String,
    pub digest: String,
    pub reason: String,
    pub files: usize,
    pub made_at: u64,
    pub saved_at: Option<u64>,
    pub computer_id: String,
    pub computer_name: String,
    pub name: String,
    pub locked: bool,
}

impl Remote {
    fn is(&self, backup: &Backup) -> bool {
        self.digest == backup.digest
            && self.made_at == backup.created
            && self.instance_id == backup.instance_id
    }
}

/// A game, as the cloud's panel shows it
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: String,
    pub name: String,
    /// Where its registry is from: an app's id is only unique in its registry
    pub registry_url: Option<String>,
}

/// A backup the cloud lacks. What it says is what the server's
/// `backupSchema` takes, but for the file's hash.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    registry_url: Option<String>,
    app_id: String,
    app_name: String,
    instance_id: String,
    file: String,
    pub size: u64,
    digest: String,
    reason: String,
    files: usize,
    made_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved_at: Option<u64>,
    computer_id: String,
    computer_name: String,
    name: String,
    locked: bool,
}

/// One line of at most `max` characters
fn line(text: &str, max: usize) -> String {
    let plain: String = text.chars().filter(|c| !c.is_control()).take(max).collect();
    plain.trim().to_string()
}

fn outgoing_of(store: &super::Store, game: &Game, there: &[Remote]) -> Vec<Outgoing> {
    let Some(here) = &store.computer else {
        return Vec::new();
    };
    let mut newest = std::collections::HashMap::<_, usize>::new();
    store
        .list()
        .into_iter()
        .filter(|backup| backup.computer.is_none())
        .filter(|backup| {
            let count = newest
                .entry((backup.instance_id.clone(), backup.account.clone()))
                .or_default();
            *count += 1;
            *count <= SENT || backup.locked
        })
        .filter(|backup| {
            !there
                .iter()
                .any(|remote| remote.app_id == game.id && remote.is(backup))
        })
        .map(|backup| Outgoing {
            path: store.dir.join(&backup.file),
            registry_url: game
                .registry_url
                .clone()
                .filter(|url| url.starts_with("https://") && url.len() <= 2048),
            app_id: game.id.clone(),
            app_name: Some(line(&game.name, 200))
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| game.id.clone()),
            instance_id: backup.instance_id,
            // Not the file's own name, which may be any in a synced folder
            file: format!("{}.zip", date_name(backup.created)),
            size: backup.size,
            digest: backup.digest,
            reason: line(&backup.reason, 40),
            files: backup.files,
            made_at: backup.created,
            saved_at: backup.saved,
            computer_id: here.id.to_lowercase(),
            computer_name: line(&here.name, 200),
            name: line(&backup.name, 200),
            locked: backup.locked,
        })
        .collect()
}

/// This computer's backups of the games that the cloud doesn't have
pub async fn outgoing(
    app: tauri::AppHandle,
    games: Vec<Game>,
    there: Vec<Remote>,
) -> Result<Vec<Outgoing>, CommandError> {
    blocking(move || {
        let mut found = Vec::new();
        for game in &games {
            found.extend(outgoing_of(&store(&app, &game.id)?, game, &there));
        }
        Ok(found)
    })
    .await
}

/// Those of a game's backups in the cloud that aren't here
pub async fn missing(
    app: tauri::AppHandle,
    app_id: String,
    there: Vec<Remote>,
) -> Result<Vec<Remote>, CommandError> {
    blocking(move || {
        let here = store(&app, &app_id)?.list();
        Ok(there
            .into_iter()
            .filter(|remote| !here.iter().any(|backup| remote.is(backup)))
            .collect())
    })
    .await
}

/// The backup another computer saved last, unless it is here. The cloud
/// doesn't say which Steam account one is of: those here of another one are
/// passed over.
fn newest_of(store: &super::Store, instance: &str, there: Vec<Remote>) -> Option<Remote> {
    let computer = store.computer.as_ref()?;
    let here = store.list();
    let mut there: Vec<Remote> = there
        .into_iter()
        .filter(|remote| {
            remote.instance_id == instance && !remote.computer_id.eq_ignore_ascii_case(&computer.id)
        })
        .collect();
    there.sort_by_key(|remote| std::cmp::Reverse(remote.saved_at));
    for remote in there {
        match here.iter().find(|backup| remote.is(backup)) {
            Some(backup) if backup.other_account => {}
            Some(_) => return None,
            None => return Some(remote),
        }
    }
    None
}

/// Another computer's backup in the cloud with newer saves than there are
/// here, unless it was brought here before
pub async fn newer(
    app: tauri::AppHandle,
    request: SavesRequest,
    there: Vec<Remote>,
) -> Result<Option<Remote>, CommandError> {
    blocking(move || {
        let store = store(&app, &request.app_id)?;
        let Some(newest) = newest_of(&store, &request.instance_id, there) else {
            return Ok(None);
        };
        let files = request.places(&app)?.scan(&request.rules())?;
        Ok(is_newer(&files, newest.saved_at, &newest.digest)?.then_some(newest))
    })
    .await
}

impl SavesRequest {
    pub(crate) fn app_id(&self) -> &str {
        &self.app_id
    }
}

/// Where a backup is written while it comes: in the folder it will be in
pub async fn arriving(
    app: tauri::AppHandle,
    app_id: String,
    id: String,
) -> Result<PathBuf, CommandError> {
    blocking(move || Ok(store(&app, &app_id)?.folder()?.join(format!(".cloud-{id}")))).await
}

/// Puts a backup that came whole among the others
pub async fn receive(
    app: tauri::AppHandle,
    remote: Remote,
    temp: PathBuf,
) -> Result<Backup, CommandError> {
    blocking(move || {
        store(&app, &remote.app_id)?.receive(&temp, &line(&remote.name, 80), remote.locked)
    })
    .await
}

pub fn discard(temp: &Path) {
    let _ = std::fs::remove_file(temp);
}

#[cfg(test)]
mod tests {
    use std::{fs, time::SystemTime};

    use super::super::{computer::Computer, places::SaveFile, store::Store};
    use super::*;
    use crate::{files::confine::tests::scratch, system::steam_shortcuts::SteamAccount};

    fn on(dir: &Path, id: &str) -> Store {
        Store::new(dir.join(id)).on(Some(Computer {
            id: id.repeat(32),
            name: format!("PC {id}"),
        }))
    }

    fn save(dir: &Path, text: &str) -> Vec<SaveFile> {
        let path = dir.join("save.dat");
        fs::write(&path, text).unwrap();
        vec![SaveFile {
            name: "custom/save.dat".into(),
            path,
            size: text.len() as u64,
            modified: Some(SystemTime::now()),
        }]
    }

    fn as_remote(sent: &Outgoing) -> Remote {
        let mut json = serde_json::to_value(sent).unwrap();
        json["id"] = "1".into();
        json["sha256"] = "".into();
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn passes_over_other_steam_accounts() {
        let dir = scratch("saves-remote-accounts");
        let game = Game {
            id: "alpha".into(),
            name: "Alpha".into(),
            registry_url: None,
        };
        let of = |store: Store, id: &str| {
            store.of(Some(SteamAccount {
                id: id.into(),
                name: id.into(),
            }))
        };
        let mut there = Vec::new();
        for (index, account) in ["1", "2"].into_iter().enumerate() {
            let store = of(on(&dir, "a"), account);
            let mut files = save(&dir, account);
            files[0].name = "steamUserData/730/save.dat".into();
            files[0].modified = Some(
                SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1000 * (index as u64 + 1)),
            );
            store.backup(&files, "main", "session", 5, None).unwrap();
        }
        let sent = outgoing_of(&of(on(&dir, "a"), "1"), &game, &[]);
        assert_eq!(sent.len(), 2);
        there.extend(sent.iter().map(as_remote));

        // The newest is of the other account, which only shows once it is here
        let here = of(on(&dir, "b"), "1");
        for expected in [&sent[0], &sent[1]] {
            let newest = newest_of(&here, "main", there.clone()).unwrap();
            assert_eq!(newest.digest, expected.digest);
            let temp = here.folder().unwrap().join(".cloud-1");
            fs::copy(&expected.path, &temp).unwrap();
            here.receive(&temp, "", false).unwrap();
        }
        assert!(newest_of(&here, "main", there).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sends_what_the_cloud_lacks_and_takes_it_in_elsewhere() {
        let dir = scratch("saves-remote");
        let game = Game {
            id: "alpha".into(),
            name: "Alpha\n".into(),
            registry_url: Some("C:\\registry.json".into()),
        };
        let (a, b) = (on(&dir, "a"), on(&dir, "b"));
        for index in 0..SENT + 2 {
            a.backup(
                &save(&dir, &format!("{index}")),
                "main",
                "session",
                50,
                None,
            )
            .unwrap();
        }
        let first = a.list().pop().unwrap();
        a.label(&first.file, "Start", true).unwrap();

        let sent = outgoing_of(&a, &game, &[]);
        assert_eq!(sent.len(), SENT + 1);
        assert_eq!(sent[0].app_name, "Alpha");
        assert_eq!(sent[0].registry_url, None);
        let there: Vec<Remote> = sent.iter().map(as_remote).collect();
        assert!(outgoing_of(&a, &game, &there).is_empty());

        // On the other computer it is one made elsewhere, never sent back
        let temp = b.folder().unwrap().join(".cloud-1");
        let locked = sent.last().unwrap();
        fs::copy(&locked.path, &temp).unwrap();
        let taken = b.receive(&temp, &locked.name, locked.locked).unwrap();
        assert_eq!(taken.computer.as_deref(), Some("PC a"));
        assert_eq!((taken.name.as_str(), taken.locked), ("Start", true));
        assert!(!temp.exists());
        assert!(there.last().unwrap().is(&taken));
        assert!(outgoing_of(&b, &game, &[]).is_empty());

        fs::write(&temp, "not a zip").unwrap();
        assert!(b.receive(&temp, "", false).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
