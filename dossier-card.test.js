import test from 'node:test';
import assert from 'node:assert/strict';
import { routingStatus, messageVideo, cardItemFor, dossierCardStatus, dossierCardModel, dossierText, truncateText,
    CARD_PREVIEW_CHARS } from './protocol-view.js';

const ON = routingStatus({ routing: 'dossier', rtrBaseUrl: 'https://box' });
const V = { provenance: { model_id: 'm', quant: 'q' }, dossier: { summary: 'A cat.' } };

test('card: video lookup in the message and the store', () => {
    assert.deepEqual(messageVideo({ extra: { media: [{ type: 'image', url: 'i' }, { type: 'video', url: 'v.mp4', title: 'cat.mp4' }] } }), { url: 'v.mp4', title: 'cat.mp4' });
    assert.deepEqual(messageVideo({ extra: { media: [{ type: 'video', url: 'v' }] } }), { url: 'v', title: 'video' });
    assert.equal(messageVideo({ extra: {} }), null);
    assert.equal(messageVideo(null), null);
    const list = [{ id: 'a', item: { media_url: 'x' } }, { id: 'b', item: { media_url: 'v' } }];
    assert.equal(cardItemFor(list, 'v').id, 'b');
    assert.equal(cardItemFor(list, 'nope'), null);
    assert.equal(cardItemFor(list, ''), null);
});

test('card: status mapping', () => {
    assert.equal(dossierCardStatus({}), 'none');
    assert.equal(dossierCardStatus({ item: { versions: [] } }), 'none');
    assert.equal(dossierCardStatus({ item: { versions: [V] } }), 'ready');
    assert.equal(dossierCardStatus({ st: { busy: { label: 'x' } } }), 'extracting');
    assert.equal(dossierCardStatus({ st: { error: 'boom' } }), 'failed');
    assert.equal(dossierCardStatus({ item: { versions: [V] }, st: { error: 'boom' } }), 'failed');
    assert.equal(dossierCardStatus({ st: { busy: {}, error: 'old' } }), 'extracting');
    assert.equal(dossierCardStatus({ queued: true, st: { busy: {} } }), 'queued');
});

test('card: model badges, detail and button per status', () => {
    const none = dossierCardModel({ routing: ON });
    assert.equal(none.active, true);
    assert.deepEqual(none.badge, { text: 'no dossier yet', tone: 'neutral' });
    assert.deepEqual([none.button.label, none.button.enabled], ['Make dossier', true]);
    assert.equal(none.hasText, false);
    const q = dossierCardModel({ routing: ON, queued: true });
    assert.deepEqual([q.badge.text, q.button.enabled], ['queued', false]);
    const ex = dossierCardModel({ routing: ON, st: { busy: { label: 'LFM3: ~12 s' } } });
    assert.deepEqual([ex.badge.text, ex.detail, ex.button.enabled], ['extracting', 'LFM3: ~12 s', false]);
    const f = dossierCardModel({ routing: ON, st: { error: 'Media server unreachable (instance gone or tunnel down).' } });
    assert.deepEqual([f.badge.text, f.badge.tone, f.button.label, f.button.enabled], ['failed', 'bad', 'Retry', true]);
    assert.match(f.detail, /unreachable/);
    const r = dossierCardModel({ routing: ON, item: { versions: [V] } });
    assert.deepEqual([r.badge.text, r.badge.tone, r.button, r.hasText], ['ready', 'good', null, true]);
});

test('card: dossier off shows the routing reason and no button', () => {
    const noUrl = dossierCardModel({ routing: routingStatus({ routing: 'dossier', rtrBaseUrl: ' ' }), item: { versions: [V] } });
    assert.deepEqual([noUrl.active, noUrl.button, noUrl.badge.text, noUrl.badge.tone], [false, null, 'Dossier: off (no RTR URL)', 'bad']);
    const direct = dossierCardModel({ routing: routingStatus({ routing: 'direct', rtrBaseUrl: 'https://box' }) });
    assert.deepEqual([direct.active, direct.button], [false, null]);
    assert.match(direct.badge.text, /^Direct/);
});

test('card: dossier text lists summary, facts, answers, uncertain and non-speech timeline', () => {
    const t = dossierText({ summary: ' A cat jumps. ', anticipatory: ['it is orange'], answers: [{ id: 'q1', question: 'Colour?', answer: 'orange' }],
        uncertain: ['breed'], timeline: [{ t0: 65, t1: 70, kind: 'action', text: 'jumps' }, { t0: 1, kind: 'speech', text: 'meow' }] });
    assert.equal(t, 'A cat jumps.\n\n- it is orange\n\nQ: Colour?\nA: orange\n\nUncertain: breed\n\n[1:05-1:10] action jumps');
    assert.equal(dossierText(null), '');
    assert.equal(dossierText({ summary: 'only' }), 'only');
});

test('card: truncation cuts near a word and marks it', () => {
    assert.deepEqual(truncateText('short'), { text: 'short', truncated: false });
    const long = 'word '.repeat(100);
    const t = truncateText(long);
    assert.equal(t.truncated, true);
    assert.ok(t.text.length <= CARD_PREVIEW_CHARS + 1);
    assert.match(t.text, /word…$/);
    assert.deepEqual(truncateText('x'.repeat(20), 10), { text: `${'x'.repeat(10)}…`, truncated: true });
    assert.deepEqual(truncateText(null), { text: '', truncated: false });
});
