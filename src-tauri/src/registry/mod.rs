//! What the launcher keeps of a registry besides its JSON, which the page
//! stores itself (see lib/data/registry): the images it lists. Also reads a
//! hosted registry's JSON for the page, and lets it read one from a typed path.

pub mod assets;
pub mod fetch;
pub mod local;

/// The largest registry the launcher reads, from an address or a file, in
/// bytes. One with thousands of games takes tens of megabytes.
const MAX_SIZE: usize = 256 * 1024 * 1024;
