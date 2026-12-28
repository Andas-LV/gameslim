//! Everything GameSlim does with files. Knows nothing about the window.

mod backend;
mod engine;
mod library;
mod safety;
mod scan;
mod types;
mod vdf;

pub use backend::{MEASURES_DISK, support};
pub use engine::{Target, analyze, process};
pub use library::{FoundGame, epic_games, folder_game, steam_games, steam_games_in};
pub use safety::{is_protected, is_running};
pub use scan::{FileInfo, SAMPLE_CHUNKS, TEMP_SUFFIX, scan, take_sample};
pub use types::*;
