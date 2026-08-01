/* Server self-test. Starts a real server on a scratch config, on loopback, and
 * drives it over HTTP — the auth, the URL allowlist and the SSE delivery are
 * exactly the parts that must not be mocked, because they are what stands
 * between the LAN and a logged-in browser.
 *
 *   node test/selftest.js
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 8899;
const BASE = `http://127.0.0.1:${PORT}`;

const scratch = mkdtempSync(join(tmpdir(), 'auto-skip-remote-'));
const CONFIG = join(scratch, 'config.json');

let passed = 0;
const failures = [];

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed++;
  else failures.push(`${name}\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`);
}

/* --------------------------------------------------------------- pure units */

const { isAllowedUrl, validate } = await import('../commands.js');

check('allows a crunchyroll watch url', isAllowedUrl('https://www.crunchyroll.com/watch/G123'), true);
check('allows netflix', isAllowedUrl('https://www.netflix.com/watch/80100172'), true);
check('rejects http', isAllowedUrl('http://www.crunchyroll.com/watch/G123'), false);
check('rejects a look-alike host', isAllowedUrl('https://crunchyroll.com.evil.example/watch/G1'), false);
check('rejects an unrelated host', isAllowedUrl('https://example.com/'), false);
check('rejects javascript:', isAllowedUrl('javascript:alert(1)'), false);
check('rejects file:', isAllowedUrl('file:///C:/Windows/System32'), false);
check('rejects garbage', isAllowedUrl('not a url'), false);

check('validate open', validate({ type: 'open', url: 'https://www.netflix.com/watch/1' }), {
  type: 'open',
  url: 'https://www.netflix.com/watch/1',
  fullscreen: true,
});
check('validate seek', validate({ type: 'seek', by: -10 }), { type: 'seek', by: -10 });

const throws = (name, body, fragment) => {
  try {
    validate(body);
    failures.push(`${name} — expected a throw`);
  } catch (error) {
    if (String(error.message).includes(fragment)) passed++;
    else failures.push(`${name} — wrong message: ${error.message}`);
  }
};
throws('unknown command', { type: 'rm -rf' }, 'unknown command');
throws('open with a bad url', { type: 'open', url: 'https://evil.example/' }, 'supported streaming service');
throws('seek out of range', { type: 'seek', by: 99999 }, 'within an hour');
throws('volume out of range', { type: 'volume', level: 5 }, '0..1');

/* ------------------------------------------------------------ live server */

