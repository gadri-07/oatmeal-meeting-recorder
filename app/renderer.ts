// Renderer: everything you see in the window.
//
// Permissions come from the Recall SDK (via preload.ts). Meeting detection,
// recording and recordings are wired up in the next steps.

// ---------- Types ----------

// Is there a Google Meet open right now, and are we recording it?
type MeetingState = "none" | "detected" | "recording";

// Where a recording is in its life. Later, webhooks from Recall move it along.
type RecordingStatus = "recording" | "uploading" | "transcribing" | "ready" | "failed";

interface TranscriptTurn {
  speaker: string;
  time: string;
  text: string;
}

// Matches what the server stores (server/store.ts)
interface Recording {
  id: string; // Recall's SDK upload ID
  recordingId: string | null; // Recall's recording ID
  title: string;
  startedAt: string;
  endedAt: string | null;
  status: RecordingStatus;
  rawMedia: boolean | null; // true = Raw Media, false = local capture, null = not known yet
  transcriptId: string | null; // set when Recall finishes the transcript
  transcriptFailed: boolean;
}

interface Permission {
  id: string; // the name the Recall SDK uses
  name: string;
  why: string;
  optional?: boolean; // optional permissions don't block recording
}

// The statuses the Recall SDK reports for each permission
type SdkPermissionStatus = "granted" | "not_requested" | "denied" | "not_installed" | "error";

// A meeting the Recall SDK detected (id is what startRecording needs)
interface Meeting {
  id: string;
  title?: string;
  url?: string;
}

// Whether we're recording right now, and in which capture mode
interface CaptureState {
  recording: boolean;
  rawMedia: boolean | null;
}

// What preload.ts exposes on window.oatmeal
interface Window {
  oatmeal: {
    getPermissions(): Promise<Record<string, SdkPermissionStatus>>;
    requestPermission(permission: string): Promise<null>;
    onPermissionStatus(callback: (update: { permission: string; status: SdkPermissionStatus }) => void): void;
    getMeeting(): Promise<Meeting | null>;
    onMeeting(callback: (meeting: Meeting | null) => void): void;
    startRecording(): Promise<void>;
    stopRecording(): Promise<void>;
    getRecordingState(): Promise<CaptureState>;
    onRecordingState(callback: (state: CaptureState) => void): void;
    listRecordings(): Promise<Recording[]>;
    onRecordingsChanged(callback: () => void): void;
    getVideoUrl(id: string): Promise<string | null>;
    getTranscript(id: string): Promise<TranscriptTurn[]>;
  };
}

// ---------- Data ----------

const today = new Date();
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

// Loaded from our server. Each Start adds one; Recall's webhooks move it from Uploading to Ready.
let recordings: Recording[] = [];

const permissions: Permission[] = [
  { id: "accessibility", name: "Accessibility", why: "Detects when a meeting window opens" },
  // Raw Media doesn't need these two. They're the fallback if Raw Media can't start (local capture).
  { id: "microphone", name: "Microphone", why: "Only used if Raw Media isn't available", optional: true },
  { id: "screen-capture", name: "Screen recording", why: "Only used if Raw Media isn't available", optional: true },
];

// Real status of each permission, reported by the Recall SDK
const permissionStatus: Record<string, SdkPermissionStatus> = {};

// ---------- App state ----------

let meetingState: MeetingState = "none";
let currentMeeting: Meeting | null = null;
let recordingStartedAt = 0;
let liveRawMedia: boolean | null = null; // capture mode of the recording in progress
let starting = false; // waiting for the server + SDK after clicking Start
let openRecording: { id: string; status: RecordingStatus } | null = null; // shown in the detail view
let timerId: number | undefined;

// ---------- Small helpers ----------

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

