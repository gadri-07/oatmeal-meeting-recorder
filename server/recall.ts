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
