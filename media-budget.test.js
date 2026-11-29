import test from 'node:test';
import assert from 'node:assert/strict';
import {
    pixelFrameTokens, frameTokens, audioTokens, naturalFrameCount, planFrames, describePlan,
    backendClipLimitS, backendClipWarning, wavB64Seconds, AUDIO_TOKENS_PER_S, MIN_DIMENSION,
    mediaProfile, QWEN_PROFILE, DEFAULT_PROFILE, nativeVideoEstimate, nativeVideoWarning,
} from './media-budget.js';
import { encodeWav16, bytesToBase64 } from './video-utils.js';

const base = { fps: 1, maxFrames: 24, maxDimension: 512, tokensPerFrame: 1024, withAudio: true, budget: 24000 };

test('budget: per-frame estimate is max(server floor, portrait pixel estimate)', () => {
    // 512 wide, 911 tall portrait: 19 × 33 patches + 2 markers.
    assert.equal(pixelFrameTokens(512), 19 * 33 + 2);
    assert.equal(frameTokens(512, 1024), 1024);
    assert.equal(frameTokens(1024, 1024), 37 * 66 + 2);
    assert.equal(frameTokens(512, 0), 629);
    assert.equal(audioTokens(10), 10 * AUDIO_TOKENS_PER_S);
    assert.equal(audioTokens(null), 0);
    assert.equal(naturalFrameCount(10, 1, 24), 10);
    assert.equal(naturalFrameCount(100, 1, 24), 24);
    assert.equal(naturalFrameCount(null, 1, 24), 24);
});

test('budget: a short clip fits unchanged', () => {
    const p = planFrames({ ...base, durationS: 10 });
    assert.equal(p.fits, true);
    assert.deepEqual(p.reduced, []);
    assert.equal(p.frames, 10);
    assert.equal(p.tokens, 10 * 1024 + 250);
    assert.equal(describePlan(p), '');
});

test('budget: a long clip loses frames, fps spreads them over the clip, total fits', () => {
    const p = planFrames({ ...base, durationS: 60 });
    // room = 24000 - 1500 audio = 22500 → 21 frames at 1024.
    assert.equal(p.maxFrames, 21);
    assert.equal(p.frames, 21);
    assert.ok(p.fps < 1 && p.fps * 60 <= 21 + 1e-9, `fps ${p.fps}`);
    assert.ok(p.tokens <= 24000);
    assert.equal(p.fits, true);
    assert.equal(p.maxDimension, 512); // size does not help at the 1024 floor
    assert.match(describePlan(p), /frames 24 → 21/);
    assert.match(describePlan(p), /fps 1 →/);
});

test('budget: the Run 3 shape (24 frames + audio, ~12k tokens) at ctx 8192 budget is cut to fit', () => {
    const p = planFrames({ ...base, durationS: 30, budget: 5000 });
    assert.ok(p.tokens <= 5000, String(p.tokens));
    assert.equal(p.frames, 4);
});

test('budget: without the server floor, frames shrink before dropping below the soft floor', () => {
    const p = planFrames({ ...base, tokensPerFrame: 0, maxDimension: 1024, durationS: 24, withAudio: false, budget: 8 * 700 });
    assert.ok(p.maxDimension < 1024 && p.maxDimension >= MIN_DIMENSION, String(p.maxDimension));
    assert.equal(p.frames, 8);
    assert.ok(p.fits);
    assert.match(describePlan(p), /frame width 1024 →/);
});

test('budget: audio alone over budget → one frame, fits false, says so', () => {
    const p = planFrames({ ...base, durationS: 1200, budget: 24000 });
    assert.equal(p.frames, 1);
    assert.equal(p.fits, false);
    assert.match(describePlan(p), /Clip too long/);
});

test('budget: 0 / missing budget = no cap; unknown duration plans for maxFrames', () => {
    assert.deepEqual(planFrames({ ...base, durationS: 600, budget: 0 }).reduced, []);
    const p = planFrames({ ...base, durationS: null, budget: 10000 });
    assert.equal(p.frames, 9);
    assert.equal(p.fps, 1); // no duration: fps unchanged, maxFrames lowered
});

