use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModeId {
    Fast,
    Balanced,
    Max,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Compress,
    Restore,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Support {
    pub ok: bool,
    pub fs: String,
    /// "filesystem" or "missing-tool" when compression is not possible.
    pub reason: Option<String>,
    pub modes: Vec<ModeId>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub at: u64,
    pub build_id: Option<String>,
    pub files: u64,
    pub logical: u64,
    pub on_disk: u64,
    /// Btrfs hides the compressed size from ordinary programs.
    pub on_disk_known: bool,
    /// Predicted size on disk for each mode this system offers.
    pub estimates: BTreeMap<ModeId, u64>,
    pub direct_storage: bool,
    pub support: Support,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastRun {
    pub at: u64,
    pub build_id: Option<String>,
    pub mode: Option<ModeId>,
    pub action: Action,
    pub before: u64,
    pub after: u64,
    pub stopped: bool,
    pub failed: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Scan,
    Sample,
    Measure,
    Work,
}

#[derive(Clone, Copy, Debug)]
pub struct Report {
    pub phase: Phase,
    pub done: u64,
    pub total: u64,
    /// Bytes given back so far, negative while restoring.
    pub freed: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    Busy,
    Running,
    NotFound,
    Unsupported,
    Empty,
    ProtectedFolder,
    NoSpace,
    Cancelled,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
pub struct Error {
    pub code: ErrorCode,
    pub detail: Option<String>,
}

impl From<ErrorCode> for Error {
    fn from(code: ErrorCode) -> Self {
        Self { code, detail: None }
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self { code: ErrorCode::Unknown, detail: Some(e.to_string()) }
    }
}

pub type Result<T> = std::result::Result<T, Error>;
