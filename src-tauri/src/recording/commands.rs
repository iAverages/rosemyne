use std::collections::HashMap;
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{
    HistoryStoreHandler, ScreenshotManagerHandler, ScreenshotWindowHandler, SettingsHandler,
    capture::{CapManager, capture_trait::CaptureManager},
    capture_overlay,
    dimensions::impls::Dimensions,
    emit_on_main_thread,
    screen_manager::{
        screenshot_manager::{TagValue, now_ms},
        window::{WindowBounds, window_coverage_tags},
    },
    screenshot_window::{WindowManager, manager_trait::ScreenshotWindowManager},
    settings_manager::workflow::CaptureExecutionContext,
};

use super::Recorder;
use super::error::RecordingError;
use super::recorder_trait::{RecordingOptions, ScreenRecorder, VideoCodec};

pub struct ActiveRecording {
    session: Recorder,
    temp_path: PathBuf,
    started_at_ms: u64,
    fps: u32,
    window_tags: Vec<HashMap<String, TagValue>>,
    context: CaptureExecutionContext,
}

pub type RecordingManagerHandler = Arc<Mutex<Option<ActiveRecording>>>;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub started_at_ms: u64,
    pub with_audio: bool,
}

/// Starts recording the given overlay-relative region. `id` is the temp
/// capture the overlay was editing; it's discarded like a cancelled
/// screenshot. `with_audio` overrides the `record_audio` setting.
#[tauri::command]
pub async fn start_recording(
    recording_manager: State<'_, RecordingManagerHandler>,
    window_handler: State<'_, ScreenshotWindowHandler>,
    screenshot_manager: State<'_, ScreenshotManagerHandler>,
    history_store: State<'_, HistoryStoreHandler>,
    settings_handle: State<'_, SettingsHandler>,
    app_handle: AppHandle,
    region: Dimensions,
    id: Option<u16>,
    with_audio: Option<bool>,
    workflow_id: Option<String>,
) -> Result<RecordingStatus, RecordingError> {
    let mut manager = recording_manager.lock().await;
    if manager.is_some() {
        return Err(RecordingError::AlreadyRecording);
    }

    // Hide the overlay before enumerating windows or capturing, so it's
    // neither tagged nor recorded.
    let (base, monitors) = {
        let window_handler = window_handler.read().await;
        let Some(webview) = window_handler.deref() else {
            return Err(RecordingError::Failed(
                "The screenshotter window is not available".into(),
            ));
        };
        WindowManager::hide(webview);
        (webview.position.clone(), webview.monitor_positions.clone())
    };

    if let Some(id) = id {
        screenshot_manager.write().await.remove_image(&id);
    }

    let context = {
        let settings = settings_handle.read().await;
        let overrides = workflow_id.as_deref().and_then(|id| {
            settings
                .get_shortcuts()
                .iter()
                .find(|binding| binding.id == id)
                .map(|binding| &binding.overrides)
        });
        CaptureExecutionContext::resolve(&settings, workflow_id.as_deref(), overrides, false)
    };
    let fps = context.record_fps;
    let capture_audio = with_audio.unwrap_or(context.record_audio);
    let codec = context.record_codec;

    let region_virtual = WindowBounds {
        left: base.left + region.x as i32,
        top: base.top + region.y as i32,
        right: base.left + (region.x + region.width) as i32,
        bottom: base.top + (region.y + region.height) as i32,
        z_order: 0,
    };

    let windows = CapManager::get_visible_windows(&base);
    let window_tags = window_coverage_tags(&windows, &region);

    let temp_path = history_store
        .base_path()
        .join(format!(".recording-{}.mp4", rand::random::<u32>()));

    let options = RecordingOptions {
        region: region_virtual.clone(),
        fps,
        capture_audio,
        codec,
        output_path: temp_path.clone(),
    };

    // The border and HUD go up before the engine spins up, so the user sees
    // the recorded area and a "starting" state immediately; the windows are
    // pre-created at startup, so this is just a reposition + show.
    show_recording_windows(&app_handle, region_virtual, monitors);

    let session = match tauri::async_runtime::spawn_blocking(move || Recorder::start(options))
        .await
        .map_err(|err| RecordingError::Failed(err.to_string()))
        .and_then(|result| result)
    {
        Ok(session) => session,
        Err(err) => {
            hide_recording_windows(&app_handle);
            return Err(err);
        }
    };

    let status = RecordingStatus {
        started_at_ms: now_ms(),
        with_audio: session.with_audio(),
    };

    *manager = Some(ActiveRecording {
        session,
        temp_path,
        started_at_ms: status.started_at_ms,
        fps,
        window_tags,
        context,
    });

    Ok(status)
}

