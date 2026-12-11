# Build a Bot-Free Meeting Recorder with Diarization and Video Playback in Under 15 Minutes

_By Samira Gadri_

![Oatmeal's recordings list, built with Recall.ai's Desktop Recording SDK](oatmeal-recordings.png)

Granola established a norm with bot-free note-taking: no bot joins a meeting, but the laptop still silently takes notes in the background. But meeting capture this way has its limitations. These apps often simplify to only keeping the transcription, and often without great speaker diarization (correctly labeling who said what). Recording the screen attempts to fill that gap, but it only captures what's in the viewport and often mixes everyone's voices together.

In this post, I'll build a Granola-style recorder that fixes both, using Recall.ai's **[Raw Media](https://docs.recall.ai/docs/desktop-recording-sdk-raw-media)**, which gets audio and video straight from the meeting app instead of from the screen and speakers, and without having a bot request to join the call.

By the end, we'll have a desktop app that records a Google Meet call and returns a video, plus a transcript labeled by speaker. All running in under 15 minutes.

## Four ways to capture meeting data

If you're building a meeting recorder or notetaker, there are four common ways to get audio, video and a transcript out of a call. They differ in what other people see, how good the data is, and how much you control.

|                                                             | What others see           | Speaker labels             | Who controls the data      |
| ----------------------------------------------------------- | ------------------------- | -------------------------- | -------------------------- |
| **Native recording** (Meet's built-in Record)               | A recording notice        | Good                       | The meeting host's account |
| **[Meeting bot](https://docs.recall.ai/docs/bot-overview)** | An extra participant tile | Good                       | You                        |
| **Local capture** (Granola-style)                           | Nothing                   | Mixed track + clues        | You                        |
| **Raw Media**                                               | No bot tile               | Exact, from separate audio | You                        |

Google Meet’s native recording is simple but limited to eligible Workspace plans and awkward for apps to access; meeting bots capture excellent media but appear as a visible extra participant; and local capture avoids bots but depends on the user’s setup and blends remote voices into one track. Raw Media combines the strengths: no bot in the call, with bot-quality media and a separate audio track for each participant.

### Why the audio source matters for transcripts

**[Diarization](https://docs.recall.ai/docs/diarization)** is working out who said what. With one mixed track, a recorder can't separate voices from the audio itself. The best it can do is borrow the meeting's "who's speaking" signal and match it to the timeline, or let a model guess where one voice ends and the next begins. Both struggle when two people speak at once. With a separate track per person, there's nothing to guess: each track is transcribed on its own and already belongs to someone.

## Option 1: Build your own desktop recorder

You can build a local-capture recorder yourself, but you'll have to own every piece: finding the meeting, capturing other people's audio and video, combining it into one recording, handling permissions, uploading and storing large files, and knowing when processing is done. All of it is platform-specific code that has to keep up with every macOS and Meet update.

## Option 2: Use Recall.ai's Desktop Recording SDK

An **SDK** is a ready-made package of code you add to your app to use a product. Recall.ai's **[Desktop Recording SDK](https://docs.recall.ai/docs/desktop-sdk)** handles the recording pieces from Option 1 for you:

- **Finding the meeting:** it tells your app when a meeting opens, changes or closes
- **Capturing and combining:** it records the meeting and Recall produces a single video, so there's no mixing or syncing on your side
- **Permissions:** it reports each macOS permission's status and requests them for you
- **Uploading and storing:** it uploads in the background, and Recall stores the files
- **Knowing when it's ready:** Recall notifies your server when processing is done
- **Who said what:** with Raw Media, it captures one audio track per person, so the transcript is labeled from the audio itself

The SDK can capture a meeting two ways. **Local capture** records from your screen and system audio, the same approach as a Granola-style recorder. **Raw Media** gets the media from the meeting app itself. You don't have to choose between them in code (though you can force local capture with `disableRawMedia: true`): the SDK uses Raw Media whenever it's available and falls back to local capture otherwise, then tells you which one it used.

## Building the recorder

The full app is on GitHub as **[Oatmeal](https://github.com/gadri-07/oatmeal-meeting-recorder)**: an **Electron** desktop app (a framework for building desktop apps with web technologies) plus a small Express server, all in TypeScript. Below are the parts that talk to Recall.

### How the pieces fit

![How Oatmeal, your server and Recall.ai fit together](architecture.png)

When the user clicks Start, the app asks your server to set up a recording. Your server asks Recall for an upload and gets back an **upload token**, a one-time key that lets the desktop app upload this one recording. The SDK records the meeting and uploads it with that token. When Recall finishes processing, it sends your server a **[webhook](https://docs.recall.ai/reference/webhooks-overview)**, a message saying the work is done, so you never have to keep checking. Your server then fetches the video and transcript from Recall.

The whole Recall integration lives in three files: the SDK in `app/main.ts`, Recall's API calls in `server/recall.ts`, and webhooks in `server/webhooks.ts`.

### Step 1: Keep your API key on the server

Anything you ship inside a desktop app can be pulled apart by its users, so the API key stays on your server. The server's first job is creating an **[SDK upload](https://docs.recall.ai/reference/sdk_upload_create)**, which tells Recall to expect a recording and what to produce from it:

```ts
// server/recall.ts
export function createSdkUpload(): Promise<SdkUpload> {
  return recallFetch<SdkUpload>("sdk_upload/", {
    method: "POST",
    body: JSON.stringify({
      recording_config: {
        video_mixed_mp4: {}, // one MP4 of the meeting
        audio_separate_raw: {}, // one audio track per participant (Raw Media only)
      },
    }),
  });
}
```

`recallFetch` adds your API key as an `Authorization: Token …` header. The response includes the `upload_token` your server passes to the app.

Most of the config is self-explanatory, but [`audio_separate_raw`](https://docs.recall.ai/docs/how-to-get-separate-audio-per-participant-async) is the line to remember. It asks for a separate audio track per participant, and it's what makes the speaker-labeled transcript in step 6 possible. This one request replaces building your own upload and storage pipeline.

### Step 2: Ask for the right permissions

The SDK runs in Electron's **main process**, the part of the app that runs Node.js and can talk to macOS. The window the user sees never touches it directly. Starting the SDK looks like this:

```ts
// app/main.ts
import RecallAiSdk from "@recallai/desktop-sdk";

// Listen first: the SDK reports each permission's status as soon as it starts
RecallAiSdk.addEventListener("permission-status", ({ permission, status }) => {
  // e.g. { permission: "microphone", status: "granted" }
  win?.webContents.send("permission-status", { permission, status });
});

await RecallAiSdk.init({
  apiUrl: "https://us-west-2.recall.ai", // your Recall region
  acquirePermissionsOnStartup: [], // don't prompt at launch
});
```

Two details matter here. Register the listener **before** `init()`, because the SDK reports every permission the moment it starts and you'll miss those reports otherwise. And `acquirePermissionsOnStartup: []` stops [macOS permission](https://docs.recall.ai/docs/macos-permissions) prompts from appearing the moment the app opens. Instead, Oatmeal shows a Setup screen and asks only when the user clicks:

```ts
await RecallAiSdk.requestPermission("browser-automation");
```

`browser-automation` is the permission Raw Media needs for Google Meet. It lets the SDK work with your browser to receive the meeting's media. Recall requires it to come from a user action, and the browser may restart once while it's set up.

### Step 3: Detect the meeting

Your app never has to look for meetings. The SDK watches for them and [reports what it finds](https://docs.recall.ai/docs/desktop-recording-sdk-event-types):

```ts
// app/main.ts
RecallAiSdk.addEventListener("meeting-detected", ({ window }) => {
  currentMeeting = window; // { id, title?, url?, platform }
});

RecallAiSdk.addEventListener("meeting-updated", ({ window }) => {
  if (currentMeeting?.id === window.id) currentMeeting = window; // title or URL arrived
});

RecallAiSdk.addEventListener("meeting-closed", ({ window }) => {
  if (currentMeeting?.id === window.id) currentMeeting = null;
});
```

Each event carries a `window` object. Its `id` is what you'll record in the next step, and Oatmeal uses `title` and `url` to name the recording (a calendar event name like "Weekly sync", or the meeting code from the URL).

### Step 4: Start recording with Raw Media

When the user clicks Start, the app gets a token from your server and hands it to the SDK along with the meeting's window ID:

```ts
// app/main.ts
// Register once, at startup (alongside the listeners from step 2)
RecallAiSdk.addEventListener("recording-started", ({ window, rawMedia }) => {
  // rawMedia: true = Raw Media, false = local capture (fallback)
  showRecordingBadge(rawMedia ? "Raw Media" : "Local capture");
});

// When the user clicks Start
const { uploadToken } = await api("/api/recordings", { method: "POST" }); // calls step 1 on your server
await RecallAiSdk.startRecording({ windowId: currentMeeting.id, uploadToken });
```

Notice there's no "turn on Raw Media" option. The SDK uses Raw Media automatically when it's enabled for your workspace and the browser automation permission is granted, and falls back to local capture otherwise. The `rawMedia` flag on `recording-started` is how you find out which one you got, and Oatmeal shows it as a badge so it's never a guess.

Oatmeal also waits for `recording-started` before switching the UI to "Recording". If capture never starts, the screen doesn't pretend it did. This step replaces the capture, mixing and syncing work from Option 1.

### Step 5: Know when it's ready with webhooks

When the user clicks Stop, the SDK fires `recording-ended` and finishes uploading in the background. Recall then processes the recording and calls your server:

```ts
// server/index.ts
app.post("/webhooks/recall", express.raw({ type: "*/*" }), (req, res) => {
  if (!isFromRecall(req.body, req.headers, process.env.RECALL_WEBHOOK_SECRET)) {
    return res.sendStatus(400); // not from Recall
  }
  const payload = JSON.parse(req.body.toString("utf8"));
  res.sendStatus(200); // answer fast so Recall doesn't retry

  if (payload.event === "sdk_upload.complete") {
    // the video is ready; start the transcript (step 6)
  }
});
```

Three things are worth copying from this route:

- **Verify the signature.** Anyone who finds your webhook URL could send it requests. Recall [signs every webhook](https://docs.recall.ai/docs/authenticating-requests-from-recallai) with your workspace's verification secret, and `isFromRecall` checks it. That check needs the raw request body, which is why this route uses `express.raw()` instead of parsing JSON first.
- **Answer quickly.** Return `200` right away and do the work after, so Recall doesn't think the delivery failed and retry.
- **Don't store video links.** When the user opens a recording, the server asks Recall for the recording and reads a fresh link from [`media_shortcuts.video_mixed.data.download_url`](https://docs.recall.ai/docs/media-shortcuts). Recall's download links expire, so fetching one on demand is simpler than refreshing stored ones.

This replaces having to work out when processing is done. To test webhooks on your laptop, you need a public URL for your local server, which the next section sets up with ngrok.

### Step 6: Get a speaker-labeled transcript

Once the upload is complete, the server asks Recall to transcribe it:

```ts
// server/recall.ts
export function createTranscript(recordingId: string) {
  return recallFetch(`recording/${recordingId}/create_transcript/`, {
    method: "POST",
    body: JSON.stringify({
      provider: { recallai_async: { language_code: "en" } }, // Recall's own transcription
      diarization: { use_separate_streams_when_available: true },
    }),
  });
}
```

This is **[async transcription](https://docs.recall.ai/docs/async-transcription)**: transcribing after the meeting ends rather than live. `recallai_async` is Recall's own transcription model, so there's no outside provider to sign up for.

The setting that matters is `use_separate_streams_when_available`. Because Raw Media captured each participant on their own audio track (the `audio_separate_raw` setting from step 1), Recall transcribes each person separately. Every line comes back already attached to the right participant, even when people talk over each other.

When it's done, Recall sends a `transcript.done` webhook. The server downloads the transcript, which is a list of segments, each with a `participant` and its `words`, and Oatmeal turns it into simple turns:

```
Jane Doe   0:04   Thanks for joining. I wanted to walk through the new flow.
John Doe   0:11   Sure. Is the start button still in the top right?
Jane Doe   0:15   Yes, and it stays disabled until a meeting is detected.
```

No "Speaker 1" and no guessing: the names come from the meeting itself.

## Run it yourself in under 15 minutes

Here's how to get Oatmeal recording your own meetings.

### What you need

- An Apple Silicon Mac running macOS 13 or later
- Node.js 20 or later
- Chrome, Arc, Brave, Comet or Dia set as your **default** browser (Raw Media for Google Meet works in these)
- A Recall.ai account and API key, with Raw Media enabled for your workspace
- **ngrok**: a tool that gives your laptop a temporary public URL, so Recall's webhooks can reach your local server

### 1. Clone and install

```bash
git clone https://github.com/gadri-07/oatmeal-meeting-recorder.git
cd oatmeal-meeting-recorder
npm install
```

The SDK downloads its native macOS component during install. If npm says it blocked the install script for `@recallai/desktop-sdk`, approve it and run it:

```bash
npm install-scripts approve @recallai/desktop-sdk
npm rebuild @recallai/desktop-sdk
```

### 2. Add your keys

```bash
cp .env.example .env
```

Fill in `RECALL_API_KEY`, `RECALL_REGION` (the [region](https://docs.recall.ai/docs/regions) in your Recall dashboard URL, like `us-west-2`), and `RECALL_WEBHOOK_SECRET` (the workspace verification secret from the API Keys page, starting with `whsec_`).

### 3. Connect webhooks

Start a tunnel to the server's port:

```bash
ngrok http 3001
```

In the Recall dashboard, add a webhook endpoint at `https://YOUR-NGROK-URL/webhooks/recall` and subscribe it to the [SDK upload events](https://docs.recall.ai/docs/desktop-recording-sdk-webhooks) `sdk_upload.complete` and `sdk_upload.failed`, and the [transcript events](https://docs.recall.ai/docs/recording-webhooks) `transcript.done` and `transcript.failed`.

### 4. Run it and grant permissions

```bash
npm run dev
```

This starts the server and opens the app. Go to **Setup**, grant Accessibility, then click **Enable Google Meet recording**. Your browser may restart once. In development, macOS lists the app as "Electron".

### 5. Record a meeting

Join a Google Meet ([meet.new](https://meet.new) works), click **Start recording**, and check that the badge says **Raw Media**. Talk for 30 seconds, then click **Stop**.

Open the recording and watch it move from **Uploading** to **Transcribing**, when the video becomes playable, to **Ready**, when the speaker-labeled transcript appears. For real speaker labels, have someone else join, or join from a second Google account.

If anything gets stuck, the [README](https://github.com/gadri-07/oatmeal-meeting-recorder#troubleshooting) has troubleshooting for each step.

## One thing to know: Companion mode in Google Meet

When you start recording with Raw Media in Google Meet, you may notice your own account join the call a second time, in **Companion mode**: Google Meet's way of joining from a second device with the microphone and camera off.

That's consistent with what Recall promises. No recording bot joins and no third-party name appears in the call. But getting a separate audio track for each person takes a real connection into the meeting, and in Meet that connection shows up as a second you. Other participants may see it in the People list and get a notification when it joins.

If you need nothing at all to appear in the meeting, you can start a recording with `disableRawMedia: true` to force local capture. You give up the separate audio tracks, and with them the exact speaker labels.
