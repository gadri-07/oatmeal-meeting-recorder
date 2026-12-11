import { join } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import RecallAiSdk, { type RecallAiSdkWindow } from "@recallai/desktop-sdk";

const SERVER_URL = "http://localhost:3001";
const ICON_PATH = join(app.getAppPath(), "app/assets/icon.png");

// The only permissions the window is allowed to ask for
const ALLOWED_PERMISSIONS = ["accessibility", "microphone", "screen-capture", "browser-automation"] as const;
type AllowedPermission = (typeof ALLOWED_PERMISSIONS)[number];

function isAllowedPermission(permission: string): permission is AllowedPermission {
  return (ALLOWED_PERMISSIONS as readonly string[]).includes(permission);
}

let win: BrowserWindow | null = null;

// Latest status of each permission. The SDK reports these right after init(),
// often before the window has finished loading, so we keep a copy the window can ask for.
const permissionStatus: Record<string, string> = {};

// The meeting the SDK currently sees (null = none open).
// If several meetings are open, we simply keep the most recent one.
let currentMeeting: RecallAiSdkWindow | null = null;

// A readable name for a meeting: its real title if Meet gives one (e.g. a calendar event name),
// otherwise the meeting code from its URL, e.g. "Meet xki-gxdk-hrm".
function meetingTitle(meeting: RecallAiSdkWindow): string {
  const meetCode = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
  const title = meeting.title?.replace(/^(Google )?Meet\s*[-–:]\s*/, "").trim();
  if (title && meetCode.test(title)) return `Meet ${title}`;
  if (title && title !== "Meet" && title !== "Google Meet") return title;

  const code = meeting.url?.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/)?.[1];
  return code ? `Meet ${code}` : "Google Meet";
}

function setMeeting(meeting: RecallAiSdkWindow | null) {
  currentMeeting = meeting;
  win?.webContents.send("meeting", meeting);
}

// The recording in progress (null = not recording)
let activeRecording: { id: string; windowId: string; rawMedia: boolean | null } | null = null;

// Calls our own server (server/index.ts). The server is the only one that talks to Recall's API.
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${SERVER_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json" },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `Server error ${response.status}`);
  return body;
}

function sendRecordingState() {
  win?.webContents.send("recording-state", {
    recording: activeRecording !== null,
    rawMedia: activeRecording?.rawMedia ?? null,
  });
}

// Tells the window to reload its list of recordings
function notifyRecordingsChanged() {
  win?.webContents.send("recordings-changed");
}

// Keep a live connection to our server. When a Recall webhook changes a recording,
// the server sends a line here, and we tell the window to refresh its list.
async function listenToServerEvents() {
  try {
    const response = await fetch(`${SERVER_URL}/api/events`);
    const reader = response.body!.getReader();
    while (true) {
      const { done } = await reader.read();
      if (done) break;
      notifyRecordingsChanged();
    }
  } catch {
    // Server not up yet, or it restarted (tsx watch). Try again shortly.
  }
  setTimeout(listenToServerEvents, 2000);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 800,
    minHeight: 560,
    titleBarStyle: "hiddenInset", // macOS: traffic lights sit inside the window, like Granola
    backgroundColor: "#fbfaf8",
    icon: ICON_PATH, // Windows/Linux window icon
    webPreferences: {
      preload: join(__dirname, "preload.js"), // the bridge between the window and this file
    },
  });
  win.loadFile("app/index.html");
}

