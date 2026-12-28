use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{
    backend::{self, MEASURES_DISK},
    safety::is_running,
    scan::{FileInfo, Scan, check, scan, take_sample},
    types::*,
};

pub struct Target<'a> {
    pub path: &'a Path,
    pub build_id: Option<String>,
}

type Reporter<'a> = &'a (dyn Fn(Report) + Sync);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn total(files: &[FileInfo], size: impl Fn(&FileInfo) -> u64) -> u64 {
    files.iter().map(size).sum()
}

fn scan_game(path: &Path, stop: &AtomicBool) -> Result<Scan> {
    let found = scan(path, stop)?;
    if found.files.is_empty() { Err(ErrorCode::Empty.into()) } else { Ok(found) }
}

/// Predicts the result on a small copied sample. The game itself is only read.
pub fn analyze(game: &Target, report: Reporter, stop: &AtomicBool) -> Result<Analysis> {
    let step = |phase, done, total| report(Report { phase, done, total, freed: 0 });
    step(Phase::Scan, 0, 0);
    let found = scan_game(game.path, stop)?;
    let support = backend::support(game.path)?;
    let mut estimates = BTreeMap::new();
    if support.ok {
        let eligible: Vec<_> = found.files.iter().filter(|f| f.is_eligible()).cloned().collect();
        let size = total(&eligible, |f| f.size);
        let dir = tempfile::Builder::new().prefix("gameslim-").tempdir()?;
        let sample = dir.path().join("sample.bin");
        let taken = take_sample(&eligible, &sample, &|done, all| step(Phase::Sample, done, all), stop)?;
        for (i, mode) in support.modes.iter().enumerate() {
            check(stop)?;
            step(Phase::Measure, i as u64, support.modes.len() as u64);
            let ratio = if taken == 0 { 1.0 } else { (backend::measure(&sample, *mode)? as f64 / taken as f64).min(1.0) };
            estimates.insert(*mode, found.logical - size + (size as f64 * ratio) as u64);
        }
    }
    Ok(Analysis {
        at: now(),
        build_id: game.build_id.clone(),
        files: found.files.len() as u64,
        logical: found.logical,
        on_disk: found.on_disk,
        on_disk_known: MEASURES_DISK,
        estimates,
        direct_storage: found.direct_storage,
        support,
    })
}

/// Groups small files so that workers and progress are not flooded by thousands of tiny steps.
fn batches(files: Vec<FileInfo>) -> VecDeque<Vec<FileInfo>> {
    let mut out: VecDeque<Vec<FileInfo>> = VecDeque::new();
    let mut bytes = 0;
    for file in files {
        match out.back_mut() {
            Some(last) if bytes + file.size <= backend::BATCH_BYTES && last.len() < backend::BATCH_FILES => {
                bytes += file.size;
                last.push(file);
            }
            _ => {
                bytes = file.size;
                out.push_back(vec![file]);
            }
        }
    }
    out
}

/// Half of the processor, so the computer stays usable.
fn default_workers() -> usize {
    (thread::available_parallelism().map_or(2, usize::from) / 2).clamp(1, 8)
}

struct Work {
    queue: VecDeque<Vec<FileInfo>>,
    done: u64,
    freed: i64,
    failed: u64,
}

/// Compresses every file, or restores them when `mode` is `None`. A stop request never interrupts a
/// file half way: files in progress are finished and the remaining ones are not started.
pub fn process(game: &Target, mode: Option<ModeId>, workers: Option<usize>, report: Reporter, stop: &AtomicBool) -> Result<LastRun> {
    report(Report { phase: Phase::Scan, done: 0, total: 0, freed: 0 });
    let support = backend::support(game.path).map_err(|_| ErrorCode::NotFound)?;
    if !support.ok || mode.is_some_and(|m| !support.modes.contains(&m)) {
        return Err(ErrorCode::Unsupported.into());
    }
    if is_running(game.path) {
        return Err(ErrorCode::Running.into());
    }
    let found = scan_game(game.path, stop)?;
    for file in &found.leftovers {
        let _ = fs::remove_file(file);
    }

    let restoring = mode.is_none();
    let keep = |f: &FileInfo| if restoring { !MEASURES_DISK || f.on_disk < f.size } else { f.is_eligible() };
    let files: Vec<_> = found.files.into_iter().filter(keep).collect();
    let workers = workers.unwrap_or_else(default_workers);
    let growth = match (restoring, MEASURES_DISK) {
        (false, _) => 0,
        (true, true) => total(&files, |f| f.size - f.on_disk),
        (true, false) => found.logical,
    };
    let copies = if backend::REWRITES_FILES || restoring { files.iter().map(|f| f.size).max().unwrap_or(0) * workers as u64 } else { 0 };
    let needed = growth + copies;
    if needed > 0 && backend::free_space(game.path)? < needed + (1 << 30) {
        return Err(ErrorCode::NoSpace.into());
    }

    // Btrfs does not reveal compressed sizes, so the change in free space is the closest answer there.
    let settled_space = || -> Result<u64> {
        #[cfg(unix)]
        // SAFETY: sync has no arguments and cannot fail.
        unsafe {
            libc::sync()
        };
        Ok(backend::free_space(game.path)?)
    };
    let free_before = if MEASURES_DISK { 0 } else { settled_space()? };
    let all = total(&files, |f| f.size);
    report(Report { phase: Phase::Work, done: 0, total: all, freed: 0 });
    let work = Mutex::new(Work { queue: batches(files), done: 0, freed: 0, failed: 0 });
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                while !stop.load(Ordering::Relaxed) {
                    let Some(batch) = work.lock().unwrap().queue.pop_front() else { break };
                    let failed = match mode {
                        Some(mode) => backend::compress(&batch, mode),
                        None => backend::restore(&batch),
                    };
                    let freed: i64 = if MEASURES_DISK {
                        batch.iter().map(|f| f.on_disk as i64 - backend::size_on_disk(&f.path).unwrap_or(f.on_disk) as i64).sum()
                    } else {
                        0
                    };
                    let mut w = work.lock().unwrap();
                    w.done += total(&batch, |f| f.size);
                    w.freed += freed;
                    w.failed += failed;
                    report(Report { phase: Phase::Work, done: w.done, total: all, freed: w.freed });
                }
            });
        }
    });
    let work = work.into_inner().unwrap();
    let freed = if MEASURES_DISK { work.freed } else { settled_space()? as i64 - free_before as i64 };
    Ok(LastRun {
        at: now(),
        build_id: game.build_id.clone(),
        mode,
        action: if restoring { Action::Restore } else { Action::Compress },
        before: found.on_disk,
        after: (found.on_disk as i64 - freed).max(0) as u64,
        stopped: !work.queue.is_empty(),
        failed: work.failed,
    })
}
