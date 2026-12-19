'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { eventDirectory, validateEvent, writeEvent, readEvents } = require('../core/events.cjs');
const { deriveBoard, notificationTransitions, demoEvents } = require('../core/status.cjs');

const hex = (num) => num.toString(16).padStart(32, '0');
const event = (id, at, extra = {}) => ({
  v: 1, id: hex(id), source: 'codex', sessionId: hex(52), project: 'synthetic',
  at, kind: 'work', action: 'edit', ...extra,
});
const filename = (e) => String(e.at).padStart(13, '0') + '-' + e.id + '.json';

async function makeSpoolFixture(t) {
  // The host temp path may be an alias; only deliberate test links should exercise rejection.
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'turnlight-core-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('event environment and exact allowlist', () => {
  const base = path.resolve('synthetic-root');
  assert.equal(eventDirectory({ TURNLIGHT_DATA_DIR: base, LOCALAPPDATA: 'unselected' }), path.join(base, 'events'));
  assert.equal(eventDirectory({ LOCALAPPDATA: base }), path.join(base, 'Turnlight', 'events'));
  const good = event(1, 2000, { project: '中文 repo', correlation: hex(5) });
  assert.deepEqual(validateEvent(good), good);
  assert.notEqual(validateEvent(good), good);
  for (const patch of [
    { v: 2 }, { source: 'gemini' }, { id: hex(10).toUpperCase() },
    { sessionId: 'raw-session' }, { project: 'C:\\synthetic\\foo' }, { project: '../../foo' },
    { project: '.' }, { project: 'foo\n' }, { project: ' \t ' },
    { project: 'x'.repeat(65) }, { project: 'name\u202ereversed' },
    { prompt: 'synthetic secret sentinel' }, { correlation: undefined }, { correlation: 'raw' },
    { at: '-100' }, { at: -1 }, { at: Number.NaN }, { at: 100.1 }, { action: 'unsafe' }, { kind: 'passed' },
  ]) assert.equal(validateEvent({ ...good, ...patch }), null, JSON.stringify(patch));
  const accessor = { ...good };
  Object.defineProperty(accessor, 'project', { get: () => assert.fail('must not inspect getter') });
  assert.equal(validateEvent(accessor), null);
});

test('spool publishes exact safe JSON, survives concurrent writers and reads chronologically', async t => {
  const root = await makeSpoolFixture(t);
  const dir = path.join(root, 'events');
  assert.deepEqual(await readEvents({ dir }), []);
  const now = Date.now();
  const payload = [event(30, now - 1), event(31, now - 3, { source: 'claude' }), event(32, now - 1)];
  assert.deepEqual(await Promise.all(payload.map(e => writeEvent(e, { dir }))), [true, true, true]);
  assert.equal(await writeEvent({ ...payload[0], project: 'never overwrite' }, { dir }), false);
  assert.equal(await writeEvent({ ...payload[0], prompt: 'never store' }, { dir }), false);
  assert.equal(await writeEvent(event(33, now + 60_000), { dir }), false);
  assert.equal(await writeEvent(event(33, now - 25 * 3600_000), { dir }), false);
  assert.deepEqual(await fs.readdir(dir), payload.map(filename).sort());
  assert.equal(await fs.readFile(path.join(dir, filename(payload[0])), 'utf8'), JSON.stringify(payload[0]));
  assert.deepEqual(await readEvents({ dir, now }), [payload[1], payload[0], payload[2]]);
  assert.deepEqual(await readEvents({ dir, now, limit: 1 }), [payload[2]]);
  assert.deepEqual(await readEvents({ dir, now, limit: 0 }), []);
});

test('spool never follows directory links/hardlinked files; rejects corrupt, future and oversized files', async t => {
  const root = await makeSpoolFixture(t);
  const dir = path.join(root, 'spool');
  const outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  const now = Date.now();
  const good = event(1, now - 10);
  const bad = Array.from({ length: 7 }, (_, i) => event(i + 2, now - 10));
  assert.equal(await writeEvent(good, { dir }), true);
  await Promise.all([
    fs.writeFile(path.join(dir, filename(bad[0])), '{broken json'),
    fs.writeFile(path.join(dir, filename(bad[1])), ' '.repeat(9_999)),
    fs.writeFile(path.join(dir, filename(bad[2])), JSON.stringify({ ...bad[2], raw: 'synthetic' })),
    fs.writeFile(path.join(dir, filename(bad[3])), JSON.stringify(good)),
    fs.writeFile(path.join(dir, filename({ ...bad[4], at: now + 1 })), JSON.stringify({ ...bad[4], at: now + 1 })),
    fs.writeFile(path.join(dir, filename({ ...bad[5], at: now - 86_400_001 })), JSON.stringify({ ...bad[5], at: now - 86_400_001 })),
    fs.writeFile(path.join(outside, 'outside.json'), JSON.stringify(bad[6])),
    fs.writeFile(path.join(dir, '.abc.tmp'), JSON.stringify(good)),
  ]);
  await fs.link(path.join(outside, 'outside.json'), path.join(dir, filename(bad[6])));
  const alias = path.join(root, 'alias');
  await fs.symlink(dir, alias, 'junction');
  assert.deepEqual(await readEvents({ dir, now }), [good]);
  assert.deepEqual(await readEvents({ dir: alias, now }), []);
  assert.equal(await writeEvent(bad[6], { dir: path.join(alias, 'new') }), false);
  await assert.rejects(fs.stat(path.join(dir, 'new')), /ENOENT/);
  assert.equal(await fs.readFile(path.join(outside, 'outside.json'), 'utf8'), JSON.stringify(bad[6]));
});

