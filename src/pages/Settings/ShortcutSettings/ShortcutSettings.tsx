import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import styles from "./ShortcutSettings.module.scss";
import Button from "@core/components/Button/Button";
import Input from "@core/components/Input/Input";
import KeyRenderer from "@core/components/KeyRenderer/KeyRenderer";
import OverlayAttributeList from "@core/components/OverlayAttributeList/OverlayAttributeList";
import ScrollDistanceInput from "@core/components/ScrollDistanceInput/ScrollDistanceInput";
import Select from "@core/components/Select/Select";
import ShortcutPicker from "@core/components/ShortcutPicker/ShortcutPicker";
import { OVERLAY_DEFAULT_ATTRIBUTES, TOOL_TO_OVERLAY } from "@core/constants";
import { safeInvoke } from "@core/helpers/safeInvoke";
import { CODEC_LABELS, SCREENSHOT_FORMAT_LABELS, SCREENSHOT_FORMATS } from "@core/helpers/settingsLabels";
import useSettingsState from "@core/states/settingsState";
import useToastState from "@core/states/toastState";
import {
  CapturePreviewSettings,
  CaptureTarget,
  GeneralSettings,
  MonitorInfo,
  OverlayDefaultOverrides,
  PreviewClickAction,
  PreviewCorner,
  ScreenshotImageFormat,
  ScrollingCaptureSettings,
  SelectItem,
  ShortcutBinding,
  ShortcutKeys,
  ShortcutMethod,
  SoundSetting,
  SoundSettings,
  UploadOverride,
  VideoCodec,
  WorkflowOverrides,
} from "@core/types";
import { ImageOverlay } from "@core/types/imageOverlay";
import { SavedUploader } from "@core/types/request";
import { Copy, Crop, Monitor, Pencil, Plus, Trash2, X } from "lucide-solid";

type ActionType = ShortcutMethod["type"];
type RegionData = { x: number; y: number; width: number; height: number };

const ACTION_ITEMS: SelectItem<ActionType>[] = [
  { id: "screenshot", value: "screenshot", label: "Select region" },
  { id: "instantCapture", value: "instantCapture", label: "Instant capture" },
  { id: "scrollingCapture", value: "scrollingCapture", label: "Scrolling capture" },
  { id: "record", value: "record", label: "Screen recording" },
];

const CORNER_ITEMS: SelectItem<PreviewCorner>[] = [
  { id: "topLeft", value: "topLeft", label: "Top left" },
  { id: "topRight", value: "topRight", label: "Top right" },
  { id: "bottomLeft", value: "bottomLeft", label: "Bottom left" },
  { id: "bottomRight", value: "bottomRight", label: "Bottom right" },
];

const CLICK_ITEMS: SelectItem<PreviewClickAction>[] = [
  { id: "nothing", value: "nothing", label: "Do nothing" },
  { id: "close", value: "close", label: "Close preview" },
  { id: "openFile", value: "openFile", label: "Open file" },
  { id: "openFolder", value: "openFolder", label: "Open folder" },
  { id: "copyFile", value: "copyFile", label: "Copy file" },
  { id: "copyLink", value: "copyLink", label: "Copy link" },
];

const OVERLAY_TYPES = [...new Set(Object.values(TOOL_TO_OVERLAY))] as Exclude<ImageOverlay["type"], "draw">[];

const DEFAULT_PREVIEW: CapturePreviewSettings = {
  enabled: true,
  monitorId: null,
  corner: "bottomRight",
  marginX: 25,
  marginY: 25,
  maxWidth: 320,
  maxHeight: 240,
  autoDismissMs: 5000,
  leftClickAction: "close",
  rightClickAction: "nothing",
};

const DEFAULT_SCROLLING: ScrollingCaptureSettings = {
  maxFrames: 9,
  frameDelayMs: 400,
  scrollDistance: { type: "percent", data: 80 },
};

