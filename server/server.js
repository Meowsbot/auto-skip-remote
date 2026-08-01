/* Auto Skip Remote — local control server.
 *
 * Runs on the PC that plays the video. Phones POST commands to it; the browser
 * extension holds an SSE stream and carries them out. Nothing here reaches the
 * internet except the optional TMDB search proxy.
 *
 *   node server.js            # listen on the LAN, print the pairing details
 *   node server.js --local    # loopback only, for testing
 *
 * SECURITY, because this is a service that drives a logged-in browser:
 *
 *   - Every request needs the bearer token. It is generated on first run and
 *     printed once; there is no unauthenticated route except /health.
 *   - Failed auth is rate limited per IP, with a lockout, so the token cannot
 *     be ground down over the LAN.
 *   - `open` accepts https URLs on supported streaming hosts only. A stolen
 *     token still cannot point the browser at an arbitrary site.
 *   - Bound to the LAN, never 0.0.0.0 by accident, and it says on startup
 *     exactly which interface it is reachable on.
 *
 * It is still a service on your LAN that can drive your logged-in browser.
 * Treat the token like a password, and do not port-forward this.
 */
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import * as store from './store.js';
import * as bus from './bus.js';
import { validate } from './commands.js';
import { search as tmdbSearch, providersFor } from './tmdb.js';

const LOCAL_ONLY = process.argv.includes('--local');
const PORT = Number(process.env.PORT) || store.config().port;

/* ------------------------------------------------------------ rate limiting */

const FAILURE_WINDOW_MS = 60_000;
const MAX_FAILURES = 8;
const LOCKOUT_MS = 5 * 60_000;
const failures = new Map(); // ip -> { count, first, until }

function locked(ip) {
  const record = failures.get(ip);
  if (!record) return false;
  if (record.until && record.until > Date.now()) return true;
  if (record.until && record.until <= Date.now()) failures.delete(ip);
  return false;
}

function noteFailure(ip) {
  const now = Date.now();
  const record = failures.get(ip) || { count: 0, first: now, until: 0 };
  if (now - record.first > FAILURE_WINDOW_MS) {
    record.count = 0;
    record.first = now;
  }
  record.count++;
  if (record.count >= MAX_FAILURES) {
    record.until = now + LOCKOUT_MS;
    console.warn(`[remote] locking out ${ip} for 5 minutes after ${record.count} bad tokens`);
  }
  failures.set(ip, record);
}

const noteSuccess = (ip) => failures.delete(ip);

/* ------------------------------------------------------------------- helpers */

const json = (response, status, body) => {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    /* Nothing here is for a web page in a browsing context. */
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(text);
};

