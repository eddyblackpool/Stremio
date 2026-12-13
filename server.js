const http = require('node:http');
const { watchedMovies } = require('./history');

const port = 17347;
const cinemeta = 'https://v3-cinemeta.strem.io';
const catalogs = [
  { id: 'top', name: 'Unwatched Movies · Popular' },
  { id: 'year', name: 'Unwatched Movies · Recently Released' },
  { id: 'imdbRating', name: 'Unwatched Movies · Top Rated' }
];
const manifest = {
  id: 'local.unwatched-movies',
  version: '1.0.0',
  name: 'Unwatched Movies',
  description: 'Browse movies that Stremio has not marked as watched on this PC.',
  resources: ['catalog'],
  types: ['movie'],
  catalogs: catalogs.map(catalog => ({ ...catalog, type: 'movie', extra: [{ name: 'skip' }] }))
};

const pages = new Map();
async function cinemetaPage(id, skip) {
  const url = `${cinemeta}/catalog/movie/${id}${skip ? `/skip=${skip}` : ''}.json`;
  const cached = pages.get(url);
  if (cached && cached.expires > Date.now()) return cached.result;
  const result = fetch(url, { signal: AbortSignal.timeout(10000) }).then(async response => {
    if (!response.ok) throw new Error(`Cinemeta returned HTTP ${response.status}`);
    const { metas } = await response.json();
    if (!Array.isArray(metas)) throw new Error('Unexpected Cinemeta catalog response');
    return metas;
  });
  pages.set(url, { result, expires: Date.now() + 600_000 });
  try {
    return await result;
  } catch (error) {
    pages.delete(url);
    throw error;
  }
}

let history;
function refreshHistory() {
  if (!history || history.expires < Date.now()) {
    const result = watchedMovies().catch(error => {
      history = undefined;
      throw error;
    });
    history = { result, expires: Date.now() + 5000 };
  }
  return history.result;
}

async function getCatalog(id, skip, watched) {
  const seen = new Set();
  const metas = [];
  let remaining = skip;
  const now = Date.now();
  for (let upstreamSkip = 0; metas.length < 100;) {
    const page = await cinemetaPage(id, upstreamSkip);
    if (!page.length) break;
    let fresh = 0;
    for (const { id, type, name, poster, releaseInfo, imdbRating, released } of page) {
      if (!/^tt\d+$/.test(id) || type !== 'movie' || seen.has(id)) continue;
      seen.add(id);
      fresh++;
      if (watched.has(id) || Date.parse(released) > now) continue;
      if (remaining > 0) {
        remaining--;
        continue;
      }
      metas.push({ id, type, name, poster, releaseInfo, imdbRating });
      if (metas.length === 100) break;
    }
    if (!fresh) break;
    upstreamSkip += page.length;
  }
  return { metas };
}

function reply(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(data));
}

if (process.argv.includes('--check')) {
  (async () => {
    const watched = await watchedMovies();
    console.log(`Read ${watched.size} watched movies from Stremio.`);
    await Promise.all(catalogs.map(async ({ id, name }) => {
      const { metas } = await getCatalog(id, 0, watched);
      if (!metas.length || metas.some(movie => watched.has(movie.id))) {
        throw new Error(`Catalog check failed for ${name}`);
      }
      console.log(`${name}: ${metas.length} movies, with no watched titles.`);
    }));
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
  http.createServer(async (request, response) => {
    if (request.method === 'OPTIONS') return reply(response, 204);
    if (request.method !== 'GET') return reply(response, 405, { error: 'Use GET' });
    const pathname = request.url.split('?')[0];
    if (pathname === '/manifest.json') return reply(response, 200, manifest);
    const route = pathname.match(/^\/catalog\/movie\/(top|year|imdbRating)(?:\/skip=(\d+))?\.json$/);
    if (!route) return reply(response, 404, { error: 'Unknown add-on URL' });
    const skip = Number(route[2] || 0);
    if (!Number.isSafeInteger(skip)) return reply(response, 400, { error: 'Invalid catalog offset' });
    try {
      return reply(response, 200, await getCatalog(route[1], skip, await refreshHistory()));
    } catch (error) {
      console.error(error.message);
      return reply(response, 503, { error: 'Could not load the movie catalog. Try refreshing Discover.' });
    }
  }).listen(port, '127.0.0.1', () => console.log(`Stremio add-on at http://127.0.0.1:${port}/manifest.json`));
}
