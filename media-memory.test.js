import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFFmpegRunner, createBlobCache, base64FromDataUrl, createDataUrlMemo, createIdleGate, shouldAwaitFirstPass } from './media-memory.js';

function fakeFF() {
    let n = 0;
    const log = [];
    return {
        log,
        load: async () => { const id = ++n; log.push(`load${id}`); return { id }; },
        dispose: async (i) => { log.push(`terminate${i.id}`); },
    };
}

const tick = () => new Promise(r => setTimeout(r, 0));

test('ffmpeg runner: one job loads, runs, then terminates', async () => {
    const ff = fakeFF();
    const r = createFFmpegRunner(ff);
    const out = await r.run(async (i) => { ff.log.push(`job@${i.id}`); return 7; });
    assert.equal(out, 7);
    assert.deepEqual(ff.log, ['load1', 'job@1', 'terminate1']);
    assert.equal(r.stats().alive, false);
});

test('ffmpeg runner: overlapping jobs share one instance, run in order, terminate once', async () => {
    const ff = fakeFF();
    const r = createFFmpegRunner(ff);
    let release;
    const gate = new Promise(res => { release = res; });
    const a = r.run(async (i) => { ff.log.push(`a-start@${i.id}`); await gate; ff.log.push('a-end'); });
    const b = r.run(async (i) => { ff.log.push(`b@${i.id}`); });
    await tick();
    assert.equal(r.stats().pending, 2);
    release();
    await Promise.all([a, b]);
    assert.deepEqual(ff.log, ['load1', 'a-start@1', 'a-end', 'b@1', 'terminate1']);
    assert.deepEqual({ loads: r.stats().loads, disposals: r.stats().disposals }, { loads: 1, disposals: 1 });
});

test('ffmpeg runner: sequential jobs reload; a failing job still terminates', async () => {
    const ff = fakeFF();
    const r = createFFmpegRunner(ff);
    await assert.rejects(r.run(async () => { throw new Error('boom'); }), /boom/);
    await r.run(async () => {});
    assert.deepEqual(ff.log, ['load1', 'terminate1', 'load2', 'terminate2']);
});

test('ffmpeg runner: a failed load rejects the job and the next job retries', async () => {
    let fail = true;
    const r = createFFmpegRunner({ load: async () => { if (fail) throw new Error('cdn'); return {}; }, dispose: () => {} });
    await assert.rejects(r.run(async () => 1), /cdn/);
    fail = false;
    assert.equal(await r.run(async () => 2), 2);
    assert.equal(r.stats().loads, 1);
});

test('blob cache: put avoids the fetch; misses fetch once; LRU evicts the oldest', async () => {
    const fetched = [];
    const c = createBlobCache({ max: 2, fetchBlob: async (u) => { fetched.push(u); return { u }; } });
    const file = { name: 'clip.mp4' };
    c.put('/user/files/a.mp4', file);
    assert.equal(await c.get('/user/files/a.mp4'), file);
    await c.get('/b'); await c.get('/b');
    assert.deepEqual(fetched, ['/b']);
    await c.get('/c'); // evicts /a (b was used more recently)
    assert.equal(c.has('/user/files/a.mp4'), false);
    assert.equal(c.has('/b'), true);
    assert.equal(c.size(), 2);
});

test('base64FromDataUrl strips the prefix and rejects non data URLs', () => {
    assert.equal(base64FromDataUrl('data:video/mp4;base64,AAAA'), 'AAAA');
    assert.throws(() => base64FromDataUrl('/user/files/x.mp4'), /not a data URL/);
});

test('data URL memo: re-encodes only for a new URL; data URLs pass through', async () => {
    let n = 0;
    const m = createDataUrlMemo(async (u) => `data:video/mp4;base64,${u}${++n}`);
    assert.equal(await m.get('/a'), 'data:video/mp4;base64,/a1');
    assert.equal(await m.get('/a'), 'data:video/mp4;base64,/a1');
    assert.equal(await m.get('/b'), 'data:video/mp4;base64,/b2');
    assert.equal(m.holds('/a'), false);
    assert.equal(await m.get('data:x,1'), 'data:x,1');
    m.clear();
    assert.equal(m.holds('/b'), false);
});

test('idle gate: resolves at once when idle, on notify when the generation ends, false on timeout', async () => {
    let busy = true;
    const timers = [];
    const g = createIdleGate({ busy: () => busy, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
    const p = g.wait(1000);
    g.notify(); // still busy: nothing
    assert.equal(g.waiting(), 1);
    busy = false;
    g.notify();
    assert.equal(await p, true);
    assert.equal(await g.wait(), true);
    busy = true;
    const q = g.wait(5);
    timers.at(-1)();
    assert.equal(await q, false);
    assert.equal(g.waiting(), 0);
});

test('shouldAwaitFirstPass defaults to not waiting', () => {
    assert.equal(shouldAwaitFirstPass({}), false);
    assert.equal(shouldAwaitFirstPass(undefined), false);
    assert.equal(shouldAwaitFirstPass({ waitForDossier: true }), true);
});
