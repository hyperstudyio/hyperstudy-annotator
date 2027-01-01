//! Commands the frontend invokes: thin wrappers over `library` (import bundles, find their videos, serve layer files to
//! the viewer) and `pipeline` (run the perception CLI, whose processes run the models, and import what it makes).

use crate::error::{Error, Result};
use crate::library::{self, BundleSummary, Carryover};
use crate::pipeline::{self, GraphPreset, Pipeline};
use crate::bundle;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AppState {
    pub db: Mutex<Connection>,
    pub data_dir: PathBuf,
    /// a pipeline run in progress (one at a time: GPU nodes are exclusive); its run id once the CLI has said it
    pub running: Mutex<Option<String>>,
    /// the lab server that run is coordinated on (`perception remote run`), or None for one coordinated here: a cancel
    /// goes there, and quitting the app leaves it running there
    pub running_on: Mutex<Option<String>>,
    /// that server has said the run is started there (`remote_started`, or a run followed again): before it, the run's
    /// code and video may still be on their way, and only stopping its launcher here stops it
    pub remote_started: std::sync::atomic::AtomicBool,
    /// that run's CLI process, and a cancel that came before it started (stops it before it has named the run)
    pub control: pipeline::RunControl,
    /// the user's keys, in the system keychain; the CLI gets them in its environment (shared with the threads that read
    /// and write the keychain: never the main one, where an unlock prompt would freeze the window)
    pub keys: std::sync::Arc<crate::keys::Keys>,
    /// where uv keeps the Python and packages it fetches for the app
    pub uv_dirs: pipeline::UvDirs,
    /// setting the pipeline up on first launch (`start_setup`)
    pub setup: Mutex<SetupStatus>,
}

/// Installing the pipeline from PyPI, or upgrading it (each start), then setting a new version up (`perception setup`:
/// each step's packages and weights, once per version).
#[derive(Serialize, Clone, Debug, Default)]
pub struct SetupStatus {
    pub state: SetupState,
    /// the steps finished so far, as `perception setup` reported them (`setup.step`)
    pub steps: Vec<Value>,
    /// why it failed
    pub problem: Option<String>,
    /// what did not stop it: an upgrade that could not be checked (offline), with a version already installed
    pub notice: Option<String>,
    /// a version is installed (false after an install that failed with none: nothing can be asked of the pipeline yet)
    pub installed: bool,
}

impl SetupStatus {
    /// Before setup starts: not started, with a version installed when its command is on disk.
    pub fn at_start(dirs: &pipeline::UvDirs) -> SetupStatus {
        SetupStatus { installed: dirs.perception().is_file(), ..Default::default() }
    }
}

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SetupState {
    /// not started (a checkout from PERCEPTION_REPO is set up by its developer)
    #[default]
    Idle,
    /// installing the pipeline, or checking for a newer version: nothing can run yet
    Installing,
    /// setting a version up: the dialog can plan, a run waits
    Running,
    Done,
    Failed,
}

/// the pipeline version last set up whole (`start_setup`)
const SETUP_DONE: &str = "pipeline_setup_done";

#[derive(Serialize)]
pub struct OpenedBundle {
    summary: BundleSummary,
    manifest: Value,
    /// the imported copy's folder: the viewer loads the bundle's assets (crops) from it through the asset protocol
    bundle_dir: String,
}

/// Let the webview load this one file through the asset protocol (the scope starts empty on every launch).
fn allow_video(app: &AppHandle, path: &str) -> Result<()> {
    app.asset_protocol_scope().allow_file(path)?;
    Ok(())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Error::Bundle(e.to_string()))?
}

#[tauri::command]
pub async fn import_bundle(state: State<'_, AppState>, path: String) -> Result<BundleSummary> {
    let src = PathBuf::from(&path);
    {
        let conn = state.db.lock().unwrap();
        if let Some(id) = library::find_imported(&conn, &src)? {
            return library::get(&conn, &id); // already imported: importing again is a no-op
        }
    }
    let (data_dir, src2) = (state.data_dir.clone(), src.clone());
    let (id, manifest, dst) = blocking(move || library::prepare_import(&src2, &data_dir)).await?;
    let conn = state.db.lock().unwrap();
    library::record_import(&conn, &src, &id, &manifest, &dst)
}

