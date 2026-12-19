'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { readEvents } = require('../core/events.cjs');
const { buildConfig, validateAbsolute } = require('../hooks/config.cjs');
const { EVENTS, MAX_INPUT_BYTES, normalizeHook, relay } = require('../hooks/relay.cjs');

const relayPath = path.join(__dirname, '..', 'hooks', 'relay.cjs');
const previewPath = path.join(__dirname, '..', 'hooks', 'config.cjs');
const base = {
  session_id: 'private-session-id',
  cwd: 'E:\\PRIVATE_PARENT\\示例 repo',
  transcript_path: 'E:\\PRIVATE_TRANSCRIPT',
  prompt: 'PRIVATE_PROMPT',
  tool_input: { command: 'PRIVATE_COMMAND' },
  tool_response: 'PRIVATE_RESULT',
  tool_use_id: 'PRIVATE_TOOL_ID',
  turn_id: 'PRIVATE_TURN_ID',
  prompt_id: 'PRIVATE_PROMPT_ID',
};

function hook(source, hook_event_name, extras = {}) {
  return normalizeHook(source, { ...base, hook_event_name, ...extras });
}

test('Codex and Claude map observed lifecycle, not delivery or success', () => {
  for (const source of ['codex', 'claude']) {
    assert.deepEqual(Object.entries({
      SessionStart: ['start', 'session'],
      UserPromptSubmit: ['start', 'turn'],
      PermissionRequest: ['wait', 'approval'],
      Stop: ['ended', 'turn'],
      Interrupt: ['interrupted', 'turn'],
      SessionEnd: ['session_ended', 'session'],
    }).map(([label, expected]) => {
      const event = hook(source, label);
      return [event.kind, event.action, expected];
    }), [
      ['start', 'session', ['start', 'session']],
      ['start', 'turn', ['start', 'turn']],
      ['wait', 'approval', ['wait', 'approval']],
      ['ended', 'turn', ['ended', 'turn']],
      ['interrupted', 'turn', ['interrupted', 'turn']],
      ['session_ended', 'session', ['session_ended', 'session']],
    ]);
    assert.equal(hook(source, 'PostToolUse', { tool_name: 'PowerShell' }).action, 'shell');
    assert.equal(hook(source, 'PreToolUse', { tool_name: 'Read' }).action, 'read');
    assert.equal(hook(source, 'PreToolUse', { tool_name: 'apply_patch' }).action, 'edit');
    assert.equal(hook(source, 'PreToolUse', { tool_name: 'Grep' }).action, 'search');
    assert.equal(hook(source, 'PostToolUse', { tool_name: 'mcp__PRIVATE_SERVER__secret' }).action, 'tool');
  }
  assert.equal(hook('claude', 'StopFailure').kind, 'failed');
  assert.equal(hook('claude', 'PostToolUseFailure', { tool_name: 'Bash' }).kind, 'work');
  assert.equal(hook('codex', 'StopFailure'), null);
  assert.equal(hook('codex', 'PostToolUseFailure'), null);
  assert.equal(hook('codex', 'PreToolUse', { review_only: true }), null);
  assert.equal(hook('claude', 'TaskCompleted'), null);
});

test('metadata is bounded and never retains an input envelope or raw identifiers', () => {
  for (const source of ['codex', 'claude']) {
    const a = hook(source, 'PreToolUse', { tool_name: 'PRIVATE_NAME' });
    const b = hook(source, 'PostToolUse');
    assert.equal(a.project, '示例 repo');
    assert.match(a.id, /^[a-f0-9]{32}$/);
    assert.match(a.sessionId, /^[a-f0-9]{32}$/);
    assert.match(a.correlation, /^[a-f0-9]{32}$/);
    assert.notEqual(a.id, b.id);
    assert.equal(a.sessionId, b.sessionId);
    assert.equal(a.correlation, b.correlation);
    assert.deepEqual(Object.keys(a).sort(), ['action', 'at', 'correlation', 'id', 'kind', 'project', 'sessionId', 'source', 'v']);
    assert.doesNotMatch(JSON.stringify(a), /PRIVATE|transcript|(?:[A-Z]:\\\\)/);
    assert.notEqual(hook(source, 'PermissionRequest').correlation, b.correlation);
    assert.equal(hook(source, 'PermissionRequest', { turn_id: undefined, prompt_id: undefined }).correlation, undefined);
    assert.equal(hook(source, 'Interrupt').correlation, hook(source, 'PermissionRequest').correlation);
  }
  assert.notEqual(hook('codex', 'Stop').sessionId, hook('claude', 'Stop').sessionId);
  assert.equal(hook('codex', 'Stop', { cwd: '/home/private/.hidden' }).project, 'workspace');
  assert.equal(hook('codex', 'Stop', { cwd: '/home/private/ab\u202Ecd' }).project, 'workspace');
  assert.equal(hook('codex', 'Stop', { cwd: '/home/private/' + '试'.repeat(80) }).project.length, 64);
  assert.equal(hook('codex', 'Stop', { session_id: null }), null);
  assert.equal(hook('codex', 'Stop', { session_id: 'x'.repeat(257) }), null);
});

