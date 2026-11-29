import test from 'node:test';
import assert from 'node:assert/strict';
import {
    pixelFrameTokens, frameTokens, audioTokens, naturalFrameCount, planFrames, describePlan,
    backendClipLimitS, backendClipWarning, wavB64Seconds, AUDIO_TOKENS_PER_S, MIN_DIMENSION,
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
