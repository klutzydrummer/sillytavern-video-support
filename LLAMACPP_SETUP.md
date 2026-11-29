# Video in SillyTavern with llama.cpp — Setup Primer

## Settings at a glance

- **Routing** (top of the settings): *Dossier via box (recommended)*, the default, or *Direct to chat model*. Dossier sends each video once to a media model on the box and gives the chat model text (see "Dossier routing and sync" below). Direct sends the media to the chat model itself, as described in the rest of this section.
- A badge next to Routing shows what will actually happen: "Dossier: on", "Direct: media re-sent to the chat model", or a red **"Dossier: off (no RTR URL)"** when Dossier is chosen but the RTR URL is empty. In that last case media goes direct; the first video you send in a session also shows a toast saying so and telling you to set the RTR URL.
- **How the video reaches the media model** (the encoding select) is shown under both Routing modes: "Send the video file (server decodes)" or "Extract frames in the browser". Under *Direct* it chooses how the video is encoded for the chat model, and the hint below it says so; it does not route anything to the box. Under *Dossier* it chooses how the video reaches the media model through the box (the file, or frames plus audio extracted in the browser), and the hint says that instead. The stored setting (`mode`: `backend` / `frontend`) and the stored Routing value (`routing`: `dossier` / `direct`) are unchanged, so saved settings carry over.
- **Large videos on the direct path:** when a video over 10 MB is about to be sent directly (Routing = Direct, or Dossier with no RTR URL), a toast says it is going to the chat model, not as a dossier, and how to switch. It shows at most once a minute, since Direct re-sends the video on its replies. The 10 MB limit is a constant in `protocol-view.js` (`DIRECT_WARN_MB`), not a setting.
- **Default encoding is "Send the video file"** (`mode: backend`) for new installs, so no ffmpeg.wasm runs in the browser unless you pick frames. A value you already saved is kept: if your settings say `frontend`, switch the select yourself (on TauriTavern / phones, "Send the video file" is the lighter choice).
- These settings changes are checked by unit tests of the pure helpers only; the badge, the encoding hint and the toasts have not been tried in a live SillyTavern or TauriTavern yet [U].

## Direct routing: video encoding

With Direct routing there are two encodings. Both only touch the main chat generation request of the **Custom (OpenAI-compatible)** chat-completion source, and only for the user message that owns the video (including its regenerate/swipe). Later turns do not re-send it.

| Video encoding | What is sent | Server needs |
|---|---|---|
| Extract frames in the browser ("frontend") | N JPEG frames as `image_url` parts, extracted in the browser with ffmpeg.wasm | Any vision model that accepts images (e.g. Gemma 4). No video support needed. |
| Send the video file ("backend", default) | One `input_video` part with a `data:video/mp4;base64,...` URI | llama.cpp build including **PR #27921** (server accepts video as `input_video`/`video_url` and data URIs), on top of mtmd video support (#24269), plus `ffmpeg`/`ffprobe` in the server's PATH |

```json
{ "type": "image_url",   "image_url":   { "url": "data:image/jpeg;base64,..." } }
{ "type": "input_video", "input_video": { "url": "data:video/mp4;base64,..." } }
```

## Context cost (the important part)

Context used = frames x tokens per frame.

- **Frontend mode:** frames = min(duration x fps, Max frames). Defaults are 2 fps, 384 px wide and 120 frames max (~34.6k tokens at 288/frame; 24.6k was the old 24 x 1024). The settings panel shows the worst-case estimate. "Tokens per frame" feeds that estimate and, in Dossier routing, the media token budget below; Direct routing does not cap frames.
- **Tokens per frame** depends on the server and the model. With vastai-llmrunner, `models.json` forces `image_min_tokens = image_max_tokens = 288` for Qwen3-Omni (Q4/Q8; 2 fps x 288 tokens per frame, media ctx 49,152) and 1024 for Gemma / LFM3, so every frame costs that many tokens regardless of the "Max frame dimension" setting. In Dossier routing the extension picks 288 for Qwen3-Omni and the "Tokens per frame" setting (default 1024) for any other model. A 384 px wide 9:16 frame is 12 x 22 patches of 32 px = 264 (+2 markers = 266) tokens, just under the 288 the box forces, so the default "Max frame dimension" is 384 (416 would be 13 x 24 = 312, over). For other servers set `--image-min-tokens`/`--image-max-tokens` (llama-server) lower to make frames cheaper (Gemma 4 guidance for video is small budgets, ~70–280 tokens/frame, and at most ~60 frames).
- **Backend mode:** llama-server samples at `--video-fps` (default 4.0), i.e. roughly 4 x tokens-per-frame per second of video (about 4096 tokens/s at 1024). Pass `--video-fps 1` (or lower) when launching. The extension's fps/frame settings do not apply in this mode.
- SillyTavern's own token counter does not see the video parts (they are added when the request is sent), so ST will not trim chat history to make room. Keep video budgets well under your context size.