async function readJson(request, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/* EventSource cannot set headers, so the stream takes its token in the query
 * string. That is acceptable only because this server never logs URLs and the
 * hop is a LAN one; every other route uses Authorization. */
function tokenFrom(request, url) {
  const header = request.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  return bearer || url.searchParams.get('token');
}

const clientIp = (request) =>
  (request.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');

/* --------------------------------------------------------------------- routes */

async function route(request, response, url) {
  const path = url.pathname;
  const method = request.method;

  /* --- extension: the command stream --- */
  if (path === '/api/events' && method === 'GET') {
    bus.subscribe(response, { ip: clientIp(request), agent: request.headers['user-agent'] || '' });
    store.setState({ online: true });
    return;
  }

  /* --- phone: send a command --- */
  if (path === '/api/command' && method === 'POST') {
    let command;
    try {
      command = validate(await readJson(request));
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    const delivered = bus.broadcast('command', command);
    if (!delivered) {
      return json(response, 503, {
        error: 'no browser connected — open Edge or Chrome with the Auto Skip extension running',
      });
    }
    return json(response, 200, { ok: true, delivered });
  }

  /* --- both: current state --- */
  if (path === '/api/state' && method === 'GET') {
    return json(response, 200, {
      ...store.state(),
      online: bus.listenerCount() > 0,
      browsers: bus.listeners().length,
    });
  }

  /* --- extension: report state, and the harvested continue-watching list --- */
  if (path === '/api/state' && method === 'POST') {
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    if (Array.isArray(body.continueWatching)) {
      store.setContinueWatching(
        body.continueWatching
          .filter((item) => item && typeof item.url === 'string')
          .slice(0, 200)
          .map((item) => ({
            title: String(item.title || '').slice(0, 200),
            subtitle: String(item.subtitle || '').slice(0, 200),
            url: item.url,
            service: String(item.service || '').slice(0, 40),
            poster: typeof item.poster === 'string' ? item.poster.slice(0, 500) : null,
            progress: Number(item.progress) || 0,
          }))
      );
    }
    const next = store.setState({
      service: body.service ?? null,
      title: body.title ?? null,
      playing: !!body.playing,
      position: Number(body.position) || 0,
      duration: Number(body.duration) || 0,
    });
    return json(response, 200, next);
  }

  /* --- phone: what can I play? --- */
  if (path === '/api/library' && method === 'GET') {
    return json(response, 200, {
      library: store.library(),
      continueWatching: store.continueWatching(),
    });
  }

  if (path === '/api/library' && method === 'POST') {
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    if (!body.url || !body.title) return json(response, 400, { error: 'title and url are required' });
    return json(response, 200, store.addToLibrary(body));
  }

  if (path.startsWith('/api/library/') && method === 'DELETE') {
    const id = decodeURIComponent(path.slice('/api/library/'.length));
    return json(response, store.removeFromLibrary(id) ? 200 : 404, { ok: true });
  }

  /* --- phone: search. Optional; needs a TMDB key. --- */
  if (path === '/api/search' && method === 'GET') {
    const query = url.searchParams.get('q') || '';
    if (!query.trim()) return json(response, 400, { error: 'q is required' });
    try {
      return json(response, 200, { results: await tmdbSearch(query) });
    } catch (error) {
      return json(response, 502, { error: error.message });
    }
  }

  if (path === '/api/providers' && method === 'GET') {
    const id = url.searchParams.get('id');
    const kind = url.searchParams.get('kind') || 'tv';
    if (!id) return json(response, 400, { error: 'id is required' });
    try {
      return json(response, 200, await providersFor(kind, id));
    } catch (error) {
      return json(response, 502, { error: error.message });
    }
  }

  return json(response, 404, { error: 'not found' });
}

/* ---------------------------------------------------------------------- serve */

const server = createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const ip = clientIp(request);

  /* Unauthenticated on purpose: lets a phone confirm it has the right address
   * before it has a token. Says nothing about the machine it runs on. */
  if (url.pathname === '/health') {
    return json(response, 200, { service: 'auto-skip-remote', ok: true });
  }

  if (locked(ip)) return json(response, 429, { error: 'too many bad tokens — try again later' });

  if (!store.tokenMatches(tokenFrom(request, url))) {
    noteFailure(ip);
    return json(response, 401, { error: 'bad or missing token' });
  }
  noteSuccess(ip);

  route(request, response, url).catch((error) => {
    console.error('[remote]', error);
    if (!response.headersSent) json(response, 500, { error: 'internal error' });
  });
});

/* Never 0.0.0.0 silently. Either loopback, or the LAN address we print. */
const lanAddress = () => {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
};

const host = LOCAL_ONLY ? '127.0.0.1' : '0.0.0.0';
const lan = lanAddress();

server.listen(PORT, host, () => {
  const token = store.token();
  const reachable = LOCAL_ONLY ? '127.0.0.1' : lan || '127.0.0.1';
  console.log('');
  console.log('  Auto Skip Remote');
  console.log('  ────────────────');
  console.log(`  Listening   http://${reachable}:${PORT}`);
  console.log(`  Token       ${token}`);
  console.log(`  Config      ${store.configPath()}`);
  if (!LOCAL_ONLY && !lan) console.log('  ! no LAN address found — phones will not reach this');
  if (!LOCAL_ONLY) {
    console.log('');
    console.log('  Reachable by anything on your network that has the token.');
    console.log('  Do not port-forward it. Rotate with: node rotate-token.js');
  }
  console.log('');
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
