/**
 * View models and request-body edits for the P6 protocol UI (pure, testable).
 * index.js only turns these into DOM and calls them from ST events.
 *
 * Pure module: no SillyTavern imports.
 */

import { followUpInstruction } from './prompts.js';
import { itemHandle } from './queue.js';
import { dropdownOptions, itemBadges } from './media-models.js';
import { formatDollars } from './estimate.js';
import { rtrExtras } from './rtr-client.js';
import { fmtTime } from './tiers.js';

export const ROUTING_DOSSIER = 'dossier';
export const ROUTING_DIRECT = 'direct';

/** Routing (Open fork): 'dossier' = P6 protocol, 'direct' = legacy media re-send. Unknown → dossier. */
export function routingMode(globalSettings) {
    return globalSettings?.routing === ROUTING_DIRECT ? ROUTING_DIRECT : ROUTING_DOSSIER;
}

/** Default size above which a video on the direct path gets a toast (Option C). */
export const DIRECT_WARN_MB = 10;

/**
 * What the Routing selector actually does with the current settings.
 * Dossier needs routing = dossier AND a non-empty RTR URL; otherwise media goes direct.
 * @returns {{dossierActive: boolean, reason: 'dossier'|'no-rtr-url'|'direct', badge: {text: string, tone: 'good'|'bad'|'info'}}}
 */
export function routingStatus(globalSettings) {
    const mode = routingMode(globalSettings);
    if (mode === ROUTING_DIRECT) {
        return { dossierActive: false, reason: 'direct', badge: { text: 'Direct: media re-sent to the chat model', tone: 'info' } };
    }
    if (!String(globalSettings?.rtrBaseUrl ?? '').trim()) {
        return { dossierActive: false, reason: 'no-rtr-url', badge: { text: 'Dossier: off (no RTR URL)', tone: 'bad' } };
    }
    return { dossierActive: true, reason: 'dossier', badge: { text: 'Dossier: on', tone: 'good' } };
}

/** Once-per-session toast text for the first media send while Dossier is chosen but off; else null. */
export function dossierOffNotice(status) {
    if (status?.reason !== 'no-rtr-url') return null;
    return 'Routing is Dossier, but the RTR URL is empty, so this video goes directly to the chat model (no dossier). Set the RTR URL in Video Support settings to use the box.';
}

/**
 * Option C: toast text when a video above `limitMb` is about to go on the direct path; else null.
 * Exactly `limitMb` MB does not warn.
 */
export function directSendWarning(sizeBytes, status, limitMb = DIRECT_WARN_MB) {
    if (!status || status.dossierActive) return null;
    const size = Number(sizeBytes);
    const limit = Number(limitMb);
    if (!Number.isFinite(size) || !Number.isFinite(limit) || size <= limit * 1048576) return null;
    const mb = Math.round(size / 1048576 * 10) / 10;
    const fix = status.reason === 'no-rtr-url' ? 'set an RTR URL' : 'set Routing = Dossier and an RTR URL';
    return `Video (${mb} MB) sent directly to the chat model, not as a dossier; ${fix}.`;
}

/** Decoded size of a base64 data URL in bytes (0 for anything else, e.g. a stored path). */
export function dataUrlBytes(dataUrl) {
    const s = String(dataUrl || '');
    if (!s.startsWith('data:')) return 0;
    const i = s.indexOf(',');
    if (i < 0) return 0;
    const b64 = s.slice(i + 1);
    const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor(b64.length * 3 / 4) - pad);
}

/** Rate limit: true when at least `gapMs` passed since `lastAt` (null/undefined = never). */
export function rateLimitOk(lastAt, now, gapMs) {
    return lastAt == null || now - lastAt >= gapMs;
}

/**
 * Put the tiers into a chat-completions body (Q26a: text only, never media).
 * T0 → a system message right after the leading system block; T1/T2/F → a system
 * message just before the last user message. Mutates and returns whether anything
 * was added. Placement is an Open fork.
 * @param {{messages: Array}} body
 * `frames`: the RP may ask for frames with the <frames> tag (images on and frames toggle on).
 * @param {{t0?: string, t1?: string, t2?: string, handles?: string[], frames?: boolean}} tiers
 */
export function injectTiers(body, { t0 = '', t1 = '', t2 = '', handles = [], frames = false }) {
    if (!Array.isArray(body?.messages)) return false;
    const msgs = body.messages;
    let added = false;
    const near = [t1, t2, handles.length ? followUpInstruction(handles, { frames }) : ''].filter(Boolean).join('\n\n');
    if (near) {
        let i = msgs.length - 1;
        while (i >= 0 && msgs[i].role !== 'user') i--;
        const at = i >= 0 ? i : msgs.length;
        msgs.splice(at, 0, { role: 'system', content: near });
        added = true;
    }
    if (t0) {
        let j = 0;
        while (j < msgs.length && msgs[j].role === 'system' && msgs[j].content !== near) j++;
        msgs.splice(j, 0, { role: 'system', content: t0 });
        added = true;
    }
    return added;
}

