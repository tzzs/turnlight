'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function verify(exe, output) {
  assert(process.env.TURNLIGHT_SMOKE_PRIVATE_DESKTOP, 'The packaged smoke must run on a disposable Windows desktop');
  assert(path.isAbsolute(exe) && path.basename(exe).toLowerCase() === 'turnlight.exe');
  assert(path.isAbsolute(output));
  await fs.mkdir(output, { recursive: true });
  const profile = path.join(output, 'demo-profile');
  await fs.mkdir(profile);
  const cp = spawn(exe, [
    '--demo', '--user-data-dir=' + profile,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  ], { windowsHide: true, stdio: 'ignore' });
  const end = new Promise(resolve => cp.once('close', code => resolve(code)));
  let socket;
  try {
    let port;
    for (let attempt = 0; attempt < 85; attempt++) {
      await delay(180);
      assert.equal(cp.exitCode, null, 'Packaged demo exited early');
      const portFile = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      if (portFile) { port = Number(portFile.split(/\r?\n/,1)[0]); break; }
    }
    assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Packaged demo did not provide an ephemeral test endpoint');
    const base = 'http://127.0.0.1:' + port;
    let tab;
    for (let attempt = 0; attempt < 60; attempt++) {
      const pages = await fetch(base + '/json/list', { signal: AbortSignal.timeout(2000) }).then(r => r.json());
      tab = pages.find(page => page.type === 'page' && page.url.startsWith('file:') && page.url.endsWith('/app/index.html'));
      if (tab) break;
      await delay(200);
    }
    const { pathToFileURL } = require('node:url');
    const resourceDir = path.join(path.dirname(exe), 'resources');
    const origins = ['app', 'app.asar'].map(folder => pathToFileURL(path.join(resourceDir, folder, 'app', 'index.html')).href);
    assert(origins.includes(tab?.url), 'Packaged renderer did not load from its own resources');
    const target = new URL(tab.webSocketDebuggerUrl);
    assert.equal(target.protocol, 'ws:');
    assert.equal(target.hostname, '127.0.0.1');
    assert.equal(Number(target.port), port);
    socket = new WebSocket(target);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once:true });
      socket.addEventListener('error', reject, { once:true });
    });
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const result = JSON.parse(event.data);
      pending.get(result.id)?.(result);
      pending.delete(result.id);
    });
    const call = async (method, params = {}) => {
      const req = ++id;
      return Promise.race([
        new Promise(resolve => { pending.set(req, resolve); socket.send(JSON.stringify({ id:req, method, params })); }),
        delay(4500).then(() => { throw new Error(method + ' timed out'); }),
      ]);
    };
    let status;
    for (let i = 0; i < 50; i++) {
      const js = await call('Runtime.evaluate', { expression:"({ label:document.getElementById('feed-label')?.textContent, names:[...document.querySelectorAll('.session-project')].map(e=>e.textContent), states:[...document.querySelectorAll('.session')].map(e=>e.dataset.state), noNode:typeof require==='undefined', bellDisabled:document.getElementById('notifications')?.disabled })",returnByValue:true });
      status = js.result?.result?.value;
      if (status?.names?.length >= 3) break;
      await delay(160);
    }
    assert(status?.noNode && status.bellDisabled && /demo/i.test(status.label));
    for (const state of ['running', 'attention', 'ended']) assert(status.states.includes(state));
    const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue:true })).result?.result?.value;
    const profileChoice = await evaluate("(()=>{const theme=document.getElementById('theme');theme.value='tide';theme.dispatchEvent(new Event('change'));return {theme:document.documentElement.dataset.theme,clock:document.getElementById('ambient-clock').dateTime,rows:document.querySelectorAll('.session-project').length,attention:document.getElementById('ambient-attention').textContent};})()");
    assert.equal(profileChoice?.theme, 'tide');
    assert.match(profileChoice.clock, /^\d{2}:\d{2}$/);
    assert.equal(profileChoice.rows, 0);
    assert.equal(profileChoice.attention, '1');
    const image = await call('Page.captureScreenshot', { format:'png' });
    assert(image.result?.data);
    await fs.writeFile(path.join(output, 'packaged-demo.png'), Buffer.from(image.result.data, 'base64'));
    console.log(JSON.stringify({ packaged:true, fromOwnResources:true, electron:cp.pid, localIsolatedDemo:true, ambientTheme:profileChoice.theme, ...status }));
  } finally {
    socket?.close();
    if (cp.exitCode === null) cp.kill();
    await Promise.race([end, delay(4000)]);
  }
}
verify(process.argv[2], process.argv[3]).catch(error => { console.error(error.message); process.exitCode = 1; });
