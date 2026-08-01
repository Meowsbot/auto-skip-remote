/* Search, via TMDB.
 *
 * The streaming services have no public search API — Crunchyroll's is private
 * and token-gated, Netflix has none at all — so scraping them would mean
 * something that breaks every few weeks and violates their terms besides.
 * TMDB is free, documented, and gives posters and per-region availability.
 *
 * What TMDB cannot give is a deep link into the service. `watch/providers`
 * says "Crunchyroll has this in NL"; it does not say which Crunchyroll URL
 * plays it. So search is for finding the show and the service; the URL is
 * captured once, by hand, and stored in the library. That is the honest
 * division — anything else would be guessing at URL shapes and getting it
 * wrong for exactly the long-tail titles you had to search for.
 *
 * Optional. With no key, search returns a clear error and the rest of the
 * remote works unchanged.
 */
import * as store from './store.js';

const BASE = 'https://api.themoviedb.org/3';
const IMAGE = 'https://image.tmdb.org/t/p/w342';
const REGION = process.env.TMDB_REGION || 'NL';

function key() {
  const value = process.env.TMDB_API_KEY || store.config().tmdbKey;
  if (!value) {
    throw new Error(
      'search needs a TMDB API key — get a free one at themoviedb.org/settings/api, ' +
        'then set TMDB_API_KEY or put it in config.json as tmdbKey'
    );
  }
  return value;
}

async function get(path, params = {}) {
  const url = new URL(BASE + path);
  url.searchParams.set('api_key', key());
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);

  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`TMDB ${response.status} ${response.statusText}`);
  }
  return response.json();
}

export async function search(query) {
  const data = await get('/search/multi', { query, include_adult: 'false' });
  return (data.results || [])
    .filter((item) => item.media_type === 'tv' || item.media_type === 'movie')
    .slice(0, 25)
    .map((item) => ({
      id: String(item.id),
      kind: item.media_type,
      title: item.name || item.title || '',
      year: (item.first_air_date || item.release_date || '').slice(0, 4) || null,
      overview: item.overview || '',
      poster: item.poster_path ? IMAGE + item.poster_path : null,
    }));
}

/* Which services carry it, in your region. Names come back as TMDB provider
 * names ("Crunchyroll", "Netflix", "Disney Plus"); the phone matches them
 * loosely against the services the extension supports. */
export async function providersFor(kind, id) {
  const safeKind = kind === 'movie' ? 'movie' : 'tv';
  const data = await get(`/${safeKind}/${encodeURIComponent(id)}/watch/providers`);
  const region = (data.results || {})[REGION] || {};
  const names = new Set();
  for (const group of ['flatrate', 'free', 'ads', 'rent', 'buy']) {
    for (const entry of region[group] || []) names.add(entry.provider_name);
  }
  return {
    region: REGION,
    providers: [...names],
    /* TMDB's own link, which is a JustWatch page — useful as a fallback for
     * "where do I actually find this", not as a deep link. */
    link: region.link || null,
  };
}
