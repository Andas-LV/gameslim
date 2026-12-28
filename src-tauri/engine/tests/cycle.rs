use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::SystemTime,
};

use gameslim_engine::*;

/// Btrfs results come from free disk space, so tests that write files take turns.
static DISK: Mutex<()> = Mutex::new(());

fn text(mb: usize) -> Vec<u8> {
    (0..).flat_map(|i: usize| format!("entity {} pos {} material stone_{}\n", i % 977, (i * 7919) % 100_003, i % 31).into_bytes()).take(mb << 20).collect()
}

/// Text-like, random and tiny files, with names that tend to break tools.
fn make_game(root: &Path) {
    let deep = root.join("Данные & (test) $x").join("deep dir");
    fs::create_dir_all(&deep).unwrap();
    fs::write(root.join("world.dat"), text(40)).unwrap();
    fs::write(root.join("random.bin"), (0..10 << 20).map(|_| fastrand::u8(..)).collect::<Vec<_>>()).unwrap();
    fs::write(root.join("movie.mp4"), text(1)).unwrap();
    fs::write(root.join("empty.txt"), "").unwrap();
    let small = text(1);
    for i in 0..150 {
        fs::write(deep.join(format!("карта {i} 'q' %PATH%.txt")), &small[..3000 + i * 400]).unwrap();
    }
    let locked = root.join("readonly.dat");
    fs::write(&locked, text(2)).unwrap();
    let mut p = fs::metadata(&locked).unwrap().permissions();
    p.set_readonly(true);
    fs::set_permissions(&locked, p).unwrap();
}

type Print = BTreeMap<PathBuf, (Vec<u8>, SystemTime, bool)>;

/// Content, modification time and read-only flag of every file.
fn fingerprint(root: &Path) -> Print {
    let files = scan(root, &AtomicBool::new(false)).unwrap().files;
    files
        .into_iter()
        .map(|f| {
            let m = fs::metadata(&f.path).unwrap();
            (f.path.clone(), (fs::read(&f.path).unwrap(), m.modified().unwrap(), m.permissions().readonly()))
        })
        .collect()
}

#[test]
fn estimates_compresses_and_restores_without_changing_a_byte() {
    let _turn = DISK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    if !support(dir.path()).unwrap().ok {
        // CI sets this so that a missing file system cannot look like a pass.
        assert!(env::var_os("REQUIRE_COMPRESSION").is_none(), "{:?}", support(dir.path()));
        return;
    }
    make_game(dir.path());
    let go = AtomicBool::new(false);
    let game = Target { path: dir.path(), build_id: Some("1".into()) };
    let original = fingerprint(dir.path());
    let analysis = analyze(&game, &|_| {}, &go).unwrap();
    assert_eq!(original.len(), analysis.files as usize);
    for (mode, estimate) in &analysis.estimates {
        let run = process(&game, Some(*mode), None, &|_| {}, &go).unwrap();
        assert!(fingerprint(dir.path()) == original, "{mode:?} changed a file");
        assert_eq!(run.failed, 0, "{mode:?}");
        // On Btrfs only the change is known, so later runs cannot be compared with the full size.
        assert!(run.after < analysis.logical * 7 / 10, "{mode:?}: {} of {}", run.after, analysis.logical);
        assert!(estimate.abs_diff(run.after) < analysis.logical / 20, "{mode:?}: estimated {estimate}, got {}", run.after);
    }
    let restored = process(&game, None, None, &|_| {}, &go).unwrap();
    assert!(fingerprint(dir.path()) == original, "restore changed a file");
    assert_eq!(restored.failed, 0);
    if MEASURES_DISK {
        assert!(restored.after >= analysis.logical);
    }
}

#[test]
fn starts_nothing_after_a_stop_request() {
    let _turn = DISK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    if !support(dir.path()).unwrap().ok {
        return;
    }
    fs::write(dir.path().join("a.dat"), text(2)).unwrap();
    let stop = AtomicBool::new(false);
    let game = Target { path: dir.path(), build_id: None };
    let run = process(
        &game,
        Some(ModeId::Max),
        None,
        &|r| {
            if r.phase == Phase::Work {
                stop.store(true, Ordering::Relaxed)
            }
        },
        &stop,
    )
    .unwrap();
    assert!(run.stopped);
    if MEASURES_DISK {
        assert_eq!(run.before, run.after);
    }
}

