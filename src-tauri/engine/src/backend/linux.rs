//! Btrfs zstd compression through `btrfs filesystem defragment`.

use std::{
    ffi::OsStr,
    fs::{self, File, Permissions},
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::Path,
};

use super::copy::{file_system_info, replace_all, tool};
pub use super::copy::{free_space, size_on_disk};
use crate::{
    scan::FileInfo,
    types::{ModeId, Support},
};

pub const MEASURES_DISK: bool = false;
pub const REWRITES_FILES: bool = false;
pub const BATCH_BYTES: u64 = 64 << 20;
pub const BATCH_FILES: usize = 100;

const BTRFS: u32 = 0x9123_683E;

pub fn compress(files: &[FileInfo], _mode: ModeId) -> u64 {
    // Btrfs only packs files that the user may write to, so read-only ones are opened up for a moment.
    let mut locked = Vec::new();
    for file in files {
        if let Ok(meta) = fs::metadata(&file.path) {
            let mode = meta.permissions().mode();
            if mode & 0o200 == 0 && fs::set_permissions(&file.path, Permissions::from_mode(mode | 0o200)).is_ok() {
                locked.push((&file.path, meta.permissions()));
            }
        }
    }
    let flags = ["filesystem", "defragment", "-f", "-czstd"].map(OsStr::new);
    let done = tool("btrfs", flags.into_iter().chain(files.iter().map(|f| f.path.as_os_str()))).is_ok();
    // The tool does not say which file it could not open.
    let failed = if done { 0 } else { files.iter().filter(|f| File::options().read(true).write(true).open(&f.path).is_err()).count() };
    for (path, permissions) in locked {
        let _ = fs::set_permissions(path, permissions);
    }
    failed as u64
}

pub fn restore(files: &[FileInfo]) -> u64 {
    replace_all(files, |a, b| tool("cp", [OsStr::new("-p"), OsStr::new("--reflink=never"), a.as_os_str(), b.as_os_str()]), false)
}

/// Btrfs packs 128 KB at a time and keeps the original when packing does not help.
pub fn measure(sample: &Path, _mode: ModeId) -> io::Result<u64> {
    let mut file = File::open(sample)?;
    let mut total = 0;
    loop {
        let mut block = Vec::new();
        if file.by_ref().take(128 << 10).read_to_end(&mut block)? == 0 {
            return Ok(total);
        }
        let packed = zstd::bulk::compress(&block, 3)?.len();
        total += packed.min(block.len()).next_multiple_of(4096) as u64;
    }
}

pub fn support(path: &Path) -> io::Result<Support> {
    let kind = file_system_info(path)?.f_type as u32;
    let fs = match kind {
        BTRFS => "Btrfs".into(),
        0xEF53 => "ext4".into(),
        0x5846_5342 => "XFS".into(),
        0x5346_544E | 0x7366_746E => "NTFS".into(),
        0x2011_BAB0 => "exFAT".into(),
        0xF2F5_2010 => "F2FS".into(),
        other => format!("{other:#x}"),
    };
    let reason = if kind != BTRFS {
        Some("filesystem")
    } else if tool("btrfs", ["--version"]).is_err() {
        Some("missing-tool")
    } else {
        None
    };
    let modes = if reason.is_none() { vec![ModeId::Max] } else { Vec::new() };
    Ok(Support { ok: reason.is_none(), fs, reason: reason.map(Into::into), modes })
}
