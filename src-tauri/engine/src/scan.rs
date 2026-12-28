use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use crate::{backend::size_on_disk, types::*};

pub const TEMP_SUFFIX: &str = ".gameslim-tmp";
/// Smaller files already fit in one disk cluster.
const MIN_SIZE: u64 = 4097;
/// Formats that are compressed by design; a second pass only costs time.
const PACKED: &str = "7z aac avi bik bk2 br cab flac gif gz jpeg jpg lz4 m4a m4v mkv mov mp3 mp4 ogg ogv opus png rar usm webm webp wem wmv xz zip zst";

#[derive(Clone, Debug)]
pub struct FileInfo {
    pub path: PathBuf,
    pub size: u64,
    pub on_disk: u64,
}

impl FileInfo {
    pub fn is_eligible(&self) -> bool {
        let ext = self.path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
        self.size >= MIN_SIZE && !PACKED.split(' ').any(|p| p == ext)
    }
}

#[derive(Default)]
pub struct Scan {
    pub files: Vec<FileInfo>,
    pub logical: u64,
    pub on_disk: u64,
    pub direct_storage: bool,
    /// Unfinished copies left by a crash; the originals next to them are intact.
    pub leftovers: Vec<PathBuf>,
}

pub(crate) fn check(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Relaxed) { Err(ErrorCode::Cancelled.into()) } else { Ok(()) }
}

/// Lists real files only: links are skipped, so nothing outside the folder is ever touched.
pub fn scan(root: &Path, stop: &AtomicBool) -> Result<Scan> {
    let mut found = Scan::default();
    let mut queue = vec![root.to_owned()];
    while let Some(dir) = queue.pop() {
        check(stop)?;
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) if dir != root => continue,
            Err(_) => return Err(ErrorCode::NotFound.into()),
        };
        for entry in entries.flatten() {
            let (Ok(kind), path) = (entry.file_type(), entry.path()) else { continue };
            if kind.is_dir() {
                queue.push(path);
            } else if kind.is_file() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.ends_with(TEMP_SUFFIX) {
                    found.leftovers.push(path);
                    continue;
                }
                found.direct_storage |= name == "dstorage.dll";
                let Ok(size) = entry.metadata().map(|m| m.len()) else { continue };
                let on_disk = size_on_disk(&path).unwrap_or(size);
                found.logical += size;
                found.on_disk += on_disk;
                found.files.push(FileInfo { path, size, on_disk });
            }
        }
    }
    Ok(found)
}

const CHUNK: u64 = 1 << 20;
pub const SAMPLE_CHUNKS: u64 = 256;

fn read_part(path: &Path, offset: u64, buf: &mut [u8]) -> io::Result<()> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(buf)
}

/// Copies evenly spread 1 MB pieces into `target`. The files are treated as one long stream, so every
/// byte has the same chance to be picked and many small files weigh as much as one big file.
pub fn take_sample(files: &[FileInfo], target: &Path, report: &dyn Fn(u64, u64), stop: &AtomicBool) -> Result<u64> {
    let total: u64 = files.iter().map(|f| f.size).sum();
    let all = total <= SAMPLE_CHUNKS * CHUNK;
    let count = if all { total.div_ceil(CHUNK) } else { SAMPLE_CHUNKS };
    let mut out = File::create(target)?;
    let mut buf = vec![0; CHUNK as usize];
    let (mut written, mut index, mut file_start) = (0, 0, 0);
    for i in 0..count {
        check(stop)?;
        let mut pos = if all {
            i * CHUNK
        } else {
            let (from, to) = (total * i / count, total * (i + 1) / count);
            fastrand::u64(from..=to - CHUNK)
        };
        let mut want = CHUNK.min(total - pos);
        while index < files.len() && pos >= file_start + files[index].size {
            file_start += files[index].size;
            index += 1;
        }
        let mut start = file_start;
        for file in &files[index..] {
            if want == 0 {
                break;
            }
            let n = want.min(start + file.size - pos);
            let part = &mut buf[..n as usize];
            if read_part(&file.path, pos - start, part).is_ok() {
                out.write_all(part)?;
                written += n;
            }
            pos += n;
            want -= n;
            start += file.size;
        }
        report(i + 1, count);
    }
    out.flush()?;
    Ok(written)
}
