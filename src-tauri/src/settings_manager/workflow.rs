use serde::{Deserialize, Serialize};

use crate::{
    capture_preview::CapturePreviewSettings,
    image_uploader::SavedUploader,
    recording::recorder_trait::VideoCodec,
    screen_manager::screenshot_manager::ScreenshotImageFormat,
    scrolling_capture::ScrollingCaptureSettings,
    sound_manager::{SoundSetting, SoundSettings},
};

use super::{OverlayDefaultOverrides, Settings};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum UploadOverride {
    #[default]
    Inherit,
    Disabled,
    Specific(String),
}

/// Settings a single hotkey may replace. `None` always means inherit the
/// current application default; this is an explicit allow-list so process-wide
/// settings such as autostart and the history root cannot leak into workflows.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkflowOverrides {
    pub copy_to_clipboard: Option<bool>,
    pub upload_path: Option<String>,
    pub file_name_template: Option<String>,
    pub screenshot_format: Option<ScreenshotImageFormat>,
    pub upload: UploadOverride,
    pub capture_sound: Option<SoundSetting>,
    pub task_success_sound: Option<SoundSetting>,
    /// Deep, per-attribute overrides layered on top of the global overlay defaults.
    pub overlay_defaults: OverlayDefaultOverrides,
    pub capture_preview: Option<CapturePreviewSettings>,
    pub scrolling_capture: Option<ScrollingCaptureSettings>,
    pub record_audio: Option<bool>,
    pub record_fps: Option<u32>,
    pub record_codec: Option<VideoCodec>,
}

/// Resolved settings snapshot carried through the capture's later stages so
/// saving, upload, sound, and preview all use the same workflow configuration.
#[derive(Debug, Clone)]
pub struct CaptureExecutionContext {
    pub workflow_id: Option<String>,
    pub is_instant_capture: bool,
    pub copy_to_clipboard: bool,
    pub upload_path: Option<String>,
    pub file_name_template: Option<String>,
    pub screenshot_format: ScreenshotImageFormat,
    pub uploader: Option<SavedUploader>,
    pub sounds: SoundSettings,
    pub overlay_defaults: OverlayDefaultOverrides,
    pub capture_preview: CapturePreviewSettings,
    pub scrolling_capture: ScrollingCaptureSettings,
    pub record_audio: bool,
    pub record_fps: u32,
    pub record_codec: VideoCodec,
}

impl CaptureExecutionContext {
    pub fn resolve(
        settings: &Settings,
        workflow_id: Option<&str>,
        overrides: Option<&WorkflowOverrides>,
        is_instant_capture: bool,
    ) -> Self {
        let general = settings.get_general();
        let overrides = overrides.cloned().unwrap_or_default();

        let uploader = match &overrides.upload {
            UploadOverride::Inherit => settings
                .get_default_uploader()
                .filter(|uploader| uploader.auto_upload)
                .cloned(),
            UploadOverride::Disabled => None,
            UploadOverride::Specific(id) => settings.get_uploader(id).cloned(),
        };

        let mut overlay_defaults = settings.get_overlay_defaults().clone();
        for (overlay_type, attributes) in &overrides.overlay_defaults {
            overlay_defaults
                .entry(overlay_type.clone())
                .or_default()
                .extend(attributes.clone());
        }

        Self {
            workflow_id: workflow_id.map(str::to_owned),
            is_instant_capture,
            copy_to_clipboard: overrides
                .copy_to_clipboard
                .unwrap_or(general.copy_to_clipboard_on_capture),
            upload_path: overrides
                .upload_path
                .or_else(|| general.upload_path.clone()),
            file_name_template: overrides
                .file_name_template
                .or_else(|| general.file_name_template.clone()),
            screenshot_format: overrides
                .screenshot_format
                .unwrap_or(general.screenshot_format),
            uploader,
            sounds: SoundSettings {
                capture: overrides
                    .capture_sound
                    .unwrap_or_else(|| settings.get_sound_settings().capture.clone()),
                task_success: overrides
                    .task_success_sound
                    .unwrap_or_else(|| settings.get_sound_settings().task_success.clone()),
            },
            overlay_defaults,
            capture_preview: overrides
                .capture_preview
                .unwrap_or_else(|| settings.get_capture_preview().clone()),
            scrolling_capture: overrides
                .scrolling_capture
                .unwrap_or_else(|| settings.get_scrolling_capture().clone()),
            record_audio: overrides.record_audio.unwrap_or(general.record_audio),
            record_fps: overrides
                .record_fps
                .unwrap_or(general.record_fps)
                .clamp(1, 240),
            record_codec: overrides.record_codec.unwrap_or(general.record_codec),
        }
    }
}
