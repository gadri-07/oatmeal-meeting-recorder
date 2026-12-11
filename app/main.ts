import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const ICON_PATH = join(app.getAppPath(), "app/assets/icon.png");

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 800,
    minHeight: 560,
    titleBarStyle: "hiddenInset", // macOS: traffic lights sit inside the window, like Granola
    backgroundColor: "#fbfaf8",
    icon: ICON_PATH, // Windows/Linux window icon
  });
  win.loadFile("app/index.html");
}

app.whenReady().then(() => {
  // macOS: show our icon in the Dock instead of the default Electron one while running in dev
  app.dock?.setIcon(ICON_PATH);
  createWindow();
});

app.on("window-all-closed", () => app.quit());
