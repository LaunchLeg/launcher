//! Where downloads come from, one module per kind of source a registry
//! names (see lib/download on the page side):
//! - `steam`: depots from Steam's CDN, signed in or anonymous.
//! - `https`: a file from a web server, unpacked when it is an archive.
//! - `torrent`: a torrent or magnet link, and seeding it afterwards.
//! - `release`: the file a release on GitHub, Gitea or Forgejo offers,
//!   looked up to a link.
//! - `actions`: an artifact of a branch's newest GitHub Actions build, looked
//!   up to a link.
//! - `request`: a file whose address a JSON answer gives in one of its keys.
//! - `ranges`: what `https` fetches a large file over several connections with.
//! - `partial`: what is there of such a file when its download was stopped.
//! - `unchanged`: tells `https` that a plain file it brought before is still
//!   the server's current one.
//! - `unpacked`: tells `https` that what an archive brought before is all
//!   still there.
//! - `page`: a file host's own page, where the user passes its check or
//!   clicks its download button, and what known hosts say about the file.

pub mod actions;
pub mod https;
pub mod page;
pub mod partial;
mod ranges;
pub mod release;
pub mod request;
pub mod steam;
pub mod torrent;
pub mod unchanged;
mod unpacked;
