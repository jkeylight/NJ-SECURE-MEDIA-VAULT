use std::sync::{Arc, Mutex};

use aether_core::{
    AuthController, AuthStatus, DownloadConfig, DownloadEvent, EngineError,
    DownloadManager, DownloadSpec, DownloadState, QueueStore,
};
use keyring::Entry;
use serde::Serialize;
use tauri::{async_runtime, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_biometry::{AuthOptions as BiometricOptions, BiometryExt};
use std::collections::HashMap;
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;
use tokio_util::sync::CancellationToken;

const KEYCHAIN_SERVICE: &str = "com.aether.stream";
const KEYCHAIN_DATABASE_KEY: &str = "sqlcipher-database-key";

pub struct AppState {
    pub manager: DownloadManager,
    pub store: Arc<QueueStore>,
    pub auth: Mutex<AuthController>,
    pub jobs: Arc<Mutex<HashMap<Uuid, CancellationToken>>>,
}

#[derive(Debug, Serialize)]
pub struct SystemInfo {
    transport: &'static str,
    telemetry: bool,
    persistence: &'static str,
    encryption: &'static str,
}

#[tauri::command]
async fn auth_status(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    Ok(auth.status())
}

#[tauri::command]
async fn enroll_password(
    state: State<'_, AppState>,
    password: String,
) -> Result<AuthStatus, String> {
    let password = Zeroizing::new(password);
    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    let hash = auth
        .enroll_password(password.as_str())
        .map_err(|error| error.to_string())?;

    if let Err(error) = state.store.set_password_hash(&hash) {
        // Never leave an in-memory vault unlocked if its verifier did not make
        // it into the encrypted database.
        auth.lock();
        return Err(error.to_string());
    }
    Ok(auth.status())
}

#[tauri::command]
async fn unlock_with_password(
    state: State<'_, AppState>,
    password: String,
) -> Result<AuthStatus, String> {
    let password = Zeroizing::new(password);
    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    auth.verify_password(password.as_str())
        .map_err(|error| error.to_string())
}

/// The platform prompt is supplied by a Tauri plugin; the core receives only
/// a success/failure result. Linux falls back to the passphrase path until a
/// desktop-portal or PAM adapter is selected for the target distribution.
#[tauri::command]
async fn unlock_with_biometric(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<AuthStatus, String> {
    let options = BiometricOptions {
        allow_device_credential: Some(false),
        cancel_title: Some("Keep vault locked".to_owned()),
        fallback_title: None,
        title: Some("Unlock AETHER-STREAM".to_owned()),
        subtitle: Some("Authenticate to open your local vault".to_owned()),
        confirmation_required: Some(false),
    };
    app.biometry()
        .authenticate(window, "Unlock the AETHER-STREAM vault".to_owned(), options)
        .map_err(|error| error.to_string())?;

    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    auth.mark_biometric_authenticated()
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn lock_app(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    auth.lock();
    Ok(auth.status())
}

#[tauri::command]
async fn enqueue_download(
    state: State<'_, AppState>,
    url: String,
    destination: String,
) -> Result<String, String> {
    ensure_unlocked(&state)?;
    let url = Url::parse(&url).map_err(|error| format!("invalid URL: {error}"))?;
    let spec = DownloadSpec::new(url, destination);
    let id = spec.id;

    state
        .store
        .insert_download(id, spec.url.as_str(), &spec.destination, None)
        .map_err(|error| error.to_string())?;

    // Register a cancellation token for this job before handing off to the
    // engine so pause/resume/cancel can reach in-flight workers by UUID.
    let cancel = CancellationToken::new();
    let jobs = state.jobs.clone();
    {
        let mut guard = jobs.lock().map_err(|_| "job registry poisoned".to_owned())?;
        guard.insert(id, cancel.clone());
    }

    let manager = state.manager.clone();
    let store = state.store.clone();
    async_runtime::spawn(async move {
        let outcome = manager.download_with_cancel(spec, cancel).await;
        // Drain the token from the registry so finished jobs cannot be cancelled.
        jobs.lock()
            .map_err(|_| "job registry poisoned")
            .expect("job registry poisoned")
            .remove(&id);
        if let Err(error) = outcome {
            // A user-initiated cancel must remain distinguishable from an
            // origin or transport failure in durable queue state.
            let terminal = if matches!(error, EngineError::Cancelled) {
                "cancelled"
            } else {
                "failed"
            };
            let _ = store.set_last_error(id, error.to_string());
            let _ = store.update_status(id, terminal);
            tracing::error!(%error, %id, "download failed");
        }
    });

    Ok(id.to_string())
}

#[tauri::command]
async fn system_info() -> SystemInfo {
    SystemInfo {
        transport: "HTTP/3 → HTTP/2 → HTTP/1.1",
        telemetry: false,
        persistence: "SQLite / rusqlite",
        encryption: "SQLCipher + OS keychain",
    }
}
#[tauri::command]
async fn list_downloads(state: State<'_, AppState>) -> Result<Vec<aether_core::DownloadRow>, String> {
    ensure_unlocked(&state)?;
    state.store.list_downloads().map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_download(state: State<'_, AppState>, id: String) -> Result<aether_core::DownloadRow, String> {
    ensure_unlocked(&state)?;
    let uuid = Uuid::parse_str(&id).map_err(|error| format!("invalid download id: {error}"))?;
    state
        .store
        .get_download(uuid)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("no download with id {id}"))
}

#[tauri::command]
async fn cancel_download(state: State<'_, AppState>, id: String) -> Result<String, String> {
    ensure_unlocked(&state)?;
    let uuid = Uuid::parse_str(&id).map_err(|error| format!("invalid download id: {error}"))?;
    let token = {
        let mut jobs = state.jobs.lock().map_err(|_| "job registry poisoned".to_owned())?;
        jobs.remove(&uuid)
    };
    if let Some(token) = token {
        token.cancel();
        // The engine will emit Cancelled and the forwarder persists it; set it
        // here too so the UI reflects the decision without waiting on workers.
        let _ = state.store.update_status(uuid, "cancelled");
        Ok(format!("cancelling transfer {id}"))
    } else {
        // Already finished or never started: enforce the terminal state anyway.
        let _ = state.store.update_status(uuid, "cancelled");
        Ok(format!("transfer {id} was not active; marked cancelled"))
    }
}

#[tauri::command]
async fn resume_download(state: State<'_, AppState>, id: String) -> Result<String, String> {
    ensure_unlocked(&state)?;
    let uuid = Uuid::parse_str(&id).map_err(|error| format!("invalid download id: {error}"))?;
    let row = state
        .store
        .get_download(uuid)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("no download with id {id}"))?;
    // Resume re-uses the original row identifier so engine progress events keep
    // updating the same queue card. Until checkpoint-based byte resume lands
    // (ROADMAP Phase 3), this restarts from byte 0 against the stored origin;
    // partial work from the aborted run is intentionally not reclaimed.
    let url = reqwest::Url::parse(&row.url)
        .map_err(|error| format!("stored URL invalid: {error}"))?;
    let spec = DownloadSpec { id: uuid, url, destination: row.destination.into() };
    let cancel = CancellationToken::new();
    let jobs = state.jobs.clone();
    {
        let mut guard = jobs.lock().map_err(|_| "job registry poisoned".to_owned())?;
        guard.insert(spec.id, cancel.clone());
    }
    let manager = state.manager.clone();
    let store = state.store.clone();
    async_runtime::spawn(async move {
        let outcome = manager.download_with_cancel(spec, cancel).await;
        jobs.lock()
            .map_err(|_| "job registry poisoned")
            .expect("job registry poisoned")
            .remove(&spec.id);
        let terminal = match outcome {
            Ok(_) => "complete",
            Err(_) => "failed",
        };
        let _ = store.update_status(spec.id, terminal);
    });
    Ok(format!("resuming transfer {id}"))
}

#[tauri::command]
async fn open_destination(state: State<'_, AppState>, id: String) -> Result<String, String> {
    ensure_unlocked(&state)?;
    let uuid = Uuid::parse_str(&id).map_err(|error| format!("invalid download id: {error}"))?;
    let destination = state
        .store
        .get_download(uuid)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("no download with id {id}"))?
        .destination;
    let path = std::path::Path::new(&destination);
    // Reveal the containing folder in the OS file manager.
    let spawned = {
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(format!("/select,{}", destination))
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg("-R").arg(path).spawn()
        }
        #[cfg(target_os = "linux")]
        {
            std::process::Command::new("xdg-open")
                .arg(path.parent().unwrap_or(path))
                .spawn()
        }
    };
    spawned.map_err(|error| format!("could not reveal destination: {error}"))?;
    Ok(destination)
}


