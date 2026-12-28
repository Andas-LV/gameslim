//! Keeps the computer from falling asleep while files are being processed.

#[cfg(windows)]
pub struct Awake;

#[cfg(windows)]
impl Awake {
    /// Applies to the calling thread, so create and drop it on the thread that does the work.
    pub fn new() -> Self {
        use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
        // SAFETY: takes flags only.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        Self
    }
}

#[cfg(windows)]
impl Drop for Awake {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Power::{ES_CONTINUOUS, SetThreadExecutionState};
        // SAFETY: takes flags only.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    }
}

/// The helper also ends by itself if the app does.
#[cfg(unix)]
pub struct Awake(Option<std::process::Child>);

#[cfg(unix)]
impl Awake {
    pub fn new() -> Self {
        use std::process::{Command, Stdio};
        let pid = std::process::id().to_string();
        let mut command = if cfg!(target_os = "macos") {
            let mut c = Command::new("/usr/bin/caffeinate");
            c.args(["-i", "-w", &pid]);
            c
        } else {
            let mut c = Command::new("systemd-inhibit");
            c.args(["--what=sleep:idle", "--who=GameSlim", "--why=Compressing files", "tail", "-f", "/dev/null", "--pid", &pid]);
            c
        };
        Self(command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok())
    }
}

#[cfg(unix)]
impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
