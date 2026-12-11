// Every call to Recall's API lives in this file. Only the server has the API key.

const RECALL_REGION = process.env.RECALL_REGION || "us-west-2";
export const RECALL_API_URL = `https://${RECALL_REGION}.recall.ai`;

function apiKey(): string {
  const key = process.env.RECALL_API_KEY;
  if (!key) throw new Error("RECALL_API_KEY is missing. Add it to .env and restart.");
  return key;
}

async function recallFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${RECALL_API_URL}/api/v1/${path}`, {
    ...init,
    headers: {
      Authorization: `Token ${apiKey()}`,
      "Content-Type": "application/json",
    },
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Recall API ${response.status}: ${body}`);
  return JSON.parse(body);
}

export interface SdkUpload {
  id: string;
  upload_token: string; // lets the desktop SDK record and upload this one recording
  recording_id: string | null;
}

// Creates a Desktop SDK upload: Recall gets ready to receive one recording.
export function createSdkUpload(): Promise<SdkUpload> {
  return recallFetch<SdkUpload>("sdk_upload/", {
    method: "POST",
    body: JSON.stringify({
      recording_config: {
        video_mixed_mp4: {}, // one MP4 of the meeting (gallery view + screen share)
        audio_separate_raw: {}, // one audio track per participant (Raw Media only) → exact speaker labels
      },
      metadata: { app: "oatmeal" },
    }),
  });
}

// Recall's recording object. media_shortcuts has ready-made links to each output.
interface RecallRecording {
  id: string;
  media_shortcuts?: {
    video_mixed?: { status?: { code: string }; data?: { download_url: string } } | null;
  };
}

// A fresh link to the meeting's MP4. Links expire, so we ask for a new one each time.
export async function getVideoUrl(recordingId: string): Promise<string | null> {
  const recording = await recallFetch<RecallRecording>(`recording/${recordingId}/`);
  return recording.media_shortcuts?.video_mixed?.data?.download_url ?? null;
}

// Ask Recall to transcribe a finished recording (post-meeting, "async" transcription).
// use_separate_streams_when_available = transcribe each participant's own audio track (from Raw Media),
// so every line is labeled with the real speaker instead of a guess like "Speaker 1".
export function createTranscript(recordingId: string): Promise<{ id: string }> {
  return recallFetch<{ id: string }>(`recording/${recordingId}/create_transcript/`, {
    method: "POST",
    body: JSON.stringify({
      provider: { recallai_async: { language_code: "en" } }, // Recall's own transcription, no outside model
      diarization: { use_separate_streams_when_available: true },
    }),
  });
}

// One speaker segment, as Recall returns it in the transcript file
interface TranscriptSegment {
  participant: { id: number; name: string | null };
  words: { text: string; start_timestamp: { relative: number } }[];
}

export interface TranscriptTurn {
  speaker: string;
  time: string; // "1:05" from the start of the recording
  text: string;
}

function formatSeconds(seconds: number): string {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Download a finished transcript and turn it into simple "who said what" turns
export async function getTranscriptTurns(transcriptId: string): Promise<TranscriptTurn[]> {
  const transcript = await recallFetch<{ data?: { download_url?: string } }>(`transcript/${transcriptId}/`);
  const url = transcript.data?.download_url;
  if (!url) return [];

  const segments: TranscriptSegment[] = await (await fetch(url)).json();
  const start = (segment: TranscriptSegment) => segment.words[0]?.start_timestamp.relative ?? 0;

  const turns: TranscriptTurn[] = [];
  for (const segment of segments.filter((s) => s.words.length > 0).sort((a, b) => start(a) - start(b))) {
    const speaker = segment.participant.name ?? `Participant ${segment.participant.id}`;
    const text = segment.words.map((w) => w.text).join(" ");
    const last = turns[turns.length - 1];
    if (last && last.speaker === speaker) last.text += ` ${text}`; // same person kept talking
    else turns.push({ speaker, time: formatSeconds(start(segment)), text });
  }
  return turns;
}
