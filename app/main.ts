import { app, BrowserWindow } from "electron";

function createWindow() {
  const win = new BrowserWindow({ width: 900, height: 700 });
  win.loadFile("app/index.html");
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