const DEFAULT_SOUNDS: SoundSettings = {
  capture: { enabled: true, instantCaptureEnabled: true, customFile: null, volume: 100 },
  taskSuccess: { enabled: true, instantCaptureEnabled: true, customFile: null, volume: 80 },
};

function emptyOverrides(): WorkflowOverrides {
  return { upload: { type: "inherit" }, overlayDefaults: {} };
}

function actionLabel(type: ActionType): string {
  return ACTION_ITEMS.find(item => item.id === type)?.label ?? type;
}

function defaultMethod(type: ActionType, monitors: MonitorInfo[]): ShortcutMethod {
  if (type === "instantCapture") {
    return monitors[0]
      ? { type, data: { type: "monitor", data: { id: monitors[0].id } } }
      : { type, data: { type: "region", data: { x: 0, y: 0, width: 100, height: 100 } } };
  }
  return { type } as ShortcutMethod;
}

function cloneBinding(binding: ShortcutBinding): ShortcutBinding {
  return structuredClone(binding);
}

function ShortcutSettings() {
  const { shortcuts, addShortcut, removeShortcut } = useSettingsState;
  const { pushToast } = useToastState;
  const [draft, setDraft] = createSignal<ShortcutBinding | null>(null);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [monitors, setMonitors] = createSignal<MonitorInfo[]>([]);
  const [uploaders, setUploaders] = createSignal<SavedUploader[]>([]);
  const [general, setGeneral] = createSignal<GeneralSettings | null>(null);
  const [sounds, setSounds] = createSignal<SoundSettings>(DEFAULT_SOUNDS);
  const [overlayDefaults, setOverlayDefaults] = createSignal<OverlayDefaultOverrides>({});
  const [previewDefaults, setPreviewDefaults] = createSignal<CapturePreviewSettings>(DEFAULT_PREVIEW);
  const [scrollingDefaults, setScrollingDefaults] = createSignal<ScrollingCaptureSettings>(DEFAULT_SCROLLING);
  const [availableCodecs, setAvailableCodecs] = createSignal<VideoCodec[]>(["h264"]);

  onMount(async () => {
    const results = await Promise.allSettled([
      safeInvoke("list_monitors"),
      safeInvoke("get_uploaders"),
      safeInvoke("get_general_settings"),
      safeInvoke("get_sound_settings"),
      safeInvoke("get_overlay_defaults"),
      safeInvoke("get_capture_preview_settings"),
      safeInvoke("get_scrolling_capture_settings"),
      safeInvoke("get_available_video_codecs"),
    ] as const);
    if (results[0].status === "fulfilled") setMonitors(results[0].value);
    if (results[1].status === "fulfilled") setUploaders(results[1].value);
    if (results[2].status === "fulfilled") setGeneral(results[2].value);
    if (results[3].status === "fulfilled") setSounds(results[3].value);
    if (results[4].status === "fulfilled") setOverlayDefaults(results[4].value);
    if (results[5].status === "fulfilled") setPreviewDefaults(results[5].value);
    if (results[6].status === "fulfilled") setScrollingDefaults(results[6].value);
    if (results[7].status === "fulfilled") setAvailableCodecs(results[7].value);
  });

  const monitorItems = createMemo(() =>
    monitors().map(m => ({ id: m.id, value: m.id, label: `${m.name}, ${m.width}×${m.height}` })),
  );
  const previewMonitorItems = createMemo(() => [
    { id: "", value: null as string | null, label: "Primary monitor" },
    ...monitors().map(m => ({ id: m.id, value: m.id as string | null, label: m.name })),
  ]);
  const formatItems = createMemo<SelectItem<ScreenshotImageFormat>[]>(() =>
    SCREENSHOT_FORMATS.map(format => ({ id: format, value: format, label: SCREENSHOT_FORMAT_LABELS[format] })),
  );
  const codecItems = createMemo<SelectItem<VideoCodec>[]>(() =>
    availableCodecs().map(codec => ({ id: codec, value: codec, label: CODEC_LABELS[codec] })),
  );
  const uploadItems = createMemo<SelectItem<UploadOverride>[]>(() => {
    const selected = draft()?.overrides.upload;
    const missing = selected?.type === "specific" && !uploaders().some(uploader => uploader.id === selected.data)
      ? [{ id: `specific:${selected.data}`, value: selected, label: "Missing uploader (select another)" }]
      : [];
    return [
      { id: "inherit", value: { type: "inherit" }, label: "Use global uploader behavior" },
      { id: "disabled", value: { type: "disabled" }, label: "Do not upload" },
      ...missing,
      ...uploaders().map(uploader => ({
      id: `specific:${uploader.id}`,
      value: { type: "specific", data: uploader.id } as UploadOverride,
      label: `Upload with ${uploader.name}`,
      })),
    ];
  });

  function uploadValue(upload: UploadOverride): string {
    return upload.type === "specific" ? `specific:${upload.data}` : upload.type;
  }

  function updateDraft(mutator: (next: ShortcutBinding) => void) {
    const current = draft();
    if (!current) return;
    const next = cloneBinding(current);
    mutator(next);
    setDraft(next);
  }

  function beginNew() {
    setDraft({
      id: crypto.randomUUID(),
      name: "Region capture",
      enabled: true,
      keys: { keys: [] },
      method: { type: "screenshot" },
      overrides: emptyOverrides(),
    });
  }

  function beginEdit(binding: ShortcutBinding) {
    const next = cloneBinding(binding);
    if (!next.name) next.name = actionLabel(next.method.type);
    next.overrides ??= emptyOverrides();
    next.overrides.upload ??= { type: "inherit" };
    next.overrides.overlayDefaults ??= {};
    setDraft(next);
  }

  async function save() {
    const current = draft();
    if (!current || current.keys.keys.length === 0 || !current.name.trim()) return;
    try {
      await addShortcut({ ...cloneBinding(current), name: current.name.trim() });
      setDraft(null);
    } catch (error) {
      pushToast(`Could not save the hotkey: ${typeof error === "string" ? error : JSON.stringify(error)}`, "error", 6000);
    }
  }

  async function remove(binding: ShortcutBinding) {
    try {
      await removeShortcut(binding.id);
      if (draft()?.id === binding.id) setDraft(null);
    } catch (error) {
      pushToast(`Could not remove the hotkey: ${typeof error === "string" ? error : JSON.stringify(error)}`, "error", 6000);
    }
  }

  async function setEnabled(binding: ShortcutBinding, enabled: boolean) {
    try {
      await addShortcut({ ...cloneBinding(binding), enabled });
    } catch (error) {
      pushToast(`Could not update the hotkey: ${typeof error === "string" ? error : JSON.stringify(error)}`, "error", 6000);
    }
  }

  function duplicate(binding: ShortcutBinding) {
    const copy = cloneBinding(binding);
    copy.id = crypto.randomUUID();
    copy.name = `${binding.name || actionLabel(binding.method.type)} copy`;
    copy.keys = { keys: [] };
    setDraft(copy);
  }

  function setAction(type: ActionType) {
    updateDraft(next => {
      const previousType = next.method.type;
      next.method = defaultMethod(type, monitors());
      if (!next.name || next.name === actionLabel(previousType) || (previousType === "screenshot" && next.name === "Region capture")) {
        next.name = actionLabel(type);
      }
    });
  }

  function setOverride<K extends keyof WorkflowOverrides>(key: K, value: WorkflowOverrides[K] | undefined) {
    updateDraft(next => {
      if (value === undefined) delete next.overrides[key];
      else next.overrides[key] = value as never;
    });
  }

  async function selectRegion() {
    try {
      const unlisten = await listen<RegionData | null>("region-pick://result", event => {
        unlisten();
        if (!event.payload) return;
        updateDraft(next => {
          next.method = { type: "instantCapture", data: { type: "region", data: event.payload! } };
        });
      });
      await safeInvoke("start_region_pick");
    } catch (error) {
      pushToast(`Could not select a region: ${typeof error === "string" ? error : JSON.stringify(error)}`, "error", 6000);
    }
  }

  function overrideCount(binding: ShortcutBinding): number {
    const overrides = binding.overrides ?? emptyOverrides();
    let count = Object.entries(overrides).filter(([key, value]) =>
      key !== "upload" && key !== "overlayDefaults" && value !== undefined,
    ).length;
    if (overrides.upload?.type !== "inherit") count++;
    if (Object.keys(overrides.overlayDefaults ?? {}).length) count++;
    return count;
  }

  function effectiveOverlayAttributes(type: Exclude<ImageOverlay["type"], "draw">) {
    const attributes = structuredClone(OVERLAY_DEFAULT_ATTRIBUTES[type]);
    const layers = [overlayDefaults()[type], draft()?.overrides.overlayDefaults[type]];
    for (const layer of layers) {
      if (!layer) continue;
      for (const [name, value] of Object.entries(layer)) {
        if (name in attributes) (attributes as any)[name].value = value;
      }
    }
    return attributes;
  }

  function enableOverlay(type: Exclude<ImageOverlay["type"], "draw">, enabled: boolean) {
    updateDraft(next => {
      if (!enabled) {
        delete next.overrides.overlayDefaults[type];
        return;
      }
      const values: Record<string, unknown> = {};
      for (const [name, attribute] of Object.entries(effectiveOverlayAttributes(type))) {
        values[name] = (attribute as { value: unknown }).value;
      }
      next.overrides.overlayDefaults[type] = values as never;
    });
  }

  function setOverlayValue(type: Exclude<ImageOverlay["type"], "draw">, name: string, value: unknown) {
    updateDraft(next => {
      next.overrides.overlayDefaults[type] ??= {} as never;
      (next.overrides.overlayDefaults[type] as Record<string, unknown>)[name] = value;
    });
  }

  function renderSoundOverride(key: "captureSound" | "taskSuccessSound", title: string, fallback: SoundSetting) {
    const value = () => draft()?.overrides[key];
    return <div class={styles.OverrideBlock}>
      <label class={styles.OverrideHeader}>
        <input
          type="checkbox"
          checked={value() !== undefined}
          onChange={event => setOverride(key, event.currentTarget.checked ? structuredClone(fallback) : undefined)}
        />
        <span><strong>{title}</strong><small>{value() ? "Custom for this hotkey" : "Uses global sound settings"}</small></span>
      </label>
      <Show when={value()} keyed>{sound => <div class={styles.InlineFields}>
        <label><input type="checkbox" checked={sound.enabled} onChange={event => setOverride(key, { ...sound, enabled: event.currentTarget.checked })} /> Enabled</label>
        <Show when={draft()?.method.type === "instantCapture"}>
          <label><input type="checkbox" checked={sound.instantCaptureEnabled} onChange={event => setOverride(key, { ...sound, instantCaptureEnabled: event.currentTarget.checked })} /> Play for instant captures</label>
        </Show>
        <label>Volume <input type="range" min="0" max="100" value={sound.volume} onInput={event => setOverride(key, { ...sound, volume: event.currentTarget.valueAsNumber })} /></label>
        <span>{sound.volume}%</span>
      </div>}</Show>
    </div>;
  }

  return <div class={styles.ShortcutsContainer}>
    <Show when={draft()} keyed fallback={<>
      <div class={styles.ListHeader}>
        <div>
          <div class={styles.SectionTitle}>Hotkey workflows</div>
          <div class={styles.SectionDescription}>Each hotkey chooses an action and can override capture-specific defaults.</div>
        </div>
        <Button onClick={beginNew}><span class={styles.ButtonWithIcon}><Plus size={16} /> Add hotkey</span></Button>
      </div>

      <Show when={shortcuts.length} fallback={<div class={styles.Empty}>No hotkeys configured.</div>}>
        <div class={styles.WorkflowList}>
          <For each={shortcuts}>{binding => <div class={styles.WorkflowRow}>
            <label class={styles.EnabledToggle} title={binding.enabled ? "Enabled" : "Disabled"}>
              <input
                type="checkbox"
                checked={binding.enabled}
                onChange={event => setEnabled(binding, event.currentTarget.checked)}
              />
            </label>
            <div class={styles.WorkflowInfo} onClick={() => beginEdit(binding)}>
              <strong>{binding.name || actionLabel(binding.method.type)}</strong>
              <span>{actionLabel(binding.method.type)}{overrideCount(binding) ? ` · ${overrideCount(binding)} overrides` : " · Global defaults"}</span>
            </div>
            <div class={styles.Keys} onClick={() => beginEdit(binding)}>
              <KeyRenderer keys={binding.keys} size={18} placeholder="No key assigned" />
            </div>
            <Button isIcon tooltip="Edit" onClick={() => beginEdit(binding)}><Pencil size={17} /></Button>
            <Button isIcon tooltip="Duplicate" onClick={() => duplicate(binding)}><Copy size={17} /></Button>
            <Button isIcon tooltip="Delete" onClick={() => remove(binding)}><Trash2 size={17} /></Button>
          </div>}</For>
        </div>
      </Show>
    </>}>
      {current => <div class={styles.Editor}>
        <div class={styles.EditorHeader}>
          <Button isIcon tooltip="Close" onClick={() => setDraft(null)}><X size={18} /></Button>
          <div><div class={styles.SectionTitle}>{shortcuts.some(item => item.id === current.id) ? "Edit hotkey" : "New hotkey"}</div><div class={styles.SectionDescription}>Unchecked options continue using global settings.</div></div>
          <div class={styles.HeaderActions}><Button color="var(--secondary-bg-color)" onClick={() => setDraft(null)}>Cancel</Button><Button disabled={!current.name.trim() || current.keys.keys.length === 0} onClick={save}>Save</Button></div>
        </div>

        <section class={styles.Card}>
          <h3>Hotkey</h3>
          <div class={styles.FormGrid}>
            <label><span>Name</span><Input value={current.name} onInput={event => updateDraft(next => next.name = event.currentTarget.value)} /></label>
            <label><span>Action</span><Select value={current.method.type} items={ACTION_ITEMS} onItemClick={item => setAction(item.value)} /></label>
            <label><span>Shortcut</span><button class={styles.KeyPicker} onClick={() => setPickerOpen(true)}><KeyRenderer keys={current.keys} size={20} placeholder="Choose shortcut" /></button></label>
            <label class={styles.CheckRow}><input type="checkbox" checked={current.enabled} onChange={event => updateDraft(next => next.enabled = event.currentTarget.checked)} /> Enabled</label>
          </div>
        </section>

        <Show when={current.method.type === "instantCapture"}>
          <section class={styles.Card}><h3>Instant-capture target</h3>
            <div class={styles.TargetTypeToggle}>
              <Button color={current.method.type === "instantCapture" && current.method.data.type === "monitor" ? undefined : "var(--secondary-bg-color)"} onClick={() => updateDraft(next => next.method = { type: "instantCapture", data: { type: "monitor", data: { id: monitors()[0]?.id ?? "" } } })}><span class={styles.ButtonWithIcon}><Monitor size={16} /> Monitor</span></Button>
              <Button color={current.method.type === "instantCapture" && current.method.data.type === "region" ? undefined : "var(--secondary-bg-color)"} onClick={() => updateDraft(next => next.method = { type: "instantCapture", data: { type: "region", data: { x: 0, y: 0, width: 100, height: 100 } } })}><span class={styles.ButtonWithIcon}><Crop size={16} /> Fixed region</span></Button>
            </div>
            <Show when={current.method.type === "instantCapture" && current.method.data.type === "monitor"}>
              <Select value={current.method.type === "instantCapture" && current.method.data.type === "monitor" ? current.method.data.data.id : ""} items={monitorItems()} onItemClick={item => updateDraft(next => next.method = { type: "instantCapture", data: { type: "monitor", data: { id: item.value } } })} />
            </Show>
            <Show when={current.method.type === "instantCapture" && current.method.data.type === "region"}>
              <div class={styles.RegionFields}>
                <For each={(["x", "y", "width", "height"] as const)}>{field => <label><span>{field}</span><Input type="number" min={field === "width" || field === "height" ? 1 : undefined} value={current.method.type === "instantCapture" && current.method.data.type === "region" ? current.method.data.data[field] : 0} onChange={event => updateDraft(next => { if (next.method.type === "instantCapture" && next.method.data.type === "region") next.method.data.data[field] = event.currentTarget.valueAsNumber || 0; })} /></label>}</For>
              </div>
              <Button onClick={selectRegion}><span class={styles.ButtonWithIcon}><Crop size={16} /> Select on screen</span></Button>
            </Show>
          </section>
        </Show>

        <section class={styles.Card}><h3>Output and upload</h3>
          <div class={styles.OverrideGrid}>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.copyToClipboard !== undefined} onChange={event => setOverride("copyToClipboard", event.currentTarget.checked ? (general()?.copyToClipboardOnCapture ?? true) : undefined)} /> Copy to clipboard</span><Show when={current.overrides.copyToClipboard !== undefined}><input type="checkbox" checked={current.overrides.copyToClipboard} onChange={event => setOverride("copyToClipboard", event.currentTarget.checked)} /></Show><small>{current.overrides.copyToClipboard === undefined ? `Inherited: ${general()?.copyToClipboardOnCapture ? "On" : "Off"}` : "Overridden"}</small></label>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.screenshotFormat !== undefined} onChange={event => setOverride("screenshotFormat", event.currentTarget.checked ? (general()?.screenshotFormat ?? "webp") : undefined)} /> Screenshot format</span><Show when={current.overrides.screenshotFormat}><Select value={current.overrides.screenshotFormat!} items={formatItems()} onItemClick={item => setOverride("screenshotFormat", item.value)} /></Show><small>{current.overrides.screenshotFormat ? "Overridden" : `Inherited: ${SCREENSHOT_FORMAT_LABELS[general()?.screenshotFormat ?? "webp"]}`}</small></label>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.uploadPath !== undefined} onChange={event => setOverride("uploadPath", event.currentTarget.checked ? (general()?.uploadPath ?? "${year}-${month}") : undefined)} /> Save path template</span><Show when={current.overrides.uploadPath !== undefined}><Input value={current.overrides.uploadPath ?? ""} onInput={event => setOverride("uploadPath", event.currentTarget.value)} /></Show><small>{current.overrides.uploadPath === undefined ? `Inherited: ${general()?.uploadPath ?? "default"}` : "Overridden"}</small></label>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.fileNameTemplate !== undefined} onChange={event => setOverride("fileNameTemplate", event.currentTarget.checked ? (general()?.fileNameTemplate ?? "${process}_${random:10}") : undefined)} /> File name template</span><Show when={current.overrides.fileNameTemplate !== undefined}><Input value={current.overrides.fileNameTemplate ?? ""} onInput={event => setOverride("fileNameTemplate", event.currentTarget.value)} /></Show><small>{current.overrides.fileNameTemplate === undefined ? `Inherited: ${general()?.fileNameTemplate ?? "default"}` : "Overridden"}</small></label>
          </div>
          <label class={styles.SelectField}><span>Uploader</span><Select value={uploadValue(current.overrides.upload)} items={uploadItems()} onItemClick={item => setOverride("upload", item.value)} /></label>
        </section>

        <section class={styles.Card}><h3>Sounds</h3>
          {renderSoundOverride("captureSound", "Screenshot captured", sounds().capture)}
          {renderSoundOverride("taskSuccessSound", "Task finished successfully", sounds().taskSuccess)}
        </section>

        <Show when={current.method.type !== "instantCapture" && current.method.type !== "record"}>
          <section class={styles.Card}><h3>Overlay defaults</h3><p class={styles.CardHint}>Override starting values for annotations created in this workflow.</p>
            <For each={OVERLAY_TYPES}>{type => <div class={styles.OverrideBlock}>
              <label class={styles.OverrideHeader}><input type="checkbox" checked={current.overrides.overlayDefaults[type] !== undefined} onChange={event => enableOverlay(type, event.currentTarget.checked)} /><span><strong>{type[0].toUpperCase() + type.slice(1)}</strong><small>{current.overrides.overlayDefaults[type] ? "Custom for this hotkey" : "Uses global overlay defaults"}</small></span></label>
              <Show when={current.overrides.overlayDefaults[type]}><OverlayAttributeList attributes={effectiveOverlayAttributes(type)} onChange={(name, value) => setOverlayValue(type, String(name), value)} /></Show>
            </div>}</For>
          </section>
        </Show>

        <section class={styles.Card}><h3>Capture preview</h3>
          <label class={styles.OverrideHeader}><input type="checkbox" checked={current.overrides.capturePreview !== undefined} onChange={event => setOverride("capturePreview", event.currentTarget.checked ? structuredClone(previewDefaults()) : undefined)} /><span><strong>Override preview settings</strong><small>{current.overrides.capturePreview ? "Custom for this hotkey" : "Uses global preview settings"}</small></span></label>
          <Show when={current.overrides.capturePreview} keyed>{preview => <div class={styles.FormGrid}>
            <label class={styles.CheckRow}><input type="checkbox" checked={preview.enabled} onChange={event => setOverride("capturePreview", { ...preview, enabled: event.currentTarget.checked })} /> Show preview</label>
            <label><span>Monitor</span><Select value={preview.monitorId ?? ""} items={previewMonitorItems()} onItemClick={item => setOverride("capturePreview", { ...preview, monitorId: item.value })} /></label>
            <label><span>Corner</span><Select value={preview.corner} items={CORNER_ITEMS} onItemClick={item => setOverride("capturePreview", { ...preview, corner: item.value })} /></label>
            <label><span>Auto-dismiss (ms, 0 = never)</span><Input type="number" min={0} value={preview.autoDismissMs} onChange={event => setOverride("capturePreview", { ...preview, autoDismissMs: Math.max(0, event.currentTarget.valueAsNumber || 0) })} /></label>
            <label><span>Maximum width</span><Input type="number" min={1} value={preview.maxWidth} onChange={event => setOverride("capturePreview", { ...preview, maxWidth: Math.max(1, event.currentTarget.valueAsNumber || 1) })} /></label>
            <label><span>Maximum height</span><Input type="number" min={1} value={preview.maxHeight} onChange={event => setOverride("capturePreview", { ...preview, maxHeight: Math.max(1, event.currentTarget.valueAsNumber || 1) })} /></label>
            <label><span>Horizontal margin</span><Input type="number" min={0} value={preview.marginX} onChange={event => setOverride("capturePreview", { ...preview, marginX: Math.max(0, event.currentTarget.valueAsNumber || 0) })} /></label>
            <label><span>Vertical margin</span><Input type="number" min={0} value={preview.marginY} onChange={event => setOverride("capturePreview", { ...preview, marginY: Math.max(0, event.currentTarget.valueAsNumber || 0) })} /></label>
            <label><span>Left click</span><Select value={preview.leftClickAction} items={CLICK_ITEMS} onItemClick={item => setOverride("capturePreview", { ...preview, leftClickAction: item.value })} /></label>
            <label><span>Right click</span><Select value={preview.rightClickAction} items={CLICK_ITEMS} onItemClick={item => setOverride("capturePreview", { ...preview, rightClickAction: item.value })} /></label>
          </div>}</Show>
        </section>

        <Show when={current.method.type === "scrollingCapture"}>
          <section class={styles.Card}><h3>Scrolling capture</h3>
            <label class={styles.OverrideHeader}><input type="checkbox" checked={current.overrides.scrollingCapture !== undefined} onChange={event => setOverride("scrollingCapture", event.currentTarget.checked ? structuredClone(scrollingDefaults()) : undefined)} /><span><strong>Override scrolling defaults</strong><small>{current.overrides.scrollingCapture ? "Custom for this hotkey" : "Uses global scrolling settings"}</small></span></label>
            <Show when={current.overrides.scrollingCapture} keyed>{scrolling => <div class={styles.FormGrid}>
              <label><span>Maximum frames</span><Input type="number" min={1} max={500} value={scrolling.maxFrames} onChange={event => setOverride("scrollingCapture", { ...scrolling, maxFrames: Math.max(1, event.currentTarget.valueAsNumber || 1) })} /></label>
              <label><span>Frame delay (ms)</span><Input type="number" min={50} max={5000} value={scrolling.frameDelayMs} onChange={event => setOverride("scrollingCapture", { ...scrolling, frameDelayMs: Math.max(50, event.currentTarget.valueAsNumber || 50) })} /></label>
              <label><span>Scroll distance</span><ScrollDistanceInput value={scrolling.scrollDistance} onChange={scrollDistance => setOverride("scrollingCapture", { ...scrolling, scrollDistance })} /></label>
            </div>}</Show>
          </section>
        </Show>

        <Show when={current.method.type === "record"}>
          <section class={styles.Card}><h3>Recording</h3><div class={styles.OverrideGrid}>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.recordAudio !== undefined} onChange={event => setOverride("recordAudio", event.currentTarget.checked ? (general()?.recordAudio ?? true) : undefined)} /> Record system audio</span><Show when={current.overrides.recordAudio !== undefined}><input type="checkbox" checked={current.overrides.recordAudio} onChange={event => setOverride("recordAudio", event.currentTarget.checked)} /></Show><small>{current.overrides.recordAudio === undefined ? "Inherited" : "Overridden"}</small></label>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.recordFps !== undefined} onChange={event => setOverride("recordFps", event.currentTarget.checked ? (general()?.recordFps ?? 30) : undefined)} /> Frame rate</span><Show when={current.overrides.recordFps !== undefined}><Input type="number" min={1} max={240} value={current.overrides.recordFps ?? 30} onChange={event => setOverride("recordFps", Math.min(240, Math.max(1, event.currentTarget.valueAsNumber || 1)))} /></Show><small>{current.overrides.recordFps === undefined ? `Inherited: ${general()?.recordFps ?? 30}` : "Overridden"}</small></label>
            <label class={styles.OverrideField}><span><input type="checkbox" checked={current.overrides.recordCodec !== undefined} onChange={event => setOverride("recordCodec", event.currentTarget.checked ? (general()?.recordCodec ?? "h264") : undefined)} /> Video codec</span><Show when={current.overrides.recordCodec}><Select value={current.overrides.recordCodec!} items={codecItems()} onItemClick={item => setOverride("recordCodec", item.value)} /></Show><small>{current.overrides.recordCodec === undefined ? `Inherited: ${CODEC_LABELS[general()?.recordCodec ?? "h264"]}` : "Overridden"}</small></label>
          </div></section>
        </Show>
      </div>}
    </Show>

    <ShortcutPicker preRegisteredShortcuts={shortcuts.filter(item => item.id !== draft()?.id).map(item => item.keys)} show={pickerOpen()} onHide={() => setPickerOpen(false)} onConfirm={(keys: ShortcutKeys) => { updateDraft(next => next.keys = keys); setPickerOpen(false); }} />
  </div>;
}

export default ShortcutSettings;
