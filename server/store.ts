import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type {
  CanonicalVideo,
  ContentLanguage,
  FeedbackReaction,
  Locale,
  SamplePreset,
  SessionStatus,
  SourceAnalysis,
  SourceType,
  UserProfile,
  UserVideoFeedbackRecord,
  ViewerState,
} from '../src/shared/contracts.ts';
import { uuidv7 } from '../src/shared/contracts.ts';
import { resolveVideoIsVertical } from '../src/shared/video-orientation.ts';
import type {
  SequentialCurationConfig,
  SequentialSessionPlan,
} from '../src/shared/sequential-curation.ts';
import {
  createDefaultUserPreferences,
  createInitialFeedSessionState,
  type DocumentProfile,
  type FeedMode,
  type FeedModeTransitionRecord,
  type FeedSessionState,
  type FeedTransitionReason,
  type RecommendationEventType,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  type StoredVideoInteraction,
  type UpdateUserPreferencesInput,
  type UserPreferenceProfile,
} from '../src/shared/recommendation/index.ts';

export interface StoredUser extends UserProfile {
  passwordHash: string;
  passwordSalt: string;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  revokedAt: string | null;
  replacedByTokenId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface StoredSource {
  id: string;
  userId: string;
  sourceType: SourceType;
  title: string;
  originalUrl: string | null;
  contentHash: string | null;
  extractedText: string | null;
  pages: string[] | null;
  extractedCharCount: number;
  pageCount: number | null;
  detectedLanguage: ContentLanguage;
  createdAt: string;
}

export interface StoredSession {
  id: string;
  userId: string;
  sourceId: string;
  status: SessionStatus;
  language: ContentLanguage;
  analysis: SourceAnalysis | null;
  curationConfig: SequentialCurationConfig | null;
  sequentialPlan: SequentialSessionPlan | null;
  fallbackTriggered: boolean;
  degradedReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  lastRefreshedAt: string | null;
}

export interface StoredRecommendation {
  id: string;
  sessionId: string;
  videoId: string;
  rankPosition: number;
  scoreBase: number;
  feedbackDelta: number;
  scoreFinal: number;
  relevanceScore: number;
  matchedConcept: string;
  reasonShort: string;
  isFallbackLanguage: boolean;
}

export interface StoredSavedVideo {
  id: string;
  userId: string;
  videoId: string;
  originSessionId: string | null;
  preservedSourceTitle: string;
  preservedTopicLabel: string;
  savedAt: string;
}

export interface QuotaLedgerEntry {
  dateKey: string; // YYYY-MM-DD UTC
  provider: string;
  usedUnits: number;
  dailyLimit: number;
}

export interface IdempotencyRecord {
  userId: string;
  key: string;
  statusCode: number;
  payload: unknown;
  expiresAt: string;
}

export const CURATED_SAMPLE_PRESETS: SamplePreset[] = [
  {
    id: 'preset-en-photosynthesis',
    slug: 'en-photosynthesis',
    language: 'en',
    title: 'Photosynthesis',
    subtitle: 'Light-dependent reactions, Calvin cycle, chlorophyll, and ATP synthesis',
    subjectArea: 'Biology',
    url: 'https://en.wikipedia.org/wiki/Photosynthesis',
    estimatedReadMinutes: 5,
  },
  {
    id: 'preset-en-binary-search',
    slug: 'en-binary-search',
    language: 'en',
    title: 'Binary Search Algorithm',
    subtitle: 'Divide-and-conquer logarithmic lookup in sorted arrays and complexity bounds',
    subjectArea: 'Computer Science',
    url: 'https://en.wikipedia.org/wiki/Binary_search',
    estimatedReadMinutes: 4,
  },
  {
    id: 'preset-ar-photosynthesis',
    slug: 'ar-photosynthesis',
    language: 'ar',
    title: 'التمثيل الضوئي',
    subtitle: 'التفاعلات الضوئية ودورة كالفن ودور الكلوروفيل في إنتاج الطاقة النباتية',
    subjectArea: 'الأحياء',
    url: 'https://ar.wikipedia.org/wiki/%D8%AA%D9%85%D8%AB%D9%8A%D9%84_%D8%B6%D9%88%D8%A6%D9%8A',
    estimatedReadMinutes: 5,
  },
  {
    id: 'preset-ar-algorithms',
    slug: 'ar-algorithms',
    language: 'ar',
    title: 'الخوارزميات',
    subtitle: 'مفهوم الخوارزمية وتحليل التعقيد الزمني وتصميم الحلول المنهجية للمشكلات',
    subjectArea: 'علوم الحاسوب',
    url: 'https://ar.wikipedia.org/wiki/%D8%AE%D9%88%D8%A7%D8%B1%D8%B2%D9%85%D9%8A%D8%A9',
    estimatedReadMinutes: 4,
  },
];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_LOCAL_DB_PATH = path.resolve(process.cwd(), 'db', 'eduscroll.dev.sqlite');
export const SCHEMA_SQL_PATH = path.resolve(__dirname, '..', 'db', 'schema.sql');

function loadSchemaSql(): string {
  return fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
}

type DbRow = Record<string, unknown>;

function mapUserRow(row: DbRow): StoredUser {
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: String(row.display_name),
    preferredLocale: row.preferred_locale as Locale,
    passwordHash: String(row.password_hash),
    passwordSalt: String(row.password_salt),
    createdAt: String(row.created_at),
  };
}

function mapRefreshTokenRow(row: DbRow): RefreshTokenRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    tokenHash: String(row.token_hash),
    familyId: String(row.family_id),
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    replacedByTokenId: row.replaced_by_token_id ? String(row.replaced_by_token_id) : null,
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
  };
}

function parseJsonSafe<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapSourceRow(row: DbRow): StoredSource {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    sourceType: row.source_type as SourceType,
    title: String(row.title),
    originalUrl: row.original_url ? String(row.original_url) : null,
    contentHash: row.content_hash ? String(row.content_hash) : null,
    extractedText: row.extracted_text ? String(row.extracted_text) : null,
    pages: parseJsonSafe<string[]>(row.pages_json),
    extractedCharCount: Number(row.extracted_char_count ?? 0),
    pageCount: row.page_count === null || row.page_count === undefined ? null : Number(row.page_count),
    detectedLanguage: row.detected_language as ContentLanguage,
    createdAt: String(row.created_at),
  };
}

function normalizeSequentialPlanVideos(
  plan: SequentialSessionPlan | null,
): SequentialSessionPlan | null {
  if (!plan || !Array.isArray(plan.items)) return plan;
  return {
    ...plan,
    items: plan.items.map((item) => {
      if (item.kind !== 'VIDEO_REEL') return item;
      const normalizeScored = <T extends { video: CanonicalVideo }>(scored: T): T => ({
        ...scored,
        video: {
          ...scored.video,
          isVertical:
            typeof scored.video.isVertical === 'boolean'
              ? scored.video.isVertical
              : resolveVideoIsVertical(scored.video),
        },
      });
      const nextByLang: typeof item.matchedVideosByLang = {};
      if (item.matchedVideosByLang) {
        for (const [lang, scored] of Object.entries(item.matchedVideosByLang)) {
          if (scored) {
            nextByLang[lang as keyof typeof nextByLang] = normalizeScored(scored);
          }
        }
      }
      return {
        ...item,
        primaryVideo: normalizeScored(item.primaryVideo),
        matchedVideosByLang: nextByLang,
      };
    }),
  };
}

function mapSessionRow(row: DbRow): StoredSession {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    sourceId: String(row.source_id),
    status: row.status as SessionStatus,
    language: row.language as ContentLanguage,
    analysis: parseJsonSafe<SourceAnalysis>(row.analysis_json),
    curationConfig: parseJsonSafe<SequentialCurationConfig>(row.curation_config_json),
    sequentialPlan: normalizeSequentialPlanVideos(
      parseJsonSafe<SequentialSessionPlan>(row.sequential_plan_json),
    ),
    fallbackTriggered: Boolean(row.fallback_triggered),
    degradedReason: row.degraded_reason ? String(row.degraded_reason) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastRefreshedAt: row.last_refreshed_at ? String(row.last_refreshed_at) : null,
  };
}

function mapVideoRow(row: DbRow): CanonicalVideo {
  const rawProvider = String(row.provider ?? 'YOUTUBE').toUpperCase();
  const provider: CanonicalVideo['provider'] =
    rawProvider === 'DAILYMOTION' ||
    rawProvider === 'PEERTUBE' ||
    rawProvider === 'WIKIMEDIA'
      ? rawProvider
      : 'YOUTUBE';
  const rawLang = String(row.language ?? 'en');
  const language: CanonicalVideo['language'] =
    rawLang === 'ar' || rawLang === 'ru' ? rawLang : 'en';
  const externalUrl = String(row.external_url);
  const embedUrl = row.embed_url ? String(row.embed_url) : undefined;
  const directVideoUrl = row.direct_video_url ? String(row.direct_video_url) : undefined;
  const title = String(row.title);
  const isVertical =
    Boolean(row.is_vertical) ||
    resolveVideoIsVertical({
      externalUrl,
      embedUrl,
      directVideoUrl,
      title,
    });
  return {
    id: String(row.id),
    provider,
    externalVideoId: String(row.external_video_id),
    title,
    description: String(row.description),
    channelId: String(row.channel_id),
    channelTitle: String(row.channel_title),
    thumbnailUrl: String(row.thumbnail_url),
    durationSeconds: Number(row.duration_seconds),
    language,
    publishedAt: String(row.published_at),
    viewCount: Number(row.view_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    defaultAudioLanguage: row.default_audio_language ? String(row.default_audio_language) : null,
    embeddable: Boolean(row.embeddable),
    externalUrl,
    ...(embedUrl ? { embedUrl } : {}),
    ...(directVideoUrl ? { directVideoUrl } : {}),
    isVertical,
    cachedAt: String(row.cached_at),
  };
}

function mapRecommendationRow(row: DbRow): StoredRecommendation {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    videoId: String(row.video_id),
    rankPosition: Number(row.rank_position),
    scoreBase: Number(row.score_base),
    feedbackDelta: Number(row.feedback_delta),
    scoreFinal: Number(row.score_final),
    relevanceScore: Number(row.relevance_score),
    matchedConcept: String(row.matched_concept),
    reasonShort: String(row.reason_short),
    isFallbackLanguage: Boolean(row.is_fallback_language),
  };
}

