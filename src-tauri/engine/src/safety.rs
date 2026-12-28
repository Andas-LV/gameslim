use std::{
    env,
    path::{Path, PathBuf},
};

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Windows and the usual macOS disks ignore letter case in paths.
fn normal(path: &Path) -> PathBuf {
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    if cfg!(target_os = "linux") { path } else { PathBuf::from(path.to_string_lossy().to_lowercase()) }
}

fn inside(parent: &Path, target: &Path) -> bool {
    normal(target).starts_with(normal(parent))
}

/// Folders where compression could hurt the system, or that hold far more than one game.
pub fn is_protected(folder: &Path) -> bool {
    if normal(folder).parent().is_none() {
        return true;
    }
    let var = |name: &str| env::var_os(name).map(PathBuf::from);
    let system: Vec<PathBuf> = if cfg!(windows) {
        vec![var("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())]
    } else {
        ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/boot", "/dev", "/proc", "/sys", "/lib", "/lib64"].map(PathBuf::from).to_vec()
    };
    if system.iter().any(|tree| inside(tree, folder)) {
        return true;
    }
    // Fine as parents of a game, but never as the target itself, nor is anything above them.
    let mut shared: Vec<PathBuf> = env::home_dir().into_iter().collect();
    if cfg!(windows) {
        shared.extend(["ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"].iter().filter_map(|v| var(v)));
    } else {
        shared.extend(["/Applications", "/opt", "/var", "/home", "/Users", "/mnt", "/media", "/run/media", "/Volumes"].map(PathBuf::from));
    }
    shared.iter().any(|s| inside(folder, s))
}

/// True when a program from this folder is running: its files are in use and must be left alone.
pub fn is_running(folder: &Path) -> bool {
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_cmd(UpdateKind::Always));
    system.processes().values().any(|p| {
        // Proton games run as "wine", so the command line is checked as well.
        let started = p.cmd().first().map(Path::new).filter(|c| c.is_absolute());
        p.exe().into_iter().chain(started).any(|exe| inside(folder, exe))
    })
}
