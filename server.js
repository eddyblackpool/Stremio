const http = require('node:http');

const port = 17347;
const cinemeta = 'https://v3-cinemeta.strem.io';
const genres = [
  'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary',
  'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance', 'Sci-Fi',
  'Sport', 'Thriller', 'War', 'Western'
];
const catalogs = [
  { id: 'top', name: 'Unwatched Movies · Popular' },
  { id: 'year', name: 'Unwatched Movies · Newest Releases' },
  { id: 'imdbRating', name: 'Unwatched Movies · Top Rated' },
  { id: 'releaseYear', name: 'Unwatched Movies · By Release Year' }
];
const currentYear = new Date().getFullYear();
const releaseYears = Array.from({ length: currentYear - 1919 }, (_, index) => String(currentYear - index));
const manifest = {
  id: 'local.unwatched-movies',
  version: '1.2.0',
  name: 'Unwatched Movies',
  description: 'Browse movies that Stremio has not marked as watched on this PC.',
  resources: ['catalog'],
  types: ['movie'],
  catalogs: catalogs.map(catalog => ({
    ...catalog,
    type: 'movie',
    extra: [
      catalog.id === 'releaseYear'
        ? { name: 'genre', options: releaseYears, isRequired: true }
        : { name: 'genre', options: genres },
      { name: 'skip' }
    ]
  }))
};

const pages = new Map();
async function cinemetaPage(id, skip, genre) {
  const extra = new URLSearchParams();
  if (genre) extra.set('genre', genre);
  if (skip) extra.set('skip', skip);
  const url = `${cinemeta}/catalog/movie/${id}${extra.size ? `/${extra}` : ''}.json`;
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

async function* catalogPages(id, selection) {
  const batchSize = id === 'year' ? 5 : 1;
  const limit = id === 'year' ? 500 : Infinity;
  const source = id === 'releaseYear' ? 'year' : id;
  const sourceFilter = id === 'year' ? null : selection;
  for (let skip = 0; skip < limit; skip += 50 * batchSize) {
    const batch = await Promise.allSettled(Array.from({ length: batchSize }, (_, index) =>
      cinemetaPage(source, skip + 50 * index, sourceFilter)
    ));
    for (const page of batch) {
      if (page.status === 'rejected') throw page.reason;
      if (!page.value.length) return;
      yield page.value;
    }
  }
}

let history;
function refreshHistory() {
  if (!history || history.expires < Date.now()) {
    const result = require('./history').watchedMovies().catch(error => {
      history = undefined;
      throw error;
    });
    history = { result, expires: Date.now() + 5000 };
  }
  return history.result;
}

async function getCatalog(id, skip, watched, selection) {
  const byYear = id === 'releaseYear';
  const year = byYear ? selection || String(currentYear) : undefined;
  const genre = byYear ? undefined : selection;
  const newest = id === 'year';
  const seen = new Set();
  const metas = [];
  let remaining = skip;
  const now = Date.now();
  for await (const page of catalogPages(id, year || genre)) {
    let fresh = 0;
    for (const { id, type, name, poster, releaseInfo, imdbRating, released, genres } of page) {
      if (!/^tt\d+$/.test(id) || type !== 'movie' || seen.has(id)) continue;
      seen.add(id);
      fresh++;
      if (watched.has(id) || Date.parse(released) > now) continue;
      if (year && String(releaseInfo) !== year) continue;
      if (genre && !genres?.includes(genre)) continue;
      if (!newest && remaining > 0) {
        remaining--;
        continue;
      }
      metas.push({ id, type, name, poster, releaseInfo, imdbRating, genres, released });
      if (!newest && metas.length === 100) break;
    }
    if ((!newest && metas.length === 100) || !fresh) break;
  }
  if (newest) {
    const date = movie => Date.parse(movie.released) || Date.parse(`${movie.releaseInfo}-01-01`) || 0;
    metas.sort((first, second) => date(second) - date(first) || first.id.localeCompare(second.id));
    return { metas: metas.slice(skip, skip + 100) };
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

function createHandler(loadHistory, basePath = '') {
  return async (request, response) => {
    const pathname = request.url.split('?')[0];
    if (basePath && !pathname.startsWith(basePath + '/')) {
      return reply(response, 404, { error: 'Unknown add-on URL' });
    }
    if (request.method === 'OPTIONS') return reply(response, 204);
    if (request.method !== 'GET') return reply(response, 405, { error: 'Use GET' });
    const routePath = pathname.slice(basePath.length);
    if (routePath === '/manifest.json') return reply(response, 200, manifest);
    const route = routePath.match(/^\/catalog\/movie\/(top|year|imdbRating|releaseYear)(?:\/([^/]+))?\.json$/);
    if (!route) return reply(response, 404, { error: 'Unknown add-on URL' });
    const extra = new URLSearchParams(route[2]);
    const offset = extra.get('skip') ?? '0';
    const skip = Number(offset);
    const genre = extra.get('genre');
    if (!/^\d+$/.test(offset) || !Number.isSafeInteger(skip)) {
      return reply(response, 400, { error: 'Invalid catalog offset' });
    }
    const options = route[1] === 'releaseYear' ? releaseYears : genres;
    if (genre && !options.includes(genre)) return reply(response, 400, { error: 'Unknown catalog filter' });
    try {
      return reply(response, 200, await getCatalog(route[1], skip, await loadHistory(), genre));
    } catch (error) {
      console.error(error.message);
      return reply(response, 503, { error: 'Could not load the movie catalog. Try refreshing Discover.' });
    }
  };
}

module.exports = { createHandler };

if (require.main === module && process.argv.includes('--check')) {
  (async () => {
    const watched = await require('./history').watchedMovies();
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
} else if (require.main === module) {
  http.createServer(createHandler(refreshHistory))
    .listen(port, '127.0.0.1', () => console.log(`Stremio add-on at http://127.0.0.1:${port}/manifest.json`));
}
