'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { nativeTheme } = require('electron');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function inspect(window, { out, demo }) {
  assert(path.isAbsolute(out ?? ''), 'Use a dedicated absolute screenshot output directory');
  await fs.mkdir(out, { recursive: true });
  const content = window.webContents;
  const execute = script => content.executeJavaScript(script);
  const snapshot = () => execute("globalThis.turnlight.read()");
  const flags = content.getLastWebPreferences?.();
  if (flags) assert(flags.sandbox && flags.contextIsolation && !flags.nodeIntegration);
  const data = await snapshot();
  const live = !demo && data.board.feed === 'ready';
  assert.equal(data.board.demo, demo);
  assert.equal(data.settings.notificationsAvailable, false);
  assert.equal(data.settings.notifications, false);
  assert.equal(window.isVisible(), false);
  const expectContent = async compact => {
    const s = await execute("({width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, status: Array.from(document.querySelectorAll('.session')).map(e => e.dataset.state), empty: !document.getElementById('empty').hidden, buttonName:document.getElementById('fullscreen').textContent.trim(), noNode:typeof require==='undefined', count:document.getElementById('session-count').textContent, headline:document.getElementById('hero').textContent, feed:document.getElementById('feed-label').textContent, sessionHead:getComputedStyle(document.getElementById('session-columns')).display, columns:getComputedStyle(document.querySelector('.tally')).gridTemplateColumns.split(' ').length})");
    assert(s.noNode && !s.overflow, JSON.stringify(s));
    assert.equal(s.columns, compact ? 2 : 4);
    assert(s.buttonName.includes('Fullscreen'));
    assert.equal(s.sessionHead === 'none', compact || s.empty);
    if (demo) {
      assert.match(s.headline, /^\d+ needs? attention$/);
      assert.match(s.feed, /synthetic events/);
      assert(s.status.includes('running') && s.status.includes('attention') && s.status.includes('ended') && !s.empty);
    } else if (live) {
      assert(!s.empty && s.status.includes('stale'));
    } else {
      assert(s.empty && s.status.length === 0);
    }
    return s;
  };
  const card = async name => {
    await delay(400);
    const image = await content.capturePage({ x: 0, y: 0, width: window.getContentBounds().width, height: window.getContentBounds().height }, { stayHidden: true });
    assert(!image.isEmpty(), 'Hidden Electron produced an empty capture');
    await fs.writeFile(path.join(out, name), image.toPNG());
  };
  nativeTheme.themeSource = 'dark';
  const wide = await expectContent(false);
  if (live) {
    const stateOf = (value, name) => value.board.sessions.find(row => row.project === name)?.state;
    for (const name of ['sample-codex','sample-claude']) assert.equal(stateOf(data, name), 'running');
    assert.equal(stateOf(data, 'sample-stale'), 'stale');
    await fs.writeFile(path.join(out, 'initial-verified'), '');
    let value;
    for (let attempts = 0; attempts < 32; attempts++) {
      await delay(250);
      value = await snapshot();
      if (stateOf(value, 'sample-codex') === 'attention' && stateOf(value, 'sample-claude') === 'ended') break;
    }
    assert.equal(stateOf(value, 'sample-codex'), 'attention');
    assert.equal(stateOf(value, 'sample-claude'), 'ended');
    assert.equal(stateOf(value, 'sample-stale'), 'stale');
    const confirmed = await execute("Array.from(document.querySelectorAll('.session')).map(row => row.dataset.state).sort()");
    assert.deepEqual(confirmed, ['attention','ended','stale']);
    const last = Object.fromEntries(value.board.sessions.map(row => [row.project, String(row.lastAt)]));
    await fs.writeFile(path.join(out, 'transition-verified'), '');
    const until = Date.now() + 7000;
    while (Date.now() < until) {
      if (await fs.access(path.join(out, 'replay-written')).then(() => true, () => false)) break;
      await delay(200);
    }
    await fs.access(path.join(out, 'replay-written'));
    await delay(2300);
    const replayed = await snapshot();
    assert.equal(stateOf(replayed, 'sample-codex'), 'attention');
    assert.equal(stateOf(replayed, 'sample-claude'), 'ended');
    assert.equal(replayed.board.sessions.length, 3, 'Invalid hooks unexpectedly added sessions');
    for (const row of replayed.board.sessions) assert.equal(String(row.lastAt), last[row.project], 'Relayed repeat changed last confirmed action');

  }
  await card(demo ? 'demo-dark.png' : live ? 'live-dark.png' : 'empty-dark.png');
  if (demo) {
    nativeTheme.themeSource = 'light';
    await card('demo-light-wide.png');
  }

  content.debugger.attach('1.3');
  try {
    await content.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await content.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await content.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await execute("document.getElementById('fullscreen').focus()");
  } catch (error) {
    content.debugger.detach();
    throw error;
  }
  const focus = await execute("document.activeElement.id + ':' + document.activeElement.matches(':focus-visible')");
  assert.equal(focus, 'fullscreen:true');
  // A private Windows desktop does not have a foreground shell to process native fullscreen.
  // Verify the exact sender/type boundary here; test the desired keyboard state independently.
  const settings = await execute("globalThis.turnlight.read().then(value => value.settings)");
  assert.equal(settings.fullscreen, false);
  const malformed = await execute("globalThis.turnlight.setFullscreen('true').then(() => false, () => true)");
  assert.equal(malformed, true);
  content.debugger.detach();
  assert.equal(window.isVisible(), false);
  nativeTheme.themeSource = 'light';
  window.setContentSize(428, 740);
  await delay(500);
  const compact = await expectContent(true);
  await card(demo ? 'demo-light-compact.png' : live ? 'live-light-compact.png' : 'empty-light-compact.png');
  if (demo) {
    await execute('document.activeElement.blur()');
    if (process.env.TURNLIGHT_SMOKE_PRIVATE_DESKTOP) window.show();
    window.setFullScreen(true);
    for (let i = 0; i < 20 && !await execute("document.documentElement.dataset.fullscreen === 'true'"); i++) await delay(100);
    const immersive = await execute("({ active:document.documentElement.dataset.fullscreen, head:getComputedStyle(document.querySelector('.masthead')).display, foot:getComputedStyle(document.querySelector('footer')).display, stats:getComputedStyle(document.querySelector('.tally')).display, exit:!document.getElementById('immersive-exit').hidden })");
    assert.deepEqual(immersive, { active:'true', head:'none', foot:'none', stats:'none', exit:true });
    await card('immersive-board.png');
    const choose = value => execute(`(()=>{const theme=document.getElementById('theme');theme.value='${value}';theme.dispatchEvent(new Event('change'));})()`);
    for (const name of ['tide','sun','grid','ribbons']) {
      await choose(name);
      const ambient = await execute("({rows:document.querySelectorAll('.session').length,visible:!document.querySelector('.ambient').hidden,clock:document.getElementById('ambient-clock').dateTime,details:document.getElementById('hero-detail').textContent,attention:document.getElementById('ambient-attention').textContent,overflow:document.documentElement.scrollWidth>innerWidth,background:getComputedStyle(document.querySelector('.ambient-scenery'),'::before').backgroundImage})");
      assert(ambient.visible && !ambient.overflow && ambient.rows === 0 && ambient.details === '');
      assert.match(ambient.clock, /^\d{2}:\d{2}$/);
      assert.equal(ambient.attention, '1');
      if (name === 'ribbons') {
        const snapshot = () => execute("(()=>{const c=document.getElementById('ribbons');return { width:c.width,height:c.height,bytes:[...c.getContext('2d').getImageData(Math.floor(c.width*.66),Math.floor(c.height*.45),1,Math.max(1,Math.floor(c.height*.48))).data] };})()");
        const first = await snapshot();
        assert(first.width > 0 && first.width <= 1440 && first.height <= 900);
        await delay(550);
        const next = await snapshot();
        assert.notDeepEqual(next.bytes, first.bytes, 'Ribbon pixels did not advance in fullscreen');
        await execute("document.getElementById('motion').click()");
        const stopped = await snapshot();
        await delay(225);
        assert.deepEqual((await snapshot()).bytes, stopped.bytes);
        await execute("document.getElementById('motion').click()");
      } else {
        assert.notEqual(ambient.background, 'none');
      }
      window.setContentSize(1180, 756);
      await delay(130);
      await card('immersive-' + name + '.png');
      if (['1', name].includes(process.env.TURNLIGHT_SMOKE_CAPTURE_MOTION)) {
        const track = path.join(out, 'motion-' + name);
        await fs.mkdir(track);
        const begin = Date.now();
        const geometry = window.getContentBounds();
        for (let f = 0; f < 24; f++) {
          const wait = begin + f * 250 - Date.now();
          if (wait > 0) await delay(wait);
          const frame = await content.capturePage({x:0,y:0,width:geometry.width,height:geometry.height},{stayHidden:true});
          assert(!frame.isEmpty());
          await fs.writeFile(path.join(track, String(f).padStart(3, '0') + '.png'),frame.toPNG());
        }
      }
      window.setContentSize(428, 740);
      await delay(150);
    }
    await choose('grid');
    const animationState = () => execute("getComputedStyle(document.querySelector('.ambient-scenery'),'::after').animationPlayState");
    await execute("document.getElementById('motion').click()");
    assert.equal(await animationState(), 'paused');
    assert.equal(await execute("localStorage.getItem('turnlight.motion')"), 'paused');
    assert.equal(await execute("localStorage.getItem('turnlight.theme')"), 'grid');
    content.debugger.attach('1.3');
    try {
      await content.debugger.sendCommand('Emulation.setEmulatedMedia', { features:[{name:'prefers-reduced-motion',value:'reduce'}] });
      assert.equal(await execute("getComputedStyle(document.querySelector('.ambient-scenery'),'::after').animationName"), 'none');
    } finally {
      content.debugger.detach();
    }
    await choose('board');
    await execute("document.getElementById('immersive-exit').click()");
    for (let i = 0; i < 20 && !await execute("document.documentElement.dataset.fullscreen === 'false'"); i++) await delay(100);
    assert.equal(await execute("document.documentElement.dataset.fullscreen"), 'false');
    assert.equal(await execute("document.activeElement.id"), 'fullscreen');
    window.setContentSize(428, 740);
    await delay(160);
    await expectContent(true);
    window.hide();
  }
  assert.equal(window.isVisible(), false);
  console.log(JSON.stringify({ demo, live, wide, compact, focus, fullscreenIPCRejectsInvalidValue:true, liveReplayStable:live, privateDesktop:Boolean(process.env.TURNLIGHT_SMOKE_PRIVATE_DESKTOP) }));
}

module.exports = { inspect };