### Dossier requests: the media token budget (E1)

In Run 3 a phone dossier request was 12,315 tokens and the media model (Qwen3-Omni, ctx 8192) answered 400 "request (12315 tokens) exceeds the available context size (8192 tokens)". The box now runs the media model at ctx 32768, and the extension keeps each dossier request inside a budget.

- **"Max media tokens per dossier"** (protocol settings; default 40000, 0 = no cap) bounds frames + audio. The box runs the media model at ctx 49,152; with the first-pass answer (2500 tokens) and the text prompt (a few thousand tokens) the request stays under it. A 60 s clip is 120 frames x 288 + ~750 audio = ~35.3k and fits unreduced; a 120 s clip drops to 1 fps (120 frames spanning the clip, ~36.1k), and longer clips lower fps further (300 s: 0.4 fps, ~38.3k). If your media model runs at a smaller ctx, lower it (about ctx − 9000) and set "Media model context" to match.
- **"Extract frames in the browser"** (the default mode for new installs; saved settings are kept): before extracting, the extension estimates the request and lowers, in order, fps first when fps x duration is over Max frames (so the frames span the clip), then the frame count (down to 8, with fps lowered so the kept frames still span the whole clip), the frame width (down to 256 px; only helps when the pixel estimate is above the per-frame floor), then the frame count again (down to 1). A toast says what it lowered and the estimated total. If the soundtrack alone is over budget it sends one frame and warns that the clip is too long.
- **The estimate [U]** (media-budget.js, per media model). Qwen3-Omni: a frame costs max(288, one token per 32×32 px of a 9:16 portrait frame, plus 2), audio costs 12.5 tokens per second (llama.cpp's qwen3a encoder is 13/s; the 4% gap is inside the budget's slack). Other / unknown models: max("Tokens per frame", one token per 28×28 px, plus 2) and 25 audio tokens per second. Chosen to over-count; not checked against a live request.
- **"Send the video file" with Qwen3-Omni:** the box's llama.cpp ignores `--video-fps` for it. It samples at a fixed 2 fps (frames clamped to 4..768) and caps a whole clip at 12,288 vision tokens, adds ~7 tokens of time stamps per frame pair, and the soundtrack is sent separately as `input_audio` (~12.5 tokens/s). So any clip fits in practice and the old "6 s" warning is gone; the extension estimates min(12,288, 2040 x seconds) + 7 x pairs + audio and warns only when that is over "Media model context" (default 49152). Detail per frame is lower than frames mode for clips over ~6 s (60 s native is ~12k vision tokens against ~34.6k in frames mode). Source: `primers/qwen3-omni-video-tokens.md` (llama.cpp b12826 tools/mtmd: mtmd_video_config_init, qwen3vl get_video_frame_size).
- **"Send the video file" with other models (LFM3):** the extension cannot count tokens. It reads the clip duration from the `<video>` metadata and warns when the clip is longer than budget ÷ ("Server video fps" x "Tokens per frame" + 25). "Server video fps" (default 4 = llama-server's `--video-fps` default [U]; empty turns the warning off) is used only for these models. The warning does not block the request.
- **When the media model still overflows**, RTR answers 400 with `error.type: "context_exceeded"` (and the prompt and ctx sizes when llama.cpp reports them; older RTR passes llama's text through a 502, which is recognised too). The card fails with "Video too long for the media model context (N tokens > M): use "Extract frames in the browser", or a shorter clip" (in frames mode the advice is to lower the budget, fps or Max frames). Nothing is stored and the RP model is not unloaded.
- Live behaviour of the budget toast, the duration probe and the error card has not been tried in SillyTavern [U]; the pure logic is unit-tested.

## Audio

In *Direct* routing the extension sends no audio by default (in *Dossier* routing audio is always sent; see below). In frontend mode, tick "Also send the video's audio" to decode the soundtrack in the browser (mono, 16 kHz WAV, ~1.9 MB base64 per minute) and send it as an `input_audio` part after the frames. This needs an audio-capable model (e.g. **LFM3-Omni**) behind a server that accepts `input_audio`; other servers may reject the request. Videos without a decodable audio track are sent frames-only.

## Requirements (backend mode)

1. llama.cpp built after #27921 (2026-09-23). Check `llama-server --help` for `--video-fps`.
2. `ffmpeg` and `ffprobe` on the PATH of the server process (systemd/containers may differ from your shell): `ffmpeg -version`.
3. A vision-capable model plus its `--mmproj`.

```bash
llama-server --model model.gguf --mmproj mmproj.gguf --video-fps 1 --host 0.0.0.0 --port 8080
```

Older builds reject `video_url`/`input_video` with HTTP 400; use frontend mode there.

## Size limits and storage

- Videos are uploaded through ST's file upload (`/api/files/upload`) as soon as you attach them, so the chat file stores only a path. The indicator shows "uploading…" until it is done; sending before that just waits for the upload. ST's endpoint takes JSON with the file as base64 (`{name, data}`), so the clip is encoded once for the upload. If the upload fails, the attach fails with an error toast and nothing is attached; the clip is never stored inline in the chat or the dossier. Clearing the attachment (✕) or picking another video deletes an upload that was never sent (`/api/files/delete`).
- Memory (phones / TauriTavern): the attached clip is kept as the picked file, not as a base64 string. Hashing, frame extraction and audio decoding read its bytes directly; a base64 copy is built only for the upload, for the media-model call, and for a direct "Send the video file" request (the last one is reused for swipes of the same video and dropped on chat change). This has not been measured on a device [U].
- Files over **Max video size** (default 50 MB) are refused. Backend mode sends the full file base64-encoded (+33%) through ST and any tunnel; proxies such as Cloudflare have request body limits (100 MB on lower plans — verify).
- Frontend mode, and key frames for the roleplay model, load ffmpeg.wasm (~30 MB) from jsDelivr when they extract; change the source in settings to self-host. The ffmpeg worker is terminated after each extraction (and its blob URLs revoked) so its memory is freed; extractions that overlap run one after another on the same instance. The next extraction loads it again, from the browser cache when it has one. Whether that cache holds on TauriTavern is untested [U].

## Dossier routing and sync

With **Routing** set to *Dossier via box* (the default) and an **RTR URL** set, each video goes once to a media model through the RTR router on the GPU box (vastai-llmrunner). The roleplay model then gets a text dossier, never the video or audio again. With *Direct*, or with the RTR URL empty, the extension uses the older path above and re-sends the media.

- **RTR URL:** the base URL of the box, the same one the chat API uses, without `/v1` (for example `https://your-box`). The extension adds `/v1/chat/completions` and sends `model: media-dossier`; on the box, guard passes that request to RTR, which listens on loopback only. There is no separate `/rtr` route.
- **CORS:** the browser calls this URL directly. Guard now answers the CORS preflight for these requests. By default any origin is allowed, including a phone or another machine running SillyTavern; set the `RTR_CORS_ORIGINS` environment variable on the server to restrict it to a list of origins. This open default is a known issue on the box side and should be locked down later. Whether this works end to end through the current proxy, and on TauriTavern, is still untested [U].
- **During a swap** the box holds other chat requests for up to 600 s by default, then answers 503 "media swap in progress". After a swap the roleplay model re-reads the whole chat on its next reply.
- **Audio** always goes to the media model in dossier mode, whatever the "Also send the video's audio" box says (that box only applies to direct routing). Videos without a decodable audio track are sent without audio.
- **"The roleplay model accepts images"** is off by default. Key frames are sent to the roleplay model only when it is on and "Send key frames to the roleplay model" is on too. Then the reply right after a video is processed gets its top key frames (default 3, at most 6) with timestamp captions; later replies get frames when you cite a matching timestamp, when you press "Send frames" on the item, or when the roleplay model asks for them.
- **`<frames/>` tag:** when frames are on, the roleplay model is told it may write `<frames item="ID" t="12.5,40"/>` (times in seconds from the start; `1:05` also works). The tag is removed from the shown reply, and the extension then starts a follow-up reply on its own (like pressing Send with an empty box) that carries the frames at those times, clamped to the frame budget (default 3, at most 6) and to the video length. This happens at most 2 times per message you send; past that, requested frames wait for your next message. Stopping a generation cancels a pending follow-up. The follow-up uses ST's `/trigger` command and has not been tested inside a live SillyTavern yet. A tag without `item` goes to the active video, or to the only video with a dossier. Tags are ignored while frames are off.
- **RP vision hint:** newer RTR reports whether the running roleplay model has an image projector (`rp_vision`). If it does and "The roleplay model accepts images" is off, the settings show a hint that frames could be sent; if it does not and the box is ticked, they show a warning. The box stays the authority either way; the hint changes nothing by itself. Older RTR reports nothing and no hint appears.
- **Estimate line extras:** newer RTR also reports the coexist set and the GPU's free and needed VRAM, shown after the time estimate. These are blank with older RTR. The extension also learns the roleplay model's re-read time after a swap (`timings.prefill_rp_s`) when RTR reports it, but RTR measures it only when asked to re-read the chat, which this extension does not ask for yet, so that part of the swap estimate stays unknown.
- **The reply does not wait for a new video's dossier** (default). Your message goes to the chat model at once, carrying the dossiers that already exist; the new video's media pass runs in the background, the card under the message shows its progress, a toast says when it is ready, and the chat model uses it from your next message. The question pass to the roleplay model waits until that reply has finished, so the two do not compete for the roleplay model. To get the old behaviour (the reply waits for the dossier, minutes during a model swap), tick **"Wait for a new video's dossier before the reply"**. A reply you start while the question pass is in flight is sent without tiers (the pass bypasses the extension for its own request). None of this has been tried in a live SillyTavern or TauriTavern yet [U].
- **Dossier card in the chat:** every message that holds a video gets a small card under it: the video's title (and a thumbnail when SillyTavern's player has a poster image), a status badge (*no dossier yet*, *queued*, *extracting*, *ready* or *failed*), the busy step or the error text, and the dossier text (the first few lines, with "Show full dossier" to expand). **Make dossier** (or **Retry** after a failure) runs the same media pass a send does, but without starting a chat reply, so you can have a video processed before you write anything. It waits for a media pass already in progress (shown as *queued*); a chat reply sent meanwhile waits for it only when "Wait for a new video's dossier before the reply" is on. The pass still asks the roleplay model what to look for first (a quiet request, not a chat message). Clicks on the same video less than 3 s apart are ignored. With Routing = Direct, or with no RTR URL, the card shows the same reason as the settings badge (for example "Dossier: off (no RTR URL)") and no button. The card's logic has unit tests; the card itself (drawing, events, the poster thumbnail) has not been tried in a live SillyTavern or TauriTavern yet [U].
- **Storage self-test** (button at the bottom of the settings): with a chat open it checks the hash path, a test transcript upload and read-back, a chat metadata save and reload, and the branch copy trigger. It writes and then removes a small test file and a marker. Run it once on each new device.

Where things are stored: the dossier lives in the chat's metadata (the chat file), and the transcript (the speech lines) is a separate `md-<hash>.json` file under `user/files`. Two badges can appear on an item:

- **"transcript not kept"**: the upload was not available, so only the dossier was saved. A follow-up that needs the transcript processes the media again.
- **"transcript not on this device"**: the dossier points to a transcript file that is missing here or fails its size or sha256 check (for example after a sync). It is handled the same way.

Sync between devices:

- There is no sync requirement in this version. Each device works on its own.
- TauriTavern's default TT-Sync already carries both parts: dossiers travel with the chat files and transcripts with `user/files`. Keep `user.files` selected in TT-Sync, and do not use Mirror for it.
- Sync works per file and the last writer wins. If the same chat file changes on two devices, the dossiers added on the device that loses the conflict are lost. This is accepted for now; reprocess the video on the device that lost them.

## Diagnosing silent video drops

Check the server's prompt eval token count: a few tokens means text only; a video should add thousands.

| Symptom | Cause |
|---|---|
| Low token count, nothing in the extension console | Request wasn't injected: source isn't Custom, quiet/impersonate request, or the newest user message has no video |
| HTTP 400 mentioning video (backend mode) | Build predates #27921 |
| No ffmpeg activity (backend mode) | ffmpeg not in the server's PATH |
| Error mentioning MOOV | MP4 missing faststart: `ffmpeg -i in.mp4 -movflags +faststart -c copy out.mp4` |
| "Frame extraction failed" toast | Browser couldn't load ffmpeg.wasm (offline/CDN blocked) or file too large for wasm memory |
