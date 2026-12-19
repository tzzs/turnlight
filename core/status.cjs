'use strict';

const { validateEvent } = require('./events.cjs');

const DEFAULT_STALE_MS = 5 * 60_000;
const TERMINAL_MAX_AGE_MS = 30 * 60_000;
const MAX_TERMINALS = 30;
const TERMINAL = new Set(['ended', 'failed', 'interrupted']);
const ORDER = { start: 0, work: 1, wait: 2, ended: 3, interrupted: 4, failed: 5, session_ended: 6 };
const TEXT_ORDER = (a, b) => a === b ? 0 : a < b ? -1 : 1;
const metadata = new WeakMap();

function demoEvents(now = Date.now()) {
  const hex = (n) => n.toString(16).padStart(32, '0');
  return [
    { v: 1, id: hex(21), source: 'codex', sessionId: hex(11), project: 'paper-plane', at: now - 4_000, kind: 'work', action: 'edit' },
    { v: 1, id: hex(22), source: 'claude', sessionId: hex(12), project: 'field-notes', at: now - 12_000, kind: 'wait', action: 'approval', correlation: hex(14) },
    { v: 1, id: hex(23), source: 'codex', sessionId: hex(13), project: 'paper-plane', at: now - 45_000, kind: 'ended', action: 'turn' },
  ];
}

function deriveBoard(events, { now = Date.now(), staleMs = DEFAULT_STALE_MS, demo = false } = {}) {
  const observedAt = Number.isFinite(now) ? now : Date.now();
  const staleAfter = Number.isFinite(staleMs) && staleMs >= 0 ? staleMs : DEFAULT_STALE_MS;
  const validated = (demo ? demoEvents(observedAt) : Array.isArray(events) ? events : [])
    .map(validateEvent).filter(e => e && e.at <= observedAt)
    .sort((a, b) => a.at - b.at || ORDER[a.kind] - ORDER[b.kind] || TEXT_ORDER(a.id, b.id));
  const grouped = new Map();
  const seen = new Set();
  for (const event of validated) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const key = event.source + ':' + event.sessionId;
    const prior = grouped.get(key);
    const turnStart = event.kind === 'start' && (event.action === 'session' || event.action === 'turn');
    const turnEnd = event.kind === 'session_ended' || (TERMINAL.has(event.kind) &&
      (event.action === 'session' || event.action === 'turn'));
    const closed = event.kind === 'session_ended' || (turnEnd && event.action === 'session');
    const next = { key, source: event.source, project: event.project, state: 'running',
      action: event.action, lastAt: event.at, eventId: event.id, waiting: undefined, closed: false,
      transitionedAfter: prior?.lastAt, kind: event.kind, correlation: event.correlation };
    if (prior?.closed && !turnStart && !closed) {
      continue;
    } else if (closed && (prior?.state === 'failed' || prior?.state === 'interrupted') &&
        (event.kind === 'ended' || event.kind === 'session_ended')) {
      // Session closure is not stronger evidence than an already observed failure or interruption.
      grouped.set(key, { ...prior, closed: true });
      continue;
    } else if (turnEnd && prior?.kind === event.kind && prior.action === event.action &&
        event.correlation && prior.correlation === event.correlation) {
      // A repeated callback for the same turn is not newer evidence of when it ended.
      continue;
    } else if (turnEnd) {
      next.state = event.kind === 'session_ended' ? 'ended' : event.kind;
      next.closed = closed;
    } else if (event.kind === 'start' && event.action === 'session') {
      // The host session is visible, but no active turn has been observed.
      next.state = 'stale';
    } else if (event.kind === 'wait') {
      next.state = 'attention';
      next.waiting = event.correlation || null;
      if (prior?.state === 'attention' && prior.waiting === next.waiting) {
        // A replayed or refreshed wait does not turn into another notification.
        continue;
      }
    } else if (prior?.state === 'attention' && !turnStart) {
      // In an approval wait, only the matching operation may resolve it; unrelated tools are noise.
      if (prior.waiting === null || !event.correlation || event.correlation !== prior.waiting) continue;
    } else if (TERMINAL.has(event.kind)) {
      // Post-tool arrives often and may be first after restart. It is neither the start nor end of a turn.
      if (!prior || TERMINAL.has(prior.state)) continue;
    } else if (prior && TERMINAL.has(prior.state) && !turnStart) {
      // Work can prove a newer turn is active, but an ambiguous same-time event cannot.
      if (event.kind !== 'work' || event.at <= prior.lastAt) continue;
    }
    if (next.state === prior?.state) next.transitionedAfter = prior.transitionedAfter;
    grouped.set(key, next);
  }

  let terminals = 0;
  const active = [...grouped.values()].sort((a, b) => b.lastAt - a.lastAt || TEXT_ORDER(a.key, b.key))
    .filter(s => !TERMINAL.has(s.state) || (observedAt - s.lastAt <= TERMINAL_MAX_AGE_MS && terminals++ < MAX_TERMINALS));
  const counts = { running: 0, attention: 0, ended: 0, stale: 0 };
  const sessions = active.map(({ key, source, project, state, action, lastAt }) => {
    if ((state === 'running' || state === 'attention') && observedAt - lastAt > staleAfter) state = 'stale';
    counts[TERMINAL.has(state) ? 'ended' : state]++;
    return { key, source, project, state, action, lastAt };
  });
  const board = { now: observedAt, demo: Boolean(demo), counts, sessions, feed: sessions.length ? 'ready' : 'empty' };
  metadata.set(board, new Map(active.map(s => [s.key, { id: s.eventId, transitionedAfter: s.transitionedAfter }])));
  return board;
}

function notificationTransitions(previous, next) {
  if (!previous || !next || previous.demo || next.demo || !Array.isArray(next.sessions) ||
      !Array.isArray(previous.sessions) || next.now < previous.now) return [];
  const before = new Map(previous.sessions.map(s => [s.key, s]));
  const events = metadata.get(next);
  const oldEvents = metadata.get(previous);
  const sent = new Set();
  const notifications = [];
  for (const session of next.sessions) {
    if (session.state !== 'attention' && session.state !== 'ended') continue;
    const prior = before.get(session.key);
    // Do not issue notifications for older observations that appeared late in the spool.
    const evidence = events?.get(session.key);
    if (prior && prior.lastAt > session.lastAt) continue;
    if (prior?.state === session.state && !(evidence?.transitionedAfter > prior.lastAt)) continue;
    if (!prior && session.lastAt <= previous.now) continue;
    if (evidence?.id && evidence.id === oldEvents?.get(session.key)?.id) continue;
    const id = session.key + ':' + session.state + ':' + (evidence?.id || session.lastAt);
    if (sent.has(id)) continue;
    sent.add(id);
    notifications.push({ id, ...session });
  }
  return notifications;
}

module.exports = { deriveBoard, notificationTransitions, demoEvents };