test('board gives separate source-scoped sessions, stale and no implicit success', () => {
  const now = 1_000_000;
  const old = event(1, now - 5000, { source: 'claude', action: 'read' });
  const recent = event(2, now - 200);
  const helperEnd = event(3, now - 100, { kind: 'ended', action: 'tool' });
  const aborted = event(4, now - 120, { kind: 'interrupted', action: 'turn', sessionId: hex(53) });
  const future = event(5, now + 1);
  const board = deriveBoard([helperEnd, aborted, recent, old, future, recent], { now, staleMs: 1000 });
  assert.deepEqual(board, {
    now, demo: false, counts: { running: 1, attention: 0, ended: 1, stale: 1 },
    sessions: [
      { key: 'codex:' + hex(52), source: 'codex', project: 'synthetic', state: 'running', action: 'tool', lastAt: now - 100 },
      { key: 'codex:' + hex(53), source: 'codex', project: 'synthetic', state: 'interrupted', action: 'turn', lastAt: now - 120 },
      { key: 'claude:' + hex(52), source: 'claude', project: 'synthetic', state: 'stale', action: 'read', lastAt: now - 5000 },
    ], feed: 'ready',
  });
  assert.deepEqual(deriveBoard([], { now }), { now, demo: false, counts: { running: 0, attention: 0, ended: 0, stale: 0 }, sessions: [], feed: 'empty' });
});

test('approval survives unrelated callbacks and stale time; actual resolution and new turns clear it', () => {
  const t = 1_000_000;
  const start = event(1, t, { kind: 'start', action: 'turn' });
  const wait = event(2, t + 1, { kind: 'wait', action: 'approval', correlation: hex(8) });
  const otherWork = event(3, t + 2, { kind: 'work', action: 'read', correlation: hex(9) });
  const unrelatedEnd = event(4, t + 3, { kind: 'ended', action: 'shell' });
  const matchingEnd = event(5, t + 4, { kind: 'ended', action: 'shell', correlation: hex(8) });
  const ended = event(6, t + 5, { kind: 'ended', action: 'turn' });
  const newTurn = event(7, t + 6, { kind: 'start', action: 'turn' });
  const common = [unrelatedEnd, start, otherWork, wait];
  assert.equal(deriveBoard(common, { now: t + 9, staleMs: 10 }).sessions[0].state, 'attention');
  const expired = deriveBoard(common, { now: t + 1000, staleMs: 10 });
  assert.equal(expired.sessions[0].state, 'stale');
  assert.equal(expired.sessions[0].action, 'approval');
  assert.deepEqual(notificationTransitions(deriveBoard(common, { now: t + 9, staleMs: 10 }), expired), []);
  assert.equal(deriveBoard([...common, matchingEnd], { now: t + 13, staleMs: 10 }).sessions[0].state, 'running');
  for (const e of [matchingEnd, newTurn])
    assert.equal(deriveBoard([e, ...common], { now: t + 10 }).sessions[0].state, 'running');
  assert.equal(deriveBoard([ended, ...common], { now: t + 10 }).sessions[0].state, 'ended');
});

test('session terminal and display history remain bounded', () => {
  const now = 10_000_000;
  const closed = event(1, now - 500, { kind: 'session_ended', action: 'session' });
  const lateTool = event(2, now - 400);
  const lateTurn = event(3, now - 300, { kind: 'ended', action: 'turn' });
  const newSession = event(4, now - 200, { kind: 'start', action: 'session' });
  const options = { now };
  assert.equal(deriveBoard([closed, lateTool, lateTurn], options).sessions[0].lastAt, closed.at);
  const opened = deriveBoard([closed, lateTool, lateTurn, newSession], options);
  assert.equal(opened.sessions[0].state, 'stale');
  assert.equal(opened.sessions[0].action, 'session');
  assert.equal(opened.counts.running, 0);
  assert.equal(deriveBoard([newSession, event(5, now - 100)], options).sessions[0].state, 'running');
  assert.equal(deriveBoard([closed], { now: now + 31 * 60_000 }).feed, 'empty');
  const terminals = Array.from({ length: 40 }, (_, i) => event(i + 10, now - i, { sessionId: hex(i + 100), kind: 'failed', action: 'turn' }));
  const board = deriveBoard(terminals, options);
  assert.equal(board.counts.ended, 30);
  assert.ok(board.sessions.every(s => s.state === 'failed'));
});

