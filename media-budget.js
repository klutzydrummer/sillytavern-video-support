/**
 * Media token budget for one dossier request (Fold 24, E1).
 *
 * The media model (Qwen3-Omni on the box) has a fixed context. In Run 3 a phone
 * dossier was 12,315 tokens against ctx 8192 and llama.cpp answered 400. The box
 * now runs the media model at ctx 32768; this module keeps a request inside a
 * media-token budget (frames + audio) so the prompt and the answer still fit.
 *
 * Frontend mode ("Extract frames in the browser"): frames and audio are counted
 * here, and fps / frame count / frame size are reduced to fit.
 * Backend mode ("Send the video file"): the server decodes the clip, so tokens
 * cannot be counted here. Only a clip-duration warning is possible.
 *
 * Estimates (all [U], chosen to over-count rather than under-count):
 * - Image tokens: one token per 28×28 px (14 px patches merged 2×2, the Qwen2.5-VL
 *   layout; Qwen3-class encoders with 16 px patches give fewer) plus 2 marker
 *   tokens. The extension's "Tokens per frame" setting (1024: vastai-llmrunner
 *   forces image min = max = 1024 tokens) is a floor: a frame costs
 *   max(tokensPerFrame, pixel estimate).
 * - Frame shape: ffmpeg scales to width = maxDimension with the aspect kept
 *   (`scale=W:-2`), so a portrait phone clip is taller than wide. The estimate
 *   assumes a 9:16 portrait frame (height = width × 16/9), the worst common case.
 * - Audio: 25 tokens per second (the Qwen2.5-Omni audio rate; Qwen3-Omni's
 *   encoder is reported at a lower rate).
 *
 * Pure module: no SillyTavern imports.
 */

export const PX_PER_TOKEN = 28;            // [U] side of one image token in pixels
export const IMAGE_MARKER_TOKENS = 2;      // [U] vision start/end markers per image
export const PORTRAIT_RATIO = 16 / 9;      // [U] worst common aspect (phone portrait)
export const AUDIO_TOKENS_PER_S = 25;      // [U] audio tokens per second of soundtrack
/** Reduction floors: below these the next knob is used first. */
export const MIN_DIMENSION = 256;
export const SOFT_MIN_FRAMES = 8;

/** Pixel-based token estimate for one frame of width `maxDimension` (portrait worst case). */
export function pixelFrameTokens(maxDimension) {
    const w = Math.max(1, Number(maxDimension) || 0);
    const h = Math.ceil(w * PORTRAIT_RATIO);
    return Math.ceil(w / PX_PER_TOKEN) * Math.ceil(h / PX_PER_TOKEN) + IMAGE_MARKER_TOKENS;
}

/** Tokens one frame costs: the server floor (tokensPerFrame) or the pixel estimate, whichever is larger. */
export function frameTokens(maxDimension, tokensPerFrame = 0) {
    const floor = Number(tokensPerFrame) > 0 ? Math.ceil(Number(tokensPerFrame)) : 0;
    return Math.max(floor, pixelFrameTokens(maxDimension));
}

export function audioTokens(durationS, rate = AUDIO_TOKENS_PER_S) {
    const d = Number(durationS);
    return Number.isFinite(d) && d > 0 ? Math.ceil(d * rate) : 0;
}

/** Frames ffmpeg produces: `fps` sampling over the clip, capped at maxFrames (duration unknown → maxFrames). */
export function naturalFrameCount(durationS, fps, maxFrames) {
    const d = Number(durationS);
    if (!Number.isFinite(d) || d <= 0) return maxFrames;
    return Math.max(1, Math.min(maxFrames, Math.ceil(d * fps)));
}

/** Largest width (step 32, ≥ MIN_DIMENSION) whose frame cost fits `perFrame`, or MIN_DIMENSION. */
function dimensionFor(perFrame, current, tokensPerFrame) {
    let d = Math.floor(current / 32) * 32;
    while (d > MIN_DIMENSION && frameTokens(d, tokensPerFrame) > perFrame) d -= 32;
    return Math.max(MIN_DIMENSION, d);
}

/**
 * Plan a frontend extraction that fits the budget.
 * @param {{durationS: number|null, fps: number, maxFrames: number, maxDimension: number,
 *   tokensPerFrame: number, withAudio: boolean, budget: number}} p
 * @returns {{fps: number, maxFrames: number, maxDimension: number, frames: number,
 *   frameTokens: number, audioTokens: number, tokens: number, budget: number,
 *   fits: boolean, reduced: string[]}}
 *   `fps`, `maxFrames`, `maxDimension` are the values to extract with. `reduced` lists
 *   what was lowered, in words. `fits` is false only when even one frame does not fit
 *   (the audio alone is over budget); the plan then sends one frame.
 */
