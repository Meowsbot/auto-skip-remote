/* The command bus.
 *
 * Phones POST commands; the browser extension holds one long-lived Server-Sent
 * Events stream and receives them. SSE rather than WebSocket for two reasons:
 * Node ships no WebSocket server, so a WS build means either a dependency or
 * hand-rolled RFC 6455 framing; and the traffic here is almost entirely
 * one-directional push, which is exactly what SSE is. Reconnection is handled
 * by the browser's EventSource for free.
 *
 * Commands are not queued. If no extension is listening the command is dropped
 * and the caller is told so, because a "play episode 3" that silently arrives
 * twenty minutes later when the browser reopens is worse than a failure.
 */

const clients = new Set();
let nextId = 1;

/* A comment frame every 25s. Without it an idle stream is closed by whatever
 * sits in between — and on Windows an idle TCP connection through the firewall
 * can go quiet without either end noticing. */
const HEARTBEAT_MS = 25_000;

export function subscribe(response, meta = {}) {
  const client = { id: nextId++, response, meta, since: Date.now() };
  clients.add(client);

  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    /* Nagle would sit on these tiny frames. */
    'X-Accel-Buffering': 'no',
  });
  response.write(`retry: 2000\n\n`);
  send(client, 'hello', { id: client.id });

  const beat = setInterval(() => {
    try {
      response.write(': ping\n\n');
    } catch (_) {
      drop(client);
    }
  }, HEARTBEAT_MS);
  beat.unref?.();

  const close = () => {
    clearInterval(beat);
    drop(client);
  };
  response.on('close', close);
  response.on('error', close);

  return client;
}

function drop(client) {
  clients.delete(client);
  try {
    client.response.end();
  } catch (_) {
    /* already gone */
  }
}

function send(client, event, payload) {
  try {
    client.response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    return true;
  } catch (_) {
    drop(client);
    return false;
  }
}

/* Returns how many listeners actually took it, so the phone can show "PC not
 * connected" rather than a dead tap. */
export function broadcast(event, payload) {
  let delivered = 0;
  for (const client of [...clients]) if (send(client, event, payload)) delivered++;
  return delivered;
}

export const listenerCount = () => clients.size;

export const listeners = () =>
  [...clients].map((client) => ({ id: client.id, since: client.since, ...client.meta }));
