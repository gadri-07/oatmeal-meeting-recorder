import { contextBridge, ipcRenderer } from "electron";

// The bridge between the window and the main process.
// The window gets exactly these functions, and nothing else from Electron or Node.
contextBridge.exposeInMainWorld("oatmeal", {
  getPermissions: () => ipcRenderer.invoke("get-permissions"),

  requestPermission: (permission: string) => ipcRenderer.invoke("request-permission", permission),

  onPermissionStatus: (callback: (update: { permission: string; status: string }) => void) => {
    ipcRenderer.on("permission-status", (_event, update) => callback(update));
  },

  getMeeting: () => ipcRenderer.invoke("get-meeting"),

  onMeeting: (callback: (meeting: { id: string; title?: string; url?: string } | null) => void) => {
    ipcRenderer.on("meeting", (_event, meeting) => callback(meeting));
  },

  startRecording: () => ipcRenderer.invoke("start-recording"),

  stopRecording: () => ipcRenderer.invoke("stop-recording"),

  getRecordingState: () => ipcRenderer.invoke("get-recording-state"),

  onRecordingState: (callback: (state: { recording: boolean; rawMedia: boolean | null }) => void) => {
    ipcRenderer.on("recording-state", (_event, state) => callback(state));
  },

  listRecordings: () => ipcRenderer.invoke("list-recordings"),

  onRecordingsChanged: (callback: () => void) => {
    ipcRenderer.on("recordings-changed", () => callback());
  },

  getVideoUrl: (id: string) => ipcRenderer.invoke("get-video-url", id),

  getTranscript: (id: string) => ipcRenderer.invoke("get-transcript", id),
});
