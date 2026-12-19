'use strict';
const { createHash, randomBytes } = require('node:crypto');
const path = require('node:path');

const MAX_INPUT_BYTES = 256 * 1024;
const RELAY_DEADLINE_MS = 750;
const BOTH = Object.freeze([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest',
  'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd',
]);
const EVENTS = Object.freeze({
  codex: BOTH,
  claude: Object.freeze([...BOTH, 'PostToolUseFailure', 'StopFailure']),
});
const TOOLS = new Map([
  ['Bash', 'shell'], ['PowerShell', 'shell'], ['Read', 'read'],
  ['Edit', 'edit'], ['Write', 'edit'], ['MultiEdit', 'edit'],
  ['NotebookEdit', 'edit'], ['apply_patch', 'edit'],
  ['Grep', 'search'], ['Glob', 'search'], ['ToolSearch', 'search'],
]);

function digest(source, type, raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 256 ||
      /[\p{Cc}\p{Cf}]/u.test(raw)) return undefined;
  return createHash('sha256').update('turnlight:v1\0').update(source)
    .update('\0').update(type).update('\0').update(raw).digest('hex').slice(0, 32);
}

function labelFor(cwd) {
  if (typeof cwd !== 'string' || cwd.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(cwd)) return 'workspace';
  const flavor = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(cwd) ? path.win32 : path.posix;
  if (!flavor.isAbsolute(cwd)) return 'workspace';
  const basename = flavor.basename(flavor.resolve(cwd)).normalize('NFC').trim();
  if (!/^[\p{L}\p{N}]/u.test(basename) ||
      /(?:sk-(?:proj-|ant-)?[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{12,}|github_pat_[a-z0-9_]{12,}|AKIA[A-Z0-9]{16})/i.test(basename)) {
    return 'workspace';
  }
  const cleaned = basename.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '-').replace(/ +/g, ' ');
  let limit = '';
  for (const c of cleaned) {
    if (limit.length + c.length > 64) break;
    limit += c;
  }
  return limit.trim() || 'workspace';
}

function normalizeHook(source, input, at = Date.now()) {
  if (!Object.hasOwn(EVENTS, source) || !input || typeof input !== 'object' ||
      Array.isArray(input) || !EVENTS[source].includes(input.hook_event_name)) return null;
  const sessionId = digest(source, 'session', input.session_id);
  if (!sessionId) return null;

  const turn = () => digest(source, 'turn', source === 'codex' ? input.turn_id : input.prompt_id);
  const tool = () => digest(source, 'tool', input.tool_use_id);
  let kind;
  let action;
  let correlation;
  switch (input.hook_event_name) {
    case 'SessionStart':
      kind = 'start'; action = 'session'; break;
    case 'SessionEnd':
      kind = 'session_ended'; action = 'session'; break;
    case 'UserPromptSubmit':
      kind = 'start'; action = 'turn'; correlation = turn(); break;
    case 'PermissionRequest':
      // Both documented payloads omit tool_use_id. Never associate this wait
      // with a similarly named tool or let a different tool completion clear it.
      kind = 'wait'; action = 'approval'; correlation = turn(); break;
    case 'PreToolUse':
      if (source === 'codex' && input.review_only === true) return null;
      // Deliberate fallthrough to the same observed activity event.
    case 'PostToolUse':
    case 'PostToolUseFailure':
      kind = 'work'; action = TOOLS.get(input.tool_name) ?? 'tool'; correlation = tool(); break;
    case 'Stop':
      kind = 'ended'; action = 'turn'; correlation = turn(); break;
    case 'StopFailure':
      kind = 'failed'; action = 'turn'; correlation = turn(); break;
    case 'Interrupt':
      kind = 'interrupted'; action = 'turn'; correlation = turn(); break;
    default:
      return null;
  }
  return {
    v: 1, id: randomBytes(16).toString('hex'), source, sessionId,
    project: labelFor(input.cwd), at, kind, action,
    ...(correlation ? { correlation } : {}),
  };
}

async function readBounded(stream, limit = MAX_INPUT_BYTES) {
  if (stream.isTTY) return null;
  const chunks = [];
  let size = 0;
  let over = false;
  for await (const chunk of stream) {
    if (over) continue;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > limit) {
      over = true;
      chunks.length = 0;
    } else {
      chunks.push(data);
    }
  }
  return over ? null : Buffer.concat(chunks, size);
}

async function relay(source, { input = process.stdin, dir, writeEvent } = {}) {
  try {
    if (!Object.hasOwn(EVENTS, source)) return;
    const at = Date.now();
    const data = await readBounded(input);
    if (!data) return;
    // The harness supplies a JSON envelope. Inspect only its allowlisted
    // metadata; never log, serialize, consult referenced files, or persist the envelope.
    const event = normalizeHook(source, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)), at);
    if (event) await (writeEvent ?? require('../core/events.cjs').writeEvent)(event, { dir });
  } catch {
    // Observational only. An unavailable relay or store cannot make a decision.
  }
}

if (require.main === module) {
  const [source, flag, dir, ...extra] = process.argv.slice(2);
  if (extra.length === 0 && (flag === undefined || (flag === '--dir' && dir))) {
    // Bound stdin and storage time together; malformed/truncated observations are dropped.
    // No hook decision, stderr, or stdout is returned even on failure.
    const timer = setTimeout(() => process.exit(0), RELAY_DEADLINE_MS);
    void relay(source, { dir }).finally(() => clearTimeout(timer));
  }
}

module.exports = { EVENTS, MAX_INPUT_BYTES, labelFor, normalizeHook, readBounded, relay };
