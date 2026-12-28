//! macOS and Linux: replace a file with a copy that is proven identical first.

use std::{
    ffi::{CString, OsStr},
    fs::{self, File},
    io::{self, Read},
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::Path,
    process::{Command, Stdio},
};

use crate::scan::{FileInfo, TEMP_SUFFIX};

pub fn size_on_disk(path: &Path) -> io::Result<u64> {
    Ok(fs::symlink_metadata(path)?.blocks() * 512)
}

pub fn file_system_info(path: &Path) -> io::Result<libc::statfs> {
    let path = CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: a zeroed statfs is valid, `path` is zero-terminated and both outlive the call.
    unsafe {
        let mut info: libc::statfs = std::mem::zeroed();
        if libc::statfs(path.as_ptr(), &mut info) == 0 { Ok(info) } else { Err(io::Error::last_os_error()) }
    }
}

#[allow(clippy::unnecessary_cast)] // Field types differ between the two systems.
pub fn free_space(path: &Path) -> io::Result<u64> {
    let info = file_system_info(path)?;
    Ok(info.f_bavail as u64 * info.f_bsize as u64)
}

/// Runs a system tool without a shell, so file names are never interpreted as commands.
pub fn tool<S: AsRef<OsStr>>(name: &str, args: impl IntoIterator<Item = S>) -> io::Result<()> {
    // btrfs lives in sbin, which desktop sessions often leave out of PATH.
    let path = format!("{}:/usr/sbin:/sbin", std::env::var("PATH").unwrap_or_default());
    let status = Command::new(name).args(args).env("PATH", path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status()?;
    if status.success() { Ok(()) } else { Err(io::Error::other(format!("{name}: {status}"))) }
}

fn fill(file: &mut File, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match file.read(&mut buf[n..])? {
            0 => break,
            read => n += read,
        }
    }
    Ok(n)
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    let (mut a, mut b) = (File::open(a)?, File::open(b)?);
    let (mut x, mut y) = (vec![0; 1 << 20], vec![0; 1 << 20]);
    loop {
        let (n, m) = (fill(&mut a, &mut x)?, fill(&mut b, &mut y)?);
        if x[..n] != y[..m] {
            return Ok(false);
        }
        if n == 0 {
            return Ok(true);
        }
    }
}

fn swap(path: &Path, temp: &Path, copy: &impl Fn(&Path, &Path) -> io::Result<()>, only_if_smaller: bool) -> io::Result<()> {
    let before = fs::metadata(path)?;
    copy(path, temp)?;
    if only_if_smaller && size_on_disk(temp)? >= before.blocks() * 512 {
        return Ok(());
    }
    if !same_content(path, temp)? {
        return Err(io::Error::other("the copy differs"));
    }
    let after = fs::metadata(path)?;
    if (after.len(), after.mtime(), after.mtime_nsec()) != (before.len(), before.mtime(), before.mtime_nsec()) {
        return Err(io::Error::other("the file changed meanwhile"));
    }
    fs::rename(temp, path)
}

/// The original stays untouched until the copy is verified; the rename then swaps them in one step.
pub fn replace(path: &Path, copy: impl Fn(&Path, &Path) -> io::Result<()>, only_if_smaller: bool) -> io::Result<()> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(TEMP_SUFFIX);
    let result = swap(path, temp.as_ref(), &copy, only_if_smaller);
    let _ = fs::remove_file(&temp);
    result
}

pub fn replace_all(files: &[FileInfo], copy: impl Fn(&Path, &Path) -> io::Result<()>, only_if_smaller: bool) -> u64 {
    files.iter().filter(|f| replace(&f.path, &copy, only_if_smaller).is_err()).count() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_original_when_the_copy_is_wrong() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("save.dat");
        fs::write(&file, "precious").unwrap();
        assert!(replace(&file, |_, to| fs::write(to, "corrupt!"), false).is_err());
        assert!(replace(&file, |_, _| Err(io::Error::other("disk full")), false).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "precious");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