test('budget: backend clip limit from budget, server fps and frame floor', () => {
    assert.equal(backendClipLimitS({ budget: 24000, videoFps: 4, tokensPerFrame: 1024 }), 5.8);
    assert.equal(backendClipLimitS({ budget: 24000, videoFps: 1, tokensPerFrame: 1024 }), 22.8);
    assert.equal(backendClipLimitS({ budget: 24000, videoFps: '', tokensPerFrame: 1024 }), null);
    assert.equal(backendClipLimitS({ budget: 0, videoFps: 4, tokensPerFrame: 1024 }), null);
    assert.equal(backendClipWarning(5, 5.8), '');
    assert.equal(backendClipWarning(null, 5.8), '');
    assert.equal(backendClipWarning(30, null), '');
    assert.match(backendClipWarning(30, 5.8), /Extract frames in the browser/);
});

test('budget: WAV base64 length gives the clip duration', () => {
    const b64 = bytesToBase64(encodeWav16(new Float32Array(16000 * 3)));
    assert.equal(wavB64Seconds(b64), 3);
    assert.equal(wavB64Seconds(null), null);
    assert.equal(wavB64Seconds(''), null);
});

const qwen = { family: 'qwen', tokensPerFrame: 288, pxPerToken: 32, audioRate: 12.5 };
const qbase = { fps: 2, maxFrames: 120, maxDimension: 384, tokensPerFrame: 288, pxPerToken: 32, audioRate: 12.5, withAudio: true, budget: 40000 };

test('profile: Qwen gets 288 tok/frame, 32 px, 12.5 audio; others and unknown get the old numbers', () => {
    assert.equal(mediaProfile({ family: 'qwen' }), QWEN_PROFILE);
    assert.equal(mediaProfile({ family: 'lfm3' }), DEFAULT_PROFILE);
    assert.equal(mediaProfile(null), DEFAULT_PROFILE);
    assert.equal(DEFAULT_PROFILE.tokensPerFrame, 1024);
    assert.equal(DEFAULT_PROFILE.audioRate, 25);
});

test('Qwen frames: a 384 px portrait frame is 12 x 22 patches + 2 markers, under the 288 floor; audio at 12.5/s', () => {
    assert.equal(pixelFrameTokens(384, 32), 12 * 22 + 2);
    assert.equal(frameTokens(384, 288, 32), 288);
    assert.equal(audioTokens(60, 12.5), 750);
});

test('Qwen frames: a 60 s clip at 2 fps fits the 40000 budget unreduced', () => {
    const p = planFrames({ ...qbase, durationS: 60 });
    assert.equal(p.frames, 120);
    assert.equal(p.fps, 2);
    assert.deepEqual(p.reduced, []);
    assert.equal(p.tokens, 120 * 288 + 750);
    assert.equal(p.fits, true);
});

test('Qwen frames: a 120 s clip lowers fps to 1 so 120 frames span the whole clip', () => {
    const p = planFrames({ ...qbase, durationS: 120 });
    assert.equal(p.frames, 120);
    assert.equal(p.fps, 1);
    assert.equal(p.tokens, 120 * 288 + 1500);
    assert.ok(p.fits && p.tokens <= 40000);
    assert.match(p.reduced[0], /fps 2 → 1/);
});

test('Qwen frames: a 300 s clip is reduced by the budget and still spans the clip', () => {
    const p = planFrames({ ...qbase, durationS: 300 });
    assert.ok(p.fits && p.tokens <= 40000);
    assert.ok(p.fps * 300 <= p.frames + 1e-9 + 1);
});

test('Qwen native video: 2 fps, whole clip capped at 12,288 vision tokens, +7 per frame pair, audio apart', () => {
    const e5 = nativeVideoEstimate(5, QWEN_PROFILE);
    assert.deepEqual(e5, { frames: 10, vision: 10200, stamps: 35, audio: 63, tokens: 10200 + 35 + 63 });
    const e60 = nativeVideoEstimate(60, QWEN_PROFILE);
    assert.equal(e60.vision, 12288);
    assert.equal(e60.frames, 120);
    assert.equal(e60.tokens, 12288 + 60 * 7 + 750);
    assert.equal(nativeVideoEstimate(1, QWEN_PROFILE).frames, 4);
    assert.equal(nativeVideoEstimate(null, QWEN_PROFILE), null);
    assert.equal(nativeVideoEstimate(60, DEFAULT_PROFILE), null);
});

test('Qwen native video: no 6 s warning; warns only when the estimate is over the media ctx', () => {
    assert.equal(nativeVideoWarning(nativeVideoEstimate(30, QWEN_PROFILE), 49152), '');
    assert.equal(nativeVideoWarning(nativeVideoEstimate(600, QWEN_PROFILE), 49152), '');
    assert.match(nativeVideoWarning(nativeVideoEstimate(3000, QWEN_PROFILE), 49152), /over the media model's context \(49152\)/);
    assert.equal(nativeVideoWarning(null, 49152), '');
});
