import "dotenv/config";
import express from "express";
import { RECALL_API_URL, createSdkUpload } from "./recall";
import { addRecording, listRecordings, updateRecording, type Recording } from "./store";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(express.json()); // read JSON request bodies

// A simple "are you alive?" check
app.get("/health", (_req, res) => {
  res.send("ok");
});

// The desktop app asks for this before starting the Recall SDK.
// The region isn't secret, but keeping it here makes .env the one place to configure it.
app.get("/api/config", (_req, res) => {
  res.json({ recallApiUrl: RECALL_API_URL });
});

// All recordings, newest first
app.get("/api/recordings", (_req, res) => {
  res.json(listRecordings());
});

// Start a recording: create an SDK upload with Recall and hand its token to the app.
// The API key never leaves this server; the app only gets a token for this one recording.
app.post("/api/recordings", async (req, res) => {
  try {
    const upload = await createSdkUpload();
    const recording: Recording = {
      id: upload.id,
      recordingId: upload.recording_id,
      title: String(req.body?.title || "Google Meet"),
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: "recording",
      rawMedia: null,
    };
    addRecording(recording);
    res.json({ recording, uploadToken: upload.upload_token });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: (error as Error).message });
  }
});

// The app reports what the SDK told it: capture mode, and when recording ended.
// Only these fields can be changed from the app.
app.patch("/api/recordings/:id", (req, res) => {
  const { rawMedia, status, endedAt } = req.body ?? {};
  const changes: Partial<Recording> = {};
  if (typeof rawMedia === "boolean") changes.rawMedia = rawMedia;
  if (status === "uploading" || status === "failed") changes.status = status;
  if (typeof endedAt === "string") changes.endedAt = endedAt;

  const recording = updateRecording(req.params.id, changes);
  if (!recording) {
    res.status(404).json({ error: "Recording not found" });
    return;
  }
  res.json(recording);
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