test('relay drops malformed, oversized, unreadable and unknown input without writing', async () => {
  const payloads = ['[', Buffer.alloc(MAX_INPUT_BYTES + 1, 32), Buffer.from([0xff]), JSON.stringify({ ...base, hook_event_name: 'Fake' })];
  let writes = 0;
  for (const p of payloads) {
    await relay('codex', { input: Readable.from([p]), writeEvent() { writes++; } });
  }
  assert.equal(writes, 0);
  let reject = 0;
  await relay('codex', {
    input: Readable.from([JSON.stringify({ ...base, hook_event_name: 'Stop' })]),
    async writeEvent() { reject++; throw Error('SYNTHETIC_IO_ERROR'); },
  });
  assert.equal(reject, 1);
});

test('child relay exits 0 silently; cross-harness events are persisted via the real store', async t => {
  // Native realpath expands Windows short names, matching the spool's async realpath.
  const dir = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'turnlight-hooks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [source, label] of [['codex', 'Stop'], ['claude', 'StopFailure']]) {
    const ret = spawnSync(process.execPath, [relayPath, source, '--dir', dir], {
      input: JSON.stringify({ ...base, hook_event_name: label }), timeout: 2500, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(ret.error, undefined);
    assert.equal(ret.status, 0);
    assert.equal(ret.stdout, '');
    assert.equal(ret.stderr, '');
  }
  for (const data of ['{', ' '.repeat(MAX_INPUT_BYTES + 1024)]) {
    const ret = spawnSync(process.execPath, [relayPath, 'codex', '--dir', dir], {
      input: data, timeout: 2500, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(ret.status, 0);
    assert.equal(ret.stdout + ret.stderr, '');
  }
  const events = await readEvents({ dir });
  assert.equal(events.length, 2);
  assert.equal(events.find(e => e.source === 'codex').kind, 'ended');
  assert.equal(events.find(e => e.source === 'claude').kind, 'failed');
  assert.ok(events.every(e => e.project === '示例 repo'));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

test('preview exact supported hooks with safe paths; rejects risky path syntax', () => {
  const options = {
    platform: 'win32', node: 'C:\\Program Files\\Node.js\\node.exe',
    script: 'E:\\合成 测试\\relay.cjs', dir: 'E:\\合成 数据',
  };
  const a = buildConfig('claude', options);
  assert.deepEqual(Object.keys(a.hooks), EVENTS.claude);
  assert.deepEqual(a.hooks.PermissionRequest[0].hooks[0], {
    type: 'command', command: options.node, args: [options.script, 'claude', '--dir', options.dir],
    timeout: 1, onFailure: 'continue',
  });
  const b = buildConfig('codex', options);
  assert.deepEqual(Object.keys(b.hooks), EVENTS.codex);
  const h = b.hooks.Stop[0].hooks[0];
  const p = Buffer.from(h.commandWindows.split(' ').at(-1), 'base64').toString('utf16le');
  assert.ok(p.includes(options.node));
  assert.ok(p.includes(options.script));
  assert.ok(p.includes(options.dir));
  for (const v of ['relative.exe', 'C:node.exe', '\\\\server\\share\\x', 'C:\\okay\\..\\x',
    'C:\\x\\node.exe:secret', 'C:\\a\\%PATH%.exe', 'C:\\a\\x\\', 'C:\\a\\x\u200f.js']) {
    assert.throws(() => validateAbsolute(v, 'win32'));
  }
  const posix = buildConfig('codex', { platform: 'linux', node: '/usr/bin/node', script: "/home/a's path/relay.cjs" });
  assert.ok(posix.hooks.Stop[0].hooks[0].command.includes("'\\''"));
  const ret = spawnSync(process.execPath, [previewPath, 'claude'], { timeout: 2500, encoding: 'utf8', windowsHide: true });
  assert.equal(ret.status, 0);
  assert.match(ret.stderr, /Preview only; no settings changed/);
  assert.deepEqual(Object.keys(JSON.parse(ret.stdout).hooks), EVENTS.claude);
});

test('Windows Codex shell command preserves spaces, Unicode and pipe input', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'turnlight-shell 查 '));
  const script = path.join(dir, "echo ' synthetic.cjs");
  writeFileSync(script, "process.stdin.pipe(process.stdout);\n", 'utf8');
  const { commandWindows } = buildConfig('codex', { script }).hooks.Stop[0].hooks[0];
  for (const [launcher, args] of [
    ['cmd.exe', ['/d', '/s', '/c', commandWindows]],
    ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', commandWindows]],
  ]) {
    const ret = spawnSync(launcher, args, {
      input: '{"synthetic":true}', timeout: 5000, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(ret.error, undefined);
    assert.equal(ret.status, 0, String(ret.stderr));
    assert.equal(ret.stdout, '{"synthetic":true}');
    assert.equal(ret.stderr, '');
  }
});