#[tauri::command]
pub fn list_bundles(state: State<'_, AppState>) -> Result<Vec<BundleSummary>> {
    library::list(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn open_bundle(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<OpenedBundle> {
    let conn = state.db.lock().unwrap();
    let dir = library::bundle_dir(&conn, &id)?;
    let manifest = bundle::read_manifest(&dir)?;
    let summary = library::get(&conn, &id)?;
    if let Some(path) = &summary.video_path {
        allow_video(&app, path)?;
    }
    app.asset_protocol_scope().allow_directory(dir.join("assets"), true)?;
    Ok(OpenedBundle { summary, manifest, bundle_dir: dir.to_string_lossy().into_owned() })
}

/// Check that `path` is this bundle's video (by sha256), remember where it is, and allow the viewer to play it.
#[tauri::command]
pub async fn locate_video(app: AppHandle, state: State<'_, AppState>, id: String, path: String) -> Result<BundleSummary> {
    let expected = library::expected_video(&state.db.lock().unwrap(), &id)?;
    let (e2, p2) = (expected.clone(), PathBuf::from(&path));
    blocking(move || library::check_video(&e2, &p2)).await?;
    let conn = state.db.lock().unwrap();
    library::record_video(&conn, &expected, &path)?;
    allow_video(&app, &path)?;
    library::get(&conn, &id)
}

#[tauri::command]
pub fn read_layer(state: State<'_, AppState>, id: String, name: String) -> Result<String> {
    let dir = library::bundle_dir(&state.db.lock().unwrap(), &id)?;
    library::read_layer(&dir, &name)
}

#[tauri::command]
pub fn load_corrections(state: State<'_, AppState>, id: String) -> Result<Vec<Value>> {
    library::load_corrections(&state.db.lock().unwrap(), &id)
}

#[tauri::command]
pub fn append_corrections(state: State<'_, AppState>, id: String, ops: Vec<Value>) -> Result<usize> {
    library::append_corrections(&state.db.lock().unwrap(), &id, &ops)
}

#[tauri::command]
pub fn replace_corrections(state: State<'_, AppState>, id: String, ops: Vec<Value>) -> Result<usize> {
    library::replace_corrections(&state.db.lock().unwrap(), &id, &ops)
}

#[tauri::command]
pub fn read_bundle_file(state: State<'_, AppState>, id: String, path: String) -> Result<String> {
    let dir = library::bundle_dir(&state.db.lock().unwrap(), &id)?;
    library::read_bundle_file(&dir, &path)
}

#[derive(Serialize)]
pub struct FoundFile {
    path: String,
    text: String,
}

/// The prototype's corrections file next to the folder this bundle was imported from, if there is one.
#[tauri::command]
pub fn find_prototype_corrections(state: State<'_, AppState>, id: String) -> Result<Option<FoundFile>> {
    let source = library::source_dir(&state.db.lock().unwrap(), &id)?;
    Ok(library::prototype_corrections(&source)?.map(|(path, text)| FoundFile { path, text }))
}

#[tauri::command]
pub fn read_corrections_file(path: String) -> Result<String> {
    library::read_corrections_file(&PathBuf::from(path))
}

#[tauri::command]
pub fn write_corrections_file(path: String, text: String) -> Result<()> {
    library::write_corrections_file(&PathBuf::from(path), &text)
}

#[tauri::command]
pub fn count_versions(state: State<'_, AppState>, id: String) -> Result<usize> {
    library::count_versions(&state.db.lock().unwrap(), &id)
}

#[tauri::command]
pub fn find_version(state: State<'_, AppState>, id: String, manifest_sha256: String) -> Result<Option<BundleSummary>> {
    library::find_version(&state.db.lock().unwrap(), &id, &manifest_sha256)
}

#[tauri::command]
pub fn previous_version(state: State<'_, AppState>, id: String) -> Result<Option<BundleSummary>> {
    library::previous_version(&state.db.lock().unwrap(), &id)
}

#[tauri::command]
pub fn get_carryover(state: State<'_, AppState>, id: String) -> Result<Option<Carryover>> {
    library::get_carryover(&state.db.lock().unwrap(), &id)
}

#[tauri::command]
pub fn carry_over(state: State<'_, AppState>, id: String, from: String, ops: Vec<Value>, unmatched: Value) -> Result<usize> {
    library::carry_over(&state.db.lock().unwrap(), &id, &from, &ops, &unmatched)
}

#[tauri::command]
pub fn decline_carryover(state: State<'_, AppState>, id: String, from: String) -> Result<()> {
    library::decline_carryover(&state.db.lock().unwrap(), &id, &from)
}

#[tauri::command]
pub fn dismiss_unmatched(state: State<'_, AppState>, id: String, index: u64) -> Result<Carryover> {
    library::dismiss_unmatched(&state.db.lock().unwrap(), &id, index)
}

// --- running the perception pipeline (pipeline.rs) ---

/// The pipeline, without the keys stored in the app (what the CLI finds on its own: `pipeline_keys`): the one the app
/// installed from PyPI, or the checkout PERCEPTION_REPO names when the app was started with it (pipeline development).
fn pipeline_alone(state: &AppState) -> Result<Pipeline> {
    let uv = pipeline::bundled_uv(&std::env::current_exe()?)?;
    let mut p = match std::env::var_os("PERCEPTION_REPO") {
        Some(repo) => Pipeline::checkout(std::path::Path::new(&repo), uv)?,
        None => Pipeline::installed(&state.uv_dirs.perception(), uv)?,
    };
    p.uv_dirs = Some(state.uv_dirs.clone());
    Ok(p)
}

/// The pipeline every command runs: with the keys stored in the app in its environment.
fn pipeline(state: &AppState) -> Result<Pipeline> {
    let mut p = pipeline_alone(state)?;
    p.secrets = state.keys.for_cli();   // none if the keychain cannot be read: the Keys row says why
    Ok(p)
}

fn set_setup(app: &AppHandle, f: impl FnOnce(&mut SetupStatus)) {
    let state = app.state::<AppState>();
    let status = {
        let mut s = state.setup.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut s);
        s.clone()
    };
    let _ = app.emit("pipeline-setup", status);
}

/// In the background: install the pipeline from PyPI, or upgrade it to the newest version this app reads, then set a
/// version up that is not yet (each step's packages and weights). Run at start-up, and again when the user retries one
/// that failed; not while one is under way. A checkout (PERCEPTION_REPO) is left to its developer.
pub fn start_setup(app: AppHandle) -> Result<()> {
    if std::env::var_os("PERCEPTION_REPO").is_some() {
        return Ok(());
    }
    {
        let state = app.state::<AppState>();
        if !begin_setup(&state.setup, &state.running)? {
            return Ok(());   // one is under way
        }
        let status = state.setup.lock().unwrap_or_else(|e| e.into_inner()).clone();   // the lock released before emitting, as in set_setup
        let _ = app.emit("pipeline-setup", status);
    }
    std::thread::spawn(move || {
        let _cleared = { let app = app.clone(); pipeline::OnPanic(move || set_setup(&app, |s| if matches!(s.state, SetupState::Installing | SetupState::Running) {
            s.state = SetupState::Failed; s.problem = Some("setting the pipeline up stopped unexpectedly".into());
        })) };
        let state = app.state::<AppState>();
        let installed = (|| {
            let uv = pipeline::bundled_uv(&std::env::current_exe()?)?;
            pipeline::install_tool(&uv, &std::env::var_os("PATH").unwrap_or_default(), &state.uv_dirs, pipeline::COMPATIBLE)
        })();
        let notice = match installed {
            Ok(_) => None,
            // offline, or PyPI unreachable: the version already here still runs, and the dialog says the check failed
            Err(e) if state.uv_dirs.perception().is_file() => Some(format!("Could not check for a newer pipeline ({e}); using the one installed")),
            Err(e) => return set_setup(&app, |s| { s.state = SetupState::Failed; s.problem = Some(e.to_string()); s.installed = false; }),
        };
        set_setup(&app, |s| s.installed = true);
        let result = (|| {
            setup_version(pipeline_alone(&state)?, &state.db, &state.keys,
                || set_setup(&app, |s| { s.state = SetupState::Running; s.notice = notice.clone(); }),
                |o| if o["type"] == "setup.step" { set_setup(&app, |s| s.steps.push(o.clone())) })
        })();
        set_setup(&app, |s| match result {
            Ok(()) => { s.state = SetupState::Done; s.notice = notice; }
            Err(e) => { s.state = SetupState::Failed; s.problem = Some(e.to_string()); s.notice = notice; }
        });
    });
    Ok(())
}

/// Set up an installed version, recording it only after all steps succeed. Kept apart from Tauri so tests can
/// exercise the startup/retry path with a real child process and an isolated key store.
fn setup_version(mut p: Pipeline, db: &Mutex<Connection>, keys: &crate::keys::Keys,
                 on_start: impl FnOnce(), on_step: impl FnMut(&Value)) -> Result<()> {
    let version = p.one(&["doctor"], "doctor")?["pipeline"]["version"].as_str().unwrap_or_default().to_string();
    if library::get_setting(&db.lock().unwrap(), SETUP_DONE)?.as_deref() == Some(version.as_str()) {
        return Ok(());
    }
    on_start();
    // Model downloads need the same saved credentials as Settings checks and runs. Read on each attempt so a
    // token saved or replaced after a failed setup is used by Try again, without restarting the app.
    p.secrets = keys.for_setup();
    p.setup(on_step)?;
    library::set_setting(&db.lock().unwrap(), SETUP_DONE, &version)
}

#[tauri::command]
pub fn pipeline_setup_status(state: State<'_, AppState>) -> SetupStatus {
    state.setup.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Try a setup that failed again (it fetches only what is still missing): not during a run, whose environment an
/// upgrade or a setup would change under it.
#[tauri::command]
pub fn pipeline_setup(app: AppHandle) -> Result<()> {
    start_setup(app)
}

/// Start a run unless the pipeline is being set up or another run is under way: decided under the setup's lock and
/// then the run's, so a Try again clicked as Start run is clicked cannot slip between the check and the start (the
/// same order in begin_setup: no deadlock). `started` runs under both (the run's control is started with it).
pub fn begin_run(setup: &Mutex<SetupStatus>, running: &Mutex<Option<String>>, started: impl FnOnce()) -> Result<()> {
    let s = setup.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(s.state, SetupState::Installing | SetupState::Running) {
        return Err(Error::Bundle("the pipeline is still being set up: the run can start when it is done".into()));
    }
    let mut r = running.lock().unwrap_or_else(|e| e.into_inner());
    if r.is_some() {
        return Err(Error::Bundle("a pipeline run is already in progress".into()));
    }
    *r = Some(String::new());
    started();
    Ok(())
}

/// Start setting the pipeline up unless a run is under way (refused) or a setup already is (false): under the same two
/// locks, in the same order, as begin_run.
pub fn begin_setup(setup: &Mutex<SetupStatus>, running: &Mutex<Option<String>>) -> Result<bool> {
    let mut s = setup.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(s.state, SetupState::Installing | SetupState::Running) {
        return Ok(false);
    }
    check_no_run(running.lock().unwrap_or_else(|e| e.into_inner()).as_deref())?;
    *s = SetupStatus { state: SetupState::Installing, installed: s.installed, ..Default::default() };
    Ok(true)
}

/// Refused while a run is in progress (starting, or named).
pub fn check_no_run(running: Option<&str>) -> Result<()> {
    match running {
        Some(_) => Err(Error::Bundle("a pipeline run is in progress: set the pipeline up again when it ends".into())),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn pipeline_doctor(state: State<'_, AppState>) -> Result<Value> {
    let p = pipeline(&state)?;
    blocking(move || p.one(&["doctor"], "doctor")).await
}

/// The lab servers nodes can run on (`perception hosts list`): what each had when it was added or last checked.
#[tauri::command]
pub async fn pipeline_hosts(state: State<'_, AppState>) -> Result<Value> {
    let p = pipeline(&state)?;
    blocking(move || p.one(&["hosts", "list"], "hosts")).await
}

/// Add, check, clean or remove a lab server (`perception hosts ACTION`); the hosts after it. Adding and checking reach
/// the machine over ssh with the user's own keys (batch mode: nothing asks for a password).
#[tauri::command]
pub async fn pipeline_host(state: State<'_, AppState>, action: String, name: String, dest: Option<String>,
                           root: Option<String>, overrides: Option<pipeline::SshOverrides>) -> Result<Value> {
    let p = pipeline(&state)?;
    let args = pipeline::host_args(&action, &name, dest.as_deref(), root.as_deref(), &overrides.unwrap_or_default())?;
    let kind = if action == "probe" { "host_probe" } else { "hosts" };   // a probe adds nothing: what the destination has
    blocking(move || p.one(&args.iter().map(String::as_str).collect::<Vec<_>>(), kind)).await
}

/// The hosts ~/.ssh/config names, for the form that adds a server (read on this machine; nothing is sent).
#[tauri::command]
pub fn ssh_config_hosts() -> Vec<String> {
    let path = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".ssh/config"));
    path.and_then(|p| std::fs::read_to_string(p).ok()).map(|t| pipeline::ssh_config_hosts(&t)).unwrap_or_default()
}

/// Whether a key's provider accepts it (`perception keys check NAME`): one request that costs nothing.
#[tauri::command]
pub async fn pipeline_key_check(state: State<'_, AppState>, name: String) -> Result<Value> {
    let args = pipeline::key_check_args(&name)?;
    let p = pipeline(&state)?;
    blocking(move || p.one(&args, "key_check")).await
}

/// Whether a cloud provider could be used now (`perception cloud check [runpod]`), changing nothing.
#[tauri::command]
pub async fn pipeline_cloud_check(state: State<'_, AppState>, provider: String) -> Result<Value> {
    let args = pipeline::cloud_check_args(&provider)?;
    let p = pipeline(&state)?;
    blocking(move || p.one(&args, "cloud_check")).await
}

/// Which cloud GPU providers are offered to nodes that can use one, and at what price (`perception cloud
/// status|on|off [aws|runpod]`). Turning one on checks it can be used first: AWS through SkyPilot with the user's
/// credentials, RunPod with its API key (from the keychain, in the CLI's environment).
#[tauri::command]
pub async fn pipeline_cloud(state: State<'_, AppState>, on: Option<bool>, provider: Option<String>) -> Result<Value> {
    let args = cloud_args(on, provider.as_deref())?;
    let p = pipeline(&state)?;
    blocking(move || p.one(&args, "cloud")).await
}

/// Whether whole runs on a RunPod pod made for them may hold the keys their steps declare (`perception cloud keys
/// runpod on|off`); the providers after it.
#[tauri::command]
pub async fn pipeline_cloud_keys(state: State<'_, AppState>, on: bool) -> Result<Value> {
    let p = pipeline(&state)?;
    blocking(move || p.one(&["cloud", "keys", pipeline::POD, if on { "on" } else { "off" }], "cloud")).await
}

/// The CLI's arguments for `pipeline_cloud`: only the providers the pipeline knows reach its command line. AWS is the
/// CLI's default and is not named, so a pipeline from before RunPod (no provider argument) still turns it on and off.
pub fn cloud_args(on: Option<bool>, provider: Option<&str>) -> Result<Vec<&'static str>> {
    let action = match on { None => "status", Some(true) => "on", Some(false) => "off" };
    let provider = match provider {
        None | Some("aws") => None,
        Some("runpod") => Some("runpod"),
        Some(other) => return Err(Error::Bundle(format!("not a cloud provider the pipeline has: {other:?}"))),
    };
    Ok(std::iter::once("cloud").chain(std::iter::once(action)).chain(provider).collect())
}

/// The models the pipeline's steps use (`perception models list`): each one's step, licence, size and whether it is
/// gated (its page asks you to accept terms before it can be downloaded).
#[tauri::command]
pub async fn pipeline_models(state: State<'_, AppState>) -> Result<Value> {
    let p = pipeline_alone(&state)?;   // no keys: listing models needs none
    blocking(move || p.one(&["models", "list"], "models")).await
}

/// What `graph validate` says of GRAPH: from perception 0.1.6, `uses`, the step each of its nodes runs (Settings lists
/// the full graph's steps, not every step the pipeline has registered).
#[tauri::command]
pub async fn pipeline_graph_check(state: State<'_, AppState>, graph: String) -> Result<Value> {
    let p = pipeline_alone(&state)?;   // no keys: reading a graph needs none
    let g = p.graph(&graph)?;
    blocking(move || p.one(&["graph", "validate", &g], "graph")).await
}

// --- the user's keys (keys.rs): stored in the keychain; the web view learns only whether each is ---

#[tauri::command]
pub async fn keys_status(state: State<'_, AppState>) -> Result<Vec<crate::keys::KeyStatus>> {
    let keys = state.keys.clone();
    blocking(move || keys.status()).await
}

#[tauri::command]
pub async fn key_set(state: State<'_, AppState>, name: String, value: String) -> Result<Vec<crate::keys::KeyStatus>> {
    let keys = state.keys.clone();
    blocking(move || { keys.set(&name, &value)?; keys.status() }).await
}

#[tauri::command]
pub async fn key_remove(state: State<'_, AppState>, name: String) -> Result<Vec<crate::keys::KeyStatus>> {
    let keys = state.keys.clone();
    blocking(move || { keys.remove(&name)?; keys.status() }).await
}

/// Where the CLI finds keys on its own, without the app's (`perception keys list`: names and sources, never values),
/// so the app can say a key is already set up elsewhere; and the key files it refused.
#[tauri::command]
pub async fn pipeline_keys(state: State<'_, AppState>) -> Result<Value> {
    let p = pipeline_alone(&state)?;
    blocking(move || p.one(&["keys", "list"], "keys")).await
}

#[tauri::command]
pub async fn pipeline_graphs(state: State<'_, AppState>) -> Result<Vec<GraphPreset>> {
    let p = pipeline_alone(&state)?;   // no keys: listing graphs needs none (and reads no keychain)
    blocking(move || p.graphs()).await
}

/// The settings the user chose: node -> key -> value (`--set`).
type Settings = std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>;

/// What a run of `graph` on `video` would do: placement, cache, downloads, missing secrets and cost per node.
#[tauri::command]
pub async fn pipeline_plan(state: State<'_, AppState>, graph: String, video: String,
                           places: Option<std::collections::BTreeMap<String, String>>, settings: Option<Settings>) -> Result<Value> {
    let p = pipeline(&state)?;
    let g = p.graph(&graph)?;
    let mut args = vec!["plan".to_string(), g, "--input".into(), format!("video={video}")];
    args.extend(pipeline::place_args(&places.unwrap_or_default())?);
    args.extend(pipeline::set_args(&settings.unwrap_or_default())?);
    blocking(move || p.one(&args.iter().map(String::as_str).collect::<Vec<_>>(), "plan")).await
}

/// Start a run. Its objects arrive as `pipeline` events; when it succeeds, the bundle is exported, imported into the
/// library and its video recorded, then an `imported` event carries the bundle's summary.
#[tauri::command]
pub fn pipeline_run(app: AppHandle, state: State<'_, AppState>, graph: String, video: String,
                    uploads: Option<pipeline::Uploads>, places: Option<std::collections::BTreeMap<String, String>>,
                    only: Option<Vec<String>>, settings: Option<Settings>, max_cost_usd: Option<f64>) -> Result<()> {
    let p = pipeline(&state)?;
    let g = p.graph(&graph)?;
    // where nodes run, which run and their settings: all reach the consent re-check and the run itself
    let mut places = pipeline::place_args(&places.unwrap_or_default())?;
    places.extend(pipeline::only_args(&only.unwrap_or_default())?);
    places.extend(pipeline::set_args(&settings.unwrap_or_default())?);
    let cap = pipeline::cost_args(max_cost_usd)?;
    begin_run(&state.setup, &state.running, || state.control.start())?;
    std::thread::spawn(move || {
        let _clear = { let app = app.clone(); pipeline::OnPanic(move || clear_run(&app)) };   // a panic clears it too
        let last = match run_and_import(&app, &p, &g, &video, &uploads.unwrap_or_default(), &places, &cap) {
            Ok(last) => last,
            Err(e) => Some(serde_json::json!({"v": 1, "type": "error", "problems": [e.to_string()]})),
        };
        // cleared before the last event: once the dialog hears it, a new run may start
        clear_run(&app);
        if let Some(last) = last {
            let _ = app.emit("pipeline", last);
        }
    });
    Ok(())
}

/// Carry on, on this Mac, a run that failed or was canceled (`perception continue RUN`): the steps that finished keep
/// their results, wherever they ran, and the rest run here. Followed as `pipeline_run` follows a run, and imported
/// into the library once it succeeds. UPLOADS: what each step left was turned on to send, which the pipeline's plan of
/// the run's own graph is held to before anything runs (upload_gate).
#[tauri::command]
pub fn pipeline_continue(app: AppHandle, state: State<'_, AppState>, run: String, video: String,
                         uploads: Option<pipeline::Uploads>) -> Result<()> {
    let p = pipeline(&state)?;
    let run = pipeline::run_id(&run)?.to_string();
    let uploads = uploads.unwrap_or_default();
    begin_run(&state.setup, &state.running, || state.control.start())?;
    std::thread::spawn(move || {
        let _clear = { let app = app.clone(); pipeline::OnPanic(move || clear_run(&app)) };
        let last = match continue_and_import(&app, &p, &run, &video, &uploads) {
            Ok(last) => last,
            Err(e) => Some(serde_json::json!({"v": 1, "type": "error", "problems": [e.to_string()]})),
        };
        clear_run(&app);
        if let Some(last) = last {
            let _ = app.emit("pipeline", last);
        }
    });
    Ok(())
}

/// RUN in this machine's store, where a run is carried on from: a pod's run is brought here before its pod is deleted,
/// and one that ended on a lab server is fetched from it now (what it finished, and the replies its steps kept).
///
/// A lab server's run is fetched each time, ended here already or not: the pipeline carries a run on only as it was
/// last fetched (one started there again since is not continued here beside it), and a fetch is what says so. With
/// the server out of reach, a run that ended here is left to the pipeline to decide.
fn bring_here(state: &AppState, p: &Pipeline, run: &str) -> Result<()> {
    let here = || ended_here(run, p.one(&["status", run], "status").map_err(|e| e.to_string())).map_err(Error::Bundle).map(|s| s.is_some());
    let rec = crate::remote_runs::get(&state.db.lock().unwrap(), run)?;
    match rec {
        Some(r) if r.host != pipeline::POD && pipeline::host_name_ok(&r.host) => {
            match p.one(&["remote", "fetch", &r.host, run], "fetched") {
                Ok(_) => Ok(()),
                // not fetched: said, and with the run here it is the pipeline that decides (it refuses one that
                // was started there since it was last fetched)
                Err(e) => {
                    eprintln!("run {run} could not be fetched from {} before it is continued: {e}", r.host);
                    if here().unwrap_or(false) { Ok(()) } else { Err(e) }
                }
            }
        }
        // a pod's run is carried on only once its pod is deleted (billed until then, against a reservation in the
        // run's cap): deleted now if it is still there, which brings the run here first
        // (only a run that has ended and is here: never a cancel of one still going on its pod)
        Some(r) if r.host == pipeline::POD && here()? =>
            delete_pod(p, run).map_err(|e| Error::Bundle(format!("The run's pod could not be deleted yet: {e}"))),
        _ if here()? => Ok(()),
        _ => Err(Error::Bundle(format!("run {run} is not on this Mac, so there is nothing of it to continue"))),
    }
}

/// RUN, which failed or was canceled on another machine, has since been finished (continued, and imported): it is no
/// longer listed as failed. One still listed because its pod could not be deleted stays listed until it is (a pod
/// is billed while it exists): the listing, and Dismiss, try again.
///
/// And with it every run it carried on, back to the first (RUN continued a run that continued another): each is
/// finished by this one, whoever imported it. The database is locked for one statement at a time, never across a
/// call that locks it again (a pod's deletion is a command of its own, run with it unlocked).
fn finished_since(state: &AppState, p: &Pipeline, run: &str) {
    retire(&state.db, run, |pod| delete_pod(p, pod));
}

fn retire(db: &Mutex<rusqlite::Connection>, run: &str, delete_pod: impl Fn(&str) -> std::result::Result<(), String>) {
    // (a database error leaves a run listed that was finished: said, as nothing here can do more about it)
    let said = |what: &str, e: &dyn std::fmt::Display| eprintln!("run {run} was finished, but {what}: {e}");
    let earlier = crate::remote_runs::chain(&db.lock().unwrap(), run).unwrap_or_else(|e| { said("the runs it carried on could not be read", &e); vec![] });
    for run in std::iter::once(run.to_string()).chain(earlier) {
        let got = crate::remote_runs::get(&db.lock().unwrap(), &run);
        let r = match got {
            Ok(Some(r)) => r,
            Ok(None) => continue,
            Err(e) => { said("its record could not be read", &e); continue }
        };
        if r.state == "imported" || (r.host == pipeline::POD && r.state == "running" && delete_pod(&run).is_err()) {
            continue;
        }
        let set = crate::remote_runs::set_state(&db.lock().unwrap(), &run, "imported", None);
        if let Err(e) = set {
            said("it could not be marked so", &e);
        }
    }
}

/// How RUN ended, step by step (the pipeline's `status` of it), for Extract to show a run it did not follow to its end.
#[tauri::command]
pub async fn pipeline_run_steps(app: AppHandle, state: State<'_, AppState>, run: String) -> Result<Value> {
    let p = pipeline(&state)?;
    let run = pipeline::run_id(&run)?.to_string();
    blocking(move || {
        bring_here(&app.state::<AppState>(), &p, &run)?;
        p.one(&["status", &run], "status")
    }).await
}

fn continue_and_import(app: &AppHandle, p: &Pipeline, run: &str, video: &str, uploads: &pipeline::Uploads) -> Result<Option<Value>> {
    let state = app.state::<AppState>();
    bring_here(&state, p, run)?;
    // consent is checked here too, as for a run started here, and against what will run: the pipeline's plan of the
    // run's own graph (not of choices this page sends), and of it the steps the run still has to run, each held to
    // what it was turned on to send
    let plan = p.one(&["continue", run, "--dry-run"], "plan")?;
    if plan["run"].as_str() != Some(run) {
        return Err(Error::Bundle(format!("the pipeline answered for another run than {run}")));
    }
    let left = pipeline::steps_left(&plan)?;
    pipeline::upload_gate(&left, uploads)?;
    state.control.before_start()?;   // canceled while that ran: nothing starts
    // as a run started here: with steps left on other machines, the Mac does not idle to sleep until the run ends
    let mut awake = pipeline::AwakeForRun::new(pipeline::remote_places(&left));
    // (no --allow-downloads: `continue` takes none. In the pipeline that flag gates only the plan `run` makes before
    // it starts; nothing at run time reads it, and a continued run's steps fetch the weights they lack as its first
    // steps did)
    let args: &[&str] = if uploads.is_empty() { &["continue", run] } else { &["continue", run, "--allow-uploads"] };
    let outcome = p.run_to_end_with(args, |pid| {
        if state.control.spawned(pid) {
            let _ = pipeline::stop_process(pid);
        }
    }, |o| {
        if o["type"] == "run.created" {
            if let Some(id) = o["run"].as_str().and_then(|r| pipeline::run_id(r).ok()) {
                *state.running.lock().unwrap() = Some(id.to_string());
            }
        }
        awake.see(o);
        let _ = app.emit("pipeline", o);
    })?;
    drop(awake);   // the run has ended: its export and import are this Mac's alone
    let Some((run, status)) = outcome else { return Ok(None) };   // refused: its objects said why
    let run = pipeline::run_id(&run)?.to_string();
    if status != "succeeded" {
        return Ok(None);
    }
    let imported = into_library(&state, &run, video, |out| {
        let exported = p.one(&["export", &run, "--output", &out.to_string_lossy()], "exported")?;
        exported["path"].as_str().map(String::from).ok_or_else(|| Error::Bundle("the pipeline exported no path".into()))
    })?;
    finished_since(&state, p, &run);
    Ok(Some(imported))
}

fn clear_run(app: &AppHandle) {
    let state = app.state::<AppState>();
    *state.running_on.lock().unwrap_or_else(|e| e.into_inner()) = None;
    state.remote_started.store(false, std::sync::atomic::Ordering::SeqCst);
    *state.running.lock().unwrap_or_else(|e| e.into_inner()) = None;
    state.control.clear();
}

/// Cancel only the run in progress (a stale dialog must not cancel another).
pub fn check_cancel(running: Option<&str>, run: &str) -> Result<()> {
    if !run.is_empty() && running == Some(run) { Ok(()) } else { Err(Error::Bundle(format!("run {run:?} is not the one in progress"))) }
}

/// The run, then its import; the final `imported` event, for the caller to send once the run is no longer in progress.
fn run_and_import(app: &AppHandle, p: &Pipeline, graph: &str, video: &str,
                  uploads: &pipeline::Uploads, places: &[String], cap: &[String]) -> Result<Option<Value>> {
    let state = app.state::<AppState>();
    let input = format!("video={video}");
    // consent is checked here too, against a fresh plan of what is about to run, not only in the dialog
    let places: Vec<&str> = places.iter().map(String::as_str).collect();
    let plan_args = [&["plan", graph, "--input", &input][..], &places].concat();
    let plan = p.one(&plan_args, "plan")?;
    pipeline::upload_gate(&plan, uploads)?;
    state.control.before_start()?;   // canceled while that plan ran: nothing starts
    // with nodes on other machines, the Mac does not idle to sleep until the run ends (a remote node out of touch with
    // it for 600 s is ended)
    let mut awake = pipeline::AwakeForRun::new(pipeline::remote_places(&plan));
    // models download as part of running the features chosen (their details list them)
    let cap: Vec<&str> = cap.iter().map(String::as_str).collect();
    let mut args = [&["run", graph, "--input", &input, "--allow-downloads"][..], &places, &cap].concat();
    // anything agreed (a node on another machine may send inputs that hold none of the kinds): the upload gate above
    // held the fresh plan to exactly this
    if !uploads.is_empty() {
        args.push("--allow-uploads");
    }
    let outcome = p.run_to_end_with(&args, |pid| {
        if state.control.spawned(pid) {   // canceled between the consent check and now: stop what just started
            let _ = pipeline::stop_process(pid);
        }
    }, |o| {
        if o["type"] == "run.created" {   // only an id in the CLI's form stands for the run in progress
            if let Some(id) = o["run"].as_str().and_then(|r| pipeline::run_id(r).ok()) {
                *state.running.lock().unwrap() = Some(id.to_string());
            }
        }
        awake.see(o);
        let _ = app.emit("pipeline", o);
    })?;
    drop(awake);   // the run has ended: its export and import are this Mac's alone
    let Some((run, status)) = outcome else { return Ok(None) };   // refused: its objects said why
    let run = pipeline::run_id(&run)?.to_string();   // it names a folder this function deletes
    if status != "succeeded" {
        return Ok(None);   // its events said what failed
    }

    let imported = into_library(&state, &run, video, |out| {
        let exported = p.one(&["export", &run, "--output", &out.to_string_lossy()], "exported")?;
        exported["path"].as_str().map(String::from).ok_or_else(|| Error::Bundle("the pipeline exported no path".into()))
    })?;
    Ok(Some(imported))
}

/// The run's bundle, written by `make` into a folder of its own under exports/ (it says where), imported into the
/// library, and its video recorded: the `imported` event. The folder is removed after, whatever happened.
fn into_library(state: &AppState, run: &str, video: &str, make: impl FnOnce(&std::path::Path) -> Result<String>) -> Result<Value> {
    let run = pipeline::run_id(run)?;   // it names a folder this function deletes
    let out = state.data_dir.join("exports").join(run);
    let imported = (|| {
        let path = make(&out)?;
        let path = pipeline::inside(std::path::Path::new(&path), &out)?;   // where it was asked, so it is removed below
        library::import_dir(&state.db, &path, &state.data_dir)
    })();
    if out.exists() {
        std::fs::remove_dir_all(&out)?;   // the library holds its own copy (or the import failed): frames and crops go
    }
    let summary = imported?;
    let conn = state.db.lock().unwrap();
    // the bundle names the video it was made from: the file there is recorded as its video only if it still is that one
    // (moved or changed during a long run elsewhere, it is located again when the bundle opens); the import stands
    match library::check_video(&summary.video_sha256, std::path::Path::new(video)) {
        Ok(()) => library::record_video(&conn, &summary.video_sha256, video)?,
        Err(e) => eprintln!("run {run}: {video} not recorded as its video: {e}"),
    }
    let summary = library::get(&conn, &summary.id)?;
    Ok(serde_json::json!({"v": 1, "type": "imported", "run": run, "bundle": summary}))
}

// --- whole runs on a lab server, or a RunPod pod made for the run (`perception remote run`): Extract's Run on ------

/// `remote run HOST GRAPH` for a video, with the features, settings and cap chosen: every step there, so no place is
/// given (the host picks each, as `plan` does here). Running there is consent for HOST to hold the video and what every
/// step makes (`--allow-uploads`), which Extract shows beside Start run. HOST `runpod` is a pod made for the run.
fn remote_run_args(p: &Pipeline, host: &str, graph: &str, video: &str, only: &[String], settings: &Settings,
                   max_cost_usd: Option<f64>) -> Result<Vec<String>> {
    if host != pipeline::POD && !pipeline::host_name_ok(host) {
        return Err(Error::Bundle(format!("not a lab server's name: {host:?}")));
    }
    let mut args = vec!["remote".to_string(), "run".into(), host.to_string(), p.graph(graph)?, "--input".into(),
                        format!("video={video}"), "--allow-uploads".into()];
    args.extend(pipeline::only_args(only)?);
    args.extend(pipeline::set_args(settings)?);
    args.extend(pipeline::cost_args(max_cost_usd)?);
    Ok(args)
}

/// What a run on HOST would send it and why it would not start (`remote run --dry-run`: the `remote_plan` object).
#[tauri::command]
pub async fn pipeline_remote_plan(state: State<'_, AppState>, graph: String, video: String, host: String, only: Option<Vec<String>>,
                                  settings: Option<Settings>, max_cost_usd: Option<f64>) -> Result<Value> {
    let p = pipeline(&state)?;
    let args = remote_run_args(&p, &host, &graph, &video, &only.unwrap_or_default(), &settings.unwrap_or_default(), max_cost_usd)?;
    blocking(move || {
        let mut args = if host == pipeline::POD { with_pod_reserve(&p, args, None)? } else { args };
        args.push("--dry-run".into());
        p.one(&args.iter().map(String::as_str).collect::<Vec<_>>(), "remote_plan")
    }).await
}

/// `remote continue HOST RUN`: a new run on HOST (a lab server, or a new pod) that carries on one this Mac's store has,
/// given its finished steps. Consent for HOST to hold the video and what the steps made and make, as for a run there.
fn remote_continue_args(host: &str, run: &str, max_cost_usd: Option<f64>) -> Result<Vec<String>> {
    if host != pipeline::POD && !pipeline::host_name_ok(host) {
        return Err(Error::Bundle(format!("not a lab server's name: {host:?}")));
    }
    let mut args = vec!["remote".to_string(), "continue".into(), host.to_string(), pipeline::run_id(run)?.to_string(),
                        "--allow-uploads".into()];
    args.extend(pipeline::cost_args(max_cost_usd)?);
    Ok(args)
}

/// What carrying RUN on at HOST would send it, which steps are done, and why it would not start (its dry run).
#[tauri::command]
pub async fn pipeline_remote_continue_plan(app: AppHandle, state: State<'_, AppState>, run: String, host: String, max_cost_usd: Option<f64>) -> Result<Value> {
    let p = pipeline(&state)?;
    let args = remote_continue_args(&host, &run, max_cost_usd)?;
    blocking(move || {
        bring_here(&app.state::<AppState>(), &p, &run)?;
        let mut args = if host == pipeline::POD { with_pod_reserve(&p, args, None)? } else { args };
        args.push("--dry-run".into());
        p.one(&args.iter().map(String::as_str).collect::<Vec<_>>(), "remote_plan")
    }).await
}

/// Carry RUN on at HOST and follow it, as `pipeline_remote_run` starts and follows a run there: recorded before it is
/// started, fetched and imported once it succeeds. CHOICES: what the run it carries on was started with (its graph,
/// features and settings), for the record a later look shows it by.
#[tauri::command]
pub fn pipeline_remote_continue(app: AppHandle, state: State<'_, AppState>, run: String, video: String, host: String,
                                agreed: Vec<String>, uploads: Option<pipeline::Uploads>, choices: Value,
                                max_cost_usd: Option<f64>, pod_reserved_usd: Option<f64>) -> Result<()> {
    let p = pipeline(&state)?;
    let args = remote_continue_args(&host, &run, max_cost_usd)?;
    // the new run's record says which run it carries on: whoever imports it (this follower, or a later look at the
    // runs on other machines) finishes that one with it, and meanwhile it is not listed as a run to continue
    let mut choices = choices;
    match choices.as_object_mut() {
        Some(c) => {
            c.insert("continues".into(), pipeline::run_id(&run)?.into());
            // the consent on record is what this start is held to (remote_gate, below), not what the page says was
            // chosen: a later Continue of this run reads it as what was agreed
            c.insert("uploads".into(), serde_json::to_value(uploads.clone().unwrap_or_default()).map_err(|e| Error::Bundle(e.to_string()))?);
        }
        None => return Err(Error::Bundle("Extract did not say what the run was started with".into())),
    }
    begin_run(&state.setup, &state.running, || state.control.start())?;
    *state.running_on.lock().unwrap() = Some(host.clone());
    std::thread::spawn(move || {
        let _clear = { let app = app.clone(); pipeline::OnPanic(move || clear_run(&app)) };
        let last = bring_here(&app.state::<AppState>(), &p, &run)
            .and_then(|()| remote_run_and_import(&app, &p, &args, &host, &video, &agreed, &uploads.unwrap_or_default(), &choices, pod_reserved_usd))
            .unwrap_or_else(|e| Some(serde_json::json!({"v": 1, "type": "error", "problems": [e.to_string()]})));
        clear_run(&app);
        if let Some(last) = last {
            let _ = app.emit("pipeline", last);
        }
    });
    Ok(())
}

/// A run on a pod made for it, its cap raised by what the pod reserves (its hourly price for its whole deadline, which
/// the pipeline works out from the video's length), as a cloud GPU for one step raises it (spendingCap): the API steps
/// keep the cap they would have here (the graph's, or the user's own limit: the page sends whichever, apiLimit.ts).
/// Read from a dry run, which says the reservation whatever the cap.
/// SHOWN: the reservation Extract showed, which a run's start may not exceed (planning has none yet).
fn with_pod_reserve(p: &Pipeline, args: Vec<String>, shown: Option<f64>) -> Result<Vec<String>> {
    let rp = p.one(&[args.iter().map(String::as_str).collect::<Vec<_>>(), vec!["--dry-run"]].concat(), "remote_plan")?;
    pod_args(args, &rp, shown)
}

/// ARGS with the cap its dry run's PLAN said raised by the pod's reservation; as they were if it said no cap, or no pod
/// (RunPod is off here: the dry run with these args says why). A reservation above SHOWN (a GPU's price, or the deadline,
/// changed since Extract planned) is not agreed to: refused, to be planned again, as the cap is held to what was shown.
pub fn pod_args(mut args: Vec<String>, plan: &Value, shown: Option<f64>) -> Result<Vec<String>> {
    let reserved = plan["pod"]["reserved_usd"].as_f64();
    if let (Some(r), Some(s)) = (reserved, shown) {
        if pod_cap(0.0, r) > pod_cap(0.0, s) {
            return Err(Error::Bundle(format!("The pod would now reserve up to ${:.2}, more than the ${:.2} shown: plan again", pod_cap(0.0, r), pod_cap(0.0, s))));
        }
    }
    let (Some(cap), Some(reserved)) = (plan["max_cost_usd"].as_f64(), reserved) else {
        return Ok(args);
    };
    if let Some(i) = args.iter().position(|a| a == "--max-cost-usd") {
        args.drain(i..i + 2);
    }
    args.extend(pipeline::cost_args(Some(pod_cap(cap, reserved)))?);
    Ok(args)
}

/// The run's cap and a pod's reservation, up to the cent: never below what the pod reserves.
pub fn pod_cap(cap: f64, reserved: f64) -> f64 {
    ((cap + reserved) * 100.0 - 1e-9).ceil() / 100.0
}

/// A run's id, as the pipeline makes them (scheduler.RUN_ID): the app names a run on a lab server itself, so it is
/// recorded before anything is sent and no run there is one the app does not know.
fn new_run_id() -> String {
    format!("{}-{}", chrono::Utc::now().format("%Y%m%d-%H%M%S"), &uuid::Uuid::new_v4().simple().to_string()[..6])
}

/// Start a run coordinated on HOST and follow it, as `pipeline_run` does one here: its objects arrive as `pipeline`
/// events, and once it succeeds there it is fetched and imported (`imported`). It is recorded (`remote_runs`) before it
/// is started, under an id the app gives it, so a run that goes on there after the app closes is fetched when it opens
/// again. `agreed`: the kinds of data Extract showed HOST would hold; `uploads`: what each API step was turned on to
/// send (as for a run here). Both are checked against a fresh dry run (`remote_gate`).
#[tauri::command]
pub fn pipeline_remote_run(app: AppHandle, state: State<'_, AppState>, graph: String, video: String, host: String,
                           agreed: Vec<String>, uploads: Option<pipeline::Uploads>, only: Option<Vec<String>>,
                           settings: Option<Settings>, max_cost_usd: Option<f64>, pod_reserved_usd: Option<f64>) -> Result<()> {
    let p = pipeline(&state)?;
    let (only, settings) = (only.unwrap_or_default(), settings.unwrap_or_default());
    let args = remote_run_args(&p, &host, &graph, &video, &only, &settings, max_cost_usd)?;
    // (`uploads`: what each step was turned on to send, so a run continued after the app was closed keeps to it)
    let choices = serde_json::json!({"graph": graph, "only": only, "settings": settings, "max_cost_usd": max_cost_usd, "uploads": uploads});
    begin_run(&state.setup, &state.running, || state.control.start())?;
    *state.running_on.lock().unwrap() = Some(host.clone());
    std::thread::spawn(move || {
        let _clear = { let app = app.clone(); pipeline::OnPanic(move || clear_run(&app)) };
        let last = remote_run_and_import(&app, &p, &args, &host, &video, &agreed, &uploads.unwrap_or_default(), &choices, pod_reserved_usd)
            .unwrap_or_else(|e| Some(serde_json::json!({"v": 1, "type": "error", "problems": [e.to_string()]})));
        clear_run(&app);
        if let Some(last) = last {
            let _ = app.emit("pipeline", last);
        }
    });
    Ok(())
}

fn remote_run_and_import(app: &AppHandle, p: &Pipeline, args: &[String], host: &str, video: &str, agreed: &[String],
                         uploads: &pipeline::Uploads, choices: &Value, pod_reserved_usd: Option<f64>) -> Result<Option<Value>> {
    let state = app.state::<AppState>();
    let args = if host == pipeline::POD {
        let shown = pod_reserved_usd.ok_or_else(|| Error::Bundle("Extract did not say what the pod reserves: plan again".into()))?;
        with_pod_reserve(p, args.to_vec(), Some(shown))?
    } else { args.to_vec() };
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // consent checked again against a fresh dry run of what is about to start there, not only on Extract
    let rp = p.one(&[&args[..], &["--dry-run"]].concat(), "remote_plan")?;
    pipeline::remote_gate(&rp, host, agreed, uploads)?;
    state.control.before_start()?;   // canceled while that ran: nothing starts
    let run = new_run_id();
    crate::remote_runs::record(&state.db.lock().unwrap(), &run, host, video, choices)?;   // known before anything is sent
    *state.running.lock().unwrap() = Some(run.clone());
    let mut said = Vec::<String>::new();
    let followed = p.run_to_end_with(&[&args[..], &["--allow-downloads", "--run-id", &run]].concat(), |pid| {
        if state.control.spawned(pid) {
            let _ = pipeline::stop_process(pid);
        }
    }, |o| { follow(&app, &state, o, &mut said); });
    ended(&state, p, &run, host, video, followed, said)
}

/// One object of a run being followed there: passed on to the page, and noted (that it has started there; why not).
fn follow(app: &AppHandle, state: &AppState, o: &Value, said: &mut Vec<String>) {
    if o["type"] == "remote_started" {
        state.remote_started.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    if o["type"] == "error" || (o["type"] == "remote_plan" && o["ok"] == false) {
        said.push(pipeline::problems(o));
    }
    let _ = app.emit("pipeline", o);
}

/// What a run refused there is recorded as: `failed`, listed with why. But a run that was to carry another on and
/// never started there is put away: there is nothing of it to show or continue, and listed it would stand in the list
/// for the run it was to carry on (remote_runs::open), which is the one to continue (the page says why it was refused).
fn refused_state(started_there: bool, carries_a_run_on: bool) -> &'static str {
    if carries_a_run_on && !started_there { "dismissed" } else { "failed" }
}

/// How following a run there ended: fetched and imported once it succeeded (finish_remote); refused there, or its
/// coordinator gone, recorded failed with why; its follower here stopped (a cancel before it started there, the app
/// quitting, a crash) canceled if the cancel recorded it so, else left running for the next look there to find.
fn ended(state: &AppState, p: &Pipeline, run: &str, host: &str, video: &str, followed: Result<Option<(String, String)>>,
         said: Vec<String>) -> Result<Option<Value>> {
    match followed {
        Ok(Some((_, status))) => finish_remote(state, p, run, host, video, &status),
        Ok(None) => {
            let why = said.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("; ");
            if host == pipeline::POD {
                // started there, the run may go on on its pod (its follower lost it, as SSH can be): kept listed, for the
                // listing to look at it there (seen_there), never its pod deleted with it
                if state.remote_started.load(std::sync::atomic::Ordering::SeqCst) {
                    crate::remote_runs::set_state(&state.db.lock().unwrap(), run, "running", Some(&why))?;
                    return Ok(None);
                }
                // refused before it started: a pod made for it is deleted, or the run kept listed to try again
                if let Err(e) = delete_pod(p, run) {
                    crate::remote_runs::set_state(&state.db.lock().unwrap(), run, "running", Some(&format!("{why}; its pod could not be deleted yet: {e}")))?;
                    return Ok(None);
                }
            }
            let carries = crate::remote_runs::continues(&state.db.lock().unwrap(), run)?.is_some();
            let now = refused_state(state.remote_started.load(std::sync::atomic::Ordering::SeqCst), carries);
            crate::remote_runs::set_state(&state.db.lock().unwrap(), run, now, Some(&why))?;
            Ok(None)
        }
        Err(e) => match crate::remote_runs::get(&state.db.lock().unwrap(), run)? {
            Some(r) if r.state == "canceled" => Ok(Some(serde_json::json!({"v": 1, "type": "run.finished", "run": run, "status": "canceled"}))),
            _ => Err(e),
        },
    }
}

/// A run that has ended on HOST: fetched and imported when it succeeded, by whichever caller claims it (the page
/// following it, or the listing of runs: never both), recorded `imported`; a fetch or import that fails is left to be
/// tried again (`running`, with why). Otherwise recorded as it ended. The `imported` event, if this caller made one.
fn finish_remote(state: &AppState, p: &Pipeline, run: &str, host: &str, video: &str, status: &str) -> Result<Option<Value>> {
    let run = pipeline::run_id(run)?;
    let set = |s: &str, why: Option<&str>| crate::remote_runs::set_state(&state.db.lock().unwrap(), run, s, why);
    match status {
        "succeeded" => {
            if !crate::remote_runs::claim(&state.db.lock().unwrap(), run)? {
                return Ok(None);   // being imported already (its `remote` event says when)
            }
            let imported = into_library(state, run, video, |out| {
                let out = out.to_string_lossy();
                // a pod's run followed to its end is in this machine's store already, and its pod deleted: exported here
                let here = host == pipeline::POD
                    && ended_here(run, p.one(&["status", run], "status").map_err(|e| e.to_string())).map_err(Error::Bundle)?.is_some();
                if here {
                    let got = p.one(&["export", run, "--output", &out], "exported")?;
                    return got["path"].as_str().map(String::from).ok_or_else(|| Error::Bundle("the pipeline exported no bundle".into()));
                }
                // fetched from there (from a pod: imported here, then the pod deleted)
                let got = p.one(&["remote", "fetch", host, run, "--output", &out], "fetched")?;
                got["path"].as_str().map(String::from).ok_or_else(|| Error::Bundle(format!(
                    "{} made no bundle: {}", pipeline::machine_title(host), got["bundle_problem"].as_str().unwrap_or("the run did not succeed"))))
            });
            match imported {
                Ok(v) => {
                    set("imported", None)?;
                    // the run it carried on is finished with it, whoever imported it
                    finished_since(state, p, run);
                    Ok(Some(v))
                }
                Err(e) => { set("running", Some(&format!("Finished on {}; not imported yet: {e}", pipeline::machine_title(host))))?; Err(e) }
            }
        }
        ended => {
            let (now, why) = if ended == "canceled" { ("canceled", None) }
                             else { ("failed", Some(format!("The run failed on {}", pipeline::machine_title(host)))) };
            // a pod lingers after its run for a fetch, billed: deleted now (by its follower already, if it had one); one
            // that cannot be yet stays listed, so the next look deletes it again
            if host == pipeline::POD {
                if let Err(e) = delete_pod(p, run) {
                    set("running", Some(&format!("It ended ({ended}) on RunPod; its pod could not be deleted yet: {e}")))?;
                    return Ok(None);
                }
            }
            set(now, why.as_deref())?;
            Ok(None)
        }
    }
}

/// What a look at a run on another machine says of it.
#[derive(Debug, PartialEq)]
pub enum Seen {
    /// ended there, as this status: fetched and imported, or recorded as it ended (finish_remote)
    Ended(String),
    /// still running there: how far it is
    Going { done: usize, total: usize },
    /// it cannot end there: recorded failed, with why
    Failed(String),
    /// a pod's run that cannot end there, its pod perhaps still billed: canceled, which deletes it (pod_lost)
    PodLost(&'static str),
    /// not reached now: why
    Unreachable(String),
}

/// A run on HOST as its `remote status` says (or why that failed, as the pipeline's error says it).
pub fn seen_there(host: &str, run: &str, status: std::result::Result<Value, String>) -> Seen {
    let pod = host == pipeline::POD;
    match status {
        Ok(s) => match s["status"].as_str().unwrap_or("running") {
            "running" if s["coordinator"] == "gone" =>
                if pod { Seen::PodLost("It stopped on its pod") } else { Seen::Failed(format!("It stopped on {host} (the server restarted?)")) },
            "running" => {
                let tasks = s["tasks"].as_array().cloned().unwrap_or_default();
                let done = tasks.iter().filter(|t| matches!(t["state"].as_str(), Some("succeeded" | "cached"))).count();
                Seen::Going { done, total: tasks.len() }
            }
            ended => Seen::Ended(ended.to_string()),
        },
        // never started: its pod may still be there, billed
        Err(e) if pod && e.contains("pod failed to start") => Seen::PodLost("Its pod failed to start"),
        // its pod went with its results (deleted, or removed itself at the end of its linger window), or never was
        Err(e) if pod && pod_gone(&e) =>
            Seen::Failed(e.trim_start_matches("the pipeline failed: ").to_string()),
        Err(e) if e.contains(&format!("no run {run} on this host")) =>
            if pod { Seen::PodLost("Its pod has no record of it") }
            else { Seen::Failed(format!("{host} has no record of it: it did not start there, or was removed after the server's keep days")) },
        Err(e) => Seen::Unreachable(e),
    }
}

/// How a pod's run ended, as this machine's own `status` of it says (its follower fetched it here, then deleted the
/// pod): Some, ended; None, not in this store (`no run RUN`: still on its pod, which is asked). Any other failure is
/// an error: the pod, deleted after the fetch, could not say better, and would have the run taken for lost.
pub fn ended_here(run: &str, status: std::result::Result<Value, String>) -> std::result::Result<Option<String>, String> {
    match status {
        Ok(s) => Ok(s["status"].as_str().filter(|s| *s != "running").map(String::from)),
        Err(e) if e.trim_end().ends_with(&format!("no run {run}")) => Ok(None),
        Err(e) => Err(e),
    }
}

/// A pod whose run can no longer end there (its coordinator gone, or the run not on it): canceled, which imports what
/// it has and deletes the pod (`remote cancel runpod`), so it does not wait out its deadline. Why the run failed; or,
/// the pod not deleted, why the run is still listed (each look tries again).
fn pod_lost(p: &Pipeline, run: &str, what: &str) -> std::result::Result<String, String> {
    delete_pod(p, run).map(|()| format!("{what}; its pod was deleted")).map_err(|e| format!("{what}; its pod could not be deleted yet: {e}"))
}

/// Follow again a run this app started on a lab server (after the app was closed while it went on), as
/// `pipeline_remote_run` follows one it starts: its objects as `pipeline` events, then fetched and imported.
#[tauri::command]
pub fn pipeline_remote_attach(app: AppHandle, state: State<'_, AppState>, run: String) -> Result<()> {
    let p = pipeline(&state)?;
    let rec = crate::remote_runs::get(&state.db.lock().unwrap(), pipeline::run_id(&run)?)?
        .filter(|r| r.state == "running")
        .ok_or_else(|| Error::Bundle(format!("run {run} is not one this app started that is still running")))?;
    begin_run(&state.setup, &state.running, || state.control.start())?;
    *state.running.lock().unwrap() = Some(rec.run.clone());   // named already: Cancel reaches it there at once
    *state.running_on.lock().unwrap() = Some(rec.host.clone());
    state.remote_started.store(true, std::sync::atomic::Ordering::SeqCst);
    std::thread::spawn(move || {
        let _clear = { let app = app.clone(); pipeline::OnPanic(move || clear_run(&app)) };
        let state = app.state::<AppState>();
        let mut said = Vec::<String>::new();
        let followed = p.run_to_end_with(&["remote", "attach", &rec.host, &rec.run], |pid| {
            if state.control.spawned(pid) {
                let _ = pipeline::stop_process(pid);
            }
        }, |o| { follow(&app, &state, o, &mut said); });
        let last = ended(&state, &p, &rec.run, &rec.host, &rec.video, followed, said)
            .unwrap_or_else(|e| Some(serde_json::json!({"v": 1, "type": "error", "problems": [e.to_string()]})));
        clear_run(&app);
        if let Some(last) = last {
            let _ = app.emit("pipeline", last);
        }
    });
    Ok(())
}

/// The runs this app started on lab servers that are not imported, each as it is there now: one that has ended is
/// fetched and imported (each import as a `remote` event: `imported`, with the bundle), one still running says how far
/// it is (`done` of `total` steps), one that cannot be reached says why (`unreachable`), one the server has no record of
/// (it never started there, or the server removed it after its keep days) is failed. The run being followed is left to
/// its follower (and a run both reach is imported once: finish_remote's claim).
#[tauri::command]
pub async fn pipeline_remote_runs(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<Value>> {
    let p = pipeline(&state)?;
    blocking(move || {
        let state = app.state::<AppState>();
        let open = crate::remote_runs::open(&state.db.lock().unwrap())?;
        let mut out = Vec::new();
        for r in open {
            // as it is now, not as it was when the list was read: an earlier row's import may have finished this one
            // (a run it carried on), and what was read then would list it again as failed
            let now = crate::remote_runs::get(&state.db.lock().unwrap(), &r.run)?;
            let Some(r) = now.filter(|n| matches!(n.state.as_str(), "running" | "importing" | "failed")) else { continue };
            let followed = state.running.lock().unwrap().as_deref() == Some(r.run.as_str());
            let mut row = serde_json::to_value(&r).map_err(|e| Error::Bundle(e.to_string()))?;
            let seen = if r.state != "running" || followed { None }
                // a pod's run that ended while its follower here was stopped after its fetch: in this store, its pod gone
                else {
                    let here = if r.host == pipeline::POD { ended_here(&r.run, p.one(&["status", &r.run], "status").map_err(|e| e.to_string())) } else { Ok(None) };
                    Some(match here {
                        Ok(Some(status)) => Seen::Ended(status),
                        Ok(None) => seen_there(&r.host, &r.run, p.one(&["remote", "status", &r.host, &r.run], "status").map_err(|e| e.to_string())),
                        Err(e) => Seen::Unreachable(e),   // this machine's own store could not say: asked again next time
                    })
                };
            let failed = |why: String, row: &mut Value| -> Result<()> {
                crate::remote_runs::set_state(&state.db.lock().unwrap(), &r.run, "failed", Some(&why))?;
                row["state"] = "failed".into();
                row["problem"] = why.into();
                Ok(())
            };
            match seen {
                None => {}
                Some(Seen::Ended(status)) => {
                    match finish_remote(&state, &p, &r.run, &r.host, &r.video, &status) {
                        Ok(Some(imported)) => { let _ = app.emit("remote", &imported); }
                        Ok(None) => {}
                        Err(e) => eprintln!("run {} on {}: {e}", r.run, r.host),
                    }
                    match crate::remote_runs::get(&state.db.lock().unwrap(), &r.run)? {
                        Some(now) if matches!(now.state.as_str(), "failed" | "running" | "importing") =>
                            row = serde_json::to_value(&now).map_err(|e| Error::Bundle(e.to_string()))?,
                        _ => continue,   // imported or canceled: no longer listed
                    }
                }
                Some(Seen::Going { done, total }) => {
                    if r.problem.is_some() {   // going after all (its follower had lost it): why no longer holds
                        crate::remote_runs::set_state(&state.db.lock().unwrap(), &r.run, "running", None)?;
                        row["problem"] = Value::Null;
                    }
                    row["done"] = done.into(); row["total"] = total.into();
                }
                Some(Seen::Failed(why)) => failed(why, &mut row)?,
                // a pod not deleted (RunPod not reached) is still billed: the run stays listed, and the next look
                // deletes it again
                Some(Seen::PodLost(what)) => match pod_lost(&p, &r.run, what) {
                    Ok(why) => failed(why, &mut row)?,
                    Err(why) => {
                        crate::remote_runs::set_state(&state.db.lock().unwrap(), &r.run, "running", Some(&why))?;
                        row["problem"] = why.into();
                    }
                },
                Some(Seen::Unreachable(why)) => row["unreachable"] = why.into(),
            }
            if followed {
                row["followed"] = true.into();
            }
            out.push(row);
        }
        Ok(out)
    }).await
}

/// Put away a run that failed on a lab server, or one that finished there and could not be imported: no longer listed
/// on Extract. A pod's run not failed (its pod perhaps still there, billed) has its pod deleted first, and is kept, with
/// why, if that fails: nothing would look at it again.
#[tauri::command]
pub async fn pipeline_remote_dismiss(state: State<'_, AppState>, run: String) -> Result<()> {
    let rec = crate::remote_runs::get(&state.db.lock().unwrap(), pipeline::run_id(&run)?)?;
    let r = match rec {
        Some(r) if r.state == "failed" || (r.state == "running" && r.problem.is_some()) => r,
        _ => return Err(Error::Bundle(format!("run {run} is not a failed run to put away"))),
    };
    if r.host == pipeline::POD && r.state == "running" {
        let p = pipeline(&state)?;
        let id = r.run.clone();
        if let Err(e) = blocking(move || Ok(delete_pod(&p, &id))).await? {
            return Err(Error::Bundle(format!("Its pod could not be deleted, so the run is kept: {e}. RunPod's console can delete it.")));
        }
    }
    crate::remote_runs::set_state(&state.db.lock().unwrap(), &r.run, "dismissed", r.problem.as_deref())
}

/// Delete the pod a run on RunPod has, if it still has one (`remote cancel runpod`): Ok once it is gone, by this or
/// before; why not, if RunPod could not be reached.
fn delete_pod(p: &Pipeline, run: &str) -> std::result::Result<(), String> {
    match p.one(&["remote", "cancel", pipeline::POD, run], "canceled").map_err(|e| e.to_string()) {
        Err(e) if !pod_gone(&e) => Err(e),
        _ => Ok(()),
    }
}

/// Whether the pipeline's error says a run's pod is gone already (deleted, removed itself, or never made here).
pub fn pod_gone(e: &str) -> bool {
    ["pod was deleted", "pod removed itself", "made no RunPod pod"].iter().any(|w| e.contains(w))
}

/// Cancel the run in progress: through `perception cancel` once the CLI has named it, else by stopping its process
/// (it has not started a node yet: an environment sync, or the coordinator starting). A run on a lab server is canceled
/// there (`perception remote cancel`) once it has started there; before that (its code and video on their way) its
/// launcher here is stopped, it is recorded canceled, and whatever of it reached the server is canceled there too.
#[tauri::command]
pub async fn pipeline_cancel(state: State<'_, AppState>, run: Option<String>) -> Result<()> {
    let named = state.running.lock().unwrap().clone().filter(|r| !r.is_empty());
    let on = state.running_on.lock().unwrap().clone();   // the guards are not held across an await
    let Some(run) = run.or(named) else {
        return match state.control.cancel() {
            pipeline::Cancel::Stop(pid) => pipeline::stop_process(pid),
            pipeline::Cancel::WillNotStart => Ok(()),
            pipeline::Cancel::Nothing => Err(Error::Bundle("no pipeline run is in progress".into())),
        };
    };
    check_cancel(state.running.lock().unwrap().as_deref(), &run)?;
    let p = pipeline(&state)?;
    let Some(host) = on else {
        return blocking(move || p.one(&["cancel", &run], "canceled").map(|_| ())).await;
    };
    if state.remote_started.load(std::sync::atomic::Ordering::SeqCst) {
        return blocking(move || p.one(&["remote", "cancel", &host, &run], "canceled").map(|_| ())).await;
    }
    crate::remote_runs::set_state(&state.db.lock().unwrap(), &run, "canceled", None)?;
    if let pipeline::Cancel::Stop(pid) = state.control.cancel() {
        pipeline::stop_process(pid)?;
    }
    // it may have reached the server just now: canceled there too ("no run" there: nothing reached it). A pod is made
    // before the run starts on it: deleted, or (RunPod not reached) the run kept listed, so the next look deletes it
    if host == pipeline::POD {
        let id = run.clone();
        if let Err(e) = blocking(move || Ok(delete_pod(&p, &id))).await? {
            let why = format!("Canceled before it started on RunPod; its pod could not be deleted yet: {e}");
            crate::remote_runs::set_state(&state.db.lock().unwrap(), &run, "running", Some(&why))?;
            return Err(Error::Bundle(why));
        }
        return Ok(());
    }
    blocking(move || { let _ = p.one(&["remote", "cancel", &host, &run], "canceled"); Ok(()) }).await
}

/// The app is quitting (RunEvent::Exit): a run canceled as Cancel does, and nothing the app started left running
/// (`pipeline::stop_for_quit`). With the keys, as Cancel's: the CLI may need one to reach a cloud machine. Reading them
/// cannot prompt here: the run read them when it started (`pipeline`), and they are not read again (`Keys::loaded`).
pub fn stop_on_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    // a run coordinated on a lab server goes on there: only its follower here is stopped, and it is fetched next time
    let remote = state.running_on.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    let named = state.running.lock().unwrap_or_else(|e| e.into_inner()).clone().filter(|r| !r.is_empty() && !remote);
    let p = named.as_ref().and_then(|_| pipeline(&state).ok());
    pipeline::stop_for_quit(p.as_ref(), named.as_deref(), &state.control, &pipeline::PROCS, std::time::Duration::from_secs(5));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_that_was_to_carry_one_on_and_never_started_is_put_away_not_listed_as_failed() {
        // review of #75: listed as failed, it hid the run it was to carry on, with nothing of its own to show
        assert_eq!(refused_state(false, true), "dismissed");
        assert_eq!(refused_state(true, true), "failed");     // it started there: a run of its own, to continue
        assert_eq!(refused_state(false, false), "failed");   // a new run refused: listed with why, as before
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        let (first, next) = ("20261029-120000-aaaaaa", "20261029-130000-bbbbbb");
        crate::remote_runs::record(&conn, first, "lab", "/v/a.mp4", &serde_json::json!({})).unwrap();
        crate::remote_runs::set_state(&conn, first, "failed", None).unwrap();
        crate::remote_runs::record(&conn, next, "lab", "/v/a.mp4", &serde_json::json!({"continues": first})).unwrap();
        crate::remote_runs::set_state(&conn, next, refused_state(false, true), Some("lab would not start it")).unwrap();
        assert_eq!(crate::remote_runs::open(&conn).unwrap().into_iter().map(|r| r.run).collect::<Vec<_>>(), [first]);
    }

    #[test]
    fn a_run_imported_finishes_every_run_it_carried_on_and_a_pod_not_yet_deleted_stays_listed() {
        // review of #75: this locked the database while it still held it (the app froze at the first continued run
        // imported), and retired only the nearest run of a chain
        let db = Mutex::new(Connection::open_in_memory().unwrap());
        crate::db::migrate(&db.lock().unwrap()).unwrap();
        let (a, b, c) = ("20261029-120000-aaaaaa", "20261029-130000-bbbbbb", "20261029-140000-cccccc");
        {
            let conn = db.lock().unwrap();
            crate::remote_runs::record(&conn, a, pipeline::POD, "/v/a.mp4", &serde_json::json!({})).unwrap();   // its pod not deleted yet
            crate::remote_runs::record(&conn, b, "lab", "/v/a.mp4", &serde_json::json!({"continues": a})).unwrap();
            crate::remote_runs::record(&conn, c, "lab", "/v/a.mp4", &serde_json::json!({"continues": b})).unwrap();
            crate::remote_runs::set_state(&conn, b, "failed", None).unwrap();
            crate::remote_runs::set_state(&conn, c, "imported", None).unwrap();
        }
        let state = |run: &str| crate::remote_runs::get(&db.lock().unwrap(), run).unwrap().unwrap().state;
        retire(&db, c, |_| Err("RunPod cannot be reached".into()));
        assert_eq!((state(a), state(b), state(c)), ("running".into(), "imported".into(), "imported".into()));
        let asked = std::cell::RefCell::new(Vec::new());
        retire(&db, c, |pod| { asked.borrow_mut().push(pod.to_string()); Ok(()) });
        assert_eq!((state(a), asked.into_inner()), ("imported".into(), vec![a.to_string()]));
    }

    fn idle() -> (Mutex<SetupStatus>, Mutex<Option<String>>) {
        (Mutex::new(SetupStatus { state: SetupState::Done, installed: true, ..Default::default() }), Mutex::new(None))
    }

    #[cfg(unix)]
    #[test]
    fn setup_uses_saved_keys_and_reads_replacements_after_a_failure() {
        // Only fake the external CLI: use the real startup setup, key cache, database and process environment.
        // The child reports booleans only; no credential is printed or written to the library.
        for name in ["HF_TOKEN", "ANTHROPIC_API_KEY", "RUNPOD_API_KEY", "OPENAI_API_KEY"] {
            let dir = tempfile::tempdir().unwrap();
            let script = dir.path().join("perception.txt");
            let cli = dir.path().join("perception");
            std::fs::write(&script, format!(r#"#!/bin/sh
if [ "$2" = doctor ]; then
    printf '%s\n' '{{"v":1,"type":"doctor","pipeline":{{"version":"test-version"}}}}'
else
    [ "${name}" = test-saved-replacement ] && ok=true || ok=false
    printf '{{"v":1,"type":"setup.step","node":"test","what":"models","ok":%s,"message":"credential check"}}\n' "$ok"
    printf '{{"v":1,"type":"setup","ok":%s}}\n' "$ok"
fi
"#)).unwrap();
            assert!(std::process::Command::new("install").args(["-m", "755"]).arg(&script).arg(&cli).status().unwrap().success());
            let make_pipeline = || Pipeline::installed(&cli, PathBuf::from("/usr/bin/true")).unwrap();
            let db = Mutex::new(Connection::open_in_memory().unwrap());
            crate::db::migrate(&db.lock().unwrap()).unwrap();
            let keys = crate::keys::Keys::new(Box::new(crate::keys::Memory::default()));
            keys.set(name, "test-old-key").unwrap();
            assert!(setup_version(make_pipeline(), &db, &keys, || {}, |_| {}).is_err());
            assert_eq!(library::get_setting(&db.lock().unwrap(), SETUP_DONE).unwrap(), None);
            keys.set(name, "test-saved-replacement").unwrap();
            let mut steps = vec![];
            setup_version(make_pipeline(), &db, &keys, || {}, |o| steps.push(o.clone())).unwrap();
            assert_eq!(steps[0]["ok"], true, "{name} did not reach setup");
            assert_eq!(library::get_setting(&db.lock().unwrap(), SETUP_DONE).unwrap().as_deref(), Some("test-version"));
            setup_version(make_pipeline(), &db, &keys, || panic!("completed setup ran again"), |_| {}).unwrap();

            // A locked keychain at launch must not leave Try again using a cached read failure after it unlocks.
            use crate::keys::Store;
            struct LockedOnce(crate::keys::Memory, std::sync::atomic::AtomicBool);
            impl Store for LockedOnce {
                fn get(&self, name: &str) -> Result<Option<String>> {
                    if self.1.swap(false, std::sync::atomic::Ordering::SeqCst) {
                        return Err(Error::Bundle("keychain is locked".into()));
                    }
                    self.0.get(name)
                }
                fn set(&self, name: &str, value: &str) -> Result<()> { self.0.set(name, value) }
                fn delete(&self, name: &str) -> Result<()> { self.0.delete(name) }
            }
            let store = crate::keys::Memory::default();
            store.set(name, "test-saved-replacement").unwrap();
            let keys = crate::keys::Keys::new(Box::new(LockedOnce(store, true.into())));
            let db = Mutex::new(Connection::open_in_memory().unwrap());
            crate::db::migrate(&db.lock().unwrap()).unwrap();
            assert!(setup_version(make_pipeline(), &db, &keys, || {}, |_| {}).is_err());
            assert!(keys.for_cli().0.is_empty()); // ordinary commands keep the cached failure, without prompting
            setup_version(make_pipeline(), &db, &keys, || {}, |_| {}).unwrap();
        }
    }

    #[test]
    fn only_known_cloud_providers_reach_the_command_line() {
        assert_eq!(cloud_args(None, None).unwrap(), ["cloud", "status"]);
        assert_eq!(cloud_args(Some(true), Some("runpod")).unwrap(), ["cloud", "on", "runpod"]);
        assert_eq!(cloud_args(Some(false), Some("aws")).unwrap(), ["cloud", "off"]);   // the default: an older pipeline has no argument for it
        for bad in ["gcp", "--json", "runpod; rm", ""] {
            assert!(cloud_args(Some(true), Some(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_pods_reservation_raises_the_cap_to_the_cent() {
        assert_eq!(pod_cap(1.5, 0.8358), 2.34);   // clip1 on the full graph: 85 min at $0.59/h
        assert_eq!(pod_cap(0.5, 0.25), 0.75);     // a sum on the cent stays there
        assert_eq!(pod_cap(0.1, 0.2), 0.3);       // 0.30000000000000004 in floating point: the cent it is
        assert_eq!(pod_cap(0.101, 0.2), 0.31);    // a part of a cent over: up, never below the reservation
        assert_eq!(pipeline::machine_title(pipeline::POD), "RunPod");
        assert_eq!(pipeline::machine_title("lab-2"), "lab-2");
        // the dry run's cap replaced by the raised one; no pod (or no cap) leaves the arguments as they were
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let asked = args(&["remote", "run", "runpod", "g.yaml", "v.mp4", "--max-cost-usd", "1.50", "--json"]);
        let plan = serde_json::json!({"max_cost_usd": 1.5, "pod": {"reserved_usd": 0.8358}});
        let raised = args(&["remote", "run", "runpod", "g.yaml", "v.mp4", "--json", "--max-cost-usd", "2.34"]);
        assert_eq!(pod_args(asked.clone(), &plan, None).unwrap(), raised);          // planning: no reservation shown yet
        assert_eq!(pod_args(asked.clone(), &plan, Some(0.84)).unwrap(), raised);    // the $0.84 Extract showed
        assert_eq!(pod_args(asked.clone(), &plan, Some(0.9)).unwrap(), raised);     // less than shown: started
        // more than shown (a GPU's price rose since Extract planned): refused, not started on a cap no one saw
        let dearer = serde_json::json!({"max_cost_usd": 1.5, "pod": {"reserved_usd": 2.1}});
        assert!(pod_args(asked.clone(), &dearer, Some(0.84)).unwrap_err().to_string().contains("up to $2.10, more than the $0.84 shown"));
        assert_eq!(pod_args(asked.clone(), &serde_json::json!({"max_cost_usd": 1.5}), Some(0.84)).unwrap(), asked);
        assert_eq!(pod_args(asked.clone(), &serde_json::json!({"pod": {"reserved_usd": 0.8}}), Some(0.84)).unwrap(), asked);
    }

    #[test]
    fn a_look_at_a_run_elsewhere_says_what_to_do_with_it() {
        use serde_json::json;
        const RUN: &str = "20261031-120000-abcdef";
        let err = |e: &str| Err(format!("the pipeline failed: {e}"));
        let tasks = json!([{"state": "succeeded"}, {"state": "cached"}, {"state": "running"}, {"state": "waiting"}]);
        assert_eq!(seen_there("lab", RUN, Ok(json!({"status": "running", "coordinator": "running", "tasks": tasks}))), Seen::Going { done: 2, total: 4 });
        assert_eq!(seen_there(pipeline::POD, RUN, Ok(json!({"status": "succeeded"}))), Seen::Ended("succeeded".into()));
        assert_eq!(seen_there("lab", RUN, Ok(json!({"status": "failed"}))), Seen::Ended("failed".into()));
        // its coordinator gone: a pod is canceled (deleted), a server's run failed
        assert_eq!(seen_there(pipeline::POD, RUN, Ok(json!({"status": "running", "coordinator": "gone"}))), Seen::PodLost("It stopped on its pod"));
        assert_eq!(seen_there("lab", RUN, Ok(json!({"status": "running", "coordinator": "gone"}))), Seen::Failed("It stopped on lab (the server restarted?)".into()));
        // the pipeline's own words (perception cli.py, remote_coordinator.py, 0.1.5)
        let deleted = format!("run {RUN}'s pod was deleted after its run was fetched (it cost about $0.31)");
        assert_eq!(seen_there(pipeline::POD, RUN, err(&deleted)), Seen::Failed(deleted));
        for gone in [format!("run {RUN}'s pod removed itself (the end of its linger window, or its deadline) before anyone fetched the run: its results went with it (it cost about $0.84)"),
                     format!("this machine made no RunPod pod for run {RUN}")] {
            assert!(matches!(seen_there(pipeline::POD, RUN, err(&gone)), Seen::Failed(_)), "{gone}");
        }
        let unstarted = format!("run {RUN}'s pod failed to start, and was not deleted: `perception remote cancel runpod {RUN}` deletes it");
        assert_eq!(seen_there(pipeline::POD, RUN, err(&unstarted)), Seen::PodLost("Its pod failed to start"));
        assert_eq!(seen_there(pipeline::POD, RUN, err(&format!("no run {RUN} on this host"))), Seen::PodLost("Its pod has no record of it"));
        assert!(matches!(seen_there("lab", RUN, err(&format!("no run {RUN} on this host"))), Seen::Failed(w) if w.starts_with("lab has no record of it")));
        // a server's words about a pod are not taken as a pod's; another run's record is not this one's
        assert!(matches!(seen_there("lab", RUN, err("run x's pod was deleted")), Seen::Unreachable(_)));
        assert!(matches!(seen_there("lab", RUN, err("no run 20261031-120000-000000 on this host")), Seen::Unreachable(_)));
        assert!(matches!(seen_there(pipeline::POD, RUN, err("could not reach root@1.2.3.4 (ssh exit 255)")), Seen::Unreachable(_)));
        // a pod's run followed here to its end: this store's status says how it ended; only its "no run" sends the
        // question to the pod (deleted after the fetch, it would say the run is lost): any other failure is said
        assert_eq!(ended_here(RUN, Ok(json!({"status": "succeeded"}))), Ok(Some("succeeded".into())));
        assert_eq!(ended_here(RUN, Ok(json!({"status": "running"}))), Ok(None));
        assert_eq!(ended_here(RUN, err(&format!("no run {RUN}"))), Ok(None));
        assert!(ended_here(RUN, err("uv sync failed: the lock is held")).is_err());
        assert!(ended_here(RUN, err(&format!("no run {RUN} on this host"))).is_err());   // a server's words, not this store's
    }

    #[test]
    fn a_version_on_disk_is_known_as_installed_from_the_start() {
        let root = tempfile::tempdir().unwrap();
        let dirs = pipeline::UvDirs { python: root.path().join("python"), cache: root.path().join("cache"),
                                      tools: root.path().join("tools"), bin: root.path().join("bin") };
        assert!(!SetupStatus::at_start(&dirs).installed);
        std::fs::create_dir_all(&dirs.bin).unwrap();
        std::fs::write(dirs.perception(), "").unwrap();
        // known before the install step returns: a setup that stops before then (OnPanic: Failed) still lets the
        // dialog ask the version that is here
        let s = SetupStatus::at_start(&dirs);
        assert!(s.installed);
        assert_eq!(s.state, SetupState::Idle);
    }

    #[test]
    fn a_run_and_a_setup_never_start_together() {
        let (setup, running) = idle();
        let mut started = 0;
        begin_run(&setup, &running, || started += 1).unwrap();
        assert!(begin_setup(&setup, &running).unwrap_err().to_string().contains("run is in progress"));
        assert!(begin_run(&setup, &running, || started += 1).unwrap_err().to_string().contains("already in progress"));
        assert_eq!(started, 1);

        let (setup, running) = idle();
        assert!(begin_setup(&setup, &running).unwrap());
        assert!(!begin_setup(&setup, &running).unwrap());   // one is under way: not started twice
        assert!(begin_run(&setup, &running, || {}).unwrap_err().to_string().contains("still being set up"));
        assert!(setup.lock().unwrap().installed);   // an installed version stays known while it is set up again
    }

    #[test]
    fn a_run_and_a_setup_clicked_at_once_never_both_start() {
        for _ in 0..2000 {
            let (setup, running) = idle();
            let (ran, set) = std::thread::scope(|s| {
                let run = s.spawn(|| begin_run(&setup, &running, || {}).is_ok());
                let up = s.spawn(|| begin_setup(&setup, &running).unwrap_or(false));
                (run.join().unwrap(), up.join().unwrap())
            });
            assert!(ran != set, "a run and a setup both started (or neither): {ran} {set}");
        }
    }

    #[test]
    fn the_pipeline_is_not_set_up_again_during_a_run() {
        assert!(check_no_run(None).is_ok());
        assert!(check_no_run(Some("")).unwrap_err().to_string().contains("run is in progress"));   // starting
        assert!(check_no_run(Some("20261024-095828-1ad462")).is_err());
    }

    #[test]
    fn only_the_run_in_progress_can_be_canceled() {
        assert!(check_cancel(Some("20261024-095828-1ad462"), "20261024-095828-1ad462").is_ok());
        assert!(check_cancel(Some("20261024-095828-1ad462"), "20261024-090000-000000").is_err());
        assert!(check_cancel(None, "20261024-095828-1ad462").is_err());
        assert!(check_cancel(Some(""), "").is_err());   // starting: the CLI has not named the run yet
    }
}
