// Renderer: everything you see in the window.
//
// Step 2 (UI shell): all data below is FAKE so we can design every screen
// before the Recall SDK is plugged in. Later steps replace the fake data with
// real events from the SDK and the server, one piece at a time.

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
  name: string;
  why: string;
  granted: boolean;
}

// ---------- Fake data (replaced in later steps) ----------

const today = new Date();
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

function at(day: Date, hours: number, minutes: number): Date {
  const d = new Date(day);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

const recordings: Recording[] = [
  {
    id: "9b1f4c2e-7a3d-4e8b-a1c6-2f5e8d9b0c41",
    title: "Product sync",
    startedAt: at(today, 14, 30),
    durationMinutes: 18,
    status: "transcribing",
    rawMedia: true,
    transcript: [],
  },
  {
    id: "3c7e2a90-5d14-4b6f-9e2a-8a1b4c6d7e52",
    title: "Design review with Alex",
    startedAt: at(today, 10, 0),
    durationMinutes: 26,
    status: "ready",
    rawMedia: true,
    transcript: [
      { speaker: "Sam", time: "0:04", text: "Thanks for jumping on. I wanted to walk through the new recording flow." },
      { speaker: "Alex", time: "0:11", text: "Sure. Is the start button still in the top right?" },
      { speaker: "Sam", time: "0:15", text: "Yes, and it stays disabled until a Google Meet is detected." },
      { speaker: "Alex", time: "0:22", text: "Nice, that makes it obvious why you can't record yet." },
    ],
  },
  {
    id: "e4a8d1b7-2c9f-4a3e-b5d6-7f1c2e3a4b63",
    title: "Weekly planning",
    startedAt: at(yesterday, 16, 15),
    durationMinutes: 41,
    status: "failed",
    rawMedia: false,
    transcript: [],
  },
];

const permissions: Permission[] = [
  { name: "Accessibility", why: "Detects when a meeting window opens", granted: true },
  { name: "Microphone", why: "Records your voice", granted: true },
  { name: "Screen recording", why: "Backup capture if Raw Media isn't available", granted: false },
];

// Has the user enabled Raw Media for Google Meet (the browser automation permission)?
let rawMediaEnabled = false;

// ---------- App state ----------

let meetingState: MeetingState = "none";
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
  return permissions.some((p) => !p.granted) || !rawMediaEnabled;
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
    banner.innerHTML = `<span class="green-dot"></span>Google Meet detected. Ready to record.`;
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

// Permission checklist.
function renderSetup() {
  byId("permissions-list").innerHTML = permissions
    .map(
      (p) => `
      <div class="permission-row">
        <span class="status-dot ${p.granted ? "granted" : "not-granted"}"></span>
        <span class="row-main">
          <p class="row-title">${p.name}</p>
          <p class="row-sub">${p.why}</p>
        </span>
        ${p.granted ? `<span class="setup-status">Granted</span>` : `<button class="secondary-button" data-permission="${p.name}">Grant</button>`}
      </div>`,
    )
    .join("");

  // Raw Media card: show its status, hide the button once enabled
  byId("raw-media-status").innerHTML = rawMediaEnabled
    ? `<span class="status-dot granted"></span>Enabled`
    : `<span class="status-dot not-granted"></span>Not enabled`;
  byId("enable-meet-button").classList.toggle("hidden", rawMediaEnabled);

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

// Grant / Enable: for now they only flip the fake state. Step 3 asks macOS for real.
byId("permissions-list").addEventListener("click", (event) => {
  const name = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-permission]")?.dataset.permission;
  const permission = permissions.find((p) => p.name === name);
  if (permission) {
    permission.granted = true;
    render();
  }
});

byId("enable-meet-button").addEventListener("click", () => {
  rawMediaEnabled = true;
  render();
});

// TEMP (step 2 only): the preview dropdown in the sidebar
const preview = byId<HTMLSelectElement>("preview-meeting");
preview.addEventListener("change", () => setMeetingState(preview.value as MeetingState));

function setMeetingState(next: MeetingState) {
  meetingState = next;
  preview.value = next;
  window.clearInterval(timerId);
  if (next === "recording") {
    recordingStartedAt = Date.now();
    timerId = window.setInterval(renderTopbar, 1000);
  }
  render();
}

// ---------- Start ----------

render();
