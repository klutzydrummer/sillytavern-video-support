/**
 * Webview memory helpers (E2, D2 #1-#4). Pure logic, no DOM: index.js supplies the
 * browser calls (ffmpeg load/terminate, fetch, FileReader).
 *
 * - createFFmpegRunner: runs ffmpeg jobs one at a time on one instance and terminates
 *   it when the queue drains, so the wasm worker and its heap do not stay resident.
 * - createBlobCache: keeps the attached File / fetched Blob per stored URL, so later
 *   reads need no fetch back and no data-URL round trip.
 * - base64FromDataUrl / dataUrlFromParts: one base64 string at the point it is needed.
 * - createIdleGate: lets the question pass wait until no RP generation is in flight,
 *   now that the send no longer waits for the first pass.
 */

/**
 * @template T
 * @param {{ load: () => Promise<T>, dispose: (inst: T) => (void|Promise<void>) }} deps
 */
export function createFFmpegRunner({ load, dispose }) {
    let inst = null;      // loaded instance while a burst of jobs runs
    let tail = Promise.resolve();
    let pending = 0;      // jobs queued or running
    let loads = 0;
    let disposals = 0;

    async function drop() {
        const i = inst;
        inst = null;
        if (i == null) return;
        disposals++;
        try { await dispose(i); } catch { /* already gone */ }
    }

    /**
     * Queue a job; it gets the instance (loaded on demand). The instance is
     * terminated once no job is waiting, whether the job succeeded or not.
     * @template R
     * @param {(inst: T) => Promise<R>} job
     * @returns {Promise<R>}
     */
    function run(job) {
        pending++;
        const result = tail.then(async () => {
            try {
                if (inst == null) { inst = await load(); loads++; }
                return await job(inst);
            } finally {
                pending--;
                if (pending === 0) await drop();
            }
        });
        tail = result.catch(() => {});
        return result;
    }

    return {
        run,
        /** For tests and the settings change: counts and whether an instance is alive. */
        stats: () => ({ loads, disposals, pending, alive: inst != null }),
    };
}

/**
 * Per-URL Blob cache (LRU). `fetchBlob(url)` runs only on a miss.
 * @param {{ max?: number, fetchBlob: (url: string) => Promise<Blob> }} deps
 */
export function createBlobCache({ max = 3, fetchBlob }) {
    const map = new Map();
    let fetches = 0;
    function put(url, blob) {
        if (!url || !blob) return;
        map.delete(url);
        while (map.size >= max) map.delete(map.keys().next().value);
        map.set(url, blob);
    }
    async function get(url) {
        if (map.has(url)) {
            const b = map.get(url);
            map.delete(url); map.set(url, b);
            return b;
        }
        fetches++;
        const b = await fetchBlob(url);
        put(url, b);
        return b;
    }
    return {
        get, put,
        has: (url) => map.has(url),
        clear: () => map.clear(),
        size: () => map.size,
        fetches: () => fetches,
    };
}

/** The base64 payload of a data URL (no copy of the prefix, no decode). */
export function base64FromDataUrl(dataUrl) {
    const s = String(dataUrl || '');
    const i = s.indexOf(',');
    if (!s.startsWith('data:') || i < 0) throw new Error('not a data URL');
    return s.slice(i + 1);
}

/**
 * Single-entry memo: the data URL of the last URL sent direct, so swipes and
 * regenerations under Direct + "Send the video file" do not re-encode the clip.
 * @param {(url: string) => Promise<string>} encode
 */
export function createDataUrlMemo(encode) {
    let last = null; // {url, dataUrl}
    return {
        async get(url) {
            if (url.startsWith('data:')) return url;
            if (last?.url === url) return last.dataUrl;
            last = null; // drop the old string before building the next one
            const dataUrl = await encode(url);
            last = { url, dataUrl };
            return dataUrl;
        },
        clear() { last = null; },
        holds: (url) => last?.url === url,
    };
}

/**
 * Resolves waiters when the RP generation in flight ends. `busy()` reads the
 * current state; `notify()` is called on GENERATION_ENDED / STOPPED.
 * `wait(timeoutMs)` resolves true when idle, false on timeout (the caller goes ahead anyway).
 * @param {{ busy: () => boolean, setTimer?: Function, clearTimer?: Function }} deps
 */
export function createIdleGate({ busy, setTimer = setTimeout, clearTimer = clearTimeout }) {
    const waiters = new Set();
    function notify() {
        if (busy()) return;
        for (const w of [...waiters]) w(true);
    }
    function wait(timeoutMs = 120000) {
        if (!busy()) return Promise.resolve(true);
        return new Promise(resolve => {
            let timer = null;
            const done = (ok) => { waiters.delete(done); if (timer != null) clearTimer(timer); resolve(ok); };
            waiters.add(done);
            timer = setTimer(() => done(false), timeoutMs);
        });
    }
    return { wait, notify, waiting: () => waiters.size };
}

/**
 * Whether the RP request should wait for a running first pass (E2 #4).
 * Default false: the RP goes out with the dossiers that exist; the new one is used from the next turn.
 */
export function shouldAwaitFirstPass(s) {
    return !!s?.waitForDossier;
}
