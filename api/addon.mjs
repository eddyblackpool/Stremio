import { timingSafeEqual } from 'node:crypto';
import { get, put } from '@vercel/blob';
import server from '../server.js';

const { ADDON_KEY, SYNC_KEY } = process.env;
const historyPath = 'watched-movies.json';

async function loadHistory() {
  const blob = await get(historyPath, { access: 'private', useCache: false });
  if (!blob?.stream) throw new Error('Watch history has not been synced');
  return new Set(await new Response(blob.stream).json());
}

function authorized(value) {
  if (!SYNC_KEY || !value) return false;
  const expected = Buffer.from(`Bearer ${SYNC_KEY}`);
  const actual = Buffer.from(value);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const handleCatalog = ADDON_KEY && server.createHandler(loadHistory, `/addon/${ADDON_KEY}`);

export default async function handler(request, response) {
  if (request.url.split('?')[0] !== '/sync' || request.method !== 'POST') {
    if (handleCatalog) return handleCatalog(request, response);
    return response.status(503).end();
  }
  if (!authorized(request.headers.authorization)) return response.status(401).end();
  const watched = request.body;
  if (!Array.isArray(watched) || watched.length > 100000 ||
      watched.some(id => typeof id !== 'string' || !/^tt\d+$/.test(id))) {
    return response.status(400).end();
  }
  try {
    await put(historyPath, JSON.stringify([...new Set(watched)]), {
      access: 'private',
      allowOverwrite: true,
      cacheControlMaxAge: 60,
      contentType: 'application/json'
    });
    return response.status(204).end();
  } catch {
    return response.status(503).end();
  }
}
