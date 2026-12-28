//! NTFS "CompactOS" compression, requested from Windows directly (the same feature `compact /exe` uses).

use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io,
    mem::size_of,
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    ptr::{null, null_mut},
};

use windows_sys::Win32::{
    Foundation::{ERROR_COMPRESSION_NOT_BENEFICIAL, ERROR_OBJECT_NOT_EXTERNALLY_BACKED, GENERIC_READ, GENERIC_WRITE, GetLastError, SetLastError},
    Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ, GetCompressedFileSizeW, GetDiskFreeSpaceExW, GetVolumeInformationW, GetVolumePathNameW},
    System::IO::DeviceIoControl,
};

use crate::{
    scan::FileInfo,
    types::{ModeId, Support},
};

pub const MEASURES_DISK: bool = true;
pub const REWRITES_FILES: bool = false;
pub const BATCH_BYTES: u64 = 16 << 20;
pub const BATCH_FILES: usize = 64;

const FSCTL_SET_EXTERNAL_BACKING: u32 = 0x9030C;
const FSCTL_GET_EXTERNAL_BACKING: u32 = 0x90310;
const FSCTL_DELETE_EXTERNAL_BACKING: u32 = 0x90314;

/// WOF_EXTERNAL_INFO followed by FILE_PROVIDER_EXTERNAL_INFO_V1.
#[repr(C)]
#[derive(Default)]
struct Backing {
    wof_version: u32,
    provider: u32,
    version: u32,
    algorithm: u32,
    flags: u32,
}
const PROVIDER_FILE: u32 = 2;

fn algorithm(mode: ModeId) -> u32 {
    match mode {
        ModeId::Fast => 2,     // XPRESS8K
        ModeId::Balanced => 3, // XPRESS16K
        ModeId::Max => 1,      // LZX
    }
}

fn wide(path: &Path) -> Vec<u16> {
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    let raw: Vec<u16> = full.as_os_str().encode_wide().collect();
    // The \\?\ prefix lifts the 260 character limit.
    let drive_path = raw.get(1) == Some(&(b':' as u16));
    let prefix: Vec<u16> = if drive_path { r"\\?\".encode_utf16().collect() } else { Vec::new() };
    prefix.into_iter().chain(raw).chain([0]).collect()
}

fn control(file: &File, code: u32, input: Option<&Backing>, output: Option<&mut Backing>) -> Result<(), u32> {
    let size = size_of::<Backing>() as u32;
    let mut returned = 0;
    // SAFETY: the handle is open for the whole call and both buffers are `Backing` structs of the stated size.
    let ok = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            code,
            input.map_or(null(), |i| (i as *const Backing).cast::<c_void>()),
            if input.is_some() { size } else { 0 },
            output.map_or(null_mut(), |o| (o as *mut Backing).cast::<c_void>()),
            if code == FSCTL_GET_EXTERNAL_BACKING { size } else { 0 },
            &mut returned,
            null_mut(),
        )
    };
    // SAFETY: reads this thread's error code right after the call.
    if ok == 0 { Err(unsafe { GetLastError() }) } else { Ok(()) }
}

/// Nobody may write to the file while it is being converted.
fn open(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new().access_mode(access).share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE).open(path)
}

fn current(file: &File) -> Option<u32> {
    let mut info = Backing::default();
    control(file, FSCTL_GET_EXTERNAL_BACKING, None, Some(&mut info)).ok()?;
    (info.provider == PROVIDER_FILE).then_some(info.algorithm)
}

fn pack(path: &Path, mode: ModeId) -> io::Result<()> {
    let algorithm = algorithm(mode);
    let file = open(path, GENERIC_READ)?;
    match current(&file) {
        Some(a) if a == algorithm => return Ok(()),
        Some(_) => {
            drop(file);
            unpack(path)?;
            return pack(path, mode);
        }
        None => {}
    }
    let request = Backing { wof_version: 1, provider: PROVIDER_FILE, version: 1, algorithm, flags: 0 };
    match control(&file, FSCTL_SET_EXTERNAL_BACKING, Some(&request), None) {
        // Windows leaves the file as it was when packing would not make it smaller.
        Ok(()) | Err(ERROR_COMPRESSION_NOT_BENEFICIAL) => Ok(()),
        Err(code) => Err(io::Error::from_raw_os_error(code as i32)),
    }
}

#[allow(clippy::permissions_set_readonly_false)] // Only affects the read-only attribute on Windows.
fn unpack(path: &Path) -> io::Result<()> {
    let original = path.metadata()?.permissions();
    if original.readonly() {
        let mut writable = original.clone();
        writable.set_readonly(false);
        std::fs::set_permissions(path, writable)?;
    }
    let result = open(path, GENERIC_READ | GENERIC_WRITE).and_then(|file| match control(&file, FSCTL_DELETE_EXTERNAL_BACKING, None, None) {
        Ok(()) | Err(ERROR_OBJECT_NOT_EXTERNALLY_BACKED) => Ok(()),
        Err(code) => Err(io::Error::from_raw_os_error(code as i32)),
    });
    if original.readonly() {
        std::fs::set_permissions(path, original)?;
    }
    result
}

pub fn compress(files: &[FileInfo], mode: ModeId) -> u64 {
    files.iter().filter(|f| pack(&f.path, mode).is_err()).count() as u64
}

pub fn restore(files: &[FileInfo]) -> u64 {
    files.iter().filter(|f| unpack(&f.path).is_err()).count() as u64
}

pub fn measure(sample: &Path, mode: ModeId) -> io::Result<u64> {
    pack(sample, mode)?;
    size_on_disk(sample)
}

pub fn size_on_disk(path: &Path) -> io::Result<u64> {
    let path = wide(path);
    let mut high = 0;
    // SAFETY: `path` is a zero-terminated string that outlives the call.
    unsafe {
        SetLastError(0);
        let low = GetCompressedFileSizeW(path.as_ptr(), &mut high);
        if low == u32::MAX && GetLastError() != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((u64::from(high) << 32) | u64::from(low))
    }
}

pub fn free_space(path: &Path) -> io::Result<u64> {
    let path = wide(path);
    let mut free = 0;
    // SAFETY: `path` is zero-terminated and `free` is valid for writing.
    let ok = unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, null_mut(), null_mut()) };
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(free) }
}

fn file_system(path: &Path) -> io::Result<String> {
    let path = wide(path);
    let mut volume = [0u16; 1024];
    let mut name = [0u16; 64];
    // SAFETY: both buffers are writable and passed with their real lengths.
    let ok = unsafe {
        GetVolumePathNameW(path.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) != 0
            && GetVolumeInformationW(volume.as_ptr(), null_mut(), 0, null_mut(), null_mut(), null_mut(), name.as_mut_ptr(), name.len() as u32) != 0
    };
    if !ok {
        return Err(io::Error::last_os_error());
    }
    let end = name.iter().position(|c| *c == 0).unwrap_or(name.len());
    Ok(String::from_utf16_lossy(&name[..end]))
}

pub fn support(path: &Path) -> io::Result<Support> {
    let fs = file_system(path)?;
    let ok = fs == "NTFS";
    let modes = if ok { vec![ModeId::Fast, ModeId::Balanced, ModeId::Max] } else { Vec::new() };
    Ok(Support { ok, fs, reason: (!ok).then(|| "filesystem".into()), modes })
}
