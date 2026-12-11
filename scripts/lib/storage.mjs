import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Load episodes JSON manifest or return an empty default structure.
 * @param {string} jsonPath
 * @returns {Promise<{ updatedAt: string, siteUrl: string, episodes: Array<object> }>}
 */
export async function loadEpisodes(jsonPath) {
  try {
    const raw = await fs.readFile(jsonPath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      updatedAt: parsed.updatedAt || '',
      siteUrl: parsed.siteUrl || '',
      episodes: Array.isArray(parsed.episodes) ? parsed.episodes : [],
    };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { updatedAt: '', siteUrl: '', episodes: [] };
    }
    throw err;
  }
}

/**
 * Insert or replace an episode by `id`, drop demo placeholders once a real episode
 * is added, sort newest-first, and trim to `maxEpisodes`.
 * @param {Array<object>} episodes
 * @param {object} newEpisode
 * @param {number} [maxEpisodes=15]
 * @returns {Array<object>}
 */
export function upsertEpisode(episodes, newEpisode, maxEpisodes = 15) {
  const existing = Array.isArray(episodes) ? episodes : [];
  const filtered = existing.filter((ep) => {
    if (ep.id === newEpisode.id) return false;
    if (!newEpisode.isDemo && ep.isDemo) return false;
    return true;
  });

  const merged = [newEpisode, ...filtered].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || ''))
  );

  return merged.slice(0, Math.max(1, maxEpisodes));
}

/**
 * Save episodes manifest JSON atomically via formatted JSON.
 * @param {string} jsonPath
 * @param {{ updatedAt: string, siteUrl: string, episodes: Array<object> }} payload
 */
export async function saveEpisodes(jsonPath, payload) {
  await fs.mkdir(path.dirname(jsonPath), { recursive: true });
  await fs.writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * Remove audio files in `episodesDir` no longer referenced by `keptEpisodes`.
 * @param {string} episodesDir
 * @param {Array<object>} keptEpisodes
 * @returns {Promise<string[]>} Removed filenames
 */
export async function pruneOldAudioFiles(episodesDir, keptEpisodes) {
  const keptFiles = new Set(
    (keptEpisodes || [])
      .flatMap((ep) => [ep?.audioUrl, ep?.deepAudioUrl])
      .map((url) => (url ? path.posix.basename(url) : ''))
      .filter(Boolean)
  );

  let entries;
  try {
    entries = await fs.readdir(episodesDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  const removed = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === '.gitkeep') continue;
    if (!keptFiles.has(entry.name)) {
      await fs.unlink(path.join(episodesDir, entry.name)).catch(() => {});
      removed.push(entry.name);
    }
  }
  return removed;
}
