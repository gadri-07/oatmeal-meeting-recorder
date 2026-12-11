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

interface Recording {
  id: string;
  title: string;
  startedAt: Date;
  durationMinutes: number;
  status: RecordingStatus;
  rawMedia: boolean; // true = Raw Media, false = local capture
  transcript: TranscriptTurn[];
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

// What preload.ts exposes on window.oatmeal
interface Window {
  oatmeal: {
    getPermissions(): Promise<Record<string, SdkPermissionStatus>>;
    requestPermission(permission: string): Promise<null>;
    onPermissionStatus(callback: (update: { permission: string; status: SdkPermissionStatus }) => void): void;
    getMeeting(): Promise<Meeting | null>;
    onMeeting(callback: (meeting: Meeting | null) => void): void;
  };
}

// ---------- Data ----------

const today = new Date();
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

// Recordings start empty. From step 5 on, each Start/Stop adds one here,
// and Recall's webhooks move it from Uploading to Ready.
const recordings: Recording[] = [];

const permissions: Permission[] = [
  { id: "accessibility", name: "Accessibility", why: "Detects when a meeting window opens" },
  { id: "microphone", name: "Microphone", why: "Records your voice" },
  // Raw Media doesn't need this. It's the fallback if Raw Media can't start (local capture).
  { id: "screen-capture", name: "Screen recording", why: "Only used if Raw Media isn't available", optional: true },
];

// Real status of each permission, reported by the Recall SDK
const permissionStatus: Record<string, SdkPermissionStatus> = {};

// ---------- App state ----------

let meetingState: MeetingState = "none";
let currentMeeting: Meeting | null = null;
let recordingStartedAt = 0;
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

function captureBadge(rawMedia: boolean): string {
  return rawMedia
    ? `<span class="badge raw-media">Raw Media</span>`
    : `<span class="badge">Local capture</span>`;
}

// ---------- Views ----------

function showView(name: "recordings" | "detail" | "setup") {
  document.querySelector("main")?.scrollTo(0, 0); // start each view at the top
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
    indicator.innerHTML = `<span class="red-dot"></span><span class="timer">${elapsed()}</span>${captureBadge(true)}`;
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

  const sorted = [...recordings].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  let html = "";
  let lastLabel = "";

  for (const rec of sorted) {
    const label = dateLabel(rec.startedAt);
    if (label !== lastLabel) {
      html += `<p class="date-label">${label}</p>`;
      lastLabel = label;
    }
    html += `
      <button class="recording-row" data-id="${rec.id}">
        <span class="file-icon">🎙</span>
        <span class="row-main">
          <p class="row-title">${escapeHtml(rec.title)}</p>
          <p class="row-sub">Google Meet · ${rec.durationMinutes} min</p>
        </span>
        ${statusPill(rec.status)}
        <span class="row-time">${formatTime(rec.startedAt)}</span>
      </button>`;
  }

  list.innerHTML = html;
}

// One recording: status timeline, video, transcript.
function renderDetail(id: string) {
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

  const video =
    rec.status === "ready"
      ? `<div class="video-placeholder">Video player goes here</div>`
      : `<div class="video-placeholder">The video appears once the upload is processed.</div>`;

  let transcript: string;
  if (rec.transcript.length > 0) {
    transcript = rec.transcript
      .map(
        (turn) => `
        <div class="turn">
          <span class="speaker">${escapeHtml(turn.speaker)}<span class="turn-time">${turn.time}</span></span>
          <p>${escapeHtml(turn.text)}</p>
        </div>`,
      )
      .join("");
  } else if (rec.status === "failed") {
    transcript = `<p class="muted">This recording failed to upload, so there's no transcript.</p>`;
  } else {
    transcript = `<p class="muted">The transcript appears here when Recall finishes processing.</p>`;
  }

  byId("detail").innerHTML = `
    <h1>${escapeHtml(rec.title)}</h1>
    <div class="detail-meta">
      <span>${dateLabel(rec.startedAt)}, ${formatTime(rec.startedAt)} · ${rec.durationMinutes} min</span>
      ${captureBadge(rec.rawMedia)}
      ${statusPill(rec.status)}
    </div>
    <div class="recording-id">
      Recording ID <code>${escapeHtml(rec.id)}</code>
      <button id="copy-id" class="link-button">Copy</button>
    </div>
    <div class="timeline">${timeline}</div>
    ${video}
    <h2>Transcript <span class="by-recall">· by Recall.ai</span></h2>
    <div class="transcript">${transcript}</div>`;

  // Developers use this ID to find the recording in Recall's dashboard and webhook logs
  const copyButton = byId<HTMLButtonElement>("copy-id");
  copyButton.addEventListener("click", async () => {
    await navigator.clipboard.writeText(rec.id);
    copyButton.textContent = "Copied";
    setTimeout(() => (copyButton.textContent = "Copy"), 1500);
  });

  showView("detail");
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

// Start/Stop: for now it only flips the fake state. Step 5 calls the real SDK here.
byId("record-button").addEventListener("click", () => {
  setMeetingState(meetingState === "recording" ? "detected" : "recording");
});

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
  // While recording, keep showing "recording" (step 5 handles the end of a recording)
  if (meetingState !== "recording") setMeetingState(meeting ? "detected" : "none");
  else render();
}

window.oatmeal.onMeeting(onMeeting);

// A meeting the SDK detected before this window finished loading
window.oatmeal.getMeeting().then(onMeeting);

function setMeetingState(next: MeetingState) {
  meetingState = next;
  window.clearInterval(timerId);
  if (next === "recording") {
    recordingStartedAt = Date.now();
    timerId = window.setInterval(renderTopbar, 1000);
  }
  render();
}

// ---------- Start ----------

render();
