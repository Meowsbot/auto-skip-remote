/* Persistent state: config, pairing token, library, and the last state the
 * extension reported.
 *
 * Everything lives in one JSON file next to the server. There is no database
 * because there is no concurrency worth the word — one PC, a handful of phones,
 * a few writes an hour. Writes are atomic (write temp, rename) so a crash
 * mid-write cannot leave a truncated config that locks you out of your own
 * remote.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const FILE = process.env.AUTO_SKIP_REMOTE_CONFIG || join(HERE, 'data', 'config.json');

const EMPTY = {
  /* Bearer token every request must carry. Generated once, on first run. */
  token: null,
  port: 8787,
  /* Hand-picked shows. { id, title, service, url, poster? } — `url` is the
   * deep link that actually plays it, which is the only field that matters. */
  library: [],
  /* Harvested from the logged-in browser by the extension. Replaced wholesale
   * on every report; never merged, because a show you finished should vanish. */
  continueWatching: [],
  /* Last state the extension pushed: what is open, whether it is playing. */
  state: { online: false, service: null, title: null, playing: false, at: 0 },
  tmdbKey: null,
};

let data = load();

function load() {
  try {
    if (existsSync(FILE)) return { ...EMPTY, ...JSON.parse(readFileSync(FILE, 'utf8')) };
  } catch (error) {
    // A corrupt config must not be silently replaced — that would drop the
    // library. Refuse to start instead; the file is one `git diff` from fixed.
    throw new Error(`config at ${FILE} is not readable JSON: ${error.message}`);
  }
  return { ...EMPTY };
}

function save() {
  mkdirSync(dirname(FILE), { recursive: true });
  const temp = FILE + '.tmp';
  writeFileSync(temp, JSON.stringify(data, null, 2));
  renameSync(temp, FILE);
}

/* ------------------------------------------------------------------- token */

export function token() {
  if (!data.token) {
    data.token = randomBytes(24).toString('base64url');
    save();
  }
  return data.token;
}

export function rotateToken() {
  data.token = randomBytes(24).toString('base64url');
  save();
  return data.token;
}

/* Constant-time, and length-safe: timingSafeEqual throws on a length mismatch,
 * which would itself leak the length. */
export function tokenMatches(candidate) {
  if (typeof candidate !== 'string') return false;
  const want = Buffer.from(token());
  const got = Buffer.from(candidate);
  if (got.length !== want.length) return false;
  return timingSafeEqual(want, got);
}

/* ----------------------------------------------------------------- getters */

export const config = () => ({ port: data.port, tmdbKey: data.tmdbKey });
export const library = () => data.library;
export const continueWatching = () => data.continueWatching;
export const state = () => data.state;

/* ----------------------------------------------------------------- setters */

export function setLibrary(items) {
  data.library = items;
  save();
}

export function addToLibrary(item) {
  const id = item.id || randomBytes(6).toString('hex');
  const existing = data.library.findIndex((entry) => entry.id === id);
  const record = { ...item, id };
  if (existing >= 0) data.library[existing] = record;
  else data.library.push(record);
  save();
  return record;
}

export function removeFromLibrary(id) {
  const before = data.library.length;
  data.library = data.library.filter((entry) => entry.id !== id);
  if (data.library.length !== before) save();
  return data.library.length !== before;
}

/* Not persisted on every call — the extension reports state several times a
 * minute and this file would be rewritten for nothing. Persisted only so a
 * restart remembers roughly where you were. */
let stateDirty = false;
export function setState(patch) {
  data.state = { ...data.state, ...patch, at: Date.now() };
  stateDirty = true;
  return data.state;
}

export function setContinueWatching(items) {
  data.continueWatching = items;
  stateDirty = true;
}

setInterval(() => {
  if (!stateDirty) return;
  stateDirty = false;
  try {
    save();
  } catch (_) {
    /* a failed periodic save is not worth crashing the remote over */
  }
}, 30_000).unref();

export function setTmdbKey(key) {
  data.tmdbKey = key || null;
  save();
}

export const configPath = () => FILE;
