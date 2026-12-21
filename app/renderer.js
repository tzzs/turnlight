'use strict';
(() => {
  const app = globalThis.turnlight;
  const byId = id => document.getElementById(id);
  const list = byId('session-list');
  const empty = byId('empty');
  const notifications = byId('notifications');
  const fullscreen = byId('fullscreen');
  const exitFullscreen = byId('immersive-exit');
  const theme = byId('theme');
  const motion = byId('motion');
  const root = document.documentElement;
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday:'long', month:'long', day:'numeric' });
  const clockLabel = new Intl.DateTimeFormat(undefined, { hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
  const validThemes = new Set(['board', 'tide', 'sun', 'grid']);
  function preference(key) {
    try { return localStorage.getItem('turnlight.' + key); } catch { return null; }
  }
  function savePreference(key, value) {
    try { localStorage.setItem('turnlight.' + key, value); } catch {}
  }
  let boardState;
  let clockTimer;
  let ambient = false;
  let paused = preference('motion') === 'paused';
  function syncClock() {
    clearTimeout(clockTimer);
    root.dataset.clockVisible = String(!document.hidden);
    if (!ambient || document.hidden) return;
    const now = new Date();
    const clock = byId('ambient-clock');
    clock.textContent = clockLabel.format(now);
    clock.dateTime = now.toTimeString().slice(0, 5);
    byId('ambient-date').textContent = dateLabel.format(now);
    clockTimer = setTimeout(syncClock, 60_000 - (now.getTime() % 60_000) + 40);
  }
  function syncMotion() {
    root.dataset.motionPaused = String(paused);
    motion.setAttribute('aria-pressed', String(paused));
    motion.textContent = paused ? 'Resume motion' : 'Pause motion';
  }
  function selectTheme(value) {
    const next = validThemes.has(value) ? value : 'board';
    theme.value = next;
    root.dataset.theme = next;
    ambient = next !== 'board';
    document.querySelector('.ambient').hidden = !ambient;
    document.querySelector('.ambient-scenery').hidden = !ambient;
    for (const selector of ['.intro', '.tally', '.sessions']) {
      document.querySelector(selector).hidden = ambient;
    }
    motion.hidden = !ambient;
    if (ambient) {
      list.replaceChildren();
      lastIdentity = '';
      byId('hero-detail').textContent = '';
    }
    syncClock();
    if (boardState) render(boardState);
  }
  const display = {
    running: 'Running', attention: 'Needs attention', ended: 'Turn ended',
    stale: 'Stale', interrupted: 'Interrupted', failed: 'Failed',
  };
  const rank = { attention: 0, failed: 1, interrupted: 2, running: 3, stale: 4, ended: 5 };
  const localTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const eventTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
  let state = {};
  let lastIdentity = '';
  let announced = '';
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function validTime(value) {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15;
  }
  function elapsed(value, now) {
    if (!validTime(value)) return 'Time unavailable';
    const span = Math.max(0, now - value);
    if (span < 60_000) return 'Just now';
    if (span < 3_600_000) return Math.floor(span / 60_000) + ' min ago';
    if (span < 86_400_000) return Math.floor(span / 3_600_000) + ' hr ago';
    return eventTime.format(value);
  }
  function row(item, now) {
    const entry = element('li', 'session');
    entry.dataset.state = item.state;
    const info = element('div', 'session-info');
    const title = element('h3', 'session-project', item.project || 'Unnamed project');
    title.dir = 'auto';
    info.append(title);
    const source = element('span', 'session-source', item.source || 'Local agent');
    const signal = element('div', 'session-signal');
    signal.append(element('span', 'label', 'Last confirmed action'));
    const action = element('span', 'action', item.action || 'No action reported');
    action.dir = 'auto';
    signal.append(action);
    const status = element('div', 'session-status');
    const badge = element('span', 'badge', display[item.state]);
    const time = element('time', 'session-time', elapsed(item.lastAt, now));
    if (validTime(item.lastAt)) {
      time.dateTime = new Date(item.lastAt).toISOString();
      time.title = eventTime.format(item.lastAt);
      time.setAttribute('aria-label', 'Last confirmed ' + eventTime.format(item.lastAt));
    }
    status.append(badge);
    entry.append(info, source, status, time, signal);
    return entry;
  }
  function render(board) {
    if (!board) return;
    boardState = board;
    root.dataset.demo = String(board.demo);
    root.dataset.feedStatus = board.unavailable ? 'unavailable' : board.demo || board.feed === 'ready' ? 'ready' : 'waiting';
    const feedLabel = board.demo ? 'Demo · synthetic events' : board.unavailable ? 'Feed unavailable' : board.feed === 'ready' ? 'Recent local events' : 'Waiting for local events';
    byId('feed-label').textContent = feedLabel;
    if (ambient) {
      byId('ambient-feed').textContent = board.unavailable ? 'Local feed unavailable' : board.demo ? 'Synthetic events' : board.feed === 'ready' ? 'Recent local events' : 'Waiting for local events';
      const values = ['running','attention','ended'].map(mode =>
        board.unavailable ? '—' : String(board.counts[mode]));
      ['running','attention','ended'].forEach((mode, index) => {
        byId('ambient-' + mode).textContent = values[index];
      });
      const message = board.unavailable ? 'Local feed unavailable.' :
        'Running: ' + values[0] + '. Needs attention: ' + values[1] + '. Turn ended: ' + values[2] + '.';
      if (message !== announced) byId('session-announcement').textContent = announced = message;
      return;
    }
    const now = validTime(board.now) ? board.now : Date.now();
    const items = board.sessions.filter(item => Object.hasOwn(display, item.state))
      .sort((a, b) => rank[a.state] - rank[b.state] || (b.lastAt ?? 0) - (a.lastAt ?? 0));
    const attention = items.filter(item => item.state === 'attention');
    const endedEarly = items.filter(item => item.state === 'failed' || item.state === 'interrupted');
    const running = items.filter(item => item.state === 'running');
    const headline = byId('hero');
    headline.dataset.state = board.unavailable ? 'stale' : attention.length ? 'attention' : endedEarly.length ? endedEarly[0].state : running.length ? 'running' : 'stale';
    headline.textContent = board.unavailable ? 'Local feed unavailable'
      : attention.length ? attention.length + (attention.length === 1 ? ' needs attention' : ' need attention')
      : endedEarly.length ? endedEarly.length + (endedEarly.length === 1 ? ' turn ended early' : ' turns ended early')
      : running.length ? running.length + ' running'
      : items.length ? 'No current activity observed' : 'Waiting for activity';
    const lead = attention[0] || endedEarly[0] || running[0];
    byId('hero-detail').textContent = !board.unavailable && lead
      ? (lead.project || 'Unnamed project') + ' / ' + (lead.source || 'Local agent') + ' · ' + (lead.action || display[lead.state])
      : board.unavailable ? 'Current agent status cannot be confirmed.' : 'Turnlight shows reported activity, not a guarantee of success.';
    byId('checked').textContent = board.unavailable ? 'Could not read the feed' : 'Checked ' + localTime.format(now);
    for (const mode of ['running', 'attention', 'ended', 'stale']) {
      byId('count-' + mode).textContent = board.unavailable ? '—' : String(board.counts[mode]);
    }
    byId('session-count').textContent = items.length === 1 ? '1 session' : items.length + ' sessions';
    empty.hidden = items.length > 0;
    list.hidden = !empty.hidden;
    byId('session-columns').hidden = list.hidden;
    if (!items.length) {
      byId('empty-title').textContent = board.unavailable ? 'The local feed is unavailable' : 'No agent activity yet';
      byId('empty-detail').textContent = board.unavailable
        ? 'Turnlight will check the local feed again. No current status can be confirmed.'
        : 'Connect Codex or Claude Code using the setup commands in the README, then run an agent turn. Turnlight does not install hooks automatically.';
    }
    const identity = JSON.stringify(items);
    if (identity !== lastIdentity) {
      list.replaceChildren(...items.map(item => row(item, now)));
      lastIdentity = identity;
    } else {
      Array.from(list.getElementsByTagName('time')).forEach((time, index) => {
        const value = elapsed(items[index]?.lastAt, now);
        if (time.textContent !== value) time.textContent = value;
      });
    }
    const announcement = [board.unavailable ? 'Local feed unavailable.' : byId('session-count').textContent + '.'];
    for (const mode of Object.keys(display)) {
      const total = items.filter(item => item.state === mode).length;
      if (total) announcement.push(display[mode] + ': ' + total + '.');
    }
    if (announcement.join(' ') !== announced) {
      announced = announcement.join(' ');
      byId('session-announcement').textContent = announced;
    }
  }
  function settings(next) {
    const wasFullscreen = Boolean(state.fullscreen);
    state = next;
    root.dataset.fullscreen = String(next.fullscreen);
    exitFullscreen.hidden = !next.fullscreen;
    if (wasFullscreen !== next.fullscreen) {
      const target = next.fullscreen ? byId('board') : fullscreen;
      target.focus({ preventScroll: true });
    }
    notifications.disabled = !next.notificationsAvailable;
    notifications.setAttribute('aria-pressed', String(next.notifications));
    byId('notify-value').textContent = next.notifications ? 'On' : 'Off';
    fullscreen.setAttribute('aria-pressed', String(next.fullscreen));
    byId('fullscreen-value').textContent = next.fullscreen ? 'Exit fullscreen' : 'Fullscreen';
  }
  selectTheme(preference('theme'));
  syncMotion();
  document.addEventListener('visibilitychange', syncClock);
  theme.addEventListener('change', () => {
    selectTheme(theme.value);
    savePreference('theme', theme.value);
  });
  motion.addEventListener('click', () => {
    paused = !paused;
    syncMotion();
    savePreference('motion', paused ? 'paused' : 'enabled');
  });
  if (!app) return;
  app.onBoard(render);
  app.onSettings(settings);
  app.read().then(initial => {
    settings(initial.settings);
    render(initial.board);
  }).catch(() => {
    byId('hero').textContent = 'Local board unavailable';
    byId('ambient-feed').textContent = 'Local board unavailable';
    byId('empty-title').textContent = 'Could not connect to the local board';
    byId('empty-detail').textContent = 'Quit Turnlight and open it again.';
  });
  notifications.addEventListener('click', async () => {
    try { settings(await app.setNotifications(!state.notifications)); } catch {}
  });
  fullscreen.addEventListener('click', async () => {
    try { settings(await app.setFullscreen(!state.fullscreen)); } catch {}
  });
  exitFullscreen.addEventListener('click', async () => {
    try { settings(await app.setFullscreen(false)); } catch {}
  });
})();
