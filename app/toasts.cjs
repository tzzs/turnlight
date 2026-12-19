'use strict';

function createNoticePolicy() {
  const recent = new Set();
  return (changes, { enabled = false, demo = false } = {}) => {
    if (!enabled || demo || !Array.isArray(changes)) return [];
    const selected = [];
    for (const { id, state } of changes.filter(Boolean)) {
      if (typeof id !== 'string' || recent.has(id) || (state !== 'attention' && state !== 'ended')) continue;
      recent.add(id);
      if (recent.size > 120) recent.delete(recent.values().next().value);
      // Drop unusually large bursts rather than showing a backlog or replaying them later.
      if (selected.length < 2) selected.push({
        title: 'Turnlight',
        body: state === 'attention' ? 'An agent needs your attention.' : 'An agent turn ended.',
        silent: true,
      });
    }
    return selected;
  };
}

module.exports = { createNoticePolicy };
