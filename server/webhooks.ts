// Recall calls POST /webhooks/recall (through ngrok) when an upload finishes.
// This file checks the request really came from Recall, then updates the recording.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { createTranscript } from "./recall";
import { findByRecordingId, updateRecording } from "./store";

// Recall signs every webhook: HMAC-SHA256 of "{id}.{timestamp}.{raw body}" with your verification secret.
// Newer workspaces send webhook-* headers; older ones send svix-* headers. Same math.
export function isFromRecall(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): boolean {
  const prefix = headers["webhook-signature"] ? "webhook" : "svix";
  const id = headers[`${prefix}-id`];
  const timestamp = headers[`${prefix}-timestamp`];
  const signatures = headers[`${prefix}-signature`]; // "v1,<base64> v1,<base64>"
  if (typeof id !== "string" || typeof timestamp !== "string" || typeof signatures !== "string") return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody.toString("utf8")}`).digest();

  return signatures.split(" ").some((entry) => {
    const received = Buffer.from(entry.split(",")[1] ?? "", "base64");
    return received.length === expected.length && timingSafeEqual(received, expected);
  });
}

// The body Recall sends. Upload events carry sdk_upload + recording; transcript events carry transcript + recording.
interface RecallWebhook {
  event: string; // "sdk_upload.complete", "transcript.done", ...
  data: {
    recording?: { id: string };
    sdk_upload?: { id: string };
    transcript?: { id: string };
  };
}

// Returns true if a recording changed (so the app should refresh)
export async function handleRecallWebhook(payload: RecallWebhook): Promise<boolean> {
  const uploadId = payload.data?.sdk_upload?.id ?? "";
  const recordingId = payload.data?.recording?.id ?? null;

  switch (payload.event) {
    // 1. Upload processed: the video is ready. Now ask Recall for a speaker-labeled transcript.
    case "sdk_upload.complete": {
      const recording = updateRecording(uploadId, { status: "transcribing", recordingId });
      if (!recording || !recordingId) return false;
      try {
        await createTranscript(recordingId);
      } catch (error) {
        console.error("[webhook] couldn't start the transcript:", error);
        updateRecording(uploadId, { status: "ready", transcriptFailed: true }); // the video still works
      }
      return true;
    }

    case "sdk_upload.failed":
      return updateRecording(uploadId, { status: "failed", recordingId }) !== null;

    // 2. Transcript finished: save its ID so the app can show it
    case "transcript.done": {
      const recording = recordingId ? findByRecordingId(recordingId) : undefined;
      if (!recording) return false;
      updateRecording(recording.id, { status: "ready", transcriptId: payload.data.transcript?.id ?? null });
      return true;
    }

    // Transcription failed: keep the recording playable, just flag the transcript
    case "transcript.failed": {
      const recording = recordingId ? findByRecordingId(recordingId) : undefined;
      if (!recording) return false;
      updateRecording(recording.id, { status: "ready", transcriptFailed: true });
      return true;
    }

    default:
      return false; // other events (e.g. recording_started) are already handled by the SDK in the app
  }
}
