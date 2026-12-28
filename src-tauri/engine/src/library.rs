use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

use crate::vdf;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundGame {
    pub id: String,
    pub name: String,
    pub source: &'static str,
    pub path: PathBuf,
    /// Changes when the store updates the game, which undoes compression of the changed files.
    pub build_id: Option<String>,
    pub declared_size: Option<u64>,
    pub updating: bool,
    #[serde(skip)]
    pub cover_file: Option<PathBuf>,
}

fn list(dir: &Path) -> Vec<PathBuf> {
    let mut all: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
    all.sort();
    all
}

/// Real spelling and no links; the registry, for one, stores the Steam path in lower case.
fn real(path: &Path) -> PathBuf {
    dunce::canonicalize(path).unwrap_or_else(|_| path.to_owned())
}

fn steam_roots() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::{RegKey, enums::HKEY_CURRENT_USER};
        let saved: Option<String> = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Valve\Steam").and_then(|k| k.get_value("SteamPath")).ok();
        saved.into_iter().map(PathBuf::from).chain([PathBuf::from(r"C:\Program Files (x86)\Steam")]).collect()
    }
    #[cfg(target_os = "macos")]
    {
        env::home_dir().map(|h| h.join("Library/Application Support/Steam")).into_iter().collect()
    }
    #[cfg(target_os = "linux")]
    {
        let home = env::home_dir().unwrap_or_default();
        [".local/share/Steam", ".steam/steam", ".var/app/com.valvesoftware.Steam/.local/share/Steam"].map(|p| home.join(p)).to_vec()
    }
}

fn find_cover(root: &Path, appid: &str) -> Option<PathBuf> {
    let cache = root.join("appcache").join("librarycache");
    let dir = cache.join(appid);
    let direct = [dir.join("library_600x900.jpg"), cache.join(format!("{appid}_library_600x900.jpg"))];
    // Newer Steam clients put each image in a folder named after its hash.
    let nested = list(&dir).into_iter().flat_map(|d| [d.join("library_600x900.jpg"), d.join("library_capsule.jpg")]);
    direct.into_iter().chain(nested).find(|f| f.is_file())
}

fn is_tool(appid: &str, name: &str) -> bool {
    let name = name.to_lowercase();
    appid == "228980" || name == "proton" || ["proton ", "steam linux runtime", "steamworks "].iter().any(|p| name.starts_with(p))
}

pub fn steam_games() -> Vec<FoundGame> {
    steam_games_in(&steam_roots())
}

pub fn steam_games_in(roots: &[PathBuf]) -> Vec<FoundGame> {
    let mut games: Vec<FoundGame> = Vec::new();
    let mut seen = HashSet::new();
    for root in roots.iter().map(|r| real(r)) {
        let mut libraries = vec![root.clone()];
        if let Ok(text) = fs::read_to_string(root.join("steamapps").join("libraryfolders.vdf")) {
            let parsed = vdf::parse(&text);
            for (_, entry) in parsed.map("libraryfolders").map(|f| f.entries.as_slice()).unwrap_or_default() {
                if let vdf::Value::Map(folder) = entry
                    && let Some(path) = folder.text("path")
                {
                    libraries.push(real(Path::new(path)));
                }
            }
        }
        for apps in libraries.iter().map(|l| l.join("steamapps")) {
            for file in list(&apps) {
                let is_manifest = file.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("appmanifest_") && n.ends_with(".acf"));
                if !is_manifest {
                    continue;
                }
                let parsed = vdf::parse(&fs::read_to_string(&file).unwrap_or_default());
                let Some(state) = parsed.map("AppState") else { continue };
                let (Some(appid), Some(name), Some(dir)) = (state.text("appid"), state.text("name"), state.text("installdir")) else { continue };
                let path = apps.join("common").join(dir);
                if is_tool(appid, name) || !path.is_dir() || !seen.insert(appid.to_owned()) {
                    continue;
                }
                games.push(FoundGame {
                    id: format!("steam-{appid}"),
                    name: name.to_owned(),
                    source: "steam",
                    path,
                    build_id: state.text("buildid").map(str::to_owned),
                    declared_size: state.text("SizeOnDisk").and_then(|s| s.parse().ok()).filter(|s| *s > 0),
                    updating: state.text("StateFlags") != Some("4"),
                    cover_file: find_cover(&root, appid),
                });
            }
        }
    }
    games
}

pub fn epic_games() -> Vec<FoundGame> {
    let dir = if cfg!(windows) {
        env::var_os("ProgramData").map(PathBuf::from).unwrap_or_else(|| r"C:\ProgramData".into()).join("Epic/EpicGamesLauncher/Data/Manifests")
    } else if cfg!(target_os = "macos") {
        env::home_dir().unwrap_or_default().join("Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests")
    } else {
        return Vec::new();
    };
    list(&dir)
        .iter()
        .filter(|f| f.extension().is_some_and(|e| e == "item"))
        .filter_map(|f| {
            // One damaged manifest must not hide the other games.
            let m: serde_json::Value = serde_json::from_str(&fs::read_to_string(f).ok()?).ok()?;
            let path = PathBuf::from(m["InstallLocation"].as_str()?);
            path.is_dir().then(|| FoundGame {
                id: format!("epic-{}", m["AppName"].as_str().unwrap_or_default()),
                name: m["DisplayName"].as_str().unwrap_or("Epic").to_owned(),
                source: "epic",
                path: real(&path),
                build_id: m["AppVersionString"].as_str().map(str::to_owned),
                declared_size: m["InstallSize"].as_u64().filter(|s| *s > 0),
                updating: false,
                cover_file: None,
            })
        })
        .collect()
}

pub fn folder_game(path: &Path) -> Option<FoundGame> {
    let path = dunce::canonicalize(path).ok().filter(|p| p.is_dir())?;
    let digest = sha1_smol::Sha1::from(path.to_string_lossy().as_bytes()).digest().to_string();
    Some(FoundGame {
        id: format!("folder-{}", &digest[..12]),
        name: path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned(),
        source: "folder",
        path,
        build_id: None,
        declared_size: None,
        updating: false,
        cover_file: None,
    })
}