/**
 * Short text for the RTR extras on a plan: the coexist set and the GPU's free / needed
 * VRAM. Older RTR reports none of them → ''.
 */
export function rtrExtrasText(plan) {
    const { coSet, gpu } = rtrExtras(plan);
    const bits = [];
    if (coSet) bits.push(`set ${coSet}`);
    if (gpu) {
        const mb = (v) => (Number.isFinite(Number(v)) && v !== null ? `${Math.round(Number(v) / 1024 * 10) / 10} GiB` : '?');
        const vram = gpu.free_mb != null || gpu.need_mb != null ? `${mb(gpu.free_mb)} free / ${mb(gpu.need_mb)} needed` : '';
        const g = [gpu.name || '', vram].filter(Boolean).join(' ');
        if (g) bits.push(g);
    }
    return bits.join(' · ');
}

/** One-line progress / cost text for a preview (estimate + $ + Q3b hint + RTR extras). */
export function progressText(preview, { kind = 'dossier' } = {}) {
    if (!preview) return '';
    const what = kind === 'delta' ? 'Follow-up' : 'Media pass';
    const mode = preview.mode === 'swap' ? 'model swap' : preview.mode === 'solo' ? 'load' : 'no swap';
    const cost = preview.dollars == null ? '' : ` · ${formatDollars(preview.dollars)}`;
    const hint = preview.hint ? ` · ${preview.hint}` : '';
    const extras = rtrExtrasText(preview.plan);
    return `${what} (${mode}): ${preview.estimate?.label ?? ''}${cost}${hint}${extras ? ` · ${extras}` : ''}`;
}

/**
 * Settings hint from RTR's rp_vision (P7 #1). The "accepts images" setting stays the
 * authority: this only suggests ticking it, or warns that RTR sees no projector.
 * @param {{rpVision: boolean|null, rpAcceptsImages: boolean}} s
 * @returns {{text: string, tone: 'info'|'warn'}|null}
 */
export function rpVisionHint({ rpVision, rpAcceptsImages }) {
    if (rpVision === true && !rpAcceptsImages) {
        return { tone: 'info', text: 'RTR reports an image projector on the running roleplay model, so key frames can be sent. Tick "The roleplay model accepts images" to send them.' };
    }
    if (rpVision === false && rpAcceptsImages) {
        return { tone: 'warn', text: 'RTR reports no image projector on the running roleplay model; it may reject frames. Your setting still applies.' };
    }
    return null;
}

/**
 * Requery bar (T-F7): only 'confirm' decisions show it. Auto runs are announced
 * separately; 'none' shows nothing.
 * @returns {{visible: boolean, items: Array<{itemId, title, text, reason}>}}
 */
export function requeryBarModel(decisions, titles = {}) {
    const items = (decisions || []).filter(d => d.action === 'confirm').map(d => ({
        itemId: d.itemId,
        title: titles[d.itemId] || itemHandle(d.itemId),
        reason: d.reason,
        text: `${titles[d.itemId] || itemHandle(d.itemId)}: the roleplay model has questions about this media. ${progressText(d.preview, { kind: 'delta' })}`.trim(),
    }));
    return { visible: items.length > 0, items };
}

/**
 * Item card: handle, title, dropdown and badges.
 * @param {{id: string, item: object, lookup?: object, busy?: object|null, error?: string|null, transcriptBadge?: string|null}} s
 */
export function itemCardModel({ id, item, lookup = null, busy = null, error = null, transcriptBadge = null }) {
    return {
        id,
        handle: itemHandle(id),
        title: item?.title || itemHandle(id),
        options: dropdownOptions(item?.selected_model),
        badges: itemBadges({ lookup, busy, version: item?.versions?.[0] ?? null, transcriptBadge, pending: item?.pending, error }),
        canAsk: !!item?.versions?.length,
        canRegenerate: !!item?.versions?.length,
    };
}

/** Parse the Ask/Regenerate dialog's question box: one question per line. */
export function parseQuestionLines(text, max = 8) {
    return String(text || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, max);
}

// --- Dossier card in the chat message that holds a video (Fold 23, option A) ---

export const CARD_NONE = 'none';
export const CARD_QUEUED = 'queued';
export const CARD_EXTRACTING = 'extracting';
export const CARD_READY = 'ready';
export const CARD_FAILED = 'failed';

/** Collapsed dossier text length on the card, in characters. */
export const CARD_PREVIEW_CHARS = 280;

