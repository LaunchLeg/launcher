//! Page downloads: a file host's own page, where the user gets the file.
//! - `challenge`: the page in a window of its own, where the user passes the
//!   host's check (Cloudflare's, for HTTPS downloads too) or clicks its
//!   download button.
//! - `hosts`: what known file hosts say about the file behind a page.

pub mod challenge;
pub mod hosts;
