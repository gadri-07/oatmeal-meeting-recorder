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

function setMeeting(meeting: RecallAiSdkWindow | null) {
  currentMeeting = meeting;
  win?.webContents.send("meeting", meeting);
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

  RecallAiSdk.addEventListener("meeting-updated", ({ window }) => {
    console.log("[sdk] meeting-updated", window);
    if (currentMeeting?.id === window.id) setMeeting(window); // e.g. the title became available
  });

  RecallAiSdk.addEventListener("meeting-closed", ({ window }) => {
    console.log("[sdk] meeting-closed", window);
    if (currentMeeting?.id === window.id) setMeeting(null);
  });

  // Anything the SDK reports as going wrong shows up in the terminal
  RecallAiSdk.addEventListener("error", (event) => console.error("[sdk] error", event));

  // 3. Ask our server which Recall region to use
  const response = await fetch(`${SERVER_URL}/api/config`);
  const { recallApiUrl } = await response.json();

  // 4. Start the SDK. An empty list means no permission prompts on launch:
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

app.whenReady().then(async () => {
  // macOS: show our icon in the Dock instead of the default Electron one while running in dev
  app.dock?.setIcon(ICON_PATH);
  createWindow();

  try {
    await startRecallSdk();
  } catch (error) {
    console.error("Couldn't start the Recall SDK. Is the server running? (npm run dev starts both)", error);
  }
});

app.on("window-all-closed", () => app.quit());