fn ensure_unlocked(state: &State<'_, AppState>) -> Result<(), String> {
    let mut auth = state.auth.lock().map_err(|_| "auth mutex poisoned".to_owned())?;
    if auth.is_unlocked() {
        Ok(())
    } else {
        Err("vault is locked".to_owned())
    }
}

fn start_event_forwarder(
    app: &AppHandle,
    manager: &DownloadManager,
    store: Arc<QueueStore>,
) {
    let mut events = manager.subscribe();
    let app = app.clone();
    async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(event) => {
                    persist_event(&store, &event);
                    let _ = app.emit("download://event", &event);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

fn persist_event(store: &QueueStore, event: &DownloadEvent) {
    let result = match event {
        DownloadEvent::State { id, state } => store.update_status(*id, state_name(*state)),
        DownloadEvent::Progress {
            id,
            completed_bytes,
            ..
        } => store.update_progress(*id, *completed_bytes, "downloading"),
        DownloadEvent::Finished {
            id,
            bytes_written,
            ..
        } => store.update_progress(*id, *bytes_written, "complete"),
        DownloadEvent::Failed { id, message } => {
            let _ = store.set_last_error(*id, message);
            store.update_status(*id, "failed");
        }
        DownloadEvent::Chunk { .. } => Ok(()),
    };
    if let Err(error) = result {
        tracing::error!(%error, "could not persist download event");
    }
}

fn state_name(state: DownloadState) -> &'static str {
    match state {
        DownloadState::Queued => "queued",
        DownloadState::Probing => "probing",
        DownloadState::Downloading => "downloading",
        DownloadState::Assembling => "assembling",
        DownloadState::Complete => "complete",
        DownloadState::Cancelled => "cancelled",
        DownloadState::Failed => "failed",
    }
}

fn load_or_create_database_key() -> Result<Zeroizing<Vec<u8>>, String> {
    let entry = Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_DATABASE_KEY)
        .map_err(|error| format!("keychain entry unavailable: {error}"))?;

    match entry.get_secret() {
        Ok(secret) if secret.len() == 32 => Ok(Zeroizing::new(secret)),
        Ok(_) => Err("keychain database key has an invalid length".to_owned()),
        Err(keyring::Error::NoEntry) => {
            let first = Uuid::new_v4();
            let second = Uuid::new_v4();
            let mut secret = Zeroizing::new(Vec::with_capacity(32));
            secret.extend_from_slice(first.as_bytes());
            secret.extend_from_slice(second.as_bytes());
            entry
                .set_secret(&secret)
                .map_err(|error| format!("could not persist database key: {error}"))?;
            Ok(secret)
        }
        Err(error) => Err(format!("could not read database key: {error}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_biometry::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let database = data_dir.join("aether.sqlite3");
            let database_key = load_or_create_database_key()
                .map_err(std::io::Error::other)?;
            let store = Arc::new(
                QueueStore::open(database, database_key.as_slice())
                    .map_err(|error| std::io::Error::other(error.to_string()))?,
            );
            let password_hash = store
                .password_hash()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let mut auth = AuthController::from_hash(password_hash)
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let biometric_available = app
                .biometry()
                .status()
                .map(|status| status.is_available)
                .unwrap_or(false);
            auth.set_biometric_available(biometric_available);
            let manager = DownloadManager::new(DownloadConfig::default())
                .map_err(|error| std::io::Error::other(error.to_string()))?;

            start_event_forwarder(app.handle(), &manager, store.clone());
            app.manage(AppState {
                manager,
                store,
                auth: Mutex::new(auth),
                jobs: Arc::new(Mutex::new(HashMap::new())),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth_status,
            enroll_password,
            unlock_with_password,
            unlock_with_biometric,
            lock_app,
            enqueue_download,
            system_info,
            list_downloads,
            get_download,
            cancel_download,
            resume_download,
            open_destination
        ])
        .run(tauri::generate_context!())
        .expect("error while running AETHER-STREAM");
}