const child = spawn(process.execPath, ['server.js', '--local'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), AUTO_SKIP_REMOTE_CONFIG: CONFIG },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (chunk) => (output += chunk));
child.stderr.on('data', (chunk) => (output += chunk));

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch (_) {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start:\n${output}`);
}

function tokenFromOutput() {
  const match = output.match(/Token\s+(\S+)/);
  if (!match) throw new Error(`no token in output:\n${output}`);
  return match[1];
}

const api = (path, options = {}, token) =>
  fetch(BASE + path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });

try {
  await waitForServer();
  const TOKEN = tokenFromOutput();

  check('health needs no token', (await fetch(`${BASE}/health`)).status, 200);
  check('no token is rejected', (await api('/api/state')).status, 401);
  check('a wrong token is rejected', (await api('/api/state', {}, 'wrong')).status, 401);
  check(
    'a token of the right length but wrong value is rejected',
    (await api('/api/state', {}, 'x'.repeat(TOKEN.length))).status,
    401
  );
  check('the right token is accepted', (await api('/api/state', {}, TOKEN)).status, 200);

  /* No browser attached yet: a command must fail loudly rather than queue. */
  const orphan = await api(
    '/api/command',
    { method: 'POST', body: JSON.stringify({ type: 'play' }) },
    TOKEN
  );
  check('a command with no browser attached is 503', orphan.status, 503);

  /* Attach an SSE listener, the way the extension does. */
  const stream = await fetch(`${BASE}/api/events?token=${encodeURIComponent(TOKEN)}`);
  check('the event stream opens', stream.status, 200);
  check(
    'the event stream is SSE',
    stream.headers.get('content-type')?.startsWith('text/event-stream'),
    true
  );

  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  /* Skips the `retry:` preamble and `: ping` comments — both are real SSE
   * frames, neither is an event. */
  const nextEvent = async () => {
    for (;;) {
      while (!buffered.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('stream closed');
        buffered += decoder.decode(value, { stream: true });
      }
      const [frame, ...rest] = buffered.split('\n\n');
      buffered = rest.join('\n\n');
      if (frame.includes('event: ')) return frame;
    }
  };

  check('first event is hello', (await nextEvent()).includes('event: hello'), true);

  const sent = await api(
    '/api/command',
    {
      method: 'POST',
      body: JSON.stringify({ type: 'open', url: 'https://www.crunchyroll.com/watch/GABC' }),
    },
    TOKEN
  );
  check('a command with a browser attached is accepted', sent.status, 200);
  check('it reports one delivery', (await sent.json()).delivered, 1);

  const frame = await nextEvent();
  check('the command arrives on the stream', frame.includes('event: command'), true);
  check('it carries the url', frame.includes('https://www.crunchyroll.com/watch/GABC'), true);
  check('it defaults to fullscreen', frame.includes('"fullscreen":true'), true);

  const rejected = await api(
    '/api/command',
    { method: 'POST', body: JSON.stringify({ type: 'open', url: 'https://evil.example/x' }) },
    TOKEN
  );
  check('a disallowed url is 400', rejected.status, 400);

  /* Library round-trip. */
  const added = await (
    await api(
      '/api/library',
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Frieren',
          service: 'crunchyroll',
          url: 'https://www.crunchyroll.com/watch/GX9UQP2X1',
        }),
      },
      TOKEN
    )
  ).json();
  check('adding to the library returns an id', typeof added.id === 'string', true);

  const listed = await (await api('/api/library', {}, TOKEN)).json();
  check('the library has one entry', listed.library.length, 1);
  check('the entry round-trips', listed.library[0].title, 'Frieren');

  check(
    'deleting it works',
    (await api(`/api/library/${added.id}`, { method: 'DELETE' }, TOKEN)).status,
    200
  );
  check(
    'the library is empty again',
    (await (await api('/api/library', {}, TOKEN)).json()).library.length,
    0
  );

  /* State reported by the extension, read back by the phone. */
  await api(
    '/api/state',
    {
      method: 'POST',
      body: JSON.stringify({
        service: 'crunchyroll',
        title: 'Frieren E1',
        playing: true,
        position: 42,
        duration: 1440,
        continueWatching: [
          { title: 'Frieren', url: 'https://www.crunchyroll.com/watch/GX9', service: 'crunchyroll' },
          { title: 'no url — dropped' },
        ],
      }),
    },
    TOKEN
  );
  const state = await (await api('/api/state', {}, TOKEN)).json();
  check('state reports the title', state.title, 'Frieren E1');
  check('state reports playing', state.playing, true);
  check('state reports the browser as online', state.online, true);

  const library = await (await api('/api/library', {}, TOKEN)).json();
  check('continue-watching was stored', library.continueWatching.length, 1);
  check('an entry with no url was dropped', library.continueWatching[0].title, 'Frieren');

  /* Search without a key must fail clearly, not crash. */
  const search = await api('/api/search?q=frieren', {}, TOKEN);
  check('search without a key is 502', search.status, 502);
  check('search says what is missing', (await search.json()).error.includes('TMDB API key'), true);

  await reader.cancel().catch(() => {});
} finally {
  child.kill();
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* windows sometimes holds the file briefly; the temp dir is disposable */
  }
}

if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed\n`);
  for (const failure of failures) console.error('  x ' + failure);
  process.exit(1);
}
console.log(`All ${passed} server tests passed.`);
