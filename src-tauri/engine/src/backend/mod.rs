//! What each system can do. Every module offers the same functions and constants:
//!
//! - `MEASURES_DISK`: the system reports the compressed size of a file
//! - `REWRITES_FILES`: work needs free space for a second copy of the files in progress
//! - `BATCH_BYTES`, `BATCH_FILES`: how much one worker takes at a time
//! - `support`, `measure`, `free_space`, `size_on_disk`
//! - `compress`, `restore`: return how many files could not be processed

#[cfg(unix)]
mod copy;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod system;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(windows)]
#[path = "windows.rs"]
mod system;

pub use system::*;
