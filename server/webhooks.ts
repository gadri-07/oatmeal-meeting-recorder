// Recall calls POST /webhooks/recall (through ngrok) when an upload finishes.
// This file checks the request really came from Recall, then updates the recording.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { updateRecording } from "./store";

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

// The body Recall sends for Desktop SDK upload events
interface SdkUploadWebhook {
  event: string; // "sdk_upload.complete", "sdk_upload.failed", ...
  data: {
    recording: { id: string };
    sdk_upload: { id: string };
  };
}

// Returns true if a recording changed (so the app should refresh)
export function handleRecallWebhook(payload: SdkUploadWebhook): boolean {
  const uploadId = payload.data?.sdk_upload?.id;
  const recordingId = payload.data?.recording?.id ?? null;

  switch (payload.event) {
    case "sdk_upload.complete":
      // The upload is processed: the video is ready to fetch from Recall
      return updateRecording(uploadId, { status: "ready", recordingId }) !== null;
    case "sdk_upload.failed":
      return updateRecording(uploadId, { status: "failed", recordingId }) !== null;
    default:
      return false; // other events (e.g. recording_started) are already handled by the SDK in the app
  }
}
