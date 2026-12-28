#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod awake;
mod store;

use std::{
    collections::HashMap,
    env, fs,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
};

use gameslim_engine::{self as engine, Error, ErrorCode, FoundGame, ModeId, Phase, Report, Result, Target};
use serde::Serialize;
use store::{GameRecord, Store};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WindowEvent, http,
    window::{ProgressBarState, ProgressBarStatus},
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Analyze,
    Compress,
    Restore,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    game_id: String,
    kind: Kind,
    phase: Phase,
    done: u64,
    total: u64,
    freed: i64,
    stopping: bool,
}

struct Job {
    stop: Arc<AtomicBool>,
    last: Progress,
}

struct State {
    store: Mutex<Store>,
    /// The window only ever sends an id from this list, never a path.
    games: Mutex<Vec<FoundGame>>,
    job: Mutex<Option<Job>>,
    quit_when_done: AtomicBool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Game {
    #[serde(flatten)]
    found: FoundGame,
    has_cover: bool,
}

impl From<FoundGame> for Game {
    fn from(found: FoundGame) -> Self {
        Self { has_cover: found.cover_file.is_some(), found }
    }
}

#[derive(Serialize)]
struct Snapshot {
    platform: &'static str,
    games: Vec<Game>,
    records: HashMap<String, GameRecord>,
    lang: Option<String>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn find(app: &AppHandle, id: &str) -> Result<FoundGame> {
    lock(&app.state::<State>().games).iter().find(|g| g.id == id).cloned().ok_or(ErrorCode::NotFound.into())
}

/// File work runs outside the async runtime so the window stays responsive.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work).await.unwrap_or_else(|e| Err(Error { code: ErrorCode::Unknown, detail: Some(e.to_string()) }))
}

fn send(app: &AppHandle, progress: &Progress) {
    let _ = app.emit("progress", progress);
    if let Some(window) = app.get_webview_window("main") {
        let percent = progress.done.saturating_mul(100).checked_div(progress.total);
        let status = if percent.is_some() { ProgressBarStatus::Normal } else { ProgressBarStatus::Indeterminate };
        let _ = window.set_progress_bar(ProgressBarState { status: Some(status), progress: percent });
    }
}

fn run_job<T>(app: &AppHandle, id: &str, kind: Kind, work: impl FnOnce(&(dyn Fn(Report) + Sync), &AtomicBool) -> Result<T>) -> Result<T> {
    let state = app.state::<State>();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut job = lock(&state.job);
        if job.is_some() {
            return Err(ErrorCode::Busy.into());
        }
        let last = Progress { game_id: id.into(), kind, phase: Phase::Scan, done: 0, total: 0, freed: 0, stopping: false };
        *job = Some(Job { stop: stop.clone(), last });
    }
    let _awake = awake::Awake::new();
    let result = work(
        &|r| {
            let mut job = lock(&state.job);
            if let Some(job) = job.as_mut() {
                let stopping = stop.load(Ordering::Relaxed);
                job.last = Progress { phase: r.phase, done: r.done, total: r.total, freed: r.freed, stopping, ..job.last.clone() };
                send(app, &job.last);
            }
        },
        &stop,
    );
    *lock(&state.job) = None;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_progress_bar(ProgressBarState { status: Some(ProgressBarStatus::None), progress: None });
    }
    result
}

/// Returns false when nothing is running.
fn request_stop(app: &AppHandle) -> bool {
    match lock(&app.state::<State>().job).as_mut() {
        Some(job) => {
            job.stop.store(true, Ordering::Relaxed);
            job.last.stopping = true;
            send(app, &job.last);
            true
        }
        None => false,
    }
}

fn quit_if_asked(app: &AppHandle) {
    if app.state::<State>().quit_when_done.load(Ordering::Relaxed) {
        app.exit(0);
    }
}

#[tauri::command]
async fn load(app: AppHandle) -> Result<Snapshot> {
    blocking(move || {
        let state = app.state::<State>();
        if lock(&state.job).is_none() {
            let mut found = engine::steam_games();
            found.extend(engine::epic_games());
            let folders = lock(&state.store).data.folders.clone();
            for game in folders.iter().filter_map(|f| engine::folder_game(f)) {
                if !engine::is_protected(&game.path) && !found.iter().any(|g| g.path == game.path) {
                    found.push(game);
                }
            }
            *lock(&state.games) = found;
        }
        let games = lock(&state.games).iter().cloned().map(Game::from).collect();
        let store = lock(&state.store);
        Ok(Snapshot { platform: env::consts::OS, games, records: store.data.records.clone(), lang: store.data.lang.clone() })
    })
    .await
}

#[tauri::command]
async fn add_folder(app: AppHandle) -> Result<Option<Game>> {
    blocking(move || {
        let mut dialog = app.dialog().file();
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let Some(path) = dialog.blocking_pick_folder().and_then(|p| p.into_path().ok()) else { return Ok(None) };
        let game = engine::folder_game(&path).ok_or(ErrorCode::NotFound)?;
        // Checked on the resolved path, so a link to a system folder does not slip through.
        if engine::is_protected(&game.path) {
            return Err(ErrorCode::ProtectedFolder.into());
        }
        let state = app.state::<State>();
        let mut games = lock(&state.games);
        if let Some(known) = games.iter().find(|g| g.path == game.path) {
            return Ok(Some(known.clone().into()));
        }
        games.push(game.clone());
        drop(games);
        let mut store = lock(&state.store);
        store.data.folders.push(game.path.clone());
        store.save()?;
        Ok(Some(game.into()))
    })
    .await
}

