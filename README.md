# Oatmeal: record Google Meet with Recall.ai's Desktop Recording SDK

A small Electron + TypeScript app that records a Google Meet call **without a bot joining**, using [Recall.ai's Desktop Recording SDK](https://docs.recall.ai/docs/desktop-sdk) with [Raw Media](https://docs.recall.ai/docs/desktop-recording-sdk-raw-media). When the meeting ends, Recall processes the recording, notifies the app with a webhook, and returns a video plus a transcript where every line is labeled with the person who said it.

This repo is meant to be read. Each feature was added in its own tagged commit, so you can check out any step and see exactly what changed.

<!-- Screenshot: add docs/screenshot.png, then uncomment this line
![Oatmeal showing a finished recording with a speaker-labeled transcript](docs/screenshot.png)
-->

## What it does

- Detects when a Google Meet is open in Chrome
- Starts and stops a recording from a simple desktop UI
- Shows whether the SDK used **Raw Media** or fell back to **local capture**
- Tracks each recording through Recording → Uploading → Transcribing → Ready using Recall's webhooks
- Plays the finished video in the app
- Shows a diarized (speaker-labeled) transcript from Recall's own transcription

## How it works

```
┌──────────────────────┐   upload token    ┌──────────────────────┐   API key    ┌────────────┐
│  app/  (Electron)    │ ◄──────────────── │  server/  (Express)  │ ───────────► │  Recall.ai │
│  window + Recall SDK │                   │  holds the API key   │ ◄─────────── │            │
│                      │ ◄── live updates ─│  receives webhooks   │   webhooks   │            │
└──────────────────────┘                   └──────────────────────┘  (via ngrok) └────────────┘
```

Here's the full flow, step by step:

```mermaid
sequenceDiagram
    autonumber
    participant Meet as Google Meet
    participant App as Your App + Recall SDK
    participant Server as Your server
    participant Recall as Recall.ai

    Meet-->>App: SDK detects the Meet window
    App->>Server: User clicks Start recording
    Server->>Recall: Create SDK upload (API key)
    Recall-->>Server: Upload token
    Server-->>App: Upload token
    App->>Recall: SDK records and uploads (Raw Media)
    Note over App: User clicks Stop, upload finishes
    Recall-->>Server: Webhook: sdk_upload.complete
    Server->>Recall: Create transcript (diarized)
    Recall-->>Server: Webhook: transcript.done
    Server-->>App: Status update: Ready
    App->>Server: User opens the recording
    Server->>Recall: Get video link + transcript
    Recall-->>Server: Video link + transcript
    Server-->>App: Video + transcript
```

<sub>`- - -` response &nbsp;&nbsp;&nbsp;&nbsp; `───` request</sub>

In more detail:

1. **Detect.** The SDK watches for meeting windows and fires `meeting-detected`. The app enables **Start recording**.
2. **Start.** The app asks the server for an upload. The server calls `POST /api/v1/sdk_upload/` with the API key and returns a one-time `upload_token`. The app calls `startRecording({ windowId, uploadToken })`.
3. **Confirm the capture mode.** The SDK fires `recording-started` with `rawMedia: true` (Raw Media) or `false` (local capture). The badge in the app shows which.
4. **Stop.** The SDK fires `recording-ended` and keeps uploading in the background.
5. **Webhook: upload complete.** Recall calls `POST /webhooks/recall` with `sdk_upload.complete`. The server requests a transcript and the video becomes playable.
6. **Webhook: transcript done.** Recall sends `transcript.done`. The app shows the transcript, one turn per speaker.

The API key never leaves the server. The desktop app only ever gets an upload token for one recording.

## Requirements

- An **Apple Silicon Mac** running macOS 13 or later
- **Node.js 20+**
- **Google Chrome set as your default browser** (Raw Media for Google Meet also supports Arc, Brave, Comet and Dia)
- A **Recall.ai account** with an API key. Raw Media is an opt-in feature: ask your Recall.ai account team to enable it for your workspace. Without it, the app still works using local capture.
- **ngrok** (or any tunnel) so Recall's webhooks can reach your computer

## Quickstart

### 1. Install

```bash
git clone https://github.com/gadri-07/oatmeal-meeting-recorder.git
cd oatmeal-meeting-recorder
npm install
```

The Recall SDK downloads its native macOS component in an install script. `package.json` already approves that script under `allowScripts`. If npm still prints `install scripts blocked` for `@recallai/desktop-sdk`, run:

```bash
npm install-scripts approve @recallai/desktop-sdk
npm rebuild @recallai/desktop-sdk
```

### 2. Add your keys

```bash
cp .env.example .env
```

| Variable | Where to find it |
|---|---|
| `RECALL_API_KEY` | Recall dashboard → API Keys |
| `RECALL_REGION` | The region in your dashboard URL: `us-west-2`, `us-east-1`, `eu-central-1` or `ap-northeast-1` |
| `RECALL_WEBHOOK_SECRET` | Recall dashboard → API Keys → workspace verification secret (starts with `whsec_`) |

### 3. Expose the server for webhooks

```bash
ngrok http 3001
```

Copy the `https://…` URL ngrok prints.

### 4. Add the webhook in Recall

In the Recall dashboard, go to **Webhooks → Add Endpoint**:

- **URL:** `https://YOUR-NGROK-URL/webhooks/recall`
- **Events:** `sdk_upload.complete`, `sdk_upload.failed`, `transcript.done`, `transcript.failed`

### 5. Run

```bash
npm run dev
```

This starts the server on `localhost:3001` and opens the app. You should see `Recall SDK started` in the terminal.

### 6. Set up permissions (first run only)

Open **Setup** in the app:

1. Grant **Accessibility**. In development, macOS lists the app as **Electron**.
2. Click **Enable Google Meet recording**. This grants the `browser-automation` permission that Raw Media needs. Chrome may restart once.
3. **Microphone** and **Screen recording** are optional. They're only used if Raw Media isn't available.

### 7. Record

1. Open a Google Meet in Chrome (for example, [meet.new](https://meet.new)) and join.
2. The banner turns green: **Google Meet detected**.
3. Click **Start recording**. Check that the badge says **Raw Media**.
4. Talk, then click **Stop** (or leave the call).
5. Open the recording. It moves to **Transcribing** when the video is ready, then **Ready** when the transcript arrives (usually a minute or two).

For real speaker labels, have a second person join, or join from another device on a different Google account.

## Project structure

```
app/                     Electron (the desktop app)
  main.ts                Starts the Recall SDK, listens to its events, starts/stops recordings
  preload.ts             The bridge: the only functions the window can call
  renderer.ts            The UI: setup, recordings list, video and transcript
  index.html, styles.css
server/                  Express (keeps the API key, talks to Recall)
  index.ts               Routes: create recording, list, video link, transcript, webhooks, live updates
  recall.ts              Every Recall API call lives here
  webhooks.ts            Verifies webhook signatures and updates recordings
  store.ts               Saves recordings to data/recordings.json
```

## Follow it step by step

Each step is a tagged commit. Check one out to see the app at that stage, or compare two steps to see exactly what was added:

```bash
git checkout step-5
git diff step-4 step-5
```

| Tag | What it adds |
|---|---|
| `step-1` | Electron window + Express server, one `npm run dev` |
| `step-2` | The UI with fake data, so the user flow is clear before any SDK code |
| `step-3` | Real macOS permissions through the SDK, plus the preload bridge |
| `step-4` | Meeting detection (`meeting-detected`, `meeting-updated`, `meeting-closed`) |
| `step-5` | Start and stop recording, upload tokens, the Raw Media badge |
| `step-6` | Webhooks with signature checks, live updates to the app, video playback |
| `step-7` | Speaker-labeled transcript from Recall |

## Key ideas

**Raw Media isn't a separate API.** You call `startRecording` the same way either way. The SDK uses Raw Media when it's enabled and its requirements are met, and otherwise records locally. `recording-started.rawMedia` tells you which one you got.

**Separate audio is what makes the speaker labels exact.** The upload is created with `audio_separate_raw: {}`, which gives one audio track per participant (Raw Media only). The transcript is requested with:

```json
{
  "provider": { "recallai_async": { "language_code": "en" } },
  "diarization": { "use_separate_streams_when_available": true }
}
```

Recall transcribes each person's track on its own, so every line comes back labeled with their name instead of "Speaker 1".

**The UI waits for the SDK.** Clicking Grant or Start doesn't change the screen by itself. The screen updates when the SDK reports the real result (`permission-status`, `recording-started`), so it never shows something that didn't happen.

**Webhooks instead of polling.** Recall tells the server when an upload or transcript is done. The server checks the signature, updates the recording, and pushes the change to the app over a live connection.

## Good to know

- **Companion mode on Google Meet.** No Recall bot joins the call. While Raw Media is recording in Chrome, your own Google account may appear a second time in the meeting in Companion mode.
- **Billing.** Raw Media recordings are billed at meeting bot rates, not Desktop Recording SDK rates.
- **ngrok URLs change** each time you restart ngrok on the free plan. Update the webhook URL in the Recall dashboard if it does.

## Troubleshooting

| Problem | Fix |
|---|---|
| `Desktop SDK: Couldn't launch!` | The SDK's install script didn't run. See step 1 of the Quickstart. |
| Start recording stays grey | Open **Setup** and check every required item is green, then join a Meet in Chrome. |
| "Enable Google Meet recording" says to make Chrome your default | Set Chrome as the default browser in macOS System Settings, then try again. |
| Badge says **Local capture** | Raw Media isn't enabled for your workspace, or browser automation isn't granted. Recording still works, but without per-speaker audio. |
| Recording stays on **Uploading** | The webhook isn't reaching the server. Check that ngrok is running and the dashboard URL matches it. Look for `[webhook]` lines in the terminal. |
| `[webhook] rejected: bad signature` | `RECALL_WEBHOOK_SECRET` doesn't match the dashboard. Restart `npm run dev` after changing `.env`. |
| `Recall API 401` | The API key and `RECALL_REGION` don't match. |
| A permission change in System Settings doesn't show up | Restart `npm run dev`. macOS applies Screen Recording only after the app relaunches. |

## Simplifications to change for production

This is a local demo, so it skips things a real app needs:

- **A real database** instead of `data/recordings.json`
- **Authentication** between the app and the server (anyone on localhost can call it now)
- **A stable public URL** for webhooks instead of ngrok
- **A signed, packaged build.** Add `NSAppleEventsUsageDescription` to the app's `Info.plist`, which Raw Media needs for browser automation.
- **Safe shutdown,** so quitting mid-recording doesn't lose an upload ([Recall's guide](https://docs.recall.ai/docs/dsdk-safe-shutdown))
- **More than one meeting at a time.** The app tracks only the most recent meeting.

## License

MIT