export function planFrames(p) {
    const fps0 = Number(p.fps) > 0 ? Number(p.fps) : 1;
    const max0 = Math.max(1, Math.round(Number(p.maxFrames) || 1));
    const dim0 = Math.max(1, Math.round(Number(p.maxDimension) || 512));
    const tpf = Number(p.tokensPerFrame) || 0;
    const budget = Number(p.budget);
    const dur = Number(p.durationS) > 0 ? Number(p.durationS) : null;
    const aTok = p.withAudio ? audioTokens(dur) : 0;
    const out = (fps, maxFrames, maxDimension, reduced) => {
        const frames = naturalFrameCount(dur, fps, maxFrames);
        const fTok = frames * frameTokens(maxDimension, tpf);
        const tokens = fTok + aTok;
        return { fps, maxFrames, maxDimension, frames, frameTokens: fTok, audioTokens: aTok, tokens,
            budget: Number.isFinite(budget) ? budget : null, fits: !Number.isFinite(budget) || tokens <= budget, reduced };
    };
    const first = out(fps0, max0, dim0, []);
    if (!Number.isFinite(budget) || budget <= 0 || first.fits) return first;

    const room = budget - aTok;
    const n0 = first.frames;
    let dim = dim0;
    // 1. Fewer frames, down to a soft floor.
    let n = Math.max(0, Math.floor(room / frameTokens(dim, tpf)));
    const soft = Math.min(n0, SOFT_MIN_FRAMES);
    // 2. Below the soft floor, try smaller frames first (only helps above the tokensPerFrame floor).
    if (n < soft) {
        const smaller = dimensionFor(room / soft, dim, tpf);
        if (smaller < dim) {
            dim = smaller;
            n = Math.max(0, Math.floor(room / frameTokens(dim, tpf)));
        }
    }
    // 3. Then fewer frames again, down to one.
    n = Math.max(1, Math.min(n0, n));
    // Spread the kept frames over the whole clip: ffmpeg's -frames:v keeps the first N,
    // so lowering only maxFrames would drop the end of the clip. Lower fps to match.
    let fps = fps0;
    if (dur && n < n0) fps = Math.min(fps0, Math.floor((n / dur) * 1000) / 1000 || 0.001);
    const reduced = [];
    if (n < n0) reduced.push(`frames ${n0} → ${n}`);
    if (fps < fps0) reduced.push(`fps ${fps0} → ${fps}`);
    if (dim < dim0) reduced.push(`frame width ${dim0} → ${dim} px`);
    const res = out(fps, n, dim, reduced);
    // Keep the frame count exact even if fps rounding would sample one more.
    res.frames = Math.min(res.frames, n);
    res.frameTokens = res.frames * frameTokens(dim, tpf);
    res.tokens = res.frameTokens + aTok;
    res.fits = res.tokens <= budget;
    return res;
}

/** One line for a toast / status: what was reduced and the estimated total. */
export function describePlan(plan) {
    if (!plan) return '';
    const total = `~${plan.tokens} media tokens (budget ${plan.budget})`;
    if (!plan.fits) {
        return `Clip too long for the media budget even with one frame (${total}; audio alone ~${plan.audioTokens}). Use a shorter clip or raise "Max media tokens per dossier".`;
    }
    if (!plan.reduced.length) return '';
    return `To fit the media model's context: ${plan.reduced.join(', ')}; ${total}.`;
}

/**
 * Backend mode: the longest clip whose estimated tokens fit the budget. The server
 * samples the clip at its own --video-fps (llama-server default 4.0 [U]; the box does
 * not set it) and each frame costs at least tokensPerFrame, plus the soundtrack.
 * null when the budget or the fps is off.
 */
export function backendClipLimitS({ budget, videoFps, tokensPerFrame, withAudio = true }) {
    const b = Number(budget), f = Number(videoFps), t = Number(tokensPerFrame) || 0;
    if (!(b > 0) || !(f > 0) || videoFps === '' || videoFps === null) return null;
    const perS = f * Math.max(1, t) + (withAudio ? AUDIO_TOKENS_PER_S : 0);
    return Math.floor(b / perS * 10) / 10;
}

/**
 * Backend mode guard: the server decodes the clip, so only its duration is known here.
 * @returns {string} a warning, or '' when the clip is within the limit, the limit is off
 *   (null) or the duration is unknown.
 */
export function backendClipWarning(durationS, limitS) {
    const d = Number(durationS), lim = Number(limitS);
    if (limitS === null || limitS === undefined || !Number.isFinite(lim) || lim <= 0) return '';
    if (!Number.isFinite(d) || d <= lim) return '';
    return `This clip is ${Math.round(d)} s; above about ${lim} s, "Send the video file" may not fit the media model's context. `
        + 'If the dossier fails, switch "How the video reaches the media model" to "Extract frames in the browser" (it caps frames to fit), or use a shorter clip.';
}

/** Seconds of a mono 16-bit WAV (44-byte header, as encodeWav16 writes) given as base64; null if empty. */
export function wavB64Seconds(b64, rate = 16000) {
    if (typeof b64 !== 'string' || !b64) return null;
    const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    const bytes = Math.floor(b64.length * 3 / 4) - pad;
    const data = bytes - 44;
    return data > 0 ? data / 2 / rate : null;
}