async function startRecallSdk() {
  // 1. Listen first: the SDK reports each permission's status as soon as it starts
  RecallAiSdk.addEventListener("permission-status", ({ permission, status }) => {
    permissionStatus[permission] = status;
    win?.webContents.send("permission-status", { permission, status });
  });

  // 2. Meeting detection: the SDK tells us when a meeting opens, changes, or closes.
  //    Each event carries a window object; its id is what startRecording needs (step 5).
  RecallAiSdk.addEventListener("meeting-detected", ({ window }) => {
    console.log("[sdk] meeting-detected", window);
    setMeeting(window);
  });

  RecallAiSdk.addEventListener("meeting-updated", async ({ window }) => {
    console.log("[sdk] meeting-updated", window);
    if (currentMeeting?.id !== window.id) return;
    setMeeting(window); // e.g. the title or URL became available

    // If we're recording this meeting, give the recording the better name too
    if (activeRecording?.windowId === window.id) {
      await api(`/api/recordings/${activeRecording.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: meetingTitle(window) }),
      });
      notifyRecordingsChanged();
    }
  });

  RecallAiSdk.addEventListener("meeting-closed", ({ window }) => {
    console.log("[sdk] meeting-closed", window);
    if (currentMeeting?.id === window.id) setMeeting(null);
  });

  // 3. Recording: the SDK confirms capture started (and which mode), and later that it ended
  RecallAiSdk.addEventListener("recording-started", async ({ window, rawMedia }) => {
    console.log("[sdk] recording-started", { windowId: window.id, rawMedia });
    if (!activeRecording || activeRecording.windowId !== window.id) return;

    // rawMedia is the source of truth: true = Raw Media, false = local capture (fallback)
    activeRecording.rawMedia = rawMedia;
    sendRecordingState();
    await api(`/api/recordings/${activeRecording.id}`, { method: "PATCH", body: JSON.stringify({ rawMedia }) });
    notifyRecordingsChanged();
  });

  RecallAiSdk.addEventListener("recording-ended", async ({ window }) => {
    console.log("[sdk] recording-ended", { windowId: window.id });
    if (!activeRecording || activeRecording.windowId !== window.id) return;

    const { id } = activeRecording;
    activeRecording = null;
    sendRecordingState();
    // Capture is over. The SDK finishes uploading in the background; Recall's webhooks take it from here.
    await api(`/api/recordings/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "uploading", endedAt: new Date().toISOString() }),
    });
    notifyRecordingsChanged();
  });

  // Anything the SDK reports as going wrong shows up in the terminal
  RecallAiSdk.addEventListener("error", (event) => console.error("[sdk] error", event));

  // 4. Ask our server which Recall region to use
  const response = await fetch(`${SERVER_URL}/api/config`);
  const { recallApiUrl } = await response.json();

  // 5. Start the SDK. An empty list means no permission prompts on launch:
  //    the user grants them from the Setup page instead.
  await RecallAiSdk.init({ apiUrl: recallApiUrl, acquirePermissionsOnStartup: [] });
  console.log(`Recall SDK started (${recallApiUrl})`);
}

// Window asks: "what's the status of each permission?"
ipcMain.handle("get-permissions", () => permissionStatus);

// Window asks: "is there a meeting open right now?"
ipcMain.handle("get-meeting", () => currentMeeting);

// Window asks: "request this permission from macOS"
ipcMain.handle("request-permission", (_event, permission: string) => {
  if (!isAllowedPermission(permission)) throw new Error(`Unknown permission: ${permission}`);
  return RecallAiSdk.requestPermission(permission);
});

// Window asks: "start recording the detected meeting"
ipcMain.handle("start-recording", async () => {
  if (!currentMeeting) throw new Error("No meeting detected. Join a Google Meet in Chrome first.");
  if (activeRecording) throw new Error("Already recording.");
  const windowId = currentMeeting.id;

  // 1. Our server creates an SDK upload with Recall (it has the API key) and returns a one-time upload token
  const { recording, uploadToken } = await api<{ recording: { id: string }; uploadToken: string }>("/api/recordings", {
    method: "POST",
    body: JSON.stringify({ title: meetingTitle(currentMeeting) }),
  });
  activeRecording = { id: recording.id, windowId, rawMedia: null };
  notifyRecordingsChanged();

  // 2. The SDK records this meeting window and uploads to Recall as it goes.
  //    It picks Raw Media automatically when it can; "recording-started" tells us which mode it used.
  try {
    await RecallAiSdk.startRecording({ windowId, uploadToken });
  } catch (error) {
    activeRecording = null;
    await api(`/api/recordings/${recording.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed" }) });
    notifyRecordingsChanged();
    throw error;
  }
});

// Window asks: "stop recording" (closing the meeting also stops it automatically)
ipcMain.handle("stop-recording", async () => {
  if (activeRecording) await RecallAiSdk.stopRecording({ windowId: activeRecording.windowId });
});

// Window asks: "am I recording right now?" (e.g. after a reload)
ipcMain.handle("get-recording-state", () => ({
  recording: activeRecording !== null,
  rawMedia: activeRecording?.rawMedia ?? null,
}));

// Window asks: "what recordings are there?"
ipcMain.handle("list-recordings", () => api("/api/recordings"));

// Window asks: "give me this recording's speaker-labeled transcript"
ipcMain.handle("get-transcript", async (_event, id: string) => {
  const { turns } = await api<{ turns: unknown[] }>(`/api/recordings/${encodeURIComponent(id)}/transcript`);
  return turns;
});

// Window asks: "give me a link to this recording's video"
ipcMain.handle("get-video-url", async (_event, id: string) => {
  const { url } = await api<{ url: string | null }>(`/api/recordings/${encodeURIComponent(id)}/video`);
  return url;
});

app.whenReady().then(async () => {
  // macOS: show our icon in the Dock instead of the default Electron one while running in dev
  app.dock?.setIcon(ICON_PATH);
  createWindow();
  listenToServerEvents();

  try {
    await startRecallSdk();
  } catch (error) {
    console.error("Couldn't start the Recall SDK:", error);
  }
});

app.on("window-all-closed", () => app.quit());