// Escape text before putting it into HTML (transcripts will come from real users later).
function escapeHtml(text: string): string {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function dateLabel(date: Date): string {
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

function elapsed(): string {
  const seconds = Math.floor((Date.now() - recordingStartedAt) / 1000);
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function setupNeeded(): boolean {
  const required = [...permissions.filter((p) => !p.optional).map((p) => p.id), "browser-automation"];
  return required.some((id) => permissionStatus[id] !== "granted");
}

const STATUS_LABELS: Record<RecordingStatus, string> = {
  recording: "Recording",
  uploading: "Uploading",
  transcribing: "Transcribing",
  ready: "Ready",
  failed: "Failed",
};

function statusPill(status: RecordingStatus): string {
  return `<span class="pill ${status}">${STATUS_LABELS[status]}</span>`;
}

function captureBadge(rawMedia: boolean | null): string {
  if (rawMedia === null) return ""; // the SDK hasn't said yet
  return rawMedia
    ? `<span class="badge raw-media">Raw Media</span>`
    : `<span class="badge">Local capture</span>`;
}

function durationText(rec: Recording): string {
  if (!rec.endedAt) return "In progress";
  const minutes = Math.max(1, Math.round((Date.parse(rec.endedAt) - Date.parse(rec.startedAt)) / 60000));
  return `${minutes} min`;
}

// Errors from main arrive as "Error invoking remote method 'x': Error: message". Keep just the message.
function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function showError(message: string | null) {
  const el = byId("error-message");
  el.textContent = message ?? "";
  el.classList.toggle("hidden", !message);
}

// ---------- Views ----------

function showView(name: "recordings" | "detail" | "setup", scrollToTop = true) {
  if (scrollToTop) document.querySelector("main")?.scrollTo(0, 0); // start each view at the top
  if (name !== "detail") openRecording = null;
  for (const view of ["recordings", "detail", "setup"]) {
    byId(`view-${view}`).classList.toggle("hidden", view !== name);
  }
  // Highlight the sidebar item ("detail" lives under Recordings)
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((item) => {
    const target = name === "detail" ? "recordings" : name;
    item.classList.toggle("active", item.dataset.view === target);
  });
}

// Top bar: the one Start/Stop button, plus a live indicator while recording.
function renderTopbar() {
  const button = byId<HTMLButtonElement>("record-button");
  const indicator = byId("live-indicator");

  if (meetingState === "recording") {
    button.disabled = false;
    button.className = "record-button stop";
    button.textContent = "■ Stop";
    button.title = "";
    indicator.innerHTML = `<span class="red-dot"></span><span class="timer">${elapsed()}</span>${captureBadge(liveRawMedia)}`;
  } else if (starting) {
    button.disabled = true;
    button.className = "record-button";
    button.textContent = "Starting…";
    indicator.innerHTML = "";
  } else {
    button.disabled = meetingState === "none" || setupNeeded();
    button.className = "record-button";
    button.textContent = "● Start recording";
    button.title = setupNeeded()
      ? "Finish setup first"
      : meetingState === "none"
        ? "Open a Google Meet in Chrome first"
        : "";
    indicator.innerHTML = "";
  }
}

// Banner above the list: tells you what the app sees right now.
function renderBanner() {
  const banner = byId("meeting-banner");
  banner.className = `banner ${meetingState}`;

  if (setupNeeded() && meetingState !== "recording") {
    banner.className = "banner setup";
    banner.innerHTML = `<span class="amber-dot"></span>Finish setup to start recording.<button id="go-to-setup" class="link-button">Go to Setup →</button>`;
    byId("go-to-setup").addEventListener("click", () => showView("setup"));
  } else if (meetingState === "none") {
    banner.innerHTML = `<span class="grey-dot"></span>Join a Google Meet in Chrome to start recording.`;
  } else if (meetingState === "detected") {
    const title = currentMeeting?.title ? `: ${escapeHtml(currentMeeting.title)}` : "";
    banner.innerHTML = `<span class="green-dot"></span>Google Meet detected${title}. Ready to record.`;
  } else {
    banner.innerHTML = `<span class="red-dot"></span>Recording this meeting…`;
  }
}

// List of recordings, grouped by day (newest first).
function renderList() {
  const list = byId("recordings-list");

  if (recordings.length === 0) {
    list.innerHTML = `<div class="empty">No recordings yet. Join a Google Meet and press Start recording.</div>`;
    return;
  }

  const sorted = [...recordings].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  let html = "";
  let lastLabel = "";

  for (const rec of sorted) {
    const label = dateLabel(new Date(rec.startedAt));
    if (label !== lastLabel) {
      html += `<p class="date-label">${label}</p>`;
      lastLabel = label;
    }
    html += `
      <button class="recording-row" data-id="${rec.id}">
        <span class="file-icon">🎙</span>
        <span class="row-main">
          <p class="row-title">${escapeHtml(rec.title)}</p>
          <p class="row-sub">Google Meet · ${durationText(rec)}</p>
        </span>
        ${statusPill(rec.status)}
        <span class="row-time">${formatTime(new Date(rec.startedAt))}</span>
      </button>`;
  }

  list.innerHTML = html;
}

// One recording: status timeline, video, transcript.
function renderDetail(id: string, scrollToTop = true) {
  const rec = recordings.find((r) => r.id === id);
  if (!rec) return;

  const steps: RecordingStatus[] = ["recording", "uploading", "transcribing", "ready"];
  const currentIndex = rec.status === "failed" ? -1 : steps.indexOf(rec.status);

  const timeline = steps
    .map((step, i) => {
      let state = "";
      if (rec.status === "failed") state = i === 0 ? "done" : i === 1 ? "failed" : "";
      else if (i < currentIndex || rec.status === "ready") state = "done";
      else if (i === currentIndex) state = "current";
      const label = rec.status === "failed" && i === 1 ? "Failed" : STATUS_LABELS[step];
      return `<div class="timeline-step ${state}">${label}</div>`;
    })
    .join("");

  // Once Recall has processed the upload (Transcribing or Ready), the video can play.
  // We ask (through main → server → Recall) for a fresh video link.
  const videoReady = rec.status === "transcribing" || rec.status === "ready";
  const video = videoReady
    ? `<div id="video-slot" class="video-placeholder">Loading video…</div>`
    : `<div class="video-placeholder">The video appears once the upload is processed.</div>`;

  let transcript: string;
  if (rec.transcriptId) {
    transcript = `<p id="transcript-slot" class="muted">Loading transcript…</p>`;
  } else if (rec.transcriptFailed) {
    transcript = `<p class="muted">Transcription failed. The video is still available.</p>`;
  } else if (rec.status === "failed") {
    transcript = `<p class="muted">This recording failed to upload, so there's no transcript.</p>`;
  } else if (rec.status === "transcribing") {
    transcript = `<p class="muted">Recall is transcribing each speaker's audio…</p>`;
  } else {
    transcript = `<p class="muted">The transcript appears here when Recall finishes processing.</p>`;
  }

  byId("detail").innerHTML = `
    <h1>${escapeHtml(rec.title)}</h1>
    <div class="detail-meta">
      <span>${dateLabel(new Date(rec.startedAt))}, ${formatTime(new Date(rec.startedAt))} · ${durationText(rec)}</span>
      ${captureBadge(rec.rawMedia)}
      ${statusPill(rec.status)}
    </div>
    <div class="recording-id">
      ${rec.recordingId ? "Recording ID" : "Upload ID"} <code>${escapeHtml(rec.recordingId ?? rec.id)}</code>
      <button id="copy-id" class="link-button">Copy</button>
    </div>
    <div class="timeline">${timeline}</div>
    ${video}
    <h2>Transcript <span class="by-recall">· by Recall.ai</span></h2>
    <div class="transcript">${transcript}</div>`;

  // Developers use this ID to find the recording in Recall's dashboard and webhook logs
  const copyButton = byId<HTMLButtonElement>("copy-id");
  copyButton.addEventListener("click", async () => {
    await navigator.clipboard.writeText(rec.recordingId ?? rec.id);
    copyButton.textContent = "Copied";
    setTimeout(() => (copyButton.textContent = "Copy"), 1500);
  });

  if (videoReady) loadVideo(rec.id);
  if (rec.transcriptId) loadTranscript(rec.id);

  showView("detail", scrollToTop);
  openRecording = { id: rec.id, status: rec.status };
}

// Fetch the speaker-labeled transcript and show it as turns: "Sam  0:04  Thanks for jumping on…"
async function loadTranscript(id: string) {
  const turns = await window.oatmeal.getTranscript(id).catch(() => null);
  const slot = document.getElementById("transcript-slot");
  if (!slot) return; // the user left the detail view
  if (!turns) {
    slot.textContent = "Couldn't load the transcript.";
    return;
  }
  if (turns.length === 0) {
    slot.textContent = "No speech was detected in this recording.";
    return;
  }
  slot.outerHTML = turns
    .map(
      (turn) => `
      <div class="turn">
        <span class="speaker">${escapeHtml(turn.speaker)}<span class="turn-time">${escapeHtml(turn.time)}</span></span>
        <p>${escapeHtml(turn.text)}</p>
      </div>`,
    )
    .join("");
}

async function loadVideo(id: string) {
  const url = await window.oatmeal.getVideoUrl(id).catch(() => null);
  const slot = document.getElementById("video-slot");
  if (!slot) return; // the user left the detail view
  if (!url) {
    slot.textContent = "The video isn't available yet.";
    return;
  }
  const player = document.createElement("video");
  player.className = "video-player";
  player.controls = true;
  player.src = url;
  slot.replaceWith(player);
}

// What to show on the right of a permission row, based on its real status
function permissionAction(id: string): string {
  switch (permissionStatus[id]) {
    case "granted":
      return `<span class="setup-status">Granted</span>`;
    case undefined:
      return `<span class="setup-status">Checking…</span>`;
    case "denied":
      // macOS won't ask twice. Requesting again opens the right System Settings pane.
      return `<button class="secondary-button" data-permission="${id}">Open System Settings</button>`;
    case "error":
      return `<button class="secondary-button" data-permission="${id}">Retry</button>`;
    default:
      return `<button class="secondary-button" data-permission="${id}">Grant</button>`;
  }
}

// Permission checklist.
function renderSetup() {
  byId("permissions-list").innerHTML = permissions
    .map(
      (p) => `
      <div class="permission-row">
        <span class="status-dot ${permissionStatus[p.id] === "granted" ? "granted" : "not-granted"}"></span>
        <span class="row-main">
          <p class="row-title">${p.name}${p.optional ? ` <span class="optional-tag">Optional</span>` : ""}</p>
          <p class="row-sub">${p.why}</p>
        </span>
        ${permissionAction(p.id)}
      </div>`,
    )
    .join("");

  // Raw Media card (browser-automation): show its status, hide the button once enabled
  const rawMedia = permissionStatus["browser-automation"];
  const rawMediaMessages: Record<string, string> = {
    granted: "Enabled",
    not_installed: "Make Chrome your default browser, then try again",
    denied: "Allow it under Automation in System Settings",
    error: "Setup failed. Try again",
  };
  byId("raw-media-status").innerHTML =
    `<span class="status-dot ${rawMedia === "granted" ? "granted" : "not-granted"}"></span>` +
    (rawMediaMessages[rawMedia ?? ""] ?? "Not enabled");
  byId("enable-meet-button").classList.toggle("hidden", rawMedia === "granted");

  // Red dot on "Setup" in the sidebar while something is missing
  byId("setup-dot").classList.toggle("hidden", !setupNeeded());
}

function render() {
  renderTopbar();
  renderBanner();
  renderList();
  renderSetup();
}

// ---------- Event wiring ----------

// Sidebar navigation
document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((item) => {
  item.addEventListener("click", () => showView(item.dataset.view as "recordings" | "setup"));
});

// Click a recording to open it
byId("recordings-list").addEventListener("click", (event) => {
  const row = (event.target as HTMLElement).closest<HTMLButtonElement>(".recording-row");
  if (row?.dataset.id) renderDetail(row.dataset.id);
});

byId("back-button").addEventListener("click", () => showView("recordings"));

// Start/Stop. The button doesn't flip to "recording" itself: it waits for the SDK's
// recording-started event (through onRecordingState below), same idea as permissions.
byId("record-button").addEventListener("click", async () => {
  showError(null);
  try {
    if (meetingState === "recording") {
      await window.oatmeal.stopRecording();
    } else {
      starting = true;
      renderTopbar();
      await window.oatmeal.startRecording();
    }
  } catch (error) {
    showError(cleanError(error));
  } finally {
    starting = false;
    renderTopbar();
  }
});

// The SDK started or stopped capturing (also fires if the meeting closes mid-recording)
function onRecordingState(state: CaptureState) {
  liveRawMedia = state.rawMedia;
  setMeetingState(state.recording ? "recording" : currentMeeting ? "detected" : "none");
}

window.oatmeal.onRecordingState(onRecordingState);
window.oatmeal.getRecordingState().then(onRecordingState);

// Recordings live on our server. Reload the list whenever main says it changed.
async function loadRecordings() {
  recordings = await window.oatmeal.listRecordings();
  renderList();

  // If a recording is open and its status changed (e.g. a webhook marked it Ready), redraw it in place
  const updated = openRecording && recordings.find((r) => r.id === openRecording!.id);
  if (updated && updated.status !== openRecording!.status) renderDetail(updated.id, false);
}

window.oatmeal.onRecordingsChanged(loadRecordings);
loadRecordings();

// Grant: ask macOS for the permission (through preload.ts → main.ts → Recall SDK).
// We don't flip anything here: the SDK sends a permission-status update when it changes.
byId("permissions-list").addEventListener("click", (event) => {
  const id = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-permission]")?.dataset.permission;
  if (id) window.oatmeal.requestPermission(id);
});

// Enable Google Meet recording = the browser-automation permission (turns on Raw Media)
byId("enable-meet-button").addEventListener("click", () => {
  window.oatmeal.requestPermission("browser-automation");
});

// Live updates from the SDK whenever a permission changes
window.oatmeal.onPermissionStatus(({ permission, status }) => {
  permissionStatus[permission] = status;
  render();
});

// Statuses the SDK reported before this window finished loading
window.oatmeal.getPermissions().then((statuses) => {
  Object.assign(permissionStatus, statuses);
  render();
});

// Meeting detection from the SDK: a meeting opened, changed, or closed
function onMeeting(meeting: Meeting | null) {
  currentMeeting = meeting;
  // While recording, keep showing "recording" (recording-ended will switch it back)
  if (meetingState !== "recording") setMeetingState(meeting ? "detected" : "none");
  else render();
}

window.oatmeal.onMeeting(onMeeting);

// A meeting the SDK detected before this window finished loading
window.oatmeal.getMeeting().then(onMeeting);

function setMeetingState(next: MeetingState) {
  // Start the timer only when we enter "recording" (not on every update while recording)
  if (next === "recording" && meetingState !== "recording") {
    recordingStartedAt = Date.now();
    timerId = window.setInterval(renderTopbar, 1000);
  }
  if (next !== "recording") window.clearInterval(timerId);
  meetingState = next;
  render();
}

// ---------- Start ----------

render();