#[test]
fn removes_leftovers_of_a_crash_but_not_other_files() {
    let _turn = DISK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    if !support(dir.path()).unwrap().ok {
        return;
    }
    let left = dir.path().join(format!("a.dat{TEMP_SUFFIX}"));
    fs::write(&left, "half").unwrap();
    fs::write(dir.path().join("a.dat"), "whole").unwrap();
    process(&Target { path: dir.path(), build_id: None }, Some(ModeId::Max), None, &|_| {}, &AtomicBool::new(false)).unwrap();
    assert!(!left.exists());
    assert_eq!(fs::read_to_string(dir.path().join("a.dat")).unwrap(), "whole");
}

#[test]
fn does_not_follow_links_out_of_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (root, outside) = (dir.path().join("game"), dir.path().join("outside"));
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("private.txt"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(root.join("link")).arg(&outside).output().unwrap().status.success());
    assert!(root.join("link").join("private.txt").exists());
    assert!(scan(&root, &AtomicBool::new(false)).unwrap().files.is_empty());
}

#[test]
fn samples_small_folders_completely_across_file_borders() {
    let dir = tempfile::tempdir().unwrap();
    let files: Vec<_> = b"abc"
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let (path, size) = (dir.path().join(format!("{i}")), 700_000 + i);
            fs::write(&path, vec![*c; size]).unwrap();
            FileInfo { path, size: size as u64, on_disk: size as u64 }
        })
        .collect();
    let target = dir.path().join("sample");
    assert_eq!(take_sample(&files, &target, &|_, _| {}, &AtomicBool::new(false)).unwrap(), 2_100_003);
    assert_eq!(fs::read(&target).unwrap(), [vec![b'a'; 700_000], vec![b'b'; 700_001], vec![b'c'; 700_002]].concat());
}

#[test]
fn limits_the_sample_of_big_folders() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big");
    let size = (SAMPLE_CHUNKS + 40) << 20;
    fs::File::create(&path).unwrap().set_len(size).unwrap();
    let files = [FileInfo { path, size, on_disk: size }];
    assert_eq!(take_sample(&files, &dir.path().join("sample"), &|_, _| {}, &AtomicBool::new(false)).unwrap(), SAMPLE_CHUNKS << 20);
}

#[test]
fn refuses_system_and_catch_all_folders() {
    let home = env::home_dir().unwrap();
    let system: &[&str] = if cfg!(windows) { &[r"c:\windows\system32", r"C:\Program Files", r"C:\"] } else { &["/usr/lib", "/"] };
    for p in system.iter().map(PathBuf::from).chain([home.clone(), home.parent().unwrap().to_owned()]) {
        assert!(is_protected(&p), "{p:?}");
    }
    assert!(!is_protected(&home.join("Games").join("Doom")));
}

#[test]
fn notices_a_program_running_from_the_folder() {
    assert!(is_running(env::current_exe().unwrap().parent().unwrap()));
    assert!(!is_running(tempfile::tempdir().unwrap().path()));
}

#[test]
fn reads_steam_manifests_and_hides_tools() {
    let dir = tempfile::tempdir().unwrap();
    let apps = dir.path().join("steamapps");
    fs::create_dir_all(apps.join("common/Doom")).unwrap();
    fs::create_dir_all(apps.join("common/Shared")).unwrap();
    fs::write(
        apps.join("appmanifest_10.acf"),
        "\"AppState\"\n{\n\"appid\" \"10\"\n\"name\" \"Doom™ \\\"X\\\"\"\n\"installdir\" \"Doom\"\n\"StateFlags\" \"4\"\n\"buildid\" \"7\"\n\"SizeOnDisk\" \"99\"\n}",
    )
    .unwrap();
    fs::write(apps.join("appmanifest_228980.acf"), r#""AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" "installdir" "Shared" }"#)
        .unwrap();
    let games = steam_games_in(&[dir.path().to_owned()]);
    assert_eq!(games.len(), 1);
    let g = &games[0];
    assert_eq!((g.id.as_str(), g.name.as_str(), g.build_id.as_deref(), g.declared_size, g.updating), ("steam-10", "Doom™ \"X\"", Some("7"), Some(99), false));
}
