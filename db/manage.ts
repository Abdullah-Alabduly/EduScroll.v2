import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_LOCAL_DB_PATH, EduScrollStore } from '../server/store.js';

const command = process.argv[2] ?? 'inspect';
const dbPath = path.resolve(process.cwd(), process.env.SQLITE_DB_PATH || DEFAULT_LOCAL_DB_PATH);

const TABLES = [
  'users',
  'refresh_tokens',
  'study_sources',
  'study_sessions',
  'videos',
  'feed_recommendations',
  'user_video_feedback',
  'saved_videos',
  'discovery_query_cache',
  'provider_quota_ledger',
  'idempotency_keys',
  'user_preferences',
  'document_profiles',
  'video_embeddings',
  'video_interactions',
  'feed_sessions',
  'feed_mode_transitions',
] as const;

if (command === 'init') {
  const localStore = new EduScrollStore(dbPath);
  const info = localStore.ping();
  localStore.close();
  console.log(`Initialized local SQLite database (${info.version}) at ${info.path}`);
} else if (command === 'reset') {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to reset database when NODE_ENV=production.');
    process.exit(1);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const candidate = `${dbPath}${suffix}`;
    if (fs.existsSync(candidate)) {
      fs.unlinkSync(candidate);
    }
  }
  const localStore = new EduScrollStore(dbPath);
  const info = localStore.ping();
  localStore.close();
  console.log(`Reset local SQLite database (${info.version}) at ${info.path}`);
} else if (command === 'inspect') {
  if (!fs.existsSync(dbPath)) {
    console.log(`Local database does not exist yet at ${path.relative(process.cwd(), dbPath)}. Run: npm run db:init`);
    process.exit(0);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const versionRow = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
  console.log(`EduScroll Local DB: ${path.relative(process.cwd(), dbPath)} (SQLite ${versionRow.version})`);
  for (const table of TABLES) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number };
    console.log(`  - ${table}: ${row.count}`);
  }
  db.close();
} else {
  console.error(`Unknown command "${command}". Supported: init | inspect | reset`);
  process.exit(1);
}