test('notifications are observed, true transitions only: cold start, late history and demo are silent', () => {
  const t = 1_000_000;
  const start = event(1, t, { kind: 'start', action: 'turn' });
  const wait = event(2, t + 10, { kind: 'wait', action: 'approval' });
  const waitedAgain = event(3, t + 11, { kind: 'wait', action: 'approval' });
  const end = event(4, t + 12, { kind: 'ended', action: 'turn' });
  const failure = event(5, t + 13, { kind: 'failed', action: 'turn' });
  const before = deriveBoard([start], { now: t });
  const waiting = deriveBoard([start, wait], { now: t + 11 });
  const finished = deriveBoard([start, wait, end], { now: t + 13 });
  const failed = deriveBoard([start, failure], { now: t + 13 });
  const empty = deriveBoard([], { now: t + 10 });
  assert.deepEqual(notificationTransitions(undefined, waiting), []);
  assert.deepEqual(notificationTransitions(empty, waiting), []);
  assert.deepEqual(notificationTransitions(before, failed), []);
  assert.deepEqual(notificationTransitions(before, waiting), [
    { id: 'codex:' + hex(52) + ':attention:' + hex(2), ...waiting.sessions[0] },
  ]);
  assert.deepEqual(notificationTransitions(waiting, deriveBoard([start, wait, waitedAgain], { now: t + 12 })), []);
  assert.deepEqual(notificationTransitions(waiting, finished), [
    { id: 'codex:' + hex(52) + ':ended:' + hex(4), ...finished.sessions[0] },
  ]);
  assert.deepEqual(notificationTransitions(finished, deriveBoard([start, end], { now: t + 14 })), []);
  assert.deepEqual(notificationTransitions(before, deriveBoard([], { now: t + 13, demo: true })), []);
  assert.equal(demoEvents(t).length, 3);
});

test('another turn ending between polls is independently observed, but duplicate ends are silent', () => {
  const t = 1_000_000;
  const oldEnd = event(1, t, { kind: 'ended', action: 'turn' });
  const duplicateEnd = event(2, t + 10, { kind: 'ended', action: 'turn' });
  const newStart = event(3, t + 11, { kind: 'start', action: 'turn' });
  const newEnd = event(4, t + 12, { kind: 'ended', action: 'turn' });
  const before = deriveBoard([oldEnd], { now: t + 1 });
  assert.deepEqual(notificationTransitions(before, deriveBoard([oldEnd, duplicateEnd], { now: t + 13 })), []);
  const next = deriveBoard([oldEnd, duplicateEnd, newStart, newEnd], { now: t + 13 });
  assert.deepEqual(notificationTransitions(before, next), [
    { id: 'codex:' + hex(52) + ':ended:' + hex(4), ...next.sessions[0] },
  ]);
});

test('session closure never overwrites an observed failure or interruption', () => {
  const t = 1_000_000;
  const close = event(2, t + 1, { kind: 'session_ended', action: 'session' });
  const subsequentWork = event(3, t + 3);
  for (const kind of ['failed', 'interrupted']) {
    const problem = event(1, t, { kind, action: 'turn' });
    const prior = deriveBoard([problem], { now: t });
    const next = deriveBoard([close, subsequentWork, problem], { now: t + 10 });
    assert.deepEqual(next.sessions, prior.sessions);
    assert.deepEqual(notificationTransitions(prior, next), []);
  }
  assert.equal(deriveBoard([close], { now: t + 10 }).sessions[0].state, 'ended');
});

test('same correlated turn terminal stays anchored across callback replay, not across a new turn', () => {
  const t = 1_000_000;
  const end = event(1, t, { kind: 'ended', action: 'turn', correlation: hex(8) });
  const pendingTool = event(2, t + 1, { kind: 'ended', action: 'shell', correlation: hex(9) });
  const sameEnd = event(3, t + 2, { kind: 'ended', action: 'turn', correlation: hex(8) });
  const options = { now: t + 10 };
  const before = deriveBoard([end], { now: t });
  const replayed = deriveBoard([end, pendingTool, sameEnd], options);
  assert.deepEqual(replayed.sessions, before.sessions);
  assert.deepEqual(notificationTransitions(before, replayed), []);
  const newStart = event(4, t + 3, { kind: 'start', action: 'turn', correlation: hex(10) });
  const newEnd = event(5, t + 4, { kind: 'ended', action: 'turn', correlation: hex(10) });
  const next = deriveBoard([end, pendingTool, sameEnd, newStart, newEnd], options);
  assert.equal(next.sessions[0].lastAt, newEnd.at);
  assert.equal(notificationTransitions(deriveBoard([end, pendingTool, sameEnd], { now: t + 2 }), next).length, 1);
  const noCorrelation = ({ correlation, ...rest }) => rest;
  assert.equal(deriveBoard([noCorrelation(end), noCorrelation(sameEnd)], options).sessions[0].lastAt, sameEnd.at);
  const closed = event(6, t + 5, { kind: 'session_ended', action: 'session' });
  assert.equal(deriveBoard([end, sameEnd, closed], options).sessions[0].lastAt, closed.at);
});
