//! Starting a game and what goes with it: the command line (with Proton,
//! umu-launcher or the Steam Linux Runtime on Linux, in `compat`), the
//! environment it gets, starting it and its log (`start`), finding the file to start when the registry names
//! none, watching which games run (`watch`) and how long they are played, and
//! deleting an instance's folder or a prefix when the user asks.

pub mod compat;
pub mod find;
pub mod host_env;
pub mod paths;
pub mod playtime;
pub mod process;
pub mod start;
pub mod utils;
pub mod watch;
