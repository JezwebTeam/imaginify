// No console window behind the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use imaginify_core::{DesignExport, DesignSaved, Job, Outcome, Preview, Progress, Settings};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{Manager, State};

/// Longest side of the preview image sent to the window.
const PREVIEW_MAX_SIDE: u32 = 1600;

#[derive(Default)]
struct Batch {
    cancel: Arc<AtomicBool>,
    running: AtomicBool,
}

/// Clears `running` however the batch ends.
struct RunningGuard<'a>(&'a AtomicBool);

impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Serialize)]
struct FileEntry {
    path: String,
    name: String,
}

#[tauri::command]
async fn scan_paths(paths: Vec<PathBuf>) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        imaginify_core::scan(&paths)
            .into_iter()
            .filter_map(|p| {
                let path = p.to_str()?.to_owned();
                let name = p.file_name()?.to_str()?.to_owned();
                Some(FileEntry { path, name })
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Binary reply: width u32 LE, height u32 LE, 1 byte (0 = JPEG, 1 = PNG), then
/// the encoded preview. Raw bytes avoid a base64 round trip for large previews.
/// Previews decode one at a time, and a request that is no longer the newest
/// when its turn comes is skipped, so scrolling through a folder of large
/// photos cannot pile up decodes and memory.
#[derive(Default)]
struct PreviewGate {
    latest: AtomicU64,
    lock: Mutex<()>,
}

#[tauri::command]
async fn preview(path: PathBuf, gate: State<'_, Arc<PreviewGate>>) -> Result<Response, String> {
    let gate = Arc::clone(&gate);
    let id = gate.latest.fetch_add(1, Ordering::SeqCst) + 1;
    let p = tauri::async_runtime::spawn_blocking(move || {
        let _turn = gate.lock.lock().unwrap_or_else(|p| p.into_inner());
        if gate.latest.load(Ordering::SeqCst) != id {
            return Err("superseded by a newer preview".to_string());
        }
        imaginify_core::preview(&path, PREVIEW_MAX_SIDE).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(image_reply(p))
}

/// The binary layout `preview` and `design_image` reply with (see `preview`).
fn image_reply(p: Preview) -> Response {
    let mut out = Vec::with_capacity(p.data.len() + 9);
    out.extend_from_slice(&p.width.to_le_bytes());
    out.extend_from_slice(&p.height.to_le_bytes());
    out.push(u8::from(p.mime == "image/png"));
    out.extend_from_slice(&p.data);
    Response::new(out)
}

/// Images placed on a design decode one at a time, so adding a handful of
/// large photos at once cannot decode them all in parallel and exhaust memory.
/// An export holds it too, so a decode never overlaps an export's encode.
#[derive(Default)]
struct DesignSourceLock(Mutex<()>);

/// An image to place on a design: same binary reply as `preview`, always PNG,
/// longer side at most `max_side` (the design's longer side).
#[tauri::command]
async fn design_image(
    path: PathBuf,
    max_side: u32,
    lock: State<'_, Arc<DesignSourceLock>>,
    batch: State<'_, Batch>,
) -> Result<Response, String> {
    // An export or batch already holds a lot of memory: refuse rather than queue a large decode behind it.
    if batch.running.load(Ordering::SeqCst) {
        return Err("Imaginify is still saving. Add the image when it has finished.".into());
    }
    let lock = Arc::clone(&lock);
    let p = tauri::async_runtime::spawn_blocking(move || {
        let _turn = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        imaginify_core::design_source(&path, max_side).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(image_reply(p))
}

fn check_out_dir(out_dir: &std::path::Path) -> Result<(), String> {
    if out_dir.as_os_str().is_empty() {
        return Err("Choose an output folder first.".into());
    }
    if !out_dir.is_absolute() {
        return Err("The output folder must be a full path. Use Browse… to pick one.".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportMeta {
    #[serde(flatten)]
    export: DesignExport,
    out_dir: PathBuf,
}

/// Save a finished design. The body is its pixels as raw RGBA (width x height
/// x 4 bytes), sent as raw bytes so a large design is not turned into a JSON
/// number array. Header `x-meta` is percent-encoded JSON
/// `{width, height, format, quality, name, outDir}`: percent-encoded because a
/// header value must be ASCII and names and folders need not be.
#[tauri::command]
async fn export_design(
    request: Request<'_>,
    batch: State<'_, Batch>,
    lock: State<'_, Arc<DesignSourceLock>>,
) -> Result<DesignSaved, String> {
    let InvokeBody::Raw(pixels) = request.body() else {
        return Err("Internal error: the design was not sent as pixels.".into());
    };
    let meta = request
        .headers()
        .get("x-meta")
        .and_then(|v| v.to_str().ok())
        .ok_or("Internal error: the export settings are missing.")?;
    let meta = percent_encoding::percent_decode_str(meta)
        .decode_utf8()
        .map_err(|_| "Internal error: the export settings are not valid text.")?;
    let meta: ExportMeta =
        serde_json::from_str(&meta).map_err(|e| format!("Internal error: unreadable export settings ({e})."))?;
    check_out_dir(&meta.out_dir)?;
    // Refuse a bad size, or pixels that do not match it, before copying them out of the request.
    imaginify_core::check_design_pixels(meta.export.width, meta.export.height, pixels.len())
        .map_err(|e| format!("{e:#}"))?;
    if batch.running.swap(true, Ordering::SeqCst) {
        return Err("Wait for the current batch to finish, then export again.".into());
    }
    let _running = RunningGuard(&batch.running);
    // Encode straight from the request body instead of copying it into a
    // 'static buffer for spawn_blocking (up to 256 MB saved). block_in_place
    // moves this runtime worker's other tasks elsewhere while the blocking work
    // runs; Tauri's runtime is multi-threaded, which block_in_place requires.
    let saved = tokio::task::block_in_place(|| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            // Waits for an image that is already loading, then keeps new ones out until the file is written.
            let _turn = lock.0.lock().unwrap_or_else(|p| p.into_inner());
            imaginify_core::export_design(pixels, &meta.export, &meta.out_dir)
        }))
    });
    match saved {
        Ok(result) => result.map_err(|e| format!("{e:#}")),
        Err(_) => Err("Internal error while saving the design.".into()),
    }
}

#[tauri::command]
async fn process(
    jobs: Vec<Job>,
    settings: Settings,
    out_dir: PathBuf,
    on_progress: Channel<Progress>,
    batch: State<'_, Batch>,
) -> Result<Vec<Outcome>, String> {
    check_out_dir(&out_dir)?;
    if batch.running.swap(true, Ordering::SeqCst) {
        return Err("Imaginify is still saving (a batch or a design export). Try again when it has finished.".into());
    }
    let _running = RunningGuard(&batch.running);
    batch.cancel.store(false, Ordering::SeqCst);
    let cancel = batch.cancel.clone();
    tauri::async_runtime::spawn_blocking(move || {
        imaginify_core::process_batch(&jobs, &settings, &out_dir, &cancel, |p| {
            // A closed window drops the channel; the batch still finishes.
            let _ = on_progress.send(p);
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn cancel_processing(batch: State<'_, Batch>) {
    batch.cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn default_output_dir(app: tauri::AppHandle) -> String {
    let base = app
        .path()
        .picture_dir()
        .or_else(|_| app.path().home_dir())
        .unwrap_or_default();
    base.join("Imaginify").to_string_lossy().into_owned()
}

#[tauri::command]
fn open_folder(path: PathBuf) -> Result<(), String> {
    if !path.is_dir() {
        return Err(format!("{} is not a folder", path.display()));
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Batch::default())
        .manage(Arc::new(PreviewGate::default()))
        .manage(Arc::new(DesignSourceLock::default()))
        .invoke_handler(tauri::generate_handler![
            scan_paths,
            preview,
            design_image,
            export_design,
            process,
            cancel_processing,
            default_output_dir,
            open_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Imaginify");
}
