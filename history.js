const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ClassicLevel } = require('classic-level');

const storage = process.env.STREMIO_STORAGE || path.join(
  process.env.LOCALAPPDATA, 'Programs', 'Stremio', 'stremio-shell-ng.exe.WebView2',
  'EBWebView', 'Default', 'Local Storage', 'leveldb'
);
const origin = '_https://web.stremio.com\0\x01';

async function readSnapshot() {
  const snapshot = await fs.mkdtemp(path.join(os.tmpdir(), 'stremio-unwatched-'));
  try {
    const files = await fs.readdir(storage);
    const current = await fs.readFile(path.join(storage, 'CURRENT'), 'utf8');
    const manifest = current.trim();
    if (!/^MANIFEST-\d+$/.test(manifest)) throw new Error('Invalid Stremio database manifest');
    await Promise.allSettled(
      files.filter(name => /^\d+\.(ldb|log|sst)$/.test(name))
        .map(name => fs.copyFile(path.join(storage, name), path.join(snapshot, name)))
    );
    await fs.copyFile(path.join(storage, manifest), path.join(snapshot, manifest));
    if (current !== await fs.readFile(path.join(storage, 'CURRENT'), 'utf8')) {
      throw new Error('Stremio changed its database during the read');
    }
    await fs.writeFile(path.join(snapshot, 'CURRENT'), current);
    const db = new ClassicLevel(snapshot, { createIfMissing: false, valueEncoding: 'buffer' });
    try {
      return await db.getMany(['library', 'library_recent'].map(key => origin + key));
    } finally {
      await db.close();
    }
  } finally {
    await fs.rm(snapshot, { recursive: true, force: true });
  }
}

async function watchedMovies() {
  const values = await readSnapshot().catch(() => readSnapshot());
  const libraries = values.filter(Boolean).map(value => {
    if (value[0] > 1) throw new Error('Unknown Stremio library encoding');
    return JSON.parse(value.subarray(1).toString(value[0] === 0 ? 'utf16le' : 'latin1'));
  });
  if (!libraries.length || libraries.some(library => !library.items || library.uid !== libraries[0].uid)) {
    throw new Error('Open Stremio and let your library sync before loading this catalog');
  }
  const items = Object.assign({}, ...libraries.map(library => library.items));
  return new Set(Object.entries(items).filter(([id, item]) =>
    /^tt\d+$/.test(id) && item.type === 'movie' && item.state?.timesWatched > 0
  ).map(([id]) => id));
}

module.exports = { watchedMovies };
