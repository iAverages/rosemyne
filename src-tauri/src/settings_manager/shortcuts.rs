use std::{error::Error, fmt::Display};

use global_hotkey::{
    HotKeyState,
    hotkey::{HotKey, HotKeyParseError},
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{
    Error as PluginError, GlobalShortcutExt, Shortcut, ShortcutEvent,
};

use crate::{
    HistoryStoreHandler, ScreenshotManagerHandler, ScreenshotWindowHandler, SettingsHandler,
    screen_manager::commands::{open_record_overlay, open_scroll_capture_overlay, take_screenshot},
    settings_manager::workflow::{CaptureExecutionContext, WorkflowOverrides},
};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShortcutKey {
    pub key: String,
    pub char: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShortcutKeys {
    keys: Vec<ShortcutKey>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBinding {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub method: ShortcutMethod,
    pub keys: ShortcutKeys,
    #[serde(default)]
    pub overrides: WorkflowOverrides,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum ShortcutMethod {
    Screenshot,
    InstantCapture(CaptureTarget),
    /// Toggles screen recording: opens the region-select overlay when idle,
    /// stops and saves the active recording otherwise.
    Record,
    /// Opens the region-select overlay in scrolling-capture mode.
    ScrollingCapture,
}

/// Where an instant (no-overlay) capture grabs its pixels from.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum CaptureTarget {
    Monitor {
        id: String,
    },
    Region {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
}

#[derive(Debug)]
pub enum ShortcutError {
    HotKeyParseError(HotKeyParseError),
    PluginError(PluginError),
}

impl Display for ShortcutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HotKeyParseError(error) => {
                f.write_str(&format!("ShortcutError::IoError: {}", error))
            }
            Self::PluginError(error) => {
                f.write_str(&format!("ShortcutError::SerdeError: {}", error))
            }
        }
    }
}

impl Error for ShortcutError {}

impl Serialize for ShortcutError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            ShortcutError::HotKeyParseError(error) => serializer.serialize_newtype_variant(
                "ShortcutError",
                0,
                "hotKeyParseError",
                &error.to_string(),
            ),
            ShortcutError::PluginError(error) => serializer.serialize_newtype_variant(
                "ShortcutError",
                0,
                "pluginError",
                &error.to_string(),
            ),
        }
    }
}

impl From<HotKeyParseError> for ShortcutError {
    fn from(value: HotKeyParseError) -> Self {
        Self::HotKeyParseError(value)
    }
}

impl From<PluginError> for ShortcutError {
    fn from(value: PluginError) -> Self {
        Self::PluginError(value)
    }
}

impl Display for ShortcutKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let keys: Vec<_> = self.keys.iter().map(|k| k.key.as_str()).collect();
        write!(f, "{}", keys.join("+"))
    }
}

impl TryInto<HotKey> for ShortcutKeys {
    type Error = HotKeyParseError;

    fn try_into(self) -> Result<HotKey, Self::Error> {
        HotKey::try_from(self.to_string())
    }
}

impl ShortcutBinding {
    pub fn register(&self, app_handle: &AppHandle) -> Result<(), ShortcutError> {
        if !self.enabled {
            return Ok(());
        }
        let hotkey: HotKey = self.keys.clone().try_into()?;

        Ok(app_handle.global_shortcut().register(hotkey)?)
    }

    pub fn unregister(&self, app_handle: &AppHandle) -> Result<(), ShortcutError> {
        if !self.enabled {
            return Ok(());
        }
        let hotkey: HotKey = self.keys.clone().try_into()?;

        Ok(app_handle.global_shortcut().unregister(hotkey)?)
    }

    pub fn is_registered(&self, app_handle: &AppHandle) -> Result<bool, ShortcutError> {
        let hotkey: HotKey = self.keys.clone().try_into()?;

        Ok(app_handle.global_shortcut().is_registered(hotkey))
    }

    pub fn matches(&self, shortcut: &HotKey) -> Result<bool, ShortcutError> {
        if !self.enabled {
            return Ok(false);
        }
        let hotkey: HotKey = self.keys.clone().try_into()?;

        Ok(hotkey.matches(shortcut.mods, shortcut.key))
    }
}

