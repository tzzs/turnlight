'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_BYTES = 2048;
const MAX_EVENTS = 2048;
const MAX_SCAN_ENTRIES = 16_384;
const HEX = /^[a-f0-9]{32}$/;
const FILE = /^(\d{13})-([a-f0-9]{32})\.json$/;
const TEMP = /^\.[a-f0-9-]{36}\.tmp$/;
const SOURCES = new Set(['codex', 'claude']);
const KINDS = new Set(['start', 'work', 'wait', 'ended', 'failed', 'interrupted', 'session_ended']);
const ACTIONS = new Set(['session', 'turn', 'shell', 'read', 'edit', 'search', 'tool', 'approval']);
const KEYS = new Set(['v', 'id', 'source', 'sessionId', 'project', 'at', 'kind', 'action', 'correlation']);

function eventDirectory(env = process.env) {
  if (env.TURNLIGHT_DATA_DIR) return path.resolve(env.TURNLIGHT_DATA_DIR, 'events');
  if (env.LOCALAPPDATA) return path.resolve(env.LOCALAPPDATA, 'Turnlight', 'events');
  return path.resolve(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Turnlight', 'events');
}

function validateEvent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return null;
  const fields = Object.getOwnPropertyDescriptors(input);
  for (const key of Reflect.ownKeys(fields)) {
    if (!KEYS.has(key) || !Object.hasOwn(fields[key], 'value')) return null;
  }
  const { v, id, source, sessionId, project, at, kind, action, correlation } =
    Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
  if (v !== 1 || typeof id !== 'string' || !HEX.test(id) ||
      typeof sessionId !== 'string' || !HEX.test(sessionId) ||
      !SOURCES.has(source) || !KINDS.has(kind) || !ACTIONS.has(action) ||
      !Number.isSafeInteger(at) || at < 0 || at > 9_999_999_999_999 ||
      typeof project !== 'string' || project.length < 1 || project.length > 64 ||
      project.trim() !== project || project === '.' || project === '..' ||
      /[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(project) ||
      (Object.hasOwn(fields, 'correlation') && (typeof correlation !== 'string' || !HEX.test(correlation)))) return null;
  return { v, id, source, sessionId, project, at, kind, action, ...(correlation === undefined ? {} : { correlation }) };
}

function samePath(a, b) {
  if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

async function safeDirectory(dir, create = false) {
  const target = path.resolve(dir);
  try {
    if (create) {
      // Resolve the nearest existing ancestor before mkdir; never create through a redirected path.
      let ancestor = target;
      for (;;) {
        try {
          if (!samePath(await fs.realpath(ancestor), ancestor)) return null;
          break;
        } catch (error) {
          if (error.code !== 'ENOENT' || path.dirname(ancestor) === ancestor) return null;
          ancestor = path.dirname(ancestor);
        }
      }
      await fs.mkdir(target, { recursive: true, mode: 0o700 });
    }
    const stat = await fs.lstat(target);
    return stat.isDirectory() && !stat.isSymbolicLink() &&
      samePath(await fs.realpath(target), target) ? target : null;
  } catch {
    return null;
  }
}

async function entries(root) {
  const files = [];
  const temps = [];
  let examined = 0;
  const directory = await fs.opendir(root);
  for await (const entry of directory) {
    if (++examined > MAX_SCAN_ENTRIES) break;
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const match = FILE.exec(entry.name);
    if (match) files.push({ name: entry.name, at: Number(match[1]), id: match[2] });
    else if (TEMP.test(entry.name)) temps.push(entry.name);
  }
  files.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id === b.id ? 0 : -1));
  return { files, temps };
}

async function readCandidate(root, entry) {
  let file;
  try {
    const target = path.join(root, entry.name);
    const pre = await fs.lstat(target);
    if (!pre.isFile() || pre.isSymbolicLink() || pre.nlink !== 1 ||
        pre.size <= 0 || pre.size > MAX_BYTES || !samePath(await fs.realpath(target), target)) return null;
    // O_NOFOLLOW is available on Unix. Windows additionally checks the opened file identity.
    file = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || pre.ino !== stat.ino || pre.dev !== stat.dev ||
        stat.size <= 0 || stat.size > MAX_BYTES) return null;
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size || bytesRead > MAX_BYTES) return null;
    const event = validateEvent(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))));
    return event && event.id === entry.id && event.at === entry.at ? event : null;
  } catch {
    return null;
  } finally {
    if (file) await file.close().catch(() => {});
  }
}

async function readEvents({ dir = eventDirectory(), now = Date.now(), limit = MAX_EVENTS } = {}) {
  const cap = Number.isSafeInteger(limit) ? Math.min(MAX_EVENTS, Math.max(0, limit)) : MAX_EVENTS;
  if (!cap || !Number.isFinite(now)) return [];
  const root = await safeDirectory(dir);
  if (!root) return [];
  const found = [];
  const ids = new Set();
  try {
    const { files } = await entries(root);
    for (const entry of files) {
      if (entry.at > now || entry.at < now - RETENTION_MS || ids.has(entry.id)) continue;
      const event = await readCandidate(root, entry);
      if (!event) continue;
      found.push(event);
      ids.add(entry.id);
      if (found.length === cap) break;
    }
  } catch {
    // Hooks and UI may start before the spool exists, or it may be removed concurrently.
  }
  return found.reverse();
}

async function removeOwnedFile(root, name, safeToRemove) {
  const pathname = path.join(root, name);
  try {
    const stat = await fs.lstat(pathname);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 &&
        safeToRemove(stat) && samePath(await fs.realpath(pathname), pathname)) await fs.unlink(pathname);
  } catch {
    // Cleanup is opportunistic; a concurrent writer may already have removed a file.
  }
}

async function prune(root, now) {
  const { files, temps } = await entries(root);
  let retained = 0;
  const removals = [];
  for (const entry of files) {
    if (entry.at > now) continue;
    if (entry.at < now - RETENTION_MS || retained++ >= MAX_EVENTS) {
      removals.push(() => removeOwnedFile(root, entry.name, (stat) => stat.mtimeMs < now - 1000));
    }
  }
  for (const name of temps) {
    removals.push(() => removeOwnedFile(root, name, (stat) => stat.mtimeMs < now - 60_000));
  }
  for (let i = 0; i < removals.length; i += 16) {
    await Promise.all(removals.slice(i, i + 16).map((remove) => remove()));
  }
}

async function writeEvent(input, { dir = eventDirectory() } = {}) {
  const event = validateEvent(input);
  const now = Date.now();
  if (!event || event.at < now - RETENTION_MS || event.at > now) return false;
  const root = await safeDirectory(dir, true);
  if (!root) return false;
  const contents = JSON.stringify(event);
  if (Buffer.byteLength(contents) > MAX_BYTES) return false;
  const stem = String(event.at).padStart(13, '0') + '-' + event.id;
  const tempName = '.' + randomUUID() + '.tmp';
  const temp = path.join(root, tempName);
  let file;
  try {
    file = await fs.open(temp, 'wx', 0o600);
    await file.writeFile(contents, 'utf8');
    await file.close();
    file = undefined;
    if (!await safeDirectory(root)) return false;
    // Publish complete bytes in one atomic operation and never overwrite a prior event.
    await fs.link(temp, path.join(root, stem + '.json'));
  } catch {
    return false;
  } finally {
    if (file) await file.close().catch(() => {});
    if (await safeDirectory(root)) await fs.unlink(temp).catch(() => {});
  }
  await prune(root, now).catch(() => {});
  return true;
}

module.exports = { eventDirectory, validateEvent, writeEvent, readEvents };
