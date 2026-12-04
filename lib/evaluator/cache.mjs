import { parseEvaluatorReference } from './input.mjs';

export const FRESH_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * FRESH_MS;

const stmt = (db, sql, ...values) => db.prepare(sql).bind(...values);

export async function pruneEvaluatorCache(db, now) {
  const cutoff = now - RETENTION_MS;
  await db.batch([
    stmt(db, 'DELETE FROM evaluator_aliases WHERE verified_at<=?', cutoff),
    stmt(db, 'DELETE FROM evaluator_cache WHERE fetched_at<=?', cutoff),
  ]);
}

export async function lookupSample(db, source, ref, now) {
  const cutoff = now - RETENTION_MS;
  const row = ref.kind === 'channel'
    ? await stmt(db, 'SELECT snapshot_json,fetched_at,fetched_at AS verified_at FROM evaluator_cache WHERE source=? AND channel_id=? AND fetched_at>?', source, ref.value, cutoff).first()
    : await stmt(db, 'SELECT c.snapshot_json,c.fetched_at,a.verified_at FROM evaluator_aliases a JOIN evaluator_cache c ON c.source=a.source AND c.channel_id=a.channel_id WHERE a.source=? AND a.alias_key=? AND c.fetched_at>? AND a.verified_at>?', source, ref.key, cutoff, cutoff).first();
  if (!row) return null;
  const snapshot = JSON.parse(row.snapshot_json);
  return { snapshot, fresh: now - Math.min(row.fetched_at, row.verified_at) < FRESH_MS };
}

function aliasKeys(ref, sample) {
  const keys = new Set([ref.key]);
  if (sample.channel.handle) {
    try { keys.add(parseEvaluatorReference(sample.channel.handle).key); } catch { /* malformed optional handle */ }
  }
  for (const video of sample.videos) {
    if (video.available) keys.add('video:' + video.id);
  }
  return [...keys];
}

export async function storeSample(db, source, ref, sample) {
  const fetchedAt = Date.parse(sample.fetchedAt);
  const channelId = sample.channel.id;
  const aliasWrite = 'INSERT INTO evaluator_aliases(source,alias_key,channel_id,verified_at) VALUES(?,?,?,?) ON CONFLICT(source,alias_key) DO UPDATE SET channel_id=excluded.channel_id,verified_at=excluded.verified_at WHERE excluded.verified_at>=evaluator_aliases.verified_at';
  await db.batch([
    stmt(db, 'INSERT INTO evaluator_cache(source,channel_id,snapshot_json,fetched_at) VALUES(?,?,?,?) ON CONFLICT(source,channel_id) DO UPDATE SET snapshot_json=excluded.snapshot_json,fetched_at=excluded.fetched_at WHERE excluded.fetched_at>=evaluator_cache.fetched_at', source, channelId, JSON.stringify(sample), fetchedAt),
    ...aliasKeys(ref, sample).map(key => stmt(db, aliasWrite, source, key, channelId, fetchedAt)),
  ]);
}
