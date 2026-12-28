//! APFS and HFS+ transparent compression through the built-in `ditto`.

use std::{ffi::CStr, fs, io, path::Path};

use super::copy::{file_system_info, replace_all, tool};
pub use super::copy::{free_space, size_on_disk};
use crate::{
    scan::FileInfo,
    types::{ModeId, Support},
};

pub const MEASURES_DISK: bool = true;
pub const REWRITES_FILES: bool = true;
pub const BATCH_BYTES: u64 = 16 << 20;
pub const BATCH_FILES: usize = 32;

fn ditto(flags: &[&str], from: &Path, to: &Path) -> io::Result<()> {
    tool("/usr/bin/ditto", flags.iter().map(|f| f.as_ref()).chain([from.as_os_str(), to.as_os_str()]))
}

pub fn compress(files: &[FileInfo], _mode: ModeId) -> u64 {
    replace_all(files, |a, b| ditto(&["--hfsCompression"], a, b), true)
}

pub fn restore(files: &[FileInfo]) -> u64 {
    replace_all(files, |a, b| ditto(&["--nohfsCompression", "--nopreserveHFSCompression"], a, b), false)
}

pub fn measure(sample: &Path, _mode: ModeId) -> io::Result<u64> {
    let packed = sample.with_extension("packed");
    ditto(&["--hfsCompression"], sample, &packed)?;
    let size = size_on_disk(&packed);
    fs::remove_file(&packed)?;
    size
}

pub fn support(path: &Path) -> io::Result<Support> {
    let info = file_system_info(path)?;
    // SAFETY: the system fills f_fstypename with a zero-terminated name.
    let fs = unsafe { CStr::from_ptr(info.f_fstypename.as_ptr()) }.to_string_lossy().to_uppercase();
    let ok = fs == "APFS" || fs == "HFS";
    Ok(Support { ok, fs, reason: (!ok).then(|| "filesystem".into()), modes: if ok { vec![ModeId::Max] } else { Vec::new() } })
}
