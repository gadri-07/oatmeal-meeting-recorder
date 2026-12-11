import "dotenv/config";
import express from "express";
import type { Response } from "express";
import { RECALL_API_URL, createSdkUpload, getTranscriptTurns, getVideoUrl } from "./recall";
import { addRecording, listRecordings, updateRecording, type Recording } from "./store";
import { handleRecallWebhook, isFromRecall } from "./webhooks";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

// ---------- Live updates to the app (Server-Sent Events) ----------
// The app keeps one connection open to /api/events. When a webhook changes a recording,
// we write a line to every open connection so the app refreshes right away.
const eventClients = new Set<Response>();

function broadcastRecordingsChanged() {
  for (const client of eventClients) client.write("data: recordings-changed\n\n");
}

app.get("/api/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  eventClients.add(res);
  req.on("close", () => eventClients.delete(res));
});

// ---------- Webhooks from Recall ----------
// Must come before express.json(): checking the signature needs the raw, unparsed body.
app.post("/webhooks/recall", express.raw({ type: "*/*" }), (req, res) => {
  const secret = process.env.RECALL_WEBHOOK_SECRET;
  if (secret && !isFromRecall(req.body, req.headers, secret)) {
    console.warn("[webhook] rejected: bad signature");
    res.sendStatus(400);
    return;
  }
  if (!secret) console.warn("[webhook] RECALL_WEBHOOK_SECRET not set, so not verifying signatures");

  const payload = JSON.parse(req.body.toString("utf8"));
  console.log(`[webhook] ${payload.event}`, payload.data?.recording?.id ?? "");
  res.sendStatus(200); // answer quickly so Recall doesn't retry, then do the work

  handleRecallWebhook(payload)
    .then((changed) => changed && broadcastRecordingsChanged())
    .catch((error) => console.error("[webhook] failed to handle:", error));
});

app.use(express.json()); // read JSON request bodies (for the routes below)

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
      transcriptId: null,
      transcriptFailed: false,
    };
    addRecording(recording);
    res.json({ recording, uploadToken: upload.upload_token });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: (error as Error).message });
  }
});

// The app reports what the SDK told it: capture mode, meeting title, and when recording ended.
// Only these fields can be changed from the app.
app.patch("/api/recordings/:id", (req, res) => {
  const { rawMedia, status, endedAt, title } = req.body ?? {};
  const changes: Partial<Recording> = {};
  if (typeof title === "string" && title.trim()) changes.title = title.trim().slice(0, 200);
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

// A fresh link to the recording's video (Recall's links expire, so we don't store them)
app.get("/api/recordings/:id/video", async (req, res) => {
  const recording = listRecordings().find((r) => r.id === req.params.id);
  if (!recording?.recordingId) {
    res.status(404).json({ error: "Recording not found" });
    return;
  }
  try {
    res.json({ url: await getVideoUrl(recording.recordingId) });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: (error as Error).message });
  }
});

// The speaker-labeled transcript, as simple turns: [{ speaker, time, text }]
app.get("/api/recordings/:id/transcript", async (req, res) => {
  const recording = listRecordings().find((r) => r.id === req.params.id);
  if (!recording?.transcriptId) {
    res.status(404).json({ error: "Transcript not ready" });
    return;
  }
  try {
    res.json({ turns: await getTranscriptTurns(recording.transcriptId) });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: (error as Error).message });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
