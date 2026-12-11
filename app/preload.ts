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
});
