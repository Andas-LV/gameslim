use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use gameslim_engine::{Analysis, LastRun};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analysis: Option<Analysis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run: Option<LastRun>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Data {
    pub folders: Vec<PathBuf>,
    pub records: HashMap<String, GameRecord>,
    pub lang: Option<String>,
}

pub struct Store {
    file: PathBuf,
    pub data: Data,
}

impl Store {
    /// `previous` is where version 0.1 kept the same data; it is only read.
    pub fn open(file: PathBuf, previous: Option<&Path>) -> Self {
        let read = |p: &Path| serde_json::from_slice(&fs::read(p).ok()?).ok();
        // First launch, or an unreadable file: start clean. Nothing here is irreplaceable.
        let data = if file.exists() { read(&file) } else { previous.and_then(read) }.unwrap_or_default();
        Self { file, data }
    }

    pub fn save(&self) -> io::Result<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let temp = self.file.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec_pretty(&self.data)?)?;
        fs::rename(temp, &self.file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_data_of_version_0_1() {
        let dir = std::env::temp_dir().join(format!("gameslim-store-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let old = dir.join("old.json");
        fs::write(
            &old,
            r#"{"folders":["C:\\Games\\X"],"records":{"steam-1":{"analysis":{"at":1,"buildId":null,"files":2,"logical":10,"onDisk":9,"onDiskKnown":true,
            "estimates":{"max":5},"directStorage":false,"support":{"ok":true,"fs":"NTFS","reason":null,"modes":["fast","balanced","max"]}},
            "lastRun":{"at":1,"buildId":"7","mode":"max","action":"compress","before":10,"after":9,"stopped":false,"failed":0}}},"lang":"ru"}"#,
        )
        .unwrap();
        let store = Store::open(dir.join("new.json"), Some(&old));
        assert_eq!(store.data.lang.as_deref(), Some("ru"));
        assert_eq!(store.data.records["steam-1"].last_run.as_ref().unwrap().after, 9);
        store.save().unwrap();
        assert_eq!(Store::open(dir.join("new.json"), None).data.folders.len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
