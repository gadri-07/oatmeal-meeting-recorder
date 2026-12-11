// A tiny "database": recordings saved in data/recordings.json.
// Good enough for a local demo. A real app would use a proper database.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type RecordingStatus = "recording" | "uploading" | "transcribing" | "ready" | "failed";

export interface Recording {
  id: string; // Recall's SDK upload ID
  recordingId: string | null; // Recall's recording ID (can arrive later, with the upload webhook)
  title: string;
  startedAt: string;
  endedAt: string | null;
  status: RecordingStatus;
  rawMedia: boolean | null; // null until the SDK reports which capture mode it used
  transcriptId: string | null; // set when Recall finishes the transcript
  transcriptFailed: boolean;
}

const DATA_DIR = join(process.cwd(), "data");
const FILE = join(DATA_DIR, "recordings.json");

function readAll(): Recording[] {
  if (!existsSync(FILE)) return [];
  return JSON.parse(readFileSync(FILE, "utf8"));
}

function writeAll(recordings: Recording[]) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(recordings, null, 2));
}

// Newest first
export function listRecordings(): Recording[] {
  return readAll().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function addRecording(recording: Recording) {
  writeAll([...readAll(), recording]);
}

export function findByRecordingId(recordingId: string): Recording | undefined {
  return readAll().find((r) => r.recordingId === recordingId);
}

export function updateRecording(id: string, changes: Partial<Recording>): Recording | null {
  const recordings = readAll();
  const recording = recordings.find((r) => r.id === id);
  if (!recording) return null;
  Object.assign(recording, changes);
  writeAll(recordings);
  return recording;
}