#[tauri::command]
async fn forget_folder(app: AppHandle, id: String) -> Result<()> {
    let game = find(&app, &id)?;
    let state = app.state::<State>();
    if lock(&state.job).as_ref().is_some_and(|j| j.last.game_id == id) {
        return Err(ErrorCode::Busy.into());
    }
    if game.source == "folder" {
        lock(&state.games).retain(|g| g.id != id);
        let mut store = lock(&state.store);
        store.data.folders.retain(|f| engine::folder_game(f).is_some_and(|g| g.id != id));
        store.data.records.remove(&id);
        store.save()?;
    }
    Ok(())
}

#[tauri::command]
async fn analyze(app: AppHandle, id: String) -> Result<GameRecord> {
    blocking(move || {
        let game = find(&app, &id)?;
        let target = Target { path: &game.path, build_id: game.build_id.clone() };
        let result = run_job(&app, &id, Kind::Analyze, |report, stop| engine::analyze(&target, report, stop)).and_then(|mut analysis| {
            let state = app.state::<State>();
            let mut store = lock(&state.store);
            let record = store.data.records.entry(id).or_default();
            // Where the system hides compressed sizes, the last result is the best knowledge there is.
            if let Some(run) = &record.last_run
                && !analysis.on_disk_known
                && run.action == engine::Action::Compress
                && run.build_id == analysis.build_id
            {
                analysis.on_disk = run.after;
            }
            record.analysis = Some(analysis);
            let record = record.clone();
            store.save()?;
            Ok(record)
        });
        quit_if_asked(&app);
        result
    })
    .await
}

async fn change(app: AppHandle, id: String, mode: Option<ModeId>) -> Result<GameRecord> {
    blocking(move || {
        let game = find(&app, &id)?;
        let target = Target { path: &game.path, build_id: game.build_id.clone() };
        let kind = if mode.is_some() { Kind::Compress } else { Kind::Restore };
        let result = run_job(&app, &id, kind, |report, stop| engine::process(&target, mode, None, report, stop)).and_then(|mut run| {
            let state = app.state::<State>();
            let mut store = lock(&state.store);
            let record = store.data.records.entry(id).or_default();
            if let Some(analysis) = &mut record.analysis {
                if !analysis.on_disk_known {
                    let freed = run.before as i64 - run.after as i64;
                    run.before = analysis.on_disk;
                    run.after = (run.before as i64 - freed).max(0) as u64;
                }
                analysis.on_disk = run.after;
            }
            record.last_run = Some(run);
            let record = record.clone();
            store.save()?;
            Ok(record)
        });
        quit_if_asked(&app);
        result
    })
    .await
}

#[tauri::command]
async fn compress(app: AppHandle, id: String, mode: ModeId) -> Result<GameRecord> {
    change(app, id, Some(mode)).await
}

#[tauri::command]
async fn restore(app: AppHandle, id: String) -> Result<GameRecord> {
    change(app, id, None).await
}

#[tauri::command]
async fn stop(app: AppHandle) -> Result<()> {
    request_stop(&app);
    Ok(())
}

#[tauri::command]
async fn open_folder(app: AppHandle, id: String) -> Result<()> {
    let game = find(&app, &id)?;
    app.opener().open_path(game.path.to_string_lossy(), None::<&str>).map_err(|e| Error { code: ErrorCode::Unknown, detail: Some(e.to_string()) })
}

#[tauri::command]
async fn set_lang(app: AppHandle, lang: String) -> Result<()> {
    if lang == "ru" || lang == "en" {
        let state = app.state::<State>();
        let mut store = lock(&state.store);
        store.data.lang = Some(lang);
        store.save()?;
    }
    Ok(())
}

/// Serves a game's cover by id; anything else is 404.
fn cover(app: &AppHandle, uri: &http::Uri) -> http::Response<Vec<u8>> {
    let image = find(app, uri.path().trim_start_matches('/')).ok().and_then(|g| g.cover_file).and_then(|f| fs::read(f).ok());
    let status = if image.is_some() { 200 } else { 404 };
    http::Response::builder().status(status).header("Content-Type", "image/jpeg").body(image.unwrap_or_default()).unwrap()
}

/// Running tools finish their files first; the app then quits on its own.
fn postpone_quit(app: &AppHandle) -> bool {
    let busy = request_stop(app);
    if busy {
        app.state::<State>().quit_when_done.store(true, Ordering::Relaxed);
    }
    busy
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("cover", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || responder.respond(cover(&app, request.uri())));
        })
        .setup(|app| {
            // GAMESLIM_DATA_DIR keeps settings elsewhere, for a portable copy or a test run.
            let custom = env::var_os("GAMESLIM_DATA_DIR").map(PathBuf::from);
            let previous = if custom.is_none() { Some(app.path().config_dir()?.join("GameSlim").join("gameslim.json")) } else { None };
            let dir = custom.map_or_else(|| app.path().app_data_dir(), Ok)?;
            app.manage(State {
                store: Mutex::new(Store::open(dir.join("gameslim.json"), previous.as_deref())),
                games: Mutex::default(),
                job: Mutex::default(),
                quit_when_done: AtomicBool::new(false),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![load, add_folder, forget_folder, analyze, compress, restore, stop, open_folder, set_lang])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && postpone_quit(window.app_handle())
            {
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("the app window could not be created")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event
                && postpone_quit(app)
            {
                api.prevent_exit();
            }
        });
}