function mapFeedbackRow(row: DbRow): UserVideoFeedbackRecord {
  return {
    userId: String(row.user_id),
    videoId: String(row.video_id),
    channelId: String(row.channel_id),
    durationSeconds: Number(row.duration_seconds),
    reaction: row.reaction as FeedbackReaction,
    isCompleted: Boolean(row.is_completed),
    watchCount: Number(row.watch_count ?? 0),
    skipCount: Number(row.skip_count ?? 0),
    updatedAt: String(row.updated_at),
  };
}

function mapSavedVideoRow(row: DbRow): StoredSavedVideo {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    videoId: String(row.video_id),
    originSessionId: row.origin_session_id ? String(row.origin_session_id) : null,
    preservedSourceTitle: String(row.preserved_source_title),
    preservedTopicLabel: String(row.preserved_topic_label),
    savedAt: String(row.saved_at),
  };
}

/**
 * Relational SQLite development store (node:sqlite) enforcing Stage 05 foreign keys,
 * DEC-009 ON DELETE SET NULL saved-video survival, DEC-027 single-row feedback,
 * DEC-029 quota ledger, and DEC-035 idempotency keys using 100% parameterized queries.
 */
export class EduScrollStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;
  private txDepth = 0;

  constructor(
    filePath: string | null = process.env.SQLITE_DB_PATH
      ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH)
      : DEFAULT_LOCAL_DB_PATH,
  ) {
    if (!filePath || filePath === ':memory:') {
      this.dbPath = ':memory:';
      this.db = new DatabaseSync(':memory:');
    } else {
      try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        this.dbPath = filePath;
        this.db = new DatabaseSync(filePath);
        this.db.exec('PRAGMA journal_mode = WAL;');
      } catch {
        const fallbackPath = '/tmp/eduscroll.sqlite';
        try {
          this.dbPath = fallbackPath;
          this.db = new DatabaseSync(fallbackPath);
          this.db.exec('PRAGMA journal_mode = WAL;');
        } catch {
          this.dbPath = ':memory:';
          this.db = new DatabaseSync(':memory:');
        }
      }
    }
    // Enforce multi-user SQLite concurrency & integrity PRAGMAs on every connection
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA temp_store = MEMORY;');

    this.db.exec(loadSchemaSql());
    this.ensureColumn('study_sources', 'pages_json', 'TEXT');
    this.ensureColumn('study_sessions', 'curation_config_json', 'TEXT');
    this.ensureColumn('study_sessions', 'sequential_plan_json', 'TEXT');
    this.ensureColumn('videos', 'like_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('videos', 'default_audio_language', 'TEXT');
    this.ensureColumn('videos', 'embed_url', 'TEXT');
    this.ensureColumn('videos', 'direct_video_url', 'TEXT');
    this.ensureColumn('videos', 'is_vertical', 'INTEGER NOT NULL DEFAULT 0');
    this.migrateQuotaLedgerForMultiKey();
    this.ensureColumn('provider_quota_ledger', 'key_fingerprint', 'TEXT');
    this.migrateVideosForMultiProvider();
    this.ensureColumn('videos', 'is_vertical', 'INTEGER NOT NULL DEFAULT 0');
    this.migrateDiscoveryCacheForMultiProvider();
  }

  private migrateQuotaLedgerForMultiKey(): void {
    const row = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'provider_quota_ledger'")
      .get() as DbRow | undefined;
    const ddl = String(row?.sql ?? '');
    if (ddl.includes("IN ('YOUTUBE')")) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS provider_quota_ledger_v2 (
          date_key TEXT NOT NULL,
          provider TEXT NOT NULL CHECK (provider LIKE 'YOUTUBE%'),
          used_units INTEGER NOT NULL DEFAULT 0,
          daily_limit INTEGER NOT NULL DEFAULT 10000,
          PRIMARY KEY (date_key, provider)
        );
        INSERT OR IGNORE INTO provider_quota_ledger_v2 (date_key, provider, used_units, daily_limit)
        SELECT date_key, provider, used_units, daily_limit FROM provider_quota_ledger;
        DROP TABLE provider_quota_ledger;
        ALTER TABLE provider_quota_ledger_v2 RENAME TO provider_quota_ledger;
      `);
    }
  }

  private migrateVideosForMultiProvider(): void {
    const row = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'videos'")
      .get() as DbRow | undefined;
    const ddl = String(row?.sql ?? '');
    if (ddl.includes("IN ('YOUTUBE')") || !ddl.includes("'DAILYMOTION'")) {
      this.db.exec('PRAGMA foreign_keys = OFF;');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS videos_v2 (
            id TEXT PRIMARY KEY,
            provider TEXT NOT NULL CHECK (provider IN ('YOUTUBE', 'DAILYMOTION', 'PEERTUBE', 'WIKIMEDIA')),
            external_video_id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            channel_id TEXT NOT NULL,
            channel_title TEXT NOT NULL,
            thumbnail_url TEXT NOT NULL,
            duration_seconds INTEGER NOT NULL,
            language TEXT NOT NULL CHECK (language IN ('en', 'ar', 'ru')),
            published_at TEXT NOT NULL,
            view_count INTEGER NOT NULL DEFAULT 0,
            like_count INTEGER NOT NULL DEFAULT 0,
            default_audio_language TEXT,
            embeddable INTEGER NOT NULL DEFAULT 1,
            external_url TEXT NOT NULL,
            embed_url TEXT,
            direct_video_url TEXT,
            cached_at TEXT NOT NULL,
            UNIQUE(provider, external_video_id)
          );
          INSERT OR IGNORE INTO videos_v2
            (id, provider, external_video_id, title, description, channel_id, channel_title,
             thumbnail_url, duration_seconds, language, published_at, view_count, like_count,
             default_audio_language, embeddable, external_url, embed_url, direct_video_url, cached_at)
          SELECT id, provider, external_video_id, title, description, channel_id, channel_title,
                 thumbnail_url, duration_seconds, language, published_at, view_count, like_count,
                 default_audio_language, embeddable, external_url, embed_url, direct_video_url, cached_at
          FROM videos;
          DROP TABLE videos;
          ALTER TABLE videos_v2 RENAME TO videos;
        `);
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  }

  private migrateDiscoveryCacheForMultiProvider(): void {
    const row = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'discovery_query_cache'")
      .get() as DbRow | undefined;
    const ddl = String(row?.sql ?? '');
    if (ddl.includes("IN ('YOUTUBE')") || !ddl.includes("'MULTI'")) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS discovery_query_cache_v2 (
          cache_key TEXT PRIMARY KEY,
          provider TEXT NOT NULL CHECK (provider IN ('YOUTUBE', 'DAILYMOTION', 'PEERTUBE', 'WIKIMEDIA', 'MULTI')),
          normalized_query TEXT NOT NULL,
          language TEXT NOT NULL CHECK (language IN ('en', 'ar', 'ru')),
          video_ids_json TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT OR IGNORE INTO discovery_query_cache_v2
          (cache_key, provider, normalized_query, language, video_ids_json, expires_at, created_at)
        SELECT cache_key, provider, normalized_query, language, video_ids_json, expires_at, created_at
        FROM discovery_query_cache;
        DROP TABLE discovery_query_cache;
        ALTER TABLE discovery_query_cache_v2 RENAME TO discovery_query_cache;
      `);
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as DbRow[];
    const exists = rows.some((r) => String(r.name) === column);
    if (!exists) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  ping(): { engine: 'sqlite'; version: string; path: string } {
    const row = this.db.prepare('SELECT sqlite_version() AS version').get() as DbRow;
    let displayPath = ':memory:';
    if (this.dbPath !== ':memory:') {
      const rel = path.relative(process.cwd(), this.dbPath);
      displayPath = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : path.basename(this.dbPath);
    }
    return {
      engine: 'sqlite',
      version: String(row.version),
      path: displayPath,
    };
  }

  checkReadiness(): boolean {
    try {
      const row = this.db.prepare('SELECT 1 AS ok').get() as DbRow | undefined;
      return Number(row?.ok) === 1;
    } catch {
      return false;
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore already-closed handle during shutdown
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      this.txDepth += 1;
      try {
        return fn();
      } finally {
        this.txDepth -= 1;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction already aborted
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  // ---- Identity (MOD-002) ----

  findUserByEmail(email: string): StoredUser | undefined {
    const normalized = email.trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(normalized) as
      | DbRow
      | undefined;
    return row ? mapUserRow(row) : undefined;
  }

  findUserById(userId: string): StoredUser | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | DbRow
      | undefined;
    return row ? mapUserRow(row) : undefined;
  }

  createUser(input: {
    email: string;
    displayName: string;
    preferredLocale: Locale;
    passwordHash: string;
    passwordSalt: string;
  }): StoredUser {
    const user: StoredUser = {
      id: uuidv7(),
      email: input.email.trim().toLowerCase(),
      displayName: input.displayName.trim(),
      preferredLocale: input.preferredLocale,
      passwordHash: input.passwordHash,
      passwordSalt: input.passwordSalt,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO users (id, email, display_name, preferred_locale, password_hash, password_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user.id,
        user.email,
        user.displayName,
        user.preferredLocale,
        user.passwordHash,
        user.passwordSalt,
        user.createdAt,
      );
    return user;
  }

  /**
   * Provisions or links an externally authenticated user (e.g., Firebase Auth UID)
   * in SQLite `users` so all existing relational foreign keys work seamlessly.
   */
  upsertExternalUser(input: {
    id: string;
    email: string;
    displayName: string;
    preferredLocale: Locale;
    passwordHash: string;
    passwordSalt: string;
  }): StoredUser {
    return this.runInTransaction(() => {
      const normalizedId = input.id.trim();
      const normalizedEmail = input.email.trim().toLowerCase();
      const byId = this.findUserById(normalizedId);
      if (byId) {
        const nextName = input.displayName.trim() || byId.displayName;
        if (nextName !== byId.displayName) {
          return this.updateUser(byId.id, { displayName: nextName }) ?? byId;
        }
        return byId;
      }

      if (normalizedEmail) {
        const byEmail = this.findUserByEmail(normalizedEmail);
        if (byEmail) {
          const nextName = input.displayName.trim() || byEmail.displayName;
          if (nextName !== byEmail.displayName) {
            return this.updateUser(byEmail.id, { displayName: nextName }) ?? byEmail;
          }
          return byEmail;
        }
      }

      const user: StoredUser = {
        id: normalizedId,
        email: normalizedEmail || `${normalizedId}@firebase.local`,
        displayName: input.displayName.trim() || 'Learner',
        preferredLocale: input.preferredLocale,
        passwordHash: input.passwordHash,
        passwordSalt: input.passwordSalt,
        createdAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `INSERT INTO users (id, email, display_name, preferred_locale, password_hash, password_salt, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          user.id,
          user.email,
          user.displayName,
          user.preferredLocale,
          user.passwordHash,
          user.passwordSalt,
          user.createdAt,
        );
      return user;
    });
  }

  updateUser(
    userId: string,
    patch: Partial<Pick<StoredUser, 'displayName' | 'preferredLocale' | 'passwordHash' | 'passwordSalt'>>,
  ): StoredUser | null {
    return this.runInTransaction(() => {
      const current = this.findUserById(userId);
      if (!current) return null;
      const next: StoredUser = {
        ...current,
        displayName: patch.displayName !== undefined ? patch.displayName.trim() : current.displayName,
        preferredLocale: patch.preferredLocale ?? current.preferredLocale,
        passwordHash: patch.passwordHash ?? current.passwordHash,
        passwordSalt: patch.passwordSalt ?? current.passwordSalt,
      };
      this.db
        .prepare(
          `UPDATE users
           SET display_name = ?, preferred_locale = ?, password_hash = ?, password_salt = ?
           WHERE id = ?`,
        )
        .run(next.displayName, next.preferredLocale, next.passwordHash, next.passwordSalt, userId);
      return next;
    });
  }

  createRefreshToken(record: Omit<RefreshTokenRecord, 'id' | 'createdAt'>): RefreshTokenRecord {
    const created: RefreshTokenRecord = {
      ...record,
      id: uuidv7(),
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, revoked_at, replaced_by_token_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.id,
        created.userId,
        created.tokenHash,
        created.familyId,
        created.revokedAt,
        created.replacedByTokenId,
        created.expiresAt,
        created.createdAt,
      );
    return created;
  }

  findRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?')
      .get(tokenHash) as DbRow | undefined;
    return row ? mapRefreshTokenRow(row) : undefined;
  }

  revokeRefreshToken(tokenId: string, replacedByTokenId: string | null = null): void {
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ?, replaced_by_token_id = ? WHERE id = ?')
      .run(new Date().toISOString(), replacedByTokenId, tokenId);
  }

  /**
   * Atomically creates a replacement refresh token and revokes the previous token in one transaction.
   */
  rotateRefreshToken(
    previousTokenId: string,
    nextRecord: Omit<RefreshTokenRecord, 'id' | 'createdAt'>,
  ): RefreshTokenRecord {
    return this.runInTransaction(() => {
      const created = this.createRefreshToken(nextRecord);
      this.revokeRefreshToken(previousTokenId, created.id);
      return created;
    });
  }

  revokeTokenFamily(familyId: string): void {
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), familyId);
  }

  revokeAllUserTokens(userId: string): void {
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), userId);
  }

  // ---- Idempotency (DEC-035) ----

  getIdempotencyRecord(userId: string, key: string, nowMs: number = Date.now()): IdempotencyRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM idempotency_keys WHERE user_id = ? AND key = ?')
      .get(userId, key) as DbRow | undefined;
    if (!row) return undefined;
    const expiresAt = String(row.expires_at);
    if (Date.parse(expiresAt) <= nowMs) {
      this.db
        .prepare('DELETE FROM idempotency_keys WHERE user_id = ? AND key = ?')
        .run(userId, key);
      return undefined;
    }
    return {
      userId: String(row.user_id),
      key: String(row.key),
      statusCode: Number(row.status_code),
      payload: JSON.parse(String(row.payload_json)),
      expiresAt,
    };
  }

  saveIdempotencyRecord(userId: string, key: string, statusCode: number, payload: unknown): void {
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (user_id, key, status_code, payload_json, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, key) DO UPDATE SET
           status_code = excluded.status_code,
           payload_json = excluded.payload_json,
           expires_at = excluded.expires_at`,
      )
      .run(userId, key, statusCode, JSON.stringify(payload), expiresAt);
  }

  // ---- Sources & Sessions (MOD-003, MOD-007) ----

  createSourceAndSession(input: {
    userId: string;
    sourceType: SourceType;
    title: string;
    originalUrl: string | null;
    contentHash?: string | null;
    extractedText?: string | null;
    pages?: string[] | null;
    extractedCharCount?: number;
    pageCount?: number | null;
    detectedLanguage?: ContentLanguage;
    curationConfig?: SequentialCurationConfig | null;
    initialStatus?: SessionStatus;
  }): { source: StoredSource; session: StoredSession } {
    return this.runInTransaction(() => {
      const now = new Date().toISOString();
      const source: StoredSource = {
        id: uuidv7(),
        userId: input.userId,
        sourceType: input.sourceType,
        title: input.title.trim() || 'Untitled Study Source',
        originalUrl: input.originalUrl,
        contentHash: input.contentHash ?? null,
        extractedText: input.extractedText ?? null,
        pages: input.pages ?? null,
        extractedCharCount: input.extractedCharCount ?? 0,
        pageCount: input.pageCount ?? null,
        detectedLanguage: input.detectedLanguage ?? 'en',
        createdAt: now,
      };
      const session: StoredSession = {
        id: uuidv7(),
        userId: input.userId,
        sourceId: source.id,
        status: input.initialStatus ?? 'QUEUED',
        language: source.detectedLanguage,
        analysis: null,
        curationConfig: input.curationConfig ?? null,
        sequentialPlan: null,
        fallbackTriggered: false,
        degradedReason: null,
        errorCode: null,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        lastRefreshedAt: null,
      };

      this.db
        .prepare(
          `INSERT INTO study_sources
           (id, user_id, source_type, title, original_url, content_hash, extracted_text, pages_json, extracted_char_count, page_count, detected_language, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          source.id,
          source.userId,
          source.sourceType,
          source.title,
          source.originalUrl,
          source.contentHash,
          source.extractedText,
          source.pages ? JSON.stringify(source.pages) : null,
          source.extractedCharCount,
          source.pageCount,
          source.detectedLanguage,
          source.createdAt,
        );

      this.db
        .prepare(
          `INSERT INTO study_sessions
           (id, user_id, source_id, status, language, analysis_json, curation_config_json, sequential_plan_json, fallback_triggered, degraded_reason, error_code, error_message, created_at, updated_at, last_refreshed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          session.id,
          session.userId,
          session.sourceId,
          session.status,
          session.language,
          null,
          session.curationConfig ? JSON.stringify(session.curationConfig) : null,
          null,
          0,
          null,
          null,
          null,
          session.createdAt,
          session.updatedAt,
          null,
        );

      return { source, session };
    });
  }

  getSourceForUser(userId: string, sourceId: string): StoredSource | undefined {
    const row = this.db
      .prepare('SELECT * FROM study_sources WHERE id = ? AND user_id = ?')
      .get(sourceId, userId) as DbRow | undefined;
    return row ? mapSourceRow(row) : undefined;
  }

  getSourceById(sourceId: string): StoredSource | undefined {
    const row = this.db.prepare('SELECT * FROM study_sources WHERE id = ?').get(sourceId) as
      | DbRow
      | undefined;
    return row ? mapSourceRow(row) : undefined;
  }

  updateSource(sourceId: string, patch: Partial<StoredSource>): StoredSource | null {
    return this.runInTransaction(() => {
      const current = this.getSourceById(sourceId);
      if (!current) return null;
      const next: StoredSource = { ...current, ...patch, id: current.id };
      this.db
        .prepare(
          `UPDATE study_sources
           SET title = ?, original_url = ?, content_hash = ?, extracted_text = ?,
               pages_json = ?, extracted_char_count = ?, page_count = ?, detected_language = ?
           WHERE id = ?`,
        )
        .run(
          next.title,
          next.originalUrl,
          next.contentHash,
          next.extractedText,
          next.pages ? JSON.stringify(next.pages) : null,
          next.extractedCharCount,
          next.pageCount,
          next.detectedLanguage,
          sourceId,
        );
      return next;
    });
  }

  getSessionForUser(userId: string, sessionId: string): StoredSession | undefined {
    const row = this.db
      .prepare('SELECT * FROM study_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, userId) as DbRow | undefined;
    return row ? mapSessionRow(row) : undefined;
  }

  getSessionById(sessionId: string): StoredSession | undefined {
    const row = this.db.prepare('SELECT * FROM study_sessions WHERE id = ?').get(sessionId) as
      | DbRow
      | undefined;
    return row ? mapSessionRow(row) : undefined;
  }

  listSessionsForUser(userId: string): Array<{ session: StoredSession; source: StoredSource; recCount: number }> {
    const rows = this.db
      .prepare(
        `SELECT s.*,
                src.id AS src_id, src.user_id AS src_user_id, src.source_type AS src_source_type,
                src.title AS src_title, src.original_url AS src_original_url,
                src.content_hash AS src_content_hash, src.extracted_text AS src_extracted_text,
                src.pages_json AS src_pages_json,
                src.extracted_char_count AS src_extracted_char_count, src.page_count AS src_page_count,
                src.detected_language AS src_detected_language, src.created_at AS src_created_at,
                (SELECT COUNT(*) FROM feed_recommendations r WHERE r.session_id = s.id) AS rec_count
         FROM study_sessions s
         INNER JOIN study_sources src ON src.id = s.source_id
         WHERE s.user_id = ?
         ORDER BY s.created_at DESC`,
      )
      .all(userId) as DbRow[];

    return rows.map((row) => ({
      session: mapSessionRow(row),
      source: {
        id: String(row.src_id),
        userId: String(row.src_user_id),
        sourceType: row.src_source_type as SourceType,
        title: String(row.src_title),
        originalUrl: row.src_original_url ? String(row.src_original_url) : null,
        contentHash: row.src_content_hash ? String(row.src_content_hash) : null,
        extractedText: row.src_extracted_text ? String(row.src_extracted_text) : null,
        pages: parseJsonSafe<string[]>(row.src_pages_json),
        extractedCharCount: Number(row.src_extracted_char_count ?? 0),
        pageCount:
          row.src_page_count === null || row.src_page_count === undefined
            ? null
            : Number(row.src_page_count),
        detectedLanguage: row.src_detected_language as ContentLanguage,
        createdAt: String(row.src_created_at),
      },
      recCount: Number(row.rec_count ?? 0),
    }));
  }

  updateSession(sessionId: string, patch: Partial<StoredSession>): StoredSession | null {
    return this.runInTransaction(() => {
      const current = this.getSessionById(sessionId);
      if (!current) return null;
      const next: StoredSession = {
        ...current,
        ...patch,
        id: current.id,
        updatedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `UPDATE study_sessions
           SET status = ?, language = ?, analysis_json = ?, curation_config_json = ?,
               sequential_plan_json = ?, fallback_triggered = ?,
               degraded_reason = ?, error_code = ?, error_message = ?,
               updated_at = ?, last_refreshed_at = ?
           WHERE id = ?`,
        )
        .run(
          next.status,
          next.language,
          next.analysis ? JSON.stringify(next.analysis) : null,
          next.curationConfig ? JSON.stringify(next.curationConfig) : null,
          next.sequentialPlan ? JSON.stringify(next.sequentialPlan) : null,
          next.fallbackTriggered ? 1 : 0,
          next.degradedReason,
          next.errorCode,
          next.errorMessage,
          next.updatedAt,
          next.lastRefreshedAt,
          sessionId,
        );
      return next;
    });
  }

  /**
   * DEC-009 & DEC-024: Hard delete study_sources row — SQLite foreign keys automatically:
   * - CASCADE delete study_sessions and feed_recommendations
   * - SET NULL on saved_videos.origin_session_id while preserving canonical videos & snapshots!
   */
  deleteSessionAndSourceForUser(userId: string, sessionId: string): boolean {
    return this.runInTransaction(() => {
      const session = this.getSessionForUser(userId, sessionId);
      if (!session) return false;
      const info = this.db
        .prepare('DELETE FROM study_sources WHERE id = ? AND user_id = ?')
        .run(session.sourceId, userId);
      return Number(info.changes) > 0;
    });
  }

  // ---- Canonical Videos & Recommendations (DEC-025) ----

  upsertVideo(video: Omit<CanonicalVideo, 'id'> & { id?: string }): CanonicalVideo {
    return this.runInTransaction(() => {
      const existingRow = this.db
        .prepare('SELECT id FROM videos WHERE provider = ? AND external_video_id = ?')
        .get(video.provider, video.externalVideoId) as DbRow | undefined;

      const id = existingRow ? String(existingRow.id) : video.id ?? uuidv7();
      const likeCount = Number(video.likeCount ?? 0) || 0;
      const defaultAudioLanguage = video.defaultAudioLanguage ?? null;
      const embedUrl = video.embedUrl ?? null;
      const directVideoUrl = video.directVideoUrl ?? null;
      const isVertical =
        typeof video.isVertical === 'boolean'
          ? video.isVertical
          : resolveVideoIsVertical({
              externalUrl: video.externalUrl,
              embedUrl,
              directVideoUrl,
              title: video.title,
              width: video.width,
              height: video.height,
            });
      this.db
        .prepare(
          `INSERT INTO videos
           (id, provider, external_video_id, title, description, channel_id, channel_title, thumbnail_url,
            duration_seconds, language, published_at, view_count, like_count, default_audio_language,
            embeddable, external_url, embed_url, direct_video_url, is_vertical, cached_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(provider, external_video_id) DO UPDATE SET
             title = excluded.title,
             description = excluded.description,
             channel_id = excluded.channel_id,
             channel_title = excluded.channel_title,
             thumbnail_url = excluded.thumbnail_url,
             duration_seconds = excluded.duration_seconds,
             language = excluded.language,
             published_at = excluded.published_at,
             view_count = excluded.view_count,
             like_count = excluded.like_count,
             default_audio_language = excluded.default_audio_language,
             embeddable = excluded.embeddable,
             external_url = excluded.external_url,
             embed_url = excluded.embed_url,
             direct_video_url = excluded.direct_video_url,
             is_vertical = excluded.is_vertical,
             cached_at = excluded.cached_at`,
        )
        .run(
          id,
          video.provider,
          video.externalVideoId,
          video.title,
          video.description,
          video.channelId,
          video.channelTitle,
          video.thumbnailUrl,
          video.durationSeconds,
          video.language,
          video.publishedAt,
          video.viewCount,
          likeCount,
          defaultAudioLanguage,
          video.embeddable ? 1 : 0,
          video.externalUrl,
          embedUrl,
          directVideoUrl,
          isVertical ? 1 : 0,
          video.cachedAt,
        );

      return {
        ...video,
        id,
        likeCount,
        defaultAudioLanguage,
        ...(embedUrl ? { embedUrl } : {}),
        ...(directVideoUrl ? { directVideoUrl } : {}),
        isVertical,
      };
    });
  }

  getVideoById(videoId: string): CanonicalVideo | undefined {
    const row = this.db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId) as
      | DbRow
      | undefined;
    return row ? mapVideoRow(row) : undefined;
  }

  replaceSessionRecommendations(
    sessionId: string,
    items: Array<Omit<StoredRecommendation, 'id' | 'sessionId'>>,
  ): StoredRecommendation[] {
    return this.runInTransaction(() => {
      this.db.prepare('DELETE FROM feed_recommendations WHERE session_id = ?').run(sessionId);
      const insertStmt = this.db.prepare(
        `INSERT INTO feed_recommendations
         (id, session_id, video_id, rank_position, score_base, feedback_delta, score_final,
          relevance_score, matched_concept, reason_short, is_fallback_language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const created: StoredRecommendation[] = [];
      for (const item of items) {
        const rec: StoredRecommendation = { ...item, id: uuidv7(), sessionId };
        insertStmt.run(
          rec.id,
          rec.sessionId,
          rec.videoId,
          rec.rankPosition,
          rec.scoreBase,
          rec.feedbackDelta,
          rec.scoreFinal,
          rec.relevanceScore,
          rec.matchedConcept,
          rec.reasonShort,
          rec.isFallbackLanguage ? 1 : 0,
        );
        created.push(rec);
      }
      return created;
    });
  }

  appendSessionRecommendations(
    sessionId: string,
    items: Array<Omit<StoredRecommendation, 'id' | 'sessionId' | 'rankPosition'>>,
  ): StoredRecommendation[] {
    if (items.length === 0) return [];
    return this.runInTransaction(() => {
      const existingRows = this.db
        .prepare('SELECT video_id, rank_position FROM feed_recommendations WHERE session_id = ?')
        .all(sessionId) as DbRow[];

      const existingVideoIds = new Set<string>();
      let maxRank = 0;
      for (const row of existingRows) {
        existingVideoIds.add(String(row.video_id));
        const pos = Number(row.rank_position ?? 0);
        if (pos > maxRank) maxRank = pos;
      }

      const insertStmt = this.db.prepare(
        `INSERT INTO feed_recommendations
         (id, session_id, video_id, rank_position, score_base, feedback_delta, score_final,
          relevance_score, matched_concept, reason_short, is_fallback_language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const created: StoredRecommendation[] = [];
      for (const item of items) {
        if (existingVideoIds.has(item.videoId)) continue;
        existingVideoIds.add(item.videoId);
        maxRank += 1;
        const rec: StoredRecommendation = {
          ...item,
          id: uuidv7(),
          sessionId,
          rankPosition: maxRank,
        };
        insertStmt.run(
          rec.id,
          rec.sessionId,
          rec.videoId,
          rec.rankPosition,
          rec.scoreBase,
          rec.feedbackDelta,
          rec.scoreFinal,
          rec.relevanceScore,
          rec.matchedConcept,
          rec.reasonShort,
          rec.isFallbackLanguage ? 1 : 0,
        );
        created.push(rec);
      }

      if (created.length > 0) {
        this.db
          .prepare('UPDATE study_sessions SET updated_at = ? WHERE id = ?')
          .run(new Date().toISOString(), sessionId);
      }

      return created;
    });
  }

  listRecommendationsForSession(sessionId: string): StoredRecommendation[] {
    const rows = this.db
      .prepare('SELECT * FROM feed_recommendations WHERE session_id = ? ORDER BY rank_position ASC')
      .all(sessionId) as DbRow[];
    return rows.map(mapRecommendationRow);
  }

  // ---- Feedback (MOD-008, DEC-027) ----

  getUserFeedbackHistory(userId: string): UserVideoFeedbackRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM user_video_feedback WHERE user_id = ?')
      .all(userId) as DbRow[];
    return rows.map(mapFeedbackRow);
  }

  upsertFeedback(input: {
    userId: string;
    video: CanonicalVideo;
    reaction?: FeedbackReaction;
    isCompleted?: boolean;
    incrementWatch?: boolean;
    incrementSkip?: boolean;
  }): UserVideoFeedbackRecord {
    return this.runInTransaction(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM user_video_feedback WHERE user_id = ? AND video_id = ?')
        .get(input.userId, input.video.id) as DbRow | undefined;

      const existing = existingRow ? mapFeedbackRow(existingRow) : null;
      const next: UserVideoFeedbackRecord = {
        userId: input.userId,
        videoId: input.video.id,
        channelId: input.video.channelId,
        durationSeconds: input.video.durationSeconds,
        reaction: input.reaction !== undefined ? input.reaction : existing?.reaction ?? 'NONE',
        isCompleted:
          input.isCompleted !== undefined ? input.isCompleted : existing?.isCompleted ?? false,
        watchCount: (existing?.watchCount ?? 0) + (input.incrementWatch ? 1 : 0),
        skipCount: (existing?.skipCount ?? 0) + (input.incrementSkip ? 1 : 0),
        updatedAt: new Date().toISOString(),
      };

      this.db
        .prepare(
          `INSERT INTO user_video_feedback
           (user_id, video_id, channel_id, duration_seconds, reaction, is_completed, watch_count, skip_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, video_id) DO UPDATE SET
             reaction = excluded.reaction,
             is_completed = excluded.is_completed,
             watch_count = excluded.watch_count,
             skip_count = excluded.skip_count,
             updated_at = excluded.updated_at`,
        )
        .run(
          next.userId,
          next.videoId,
          next.channelId,
          next.durationSeconds,
          next.reaction,
          next.isCompleted ? 1 : 0,
          next.watchCount,
          next.skipCount,
          next.updatedAt,
        );

      return next;
    });
  }

  getViewerState(userId: string, videoId: string): ViewerState {
    const fbRow = this.db
      .prepare('SELECT * FROM user_video_feedback WHERE user_id = ? AND video_id = ?')
      .get(userId, videoId) as DbRow | undefined;
    const savedRow = this.db
      .prepare('SELECT 1 FROM saved_videos WHERE user_id = ? AND video_id = ?')
      .get(userId, videoId);
    const fb = fbRow ? mapFeedbackRow(fbRow) : null;
    return {
      isSaved: Boolean(savedRow),
      reaction: fb?.reaction ?? 'NONE',
      isCompleted: fb?.isCompleted ?? false,
      watchCount: fb?.watchCount ?? 0,
      skipCount: fb?.skipCount ?? 0,
    };
  }

  // ---- Saved Library (MOD-009, DEC-009) ----

  saveVideoForUser(input: {
    userId: string;
    videoId: string;
    originSessionId: string | null;
    preservedSourceTitle: string;
    preservedTopicLabel: string;
  }): StoredSavedVideo {
    return this.runInTransaction(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM saved_videos WHERE user_id = ? AND video_id = ?')
        .get(input.userId, input.videoId) as DbRow | undefined;
      if (existingRow) return mapSavedVideoRow(existingRow);

      const record: StoredSavedVideo = {
        id: uuidv7(),
        userId: input.userId,
        videoId: input.videoId,
        originSessionId: input.originSessionId,
        preservedSourceTitle: input.preservedSourceTitle,
        preservedTopicLabel: input.preservedTopicLabel,
        savedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `INSERT INTO saved_videos
           (id, user_id, video_id, origin_session_id, preserved_source_title, preserved_topic_label, saved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.id,
          record.userId,
          record.videoId,
          record.originSessionId,
          record.preservedSourceTitle,
          record.preservedTopicLabel,
          record.savedAt,
        );
      return record;
    });
  }

  unsaveVideoForUser(userId: string, videoId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM saved_videos WHERE user_id = ? AND video_id = ?')
      .run(userId, videoId);
    return Number(info.changes) > 0;
  }

  listSavedVideosForUser(userId: string): StoredSavedVideo[] {
    const rows = this.db
      .prepare('SELECT * FROM saved_videos WHERE user_id = ? ORDER BY saved_at DESC')
      .all(userId) as DbRow[];
    return rows.map(mapSavedVideoRow);
  }

  // ---- Discovery Cache & Quota Ledger (DEC-021, DEC-029) ----

  getCachedDiscovery(cacheKey: string, nowMs: number = Date.now()): CanonicalVideo[] | null {
    try {
      const row = this.db
        .prepare('SELECT * FROM discovery_query_cache WHERE cache_key = ?')
        .get(cacheKey) as DbRow | undefined;
      if (!row) return null;

      const expiresAtMs = Date.parse(String(row.expires_at ?? ''));
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
        this.db.prepare('DELETE FROM discovery_query_cache WHERE cache_key = ?').run(cacheKey);
        return null;
      }

      let parsedIds: unknown;
      try {
        parsedIds = JSON.parse(String(row.video_ids_json ?? ''));
      } catch {
        // Evict corrupted cache entry safely instead of crashing discovery
        this.db.prepare('DELETE FROM discovery_query_cache WHERE cache_key = ?').run(cacheKey);
        return null;
      }

      if (!Array.isArray(parsedIds)) {
        this.db.prepare('DELETE FROM discovery_query_cache WHERE cache_key = ?').run(cacheKey);
        return null;
      }

      const validIds = parsedIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      const resolved = validIds
        .map((id) => this.getVideoById(id))
        .filter((v): v is CanonicalVideo => Boolean(v));

      // If cache claimed videos existed but all referenced rows were purged/missing, treat as stale miss
      if (validIds.length > 0 && resolved.length === 0) {
        this.db.prepare('DELETE FROM discovery_query_cache WHERE cache_key = ?').run(cacheKey);
        return null;
      }

      return resolved;
    } catch {
      // Cache errors must never crash discovery
      return null;
    }
  }

  setCachedDiscovery(input: {
    cacheKey: string;
    normalizedQuery: string;
    language: 'en' | 'ar' | 'ru';
    videoIds: string[];
    ttlMs?: number;
  }): boolean {
    try {
      const safeKey = input.cacheKey.trim();
      if (!safeKey) return false;
      const ttl =
        typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
          ? input.ttlMs
          : 24 * 3600 * 1000;
      const now = Date.now();
      const uniqueIds = Array.from(
        new Set(input.videoIds.filter((id) => typeof id === 'string' && id.trim().length > 0)),
      );

      this.db
        .prepare(
          `INSERT INTO discovery_query_cache
           (cache_key, provider, normalized_query, language, video_ids_json, expires_at, created_at)
           VALUES (?, 'YOUTUBE', ?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             normalized_query = excluded.normalized_query,
             language = excluded.language,
             video_ids_json = excluded.video_ids_json,
             expires_at = excluded.expires_at,
             created_at = excluded.created_at`,
        )
        .run(
          safeKey,
          input.normalizedQuery,
          input.language,
          JSON.stringify(uniqueIds),
          new Date(now + ttl).toISOString(),
          new Date(now).toISOString(),
        );
      return true;
    } catch {
      return false;
    }
  }

  invalidateCachedDiscovery(cacheKeyOrPrefix: string, options?: { prefix?: boolean }): number {
    try {
      const safe = cacheKeyOrPrefix.trim();
      if (!safe) return 0;
      const info = options?.prefix
        ? this.db
            .prepare('DELETE FROM discovery_query_cache WHERE cache_key LIKE ?')
            .run(`${safe}%`)
        : this.db
            .prepare('DELETE FROM discovery_query_cache WHERE cache_key = ?')
            .run(safe);
      return Number(info.changes ?? 0);
    } catch {
      return 0;
    }
  }

  purgeExpiredDiscoveryCache(nowMs: number = Date.now()): number {
    try {
      const iso = new Date(nowMs).toISOString();
      const info = this.db
        .prepare('DELETE FROM discovery_query_cache WHERE expires_at <= ?')
        .run(iso);
      return Number(info.changes ?? 0);
    } catch {
      return 0;
    }
  }

  static getYouTubeProviderSlot(keyIndex: number): string {
    return keyIndex <= 0 ? 'YOUTUBE' : `YOUTUBE_${keyIndex + 1}`;
  }

  getQuotaEntry(
    dateKey: string = new Date().toISOString().slice(0, 10),
    dailyLimit = 10_000,
    provider: string = 'YOUTUBE',
  ): QuotaLedgerEntry {
    const row = this.db
      .prepare('SELECT * FROM provider_quota_ledger WHERE date_key = ? AND provider = ?')
      .get(dateKey, provider) as DbRow | undefined;
    if (row) {
      return {
        dateKey: String(row.date_key),
        provider: String(row.provider),
        usedUnits: Number(row.used_units),
        dailyLimit: Number(row.daily_limit),
      };
    }
    this.db
      .prepare(
        `INSERT INTO provider_quota_ledger (date_key, provider, used_units, daily_limit)
         VALUES (?, ?, 0, ?)`,
      )
      .run(dateKey, provider, dailyLimit);
    return { dateKey, provider, usedUnits: 0, dailyLimit };
  }

  recordQuotaUsage(
    units: number,
    dateKey: string = new Date().toISOString().slice(0, 10),
    provider: string = 'YOUTUBE',
  ): QuotaLedgerEntry {
    return this.runInTransaction(() => {
      const current = this.getQuotaEntry(dateKey, 10_000, provider);
      const nextUnits = current.usedUnits + units;
      this.db
        .prepare(
          'UPDATE provider_quota_ledger SET used_units = ? WHERE date_key = ? AND provider = ?',
        )
        .run(nextUnits, dateKey, provider);
      return { ...current, usedUnits: nextUnits };
    });
  }

  /**
   * Binds a non-reversible key fingerprint to a daily quota slot.
   * When the configured API key for a slot changes (or upgrades from a legacy row
   * with no fingerprint), resets `used_units` to 0 so a brand-new working API key
   * is never blocked by an old exhausted key's quota entry.
   */
  syncQuotaKeyFingerprint(
    provider: string,
    keyFingerprint: string,
    dateKey: string = new Date().toISOString().slice(0, 10),
    dailyLimit = 10_000,
  ): { rotated: boolean; entry: QuotaLedgerEntry } {
    return this.runInTransaction(() => {
      const safeFingerprint = keyFingerprint.trim();
      if (!safeFingerprint) {
        return { rotated: false, entry: this.getQuotaEntry(dateKey, dailyLimit, provider) };
      }

      const row = this.db
        .prepare('SELECT * FROM provider_quota_ledger WHERE date_key = ? AND provider = ?')
        .get(dateKey, provider) as DbRow | undefined;

      if (!row) {
        this.db
          .prepare(
            `INSERT INTO provider_quota_ledger (date_key, provider, used_units, daily_limit, key_fingerprint)
             VALUES (?, ?, 0, ?, ?)`,
          )
          .run(dateKey, provider, dailyLimit, safeFingerprint);
        return {
          rotated: false,
          entry: { dateKey, provider, usedUnits: 0, dailyLimit },
        };
      }

      const storedFingerprint =
        typeof row.key_fingerprint === 'string' && row.key_fingerprint.trim().length > 0
          ? row.key_fingerprint.trim()
          : null;

      if (storedFingerprint !== safeFingerprint) {
        this.db
          .prepare(
            `UPDATE provider_quota_ledger
             SET used_units = 0, key_fingerprint = ?
             WHERE date_key = ? AND provider = ?`,
          )
          .run(safeFingerprint, dateKey, provider);
        return {
          rotated: true,
          entry: {
            dateKey,
            provider,
            usedUnits: 0,
            dailyLimit: Number(row.daily_limit ?? dailyLimit),
          },
        };
      }

      return {
        rotated: false,
        entry: {
          dateKey: String(row.date_key),
          provider: String(row.provider),
          usedUnits: Number(row.used_units),
          dailyLimit: Number(row.daily_limit),
        },
      };
    });
  }

  markQuotaExhausted(
    dateKey: string = new Date().toISOString().slice(0, 10),
    provider: string = 'YOUTUBE',
  ): QuotaLedgerEntry {
    return this.runInTransaction(() => {
      const current = this.getQuotaEntry(dateKey, 10_000, provider);
      const exhaustedUnits = Math.max(current.usedUnits, current.dailyLimit);
      this.db
        .prepare(
          'UPDATE provider_quota_ledger SET used_units = ? WHERE date_key = ? AND provider = ?',
        )
        .run(exhaustedUnits, dateKey, provider);
      return { ...current, usedUnits: exhaustedUnits };
    });
  }

  getQuotaCircuitMode(
    dateKey: string = new Date().toISOString().slice(0, 10),
    provider: string = 'YOUTUBE',
  ): { mode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY'; usedUnits: number; dailyLimit: number } {
    const entry = this.getQuotaEntry(dateKey, 10_000, provider);
    const ratio = entry.usedUnits / Math.max(1, entry.dailyLimit);
    if (ratio >= 0.95) {
      return { mode: 'CACHE_ONLY', usedUnits: entry.usedUnits, dailyLimit: entry.dailyLimit };
    }
    if (ratio >= 0.8) {
      return { mode: 'CONSERVATION', usedUnits: entry.usedUnits, dailyLimit: entry.dailyLimit };
    }
    return { mode: 'NORMAL', usedUnits: entry.usedUnits, dailyLimit: entry.dailyLimit };
  }

  getAggregateQuotaCircuitMode(
    keyCount: number,
    dateKey: string = new Date().toISOString().slice(0, 10),
  ): {
    mode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY';
    usedUnits: number;
    dailyLimit: number;
    activeKeyIndex: number | null;
  } {
    const safeCount = Math.max(1, Math.floor(keyCount));
    let totalUsed = 0;
    let totalLimit = 0;
    let firstNormalIndex: number | null = null;
    let firstConservationIndex: number | null = null;

    for (let i = 0; i < safeCount; i++) {
      const slot = EduScrollStore.getYouTubeProviderSlot(i);
      const status = this.getQuotaCircuitMode(dateKey, slot);
      totalUsed += status.usedUnits;
      totalLimit += status.dailyLimit;
      if (status.mode === 'NORMAL' && firstNormalIndex === null) {
        firstNormalIndex = i;
      } else if (status.mode === 'CONSERVATION' && firstConservationIndex === null) {
        firstConservationIndex = i;
      }
    }

    if (firstNormalIndex !== null) {
      return {
        mode: 'NORMAL',
        usedUnits: totalUsed,
        dailyLimit: totalLimit,
        activeKeyIndex: firstNormalIndex,
      };
    }
    if (firstConservationIndex !== null) {
      return {
        mode: 'CONSERVATION',
        usedUnits: totalUsed,
        dailyLimit: totalLimit,
        activeKeyIndex: firstConservationIndex,
      };
    }
    return {
      mode: 'CACHE_ONLY',
      usedUnits: totalUsed,
      dailyLimit: totalLimit,
      activeKeyIndex: null,
    };
  }

  // ---- Advanced Recommendation Engine (User Preferences, Document Profiles, Embeddings, Interactions, Feed State) ----

  getUserPreferences(userId: string): UserPreferenceProfile {
    const user = this.findUserById(userId);
    const defaults = createDefaultUserPreferences(userId, user?.preferredLocale ?? 'en');
    const row = this.db
      .prepare('SELECT * FROM user_preferences WHERE user_id = ?')
      .get(userId) as DbRow | undefined;

    if (!row) return defaults;

    try {
      const contentPrefs = JSON.parse(String(row.content_prefs_json || '{}')) as Partial<
        UserPreferenceProfile['contentPreferences']
      >;
      const recSettings = JSON.parse(String(row.rec_settings_json || '{}')) as Partial<
        UserPreferenceProfile['recommendationSettings']
      >;
      return {
        userId,
        academicSpecialization: String(row.academic_specialization ?? ''),
        selectedInterests: JSON.parse(String(row.selected_interests_json || '[]')) as string[],
        preferredLearningTopics: JSON.parse(String(row.preferred_topics_json || '[]')) as string[],
        excludedTopics: JSON.parse(String(row.excluded_topics_json || '[]')) as string[],
        contentPreferences: {
          preferredLanguages:
            Array.isArray(contentPrefs.preferredLanguages) && contentPrefs.preferredLanguages.length > 0
              ? contentPrefs.preferredLanguages
              : defaults.contentPreferences.preferredLanguages,
          preferredDifficulty:
            contentPrefs.preferredDifficulty ?? defaults.contentPreferences.preferredDifficulty,
          maxDurationSeconds: Math.min(
            STRICT_MAX_VIDEO_DURATION_SECONDS,
            Math.max(15, Number(contentPrefs.maxDurationSeconds ?? STRICT_MAX_VIDEO_DURATION_SECONDS)),
          ),
        },
        recommendationSettings: {
          adaptiveFallbackEnabled:
            recSettings.adaptiveFallbackEnabled ?? defaults.recommendationSettings.adaptiveFallbackEnabled,
          diversityLevel: recSettings.diversityLevel ?? defaults.recommendationSettings.diversityLevel,
          excludeWatchedVideos:
            recSettings.excludeWatchedVideos ?? defaults.recommendationSettings.excludeWatchedVideos,
        },
        updatedAt: String(row.updated_at),
      };
    } catch {
      return defaults;
    }
  }

  upsertUserPreferences(userId: string, patch: UpdateUserPreferencesInput): UserPreferenceProfile {
    return this.runInTransaction(() => {
      const current = this.getUserPreferences(userId);
      const dedupeList = (items?: string[]) =>
        items
          ? Array.from(new Set(items.map((s) => s.trim()).filter(Boolean)))
          : undefined;

      const next: UserPreferenceProfile = {
        userId,
        academicSpecialization:
          patch.academicSpecialization !== undefined
            ? patch.academicSpecialization.trim()
            : current.academicSpecialization,
        selectedInterests: dedupeList(patch.selectedInterests) ?? current.selectedInterests,
        preferredLearningTopics:
          dedupeList(patch.preferredLearningTopics) ?? current.preferredLearningTopics,
        excludedTopics: dedupeList(patch.excludedTopics) ?? current.excludedTopics,
        contentPreferences: {
          preferredLanguages:
            patch.contentPreferences?.preferredLanguages ?? current.contentPreferences.preferredLanguages,
          preferredDifficulty:
            patch.contentPreferences?.preferredDifficulty ?? current.contentPreferences.preferredDifficulty,
          maxDurationSeconds: Math.min(
            STRICT_MAX_VIDEO_DURATION_SECONDS,
            Math.max(
              15,
              patch.contentPreferences?.maxDurationSeconds ??
                current.contentPreferences.maxDurationSeconds,
            ),
          ),
        },
        recommendationSettings: {
          adaptiveFallbackEnabled:
            patch.recommendationSettings?.adaptiveFallbackEnabled ??
            current.recommendationSettings.adaptiveFallbackEnabled,
          diversityLevel:
            patch.recommendationSettings?.diversityLevel ?? current.recommendationSettings.diversityLevel,
          excludeWatchedVideos:
            patch.recommendationSettings?.excludeWatchedVideos ??
            current.recommendationSettings.excludeWatchedVideos,
        },
        updatedAt: new Date().toISOString(),
      };

      this.db
        .prepare(
          `INSERT INTO user_preferences
           (user_id, academic_specialization, selected_interests_json, preferred_topics_json,
            excluded_topics_json, content_prefs_json, rec_settings_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             academic_specialization = excluded.academic_specialization,
             selected_interests_json = excluded.selected_interests_json,
             preferred_topics_json = excluded.preferred_topics_json,
             excluded_topics_json = excluded.excluded_topics_json,
             content_prefs_json = excluded.content_prefs_json,
             rec_settings_json = excluded.rec_settings_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          next.userId,
          next.academicSpecialization,
          JSON.stringify(next.selectedInterests),
          JSON.stringify(next.preferredLearningTopics),
          JSON.stringify(next.excludedTopics),
          JSON.stringify(next.contentPreferences),
          JSON.stringify(next.recommendationSettings),
          next.updatedAt,
        );

      return next;
    });
  }

  getDocumentProfileByHash(
    contentHash: string,
  ): { profile: DocumentProfile; analysis: SourceAnalysis | null } | undefined {
    const row = this.db
      .prepare('SELECT * FROM document_profiles WHERE content_hash = ?')
      .get(contentHash) as DbRow | undefined;
    if (!row) return undefined;

    const profile: DocumentProfile = {
      contentHash: String(row.content_hash),
      primaryTopic: String(row.primary_topic),
      topics: JSON.parse(String(row.topics_json || '[]')) as string[],
      subtopics: JSON.parse(String(row.subtopics_json || '[]')) as string[],
      concepts: JSON.parse(String(row.concepts_json || '[]')) as string[],
      keywords: JSON.parse(String(row.keywords_json || '[]')) as string[],
      prerequisites: JSON.parse(String(row.prerequisites_json || '[]')) as string[],
      language: row.language as ContentLanguage,
      confidence: Number(row.confidence ?? 0.88),
      embedding: row.embedding_json ? (JSON.parse(String(row.embedding_json)) as number[]) : null,
      embeddingModel: row.embedding_model ? String(row.embedding_model) : null,
      createdAt: String(row.created_at),
    };
    const analysis = row.analysis_json
      ? (JSON.parse(String(row.analysis_json)) as SourceAnalysis)
      : null;

    return { profile, analysis };
  }

  upsertDocumentProfile(
    profile: DocumentProfile,
    analysis: SourceAnalysis | null = null,
  ): DocumentProfile {
    const now = new Date().toISOString();
    const createdAt = profile.createdAt ?? now;
    this.db
      .prepare(
        `INSERT INTO document_profiles
         (content_hash, primary_topic, topics_json, subtopics_json, concepts_json, keywords_json,
          prerequisites_json, language, confidence, embedding_json, embedding_model, analysis_json,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(content_hash) DO UPDATE SET
           primary_topic = excluded.primary_topic,
           topics_json = excluded.topics_json,
           subtopics_json = excluded.subtopics_json,
           concepts_json = excluded.concepts_json,
           keywords_json = excluded.keywords_json,
           prerequisites_json = excluded.prerequisites_json,
           language = excluded.language,
           confidence = excluded.confidence,
           embedding_json = COALESCE(excluded.embedding_json, document_profiles.embedding_json),
           embedding_model = COALESCE(excluded.embedding_model, document_profiles.embedding_model),
           analysis_json = COALESCE(excluded.analysis_json, document_profiles.analysis_json),
           updated_at = excluded.updated_at`,
      )
      .run(
        profile.contentHash,
        profile.primaryTopic,
        JSON.stringify(profile.topics),
        JSON.stringify(profile.subtopics),
        JSON.stringify(profile.concepts),
        JSON.stringify(profile.keywords),
        JSON.stringify(profile.prerequisites),
        profile.language,
        profile.confidence,
        profile.embedding ? JSON.stringify(profile.embedding) : null,
        profile.embeddingModel ?? null,
        analysis ? JSON.stringify(analysis) : null,
        createdAt,
        now,
      );
    return { ...profile, createdAt };
  }

  getVideoEmbedding(videoId: string): { model: string; embedding: number[] } | null {
    const row = this.db
      .prepare('SELECT embedding_model, embedding_json FROM video_embeddings WHERE video_id = ?')
      .get(videoId) as DbRow | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(String(row.embedding_json)) as number[];
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      return { model: String(row.embedding_model), embedding: parsed };
    } catch {
      return null;
    }
  }

  getVideoEmbeddingsMap(videoIds: string[]): Map<string, number[]> {
    const map = new Map<string, number[]>();
    if (videoIds.length === 0) return map;
    const stmt = this.db.prepare(
      'SELECT embedding_json FROM video_embeddings WHERE video_id = ?',
    );
    for (const id of videoIds) {
      const row = stmt.get(id) as DbRow | undefined;
      if (!row) continue;
      try {
        const parsed = JSON.parse(String(row.embedding_json)) as number[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          map.set(id, parsed);
        }
      } catch {
        // ignore corrupted row
      }
    }
    return map;
  }

  upsertVideoEmbedding(videoId: string, model: string, embedding: number[]): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO video_embeddings (video_id, embedding_model, embedding_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(video_id) DO UPDATE SET
           embedding_model = excluded.embedding_model,
           embedding_json = excluded.embedding_json,
           updated_at = excluded.updated_at`,
      )
      .run(videoId, model, JSON.stringify(embedding), now);
  }

  recordVideoInteraction(input: {
    userId: string;
    videoId?: string | null;
    sessionId?: string | null;
    eventType: RecommendationEventType;
    watchSeconds?: number;
    metadata?: Record<string, string | number | boolean | null>;
  }): StoredVideoInteraction {
    return this.runInTransaction(() => {
      // Ensure FK safety if client passes stale/unknown videoId or sessionId
      const validVideoId =
        input.videoId && this.getVideoById(input.videoId) ? input.videoId : null;
      const validSessionId =
        input.sessionId && this.getSessionForUser(input.userId, input.sessionId)
          ? input.sessionId
          : null;

      const record: StoredVideoInteraction = {
        id: uuidv7(),
        userId: input.userId,
        videoId: validVideoId,
        sessionId: validSessionId,
        eventType: input.eventType,
        watchSeconds: Math.max(0, Number(input.watchSeconds ?? 0) || 0),
        metadata: input.metadata ?? {},
        createdAt: new Date().toISOString(),
      };

      this.db
        .prepare(
          `INSERT INTO video_interactions
           (id, user_id, video_id, session_id, event_type, watch_seconds, metadata_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.id,
          record.userId,
          record.videoId,
          record.sessionId,
          record.eventType,
          record.watchSeconds,
          JSON.stringify(record.metadata),
          record.createdAt,
        );

      return record;
    });
  }

  listVideoInteractions(userId: string, limit: number = 200): StoredVideoInteraction[] {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM video_interactions
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];

    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      videoId: row.video_id ? String(row.video_id) : null,
      sessionId: row.session_id ? String(row.session_id) : null,
      eventType: row.event_type as RecommendationEventType,
      watchSeconds: Number(row.watch_seconds ?? 0),
      metadata: row.metadata_json
        ? (JSON.parse(String(row.metadata_json)) as Record<string, string | number | boolean | null>)
        : {},
      createdAt: String(row.created_at),
    }));
  }

  getFeedSessionForUser(userId: string): FeedSessionState {
    const row = this.db
      .prepare('SELECT * FROM feed_sessions WHERE user_id = ?')
      .get(userId) as DbRow | undefined;

    if (row) {
      return {
        id: String(row.id),
        userId: String(row.user_id),
        activeDocumentSessionId: row.active_document_session_id
          ? String(row.active_document_session_id)
          : null,
        currentMode: row.current_mode as FeedMode,
        consecutiveLowBatches: Number(row.consecutive_low_batches ?? 0),
        lastTransitionAt: row.last_transition_at ? String(row.last_transition_at) : null,
        lastTransitionReason: row.last_transition_reason
          ? (String(row.last_transition_reason) as FeedTransitionReason)
          : null,
        lastNotifiedTransitionId: row.last_notified_transition_id
          ? String(row.last_notified_transition_id)
          : null,
        fallbackPreparedCount: Number(row.fallback_prepared_count ?? 0),
        updatedAt: String(row.updated_at),
      };
    }

    return this.runInTransaction(() => {
      const recheck = this.db
        .prepare('SELECT * FROM feed_sessions WHERE user_id = ?')
        .get(userId) as DbRow | undefined;
      if (recheck) {
        return {
          id: String(recheck.id),
          userId: String(recheck.user_id),
          activeDocumentSessionId: recheck.active_document_session_id
            ? String(recheck.active_document_session_id)
            : null,
          currentMode: recheck.current_mode as FeedMode,
          consecutiveLowBatches: Number(recheck.consecutive_low_batches ?? 0),
          lastTransitionAt: recheck.last_transition_at ? String(recheck.last_transition_at) : null,
          lastTransitionReason: recheck.last_transition_reason
            ? (String(recheck.last_transition_reason) as FeedTransitionReason)
            : null,
          lastNotifiedTransitionId: recheck.last_notified_transition_id
            ? String(recheck.last_notified_transition_id)
            : null,
          fallbackPreparedCount: Number(recheck.fallback_prepared_count ?? 0),
          updatedAt: String(recheck.updated_at),
        };
      }

      const sessions = this.listSessionsForUser(userId);
      const latestReady = sessions.find(
        (s) => s.session.status === 'READY' || s.session.status === 'PARTIAL_DEGRADED',
      );
      const initial = createInitialFeedSessionState(
        userId,
        latestReady?.session.id ?? null,
        latestReady ? 'DOCUMENT_MODE' : 'INTEREST_MODE',
      );
      return this.upsertFeedSession(initial);
    });
  }

  upsertFeedSession(state: FeedSessionState): FeedSessionState {
    return this.runInTransaction(() => {
      const validDocId =
        state.activeDocumentSessionId && this.getSessionForUser(state.userId, state.activeDocumentSessionId)
          ? state.activeDocumentSessionId
          : null;

      const next: FeedSessionState = {
        ...state,
        activeDocumentSessionId: validDocId,
        updatedAt: state.updatedAt || new Date().toISOString(),
      };

      this.db
        .prepare(
          `INSERT INTO feed_sessions
           (id, user_id, active_document_session_id, current_mode, consecutive_low_batches,
            last_transition_at, last_transition_reason, last_notified_transition_id,
            fallback_prepared_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             active_document_session_id = excluded.active_document_session_id,
             current_mode = excluded.current_mode,
             consecutive_low_batches = excluded.consecutive_low_batches,
             last_transition_at = excluded.last_transition_at,
             last_transition_reason = excluded.last_transition_reason,
             last_notified_transition_id = excluded.last_notified_transition_id,
             fallback_prepared_count = excluded.fallback_prepared_count,
             updated_at = excluded.updated_at`,
        )
        .run(
          next.id,
          next.userId,
          next.activeDocumentSessionId,
          next.currentMode,
          next.consecutiveLowBatches,
          next.lastTransitionAt,
          next.lastTransitionReason,
          next.lastNotifiedTransitionId,
          next.fallbackPreparedCount,
          next.updatedAt,
        );

      return next;
    });
  }

  recordFeedModeTransition(
    record: Omit<FeedModeTransitionRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
  ): FeedModeTransitionRecord {
    const created: FeedModeTransitionRecord = {
      ...record,
      id: record.id ?? uuidv7(),
      createdAt: record.createdAt ?? new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO feed_mode_transitions
         (id, feed_session_id, user_id, from_mode, to_mode, reason,
          batch_avg_relevance, candidate_count, notification_en, notification_ar, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.id,
        created.feedSessionId,
        created.userId,
        created.fromMode,
        created.toMode,
        created.reason,
        created.batchAvgRelevance,
        created.candidateCount,
        created.notificationEn,
        created.notificationAr,
        created.createdAt,
      );

    return created;
  }

  listFeedModeTransitions(userId: string, limit: number = 30): FeedModeTransitionRecord[] {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM feed_mode_transitions
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];

    return rows.map((row) => ({
      id: String(row.id),
      feedSessionId: String(row.feed_session_id),
      userId: String(row.user_id),
      fromMode: row.from_mode as FeedMode,
      toMode: row.to_mode as FeedMode,
      reason: row.reason as FeedTransitionReason,
      batchAvgRelevance:
        row.batch_avg_relevance === null || row.batch_avg_relevance === undefined
          ? null
          : Number(row.batch_avg_relevance),
      candidateCount: Number(row.candidate_count ?? 0),
      notificationEn: row.notification_en ? String(row.notification_en) : null,
      notificationAr: row.notification_ar ? String(row.notification_ar) : null,
      createdAt: String(row.created_at),
    }));
  }

  listCachedShortVideos(
    maxDurationSeconds: number = STRICT_MAX_VIDEO_DURATION_SECONDS,
    limit: number = 80,
  ): CanonicalVideo[] {
    const safeMax = Math.min(STRICT_MAX_VIDEO_DURATION_SECONDS, Math.max(15, Math.floor(maxDurationSeconds)));
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM videos
         WHERE embeddable = 1
           AND duration_seconds >= 10
           AND duration_seconds <= ?
         ORDER BY published_at DESC, cached_at DESC
         LIMIT ?`,
      )
      .all(safeMax, safeLimit) as DbRow[];
    return rows.map(mapVideoRow);
  }

  // ---- Cross-Session Seen Video History & Engagement Lookups ----

  markVideosSeen(
    userId: string,
    entries: Array<{
      videoId?: string | null;
      externalVideoId?: string | null;
      surface?: 'reels' | 'home';
    }>,
  ): number {
    if (!entries || entries.length === 0) return 0;
    const bounded = entries.slice(0, 100);
    const now = new Date().toISOString();

    return this.runInTransaction(() => {
      const upsertStmt = this.db.prepare(
        `INSERT INTO user_seen_videos
         (user_id, video_id, external_video_id, surface, first_seen_at, last_seen_at, seen_count)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(user_id, external_video_id) DO UPDATE SET
           video_id = COALESCE(excluded.video_id, user_seen_videos.video_id),
           surface = excluded.surface,
           last_seen_at = excluded.last_seen_at,
           seen_count = user_seen_videos.seen_count + 1`,
      );

      let recorded = 0;
      for (const entry of bounded) {
        let resolvedVideoId: string | null = null;
        let resolvedExternalId =
          typeof entry.externalVideoId === 'string' ? entry.externalVideoId.trim() : '';

        if (entry.videoId && typeof entry.videoId === 'string') {
          const video = this.getVideoById(entry.videoId.trim());
          if (video) {
            resolvedVideoId = video.id;
            if (!resolvedExternalId) {
              resolvedExternalId = video.externalVideoId;
            }
          }
        }

        if (!resolvedExternalId || resolvedExternalId.length > 64) continue;
        const surface: 'reels' | 'home' = entry.surface === 'home' ? 'home' : 'reels';
        upsertStmt.run(userId, resolvedVideoId, resolvedExternalId, surface, now, now);
        recorded += 1;
      }

      return recorded;
    });
  }

  listSeenExternalVideoIds(userId: string, limit: number = 1000): string[] {
    const safeLimit = Math.min(2000, Math.max(1, Math.floor(limit)));
    const seenRows = this.db
      .prepare(
        `SELECT external_video_id
         FROM user_seen_videos
         WHERE user_id = ?
         ORDER BY last_seen_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];

    const feedbackRows = this.db
      .prepare(
        `SELECT v.external_video_id
         FROM user_video_feedback f
         INNER JOIN videos v ON v.id = f.video_id
         WHERE f.user_id = ?
           AND (f.watch_count > 0 OR f.skip_count > 0 OR f.is_completed = 1)
         ORDER BY f.updated_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];

    const merged: string[] = [];
    const dedup = new Set<string>();
    for (const row of [...seenRows, ...feedbackRows]) {
      const extId = String(row.external_video_id ?? '').trim();
      if (!extId || dedup.has(extId)) continue;
      dedup.add(extId);
      merged.push(extId);
      if (merged.length >= safeLimit) break;
    }
    return merged;
  }

  getSeenHistoryCount(userId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM user_seen_videos WHERE user_id = ?')
      .get(userId) as DbRow | undefined;
    return Number(row?.cnt ?? 0);
  }

  listLikedExternalVideoIds(userId: string, limit: number = 500): string[] {
    const safeLimit = Math.min(1000, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT v.external_video_id
         FROM user_video_feedback f
         INNER JOIN videos v ON v.id = f.video_id
         WHERE f.user_id = ? AND f.reaction = 'LIKE'
         ORDER BY f.updated_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];
    return rows.map((r) => String(r.external_video_id)).filter(Boolean);
  }

  listSavedExternalVideoIds(userId: string, limit: number = 500): string[] {
    const safeLimit = Math.min(1000, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT v.external_video_id
         FROM saved_videos s
         INNER JOIN videos v ON v.id = s.video_id
         WHERE s.user_id = ?
         ORDER BY s.saved_at DESC
         LIMIT ?`,
      )
      .all(userId, safeLimit) as DbRow[];
    return rows.map((r) => String(r.external_video_id)).filter(Boolean);
  }
}

export const store = new EduScrollStore();