/// Codecs the running hardware/drivers can actually initialize (probed, not
/// just OS/crate support), the settings UI only offers what's real.
#[tauri::command]
pub fn get_available_video_codecs() -> Vec<VideoCodec> {
    Recorder::available_codecs()
}

#[tauri::command]
pub async fn stop_recording(app_handle: AppHandle) -> Result<(), RecordingError> {
    finish_recording(&app_handle).await
}

/// Stops the active recording and saves it to history. Shared by the command
/// and the global-shortcut toggle.
pub async fn finish_recording(app_handle: &AppHandle) -> Result<(), RecordingError> {
    let recording_manager = app_handle.state::<RecordingManagerHandler>();
    let active = recording_manager
        .lock()
        .await
        .take()
        .ok_or(RecordingError::NotRecording)?;

    hide_recording_windows(app_handle);

    let history_store = app_handle.state::<HistoryStoreHandler>().inner().clone();

    let (entry, context) = tauri::async_runtime::spawn_blocking(move || {
        let ActiveRecording {
            session,
            temp_path,
            started_at_ms,
            fps,
            window_tags,
            context,
        } = active;

        let with_audio = session.with_audio();
        let (width, height) = session.dimensions();
        let result = session.stop()?;
        let duration_ms = now_ms().saturating_sub(started_at_ms);

        let tags = HashMap::from([
            ("Windows".to_owned(), TagValue::MapArray(window_tags)),
            (
                "Timestamp".to_owned(),
                TagValue::date_time_millis(started_at_ms),
            ),
            ("Duration".to_owned(), TagValue::time_millis(duration_ms)),
            ("Fps".to_owned(), TagValue::Uint(fps as u128)),
            ("Audio".to_owned(), TagValue::Bool(with_audio)),
        ]);

        let entry = history_store
            .save_recording(
                &temp_path,
                result.thumbnail.as_ref(),
                Some(tags),
                context.upload_path.as_deref(),
                context.file_name_template.as_deref(),
                width,
                height,
            )
            .map_err(|err| {
                RecordingError::Failed(format!("Failed to save the recording: {}", err))
            })?;

        if context.copy_to_clipboard {
            if let Err(err) = crate::file_clipboard::copy_file(&entry.file_path) {
                eprintln!("Failed to copy the recording to the clipboard: {}", err);
            }
        }

        Ok::<_, RecordingError>((entry, context))
    })
    .await
    .map_err(|err| RecordingError::Failed(err.to_string()))??;

    crate::notify_history_saved(app_handle, &entry, context);

    Ok(())
}

#[tauri::command]
pub async fn cancel_recording(
    recording_manager: State<'_, RecordingManagerHandler>,
    app_handle: AppHandle,
) -> Result<(), RecordingError> {
    let active = recording_manager
        .lock()
        .await
        .take()
        .ok_or(RecordingError::NotRecording)?;

    hide_recording_windows(&app_handle);

    tauri::async_runtime::spawn_blocking(move || active.session.cancel())
        .await
        .map_err(|err| RecordingError::Failed(err.to_string()))??;

    Ok(())
}

#[tauri::command]
pub async fn get_recording_status(
    recording_manager: State<'_, RecordingManagerHandler>,
) -> Result<Option<RecordingStatus>, ()> {
    let manager = recording_manager.lock().await;
    Ok(manager.as_ref().map(|active| RecordingStatus {
        started_at_ms: active.started_at_ms,
        with_audio: active.session.with_audio(),
    }))
}

pub async fn is_recording(app_handle: &AppHandle) -> bool {
    app_handle
        .state::<RecordingManagerHandler>()
        .lock()
        .await
        .is_some()
}

/// Shows the shared capture overlay (border + HUD, `capture_overlay`) around
/// the recorded region and resets the reused HUD page back to its
/// "Starting…" state for a recording session specifically.
fn show_recording_windows(
    app_handle: &AppHandle,
    region: WindowBounds,
    monitors: Vec<WindowBounds>,
) {
    capture_overlay::show_overlay_windows(app_handle, region, monitors);
    emit_on_main_thread!(app_handle, "recording://overlay-shown", ());
}

/// Hides the shared capture overlay and tells the reused HUD page to reset to idle.
fn hide_recording_windows(app_handle: &AppHandle) {
    capture_overlay::hide_overlay_windows(app_handle);
    emit_on_main_thread!(app_handle, "recording://overlay-hidden", ());
}
