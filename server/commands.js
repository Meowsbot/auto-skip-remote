/* The command vocabulary, and its validation.
 *
 * This is the contract between the phone apps and the extension, so it is
 * defined once, here, and both sides are written against it. Anything not in
 * this table is rejected at the door rather than forwarded to the browser —
 * the extension must never be asked to interpret an arbitrary payload from the
 * network.
 *
 * `open` is the only command that carries a URL, and it is the sharp one: the
 * extension navigates to whatever it is given. It is restricted here to https
 * on a host the extension actually supports, so a stolen token cannot use the
 * remote as a general-purpose "make my logged-in browser visit this" gadget.
 */

/* Kept in step with sites.js in the extension. Duplicated deliberately: the
 * server must be able to reject a bad URL without loading the extension's
 * source, and this list changing is a conscious act in both places. */
export const ALLOWED_HOSTS = [
  /(^|\.)crunchyroll\.com$/i,
  /(^|\.)netflix\.com$/i,
  /(^|\.)disneyplus\.com$/i,
  /(^|\.)primevideo\.com$/i,
  /(^|\.)amazon\.(com|co\.uk|de|co\.jp)$/i,
  /(^|\.)max\.com$/i,
  /(^|\.)hbomax\.com$/i,
  /(^|\.)hulu\.com$/i,
  /(^|\.)paramountplus\.com$/i,
  /(^|\.)peacocktv\.com$/i,
  /(^|\.)tv\.apple\.com$/i,
  /(^|\.)youtube\.com$/i,
];

export function isAllowedUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  return ALLOWED_HOSTS.some((pattern) => pattern.test(url.hostname));
}

/* type -> validator. A validator returns a cleaned payload, or throws with a
 * message the phone can show. */
const COMMANDS = {
  /* Navigate the player window to a title and start it. */
  open: (body) => {
    if (!isAllowedUrl(body.url)) {
      throw new Error('url must be https on a supported streaming service');
    }
    return { url: body.url, fullscreen: body.fullscreen !== false };
  },
  /* Window-level fullscreen. Deliberately not the player's own fullscreen
   * button: chrome.windows.update() needs no user gesture, and a synthetic
   * click on the player control would be rejected as untrusted. */
  fullscreen: (body) => ({ on: body.on !== false }),
  play: () => ({}),
  pause: () => ({}),
  playPause: () => ({}),
  /* Seek relative, in seconds. Negative rewinds. */
  seek: (body) => {
    const by = Number(body.by);
    if (!Number.isFinite(by) || Math.abs(by) > 3600) throw new Error('seek.by must be within an hour');
    return { by };
  },
  /* Click whatever skip control is on screen right now, ignoring the
   * configured delay. The manual version of what the extension does anyway. */
  skip: () => ({}),
  nextEpisode: () => ({}),
  /* 0..1 */
  volume: (body) => {
    const level = Number(body.level);
    if (!Number.isFinite(level) || level < 0 || level > 1) throw new Error('volume.level must be 0..1');
    return { level };
  },
  mute: (body) => ({ on: body.on !== false }),
  /* Ask the extension to re-harvest continue-watching and report back. */
  refresh: () => ({}),
};

export const COMMAND_TYPES = Object.keys(COMMANDS);

export function validate(body) {
  if (!body || typeof body !== 'object') throw new Error('body must be an object');
  const type = body.type;
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, type)) {
    throw new Error(`unknown command "${type}" — expected one of: ${COMMAND_TYPES.join(', ')}`);
  }
  return { type, ...COMMANDS[type](body) };
}
