const { watchedMovies } = require('./history');

async function sync() {
  const { STREMIO_CLOUD_URL, SYNC_KEY } = process.env;
  if (!STREMIO_CLOUD_URL || !SYNC_KEY) throw new Error('Cloud sync environment is missing');
  const url = new URL('/sync', STREMIO_CLOUD_URL);
  if (url.protocol !== 'https:') throw new Error('Cloud sync requires HTTPS');
  const watched = await watchedMovies();
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${SYNC_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([...watched])
  });
  if (!response.ok) throw new Error(`Cloud sync failed with HTTP ${response.status}`);
  console.log(`Synced ${watched.size} watched movie IDs.`);
}

sync().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
