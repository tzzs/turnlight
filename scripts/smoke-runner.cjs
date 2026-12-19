'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { writeEvent } = require('../core/events.cjs');
const repo = path.resolve(__dirname, '..');
const relay = path.join(repo, 'hooks', 'relay.cjs');

async function run() {
  const scratch = process.argv[2] ? path.resolve(process.argv[2]) : await fs.mkdtemp(path.join(os.tmpdir(), 'turnlight-ui-'));
  await fs.mkdir(scratch, { recursive: true });
  const events = path.join(scratch, 'events');
  const profiles = ['demo', 'empty', 'live'];
  const output = type => path.join(scratch, type + '-screens');
  const args = type => [
    repo, '--smoke', '--user-data-dir=' + path.join(scratch, type + '-profile'),
    '--events-dir=' + (type === 'empty' ? path.join(scratch, 'empty-events') : events),
    '--smoke-out=' + output(type), ...(type === 'demo' ? ['--demo'] : []),
  ];
  function start(type) {
    const binary = require('electron');
    return new Promise((resolve, reject) => {
      const child = cp.spawn(binary, args(type), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const timeout = setTimeout(() => { child.kill(); reject(new Error(type + ' UI smoke exceeded time budget')); }, 35_000);
      const log = [];
      child.stdout.on('data', chunk => { log.push(chunk); process.stdout.write(chunk); });
      child.stderr.on('data', chunk => { log.push(chunk); process.stderr.write(chunk); });
      child.on('error', reject);
      child.on('exit', code => {
        clearTimeout(timeout);
        if (code === 0) resolve(Buffer.concat(log).toString('utf8'));
        else reject(new Error(type + ' UI smoke failed with code ' + code));
      });
    });
  }
  function sample(source, event, invalidInput) {
    const codex = source === 'codex';
    const result = cp.spawnSync(process.execPath, [relay, source, '--dir', events], {
      cwd: repo, windowsHide: true, encoding: 'utf8',
      input: invalidInput ?? JSON.stringify({
        session_id: codex ? 'synthetic-codex-01' : 'synthetic-claude-01',
        cwd: path.join(scratch, codex ? 'sample-codex' : 'sample-claude'),
        [codex ? 'turn_id' : 'prompt_id']: 'synthetic-turn-01',
        hook_event_name: event,
      }),
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  await start(profiles[0]);
  await start(profiles[1]);
  sample('codex', 'UserPromptSubmit');
  sample('claude', 'UserPromptSubmit');
  await writeEvent({ v:1,id:'7'.repeat(32),sessionId:'8'.repeat(32),source:'codex',
    project:'sample-stale',kind:'work',action:'edit',at:Date.now()-6*60_000 }, { dir:events });
  // The Electron smoke signals its first IPC snapshot, then waits for the next poll.
  const watch = start(profiles[2]);
  async function waitFor(name) {
    const marker = path.join(output('live'), name);
    for (let attempts = 0;; attempts++) {
      if (attempts >= 75) throw new Error('Live IPC did not signal ' + name);
      if (await fs.access(marker).then(() => true, () => false)) break;
      await Promise.race([watch.then(() => { throw new Error('Live fixture exited before first IPC snapshot'); }), new Promise(resolve => setTimeout(resolve, 200))]);
    }
  }
  try {
    await waitFor('initial-verified');
    sample('codex', 'PermissionRequest');
    sample('claude', 'Stop');
    await waitFor('transition-verified');
    sample('codex', null, '{bad json');
    sample('claude', 'IgnoreThisUnknownEvent');
    sample('codex', 'PermissionRequest');
    sample('claude', 'Stop');
    await fs.writeFile(path.join(output('live'),'replay-written'), '');
    await watch;
  } catch (error) {
    await watch.catch(() => {});
    throw error;
  }
  console.log('Local synthetic Turnlight evidence: ' + scratch);
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