/** Gap between two "Make dossier" clicks on the same video. */
export const CARD_CLICK_GAP_MS = 3000;

const CARD_BADGES = {
    [CARD_NONE]: { text: 'no dossier yet', tone: 'neutral' },
    [CARD_QUEUED]: { text: 'queued', tone: 'info' },
    [CARD_EXTRACTING]: { text: 'extracting', tone: 'info' },
    [CARD_READY]: { text: 'ready', tone: 'good' },
    [CARD_FAILED]: { text: 'failed', tone: 'bad' },
};

/** The first video in a chat message's extra.media: {url, title} or null. */
export function messageVideo(msg) {
    const m = Array.isArray(msg?.extra?.media) ? msg.extra.media.find(x => x?.type === 'video' && x.url) : null;
    return m ? { url: m.url, title: m.title || 'video' } : null;
}

/** The stored item for a video URL: {id, item} or null. */
export function cardItemFor(list, url) {
    if (!url) return null;
    return (list || []).find(x => x?.item?.media_url === url) || null;
}

/**
 * Card status from the dossier item and the per-item status.
 * Order: queued (waiting for the shared first-pass slot) > extracting (busy) >
 * failed (error) > ready (a version) > none. A running pass hides an older error.
 * @param {{item?: object|null, st?: object|null, queued?: boolean}} s
 */
export function dossierCardStatus({ item = null, st = null, queued = false } = {}) {
    if (queued) return CARD_QUEUED;
    if (st?.busy) return CARD_EXTRACTING;
    if (st?.error) return CARD_FAILED;
    if (item?.versions?.length) return CARD_READY;
    return CARD_NONE;
}

/** Plain text of a stored dossier summary (speech is not stored here, so it is absent). */
export function dossierText(dossier) {
    const d = dossier && typeof dossier === 'object' ? dossier : {};
    const out = [];
    if (d.summary) out.push(String(d.summary).trim());
    const list = (k) => (Array.isArray(d[k]) ? d[k] : []);
    if (list('anticipatory').length) out.push(list('anticipatory').map(x => `- ${x}`).join('\n'));
    for (const a of list('answers')) out.push(`Q: ${a?.question || a?.id || '?'}\nA: ${a?.answer ?? ''}`);
    if (list('uncertain').length) out.push(list('uncertain').map(x => `Uncertain: ${x}`).join('\n'));
    const tl = list('timeline').filter(e => e && e.kind !== 'speech').map(e => {
        const span = Number.isFinite(e.t1) ? `${fmtTime(e.t0)}-${fmtTime(e.t1)}` : fmtTime(e.t0);
        return `[${span}] ${e.kind || ''}${e.speaker ? ` ${e.speaker}:` : ''} ${e.text || ''}`.replace(/\s+/g, ' ').trim();
    });
    if (tl.length) out.push(tl.join('\n'));
    return out.filter(Boolean).join('\n\n');
}

/** Collapsed text: at most `max` characters, cut at a word when one is near. */
export function truncateText(s, max = CARD_PREVIEW_CHARS) {
    const t = String(s || '');
    if (t.length <= max) return { text: t, truncated: false };
    let cut = t.slice(0, max);
    const sp = cut.lastIndexOf(' ');
    if (sp > max * 0.6) cut = cut.slice(0, sp);
    return { text: `${cut.trimEnd()}…`, truncated: true };
}

/**
 * View model of the card. Dossier off (Direct, or no RTR URL) → the routing badge's
 * reason and no button. Otherwise the status badge, the busy or error detail, and a
 * "Make dossier" / "Retry" button, disabled while queued or extracting.
 * The dossier text itself is not in the model: index.js builds it only on expand.
 * @param {{routing: ReturnType<typeof routingStatus>, item?: object|null, st?: object|null, queued?: boolean}} s
 */
export function dossierCardModel({ routing, item = null, st = null, queued = false }) {
    if (!routing?.dossierActive) {
        return { active: false, status: null, badge: routing?.badge || { text: 'Dossier: off', tone: 'bad' }, detail: '', button: null, hasText: false };
    }
    const status = dossierCardStatus({ item, st, queued });
    const detail = status === CARD_QUEUED ? 'waiting for the media pass in progress'
        : status === CARD_EXTRACTING ? String(st?.busy?.label || '')
            : status === CARD_FAILED ? String(st?.error || 'media pass failed') : '';
    const busy = status === CARD_QUEUED || status === CARD_EXTRACTING;
    const button = status === CARD_READY ? null
        : { label: status === CARD_FAILED ? 'Retry' : 'Make dossier', enabled: !busy,
            title: 'Send this video to the media model now; no chat reply is generated' };
    return { active: true, status, badge: CARD_BADGES[status], detail, button, hasText: !!item?.versions?.length };
}