pub fn shortcut_handler(app_handle: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != HotKeyState::Pressed {
        return;
    }

    let app_handle = app_handle.clone();
    let shortcut = *shortcut;

    tauri::async_runtime::spawn(async move {
        let settings = app_handle.state::<SettingsHandler>();
        let settings = settings.read().await;
        let matching_binding = settings
            .get_shortcuts()
            .iter()
            .find(|existing| existing.matches(&shortcut).unwrap_or(false))
            .cloned();

        let context = matching_binding.as_ref().map(|binding| {
            CaptureExecutionContext::resolve(
                &settings,
                Some(&binding.id),
                Some(&binding.overrides),
                matches!(binding.method, ShortcutMethod::InstantCapture(_)),
            )
        });
        drop(settings);

        let binding = match matching_binding {
            Some(binding) => binding,
            None => {
                println!("Unknown shortcut {:#?}", shortcut);
                return;
            }
        };
        let method = binding.method;
        let context = context.expect("matching binding has a resolved context");

        let capture_target = match method {
            ShortcutMethod::Screenshot => None,
            ShortcutMethod::InstantCapture(target) => Some(target),
            ShortcutMethod::Record => {
                if crate::recording::commands::is_recording(&app_handle).await {
                    if let Err(err) =
                        crate::recording::commands::finish_recording(&app_handle).await
                    {
                        eprintln!("Failed to stop the recording: {}", err);
                    }
                } else {
                    let window_handler = app_handle.state::<ScreenshotWindowHandler>();
                    let _ = open_record_overlay(window_handler.inner(), &app_handle, context).await;
                }
                return;
            }
            ShortcutMethod::ScrollingCapture => {
                let window_handler = app_handle.state::<ScreenshotWindowHandler>();
                let _ =
                    open_scroll_capture_overlay(window_handler.inner(), &app_handle, context).await;
                return;
            }
        };

        let window_handler = app_handle.state::<ScreenshotWindowHandler>();
        let screenshot_manager = app_handle.state::<ScreenshotManagerHandler>();
        let history_store = app_handle.state::<HistoryStoreHandler>();
        let _ = take_screenshot(
            window_handler.inner(),
            screenshot_manager.inner(),
            history_store.inner(),
            &app_handle,
            capture_target,
            context,
        )
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings_manager::workflow::UploadOverride;
    use serde_json::json;

    #[test]
    fn legacy_binding_inherits_new_workflow_fields() {
        let binding: ShortcutBinding = serde_json::from_value(json!({
            "id": "legacy-region",
            "method": { "type": "screenshot" },
            "keys": {
                "keys": [
                    { "key": "CONTROL", "char": "Ctrl" },
                    { "key": "KEYS", "char": "S" }
                ]
            }
        }))
        .expect("legacy shortcut should still deserialize");

        assert_eq!(binding.name, "");
        assert!(binding.enabled);
        assert!(matches!(binding.overrides.upload, UploadOverride::Inherit));
        assert!(binding.overrides.overlay_defaults.is_empty());
        assert!(binding.overrides.capture_sound.is_none());
    }

    #[test]
    fn disabled_binding_never_matches_its_registered_keys() {
        let binding = ShortcutBinding {
            id: "disabled".into(),
            name: "Disabled capture".into(),
            enabled: false,
            method: ShortcutMethod::Screenshot,
            keys: ShortcutKeys {
                keys: vec![ShortcutKey {
                    key: "KEYS".into(),
                    char: "S".into(),
                }],
            },
            overrides: WorkflowOverrides::default(),
        };
        let hotkey: HotKey = binding.keys.clone().try_into().expect("valid test hotkey");

        assert!(!binding.matches(&hotkey).expect("matching should succeed"));
    }

    #[test]
    fn workflow_overrides_use_the_tagged_upload_shape() {
        let mut overrides = WorkflowOverrides::default();
        overrides.upload = UploadOverride::Specific("uploader-1".into());
        overrides.copy_to_clipboard = Some(false);

        let json = serde_json::to_value(overrides).expect("overrides should serialize");

        assert_eq!(
            json["upload"],
            json!({ "type": "specific", "data": "uploader-1" })
        );
        assert_eq!(json["copyToClipboard"], false);
    }
}
