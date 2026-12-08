-- EduScroll Local Development Database Schema (SQLite 3)
-- Enforces Stage 05 relational constraints, DEC-009 saved-video survival
-- (ON DELETE SET NULL), DEC-027 single-row feedback, DEC-029 quota ledger,
-- and DEC-035 idempotency keys.
--
-- Used strictly for local development at: db/eduscroll.dev.sqlite
-- Production deployment provisions PostgreSQL 16 + Prisma (see /docs/05-database/).

PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  preferred_locale TEXT NOT NULL CHECK (preferred_locale IN ('en', 'ar')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  family_id TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by_token_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS study_sources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('PDF', 'URL', 'SAMPLE')),
  title TEXT NOT NULL,
  original_url TEXT,
  content_hash TEXT,
  extracted_text TEXT,
  pages_json TEXT,
  extracted_char_count INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER,
  detected_language TEXT NOT NULL CHECK (detected_language IN ('en', 'ar', 'mixed')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_sources_user ON study_sources(user_id);

CREATE TABLE IF NOT EXISTS study_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES study_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('en', 'ar', 'mixed')),
  analysis_json TEXT,
  curation_config_json TEXT,
  sequential_plan_json TEXT,
  fallback_triggered INTEGER NOT NULL DEFAULT 0,
  degraded_reason TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_refreshed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_study_sessions_user_created ON study_sessions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS videos (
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
  is_vertical INTEGER NOT NULL DEFAULT 0,
  cached_at TEXT NOT NULL,
  UNIQUE(provider, external_video_id)
);

CREATE TABLE IF NOT EXISTS feed_recommendations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
  rank_position INTEGER NOT NULL,
  score_base REAL NOT NULL,
  feedback_delta REAL NOT NULL,
  score_final REAL NOT NULL,
  relevance_score REAL NOT NULL,
  matched_concept TEXT NOT NULL,
  reason_short TEXT NOT NULL,
  is_fallback_language INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_feed_recs_session_rank ON feed_recommendations(session_id, rank_position ASC);

CREATE TABLE IF NOT EXISTS user_video_feedback (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK (reaction IN ('NONE', 'LIKE', 'DISLIKE')),
  is_completed INTEGER NOT NULL DEFAULT 0,
  watch_count INTEGER NOT NULL DEFAULT 0,
  skip_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, video_id)
);

CREATE TABLE IF NOT EXISTS saved_videos (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
  origin_session_id TEXT REFERENCES study_sessions(id) ON DELETE SET NULL,
  preserved_source_title TEXT NOT NULL,
  preserved_topic_label TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  UNIQUE(user_id, video_id)
);
CREATE INDEX IF NOT EXISTS idx_saved_videos_user_saved ON saved_videos(user_id, saved_at DESC);

CREATE TABLE IF NOT EXISTS discovery_query_cache (
  cache_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('YOUTUBE', 'DAILYMOTION', 'PEERTUBE', 'WIKIMEDIA', 'MULTI')),
  normalized_query TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('en', 'ar', 'ru')),
  video_ids_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_quota_ledger (
  date_key TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider LIKE 'YOUTUBE%'),
  used_units INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL DEFAULT 10000,
  key_fingerprint TEXT,
  PRIMARY KEY (date_key, provider)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- ============================================================================
-- Advanced Recommendation Engine Tables (Phases B-K)
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  academic_specialization TEXT NOT NULL DEFAULT '',
  selected_interests_json TEXT NOT NULL DEFAULT '[]',
  preferred_topics_json TEXT NOT NULL DEFAULT '[]',
  excluded_topics_json TEXT NOT NULL DEFAULT '[]',
  content_prefs_json TEXT NOT NULL DEFAULT '{}',
  rec_settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_profiles (
  content_hash TEXT PRIMARY KEY,
  primary_topic TEXT NOT NULL,
  topics_json TEXT NOT NULL,
  subtopics_json TEXT NOT NULL,
  concepts_json TEXT NOT NULL,
  keywords_json TEXT NOT NULL,
  prerequisites_json TEXT NOT NULL DEFAULT '[]',
  language TEXT NOT NULL CHECK (language IN ('en', 'ar', 'mixed')),
  confidence REAL NOT NULL DEFAULT 0.88,
  embedding_json TEXT,
  embedding_model TEXT,
  analysis_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_embeddings (
  video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  embedding_model TEXT NOT NULL,
  embedding_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_interactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES study_sessions(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'VIDEO_IMPRESSION',
    'VIDEO_STARTED',
    'WATCH_DURATION',
    'VIDEO_COMPLETED',
    'VIDEO_SKIPPED',
    'VIDEO_LIKED',
    'VIDEO_SAVED',
    'VIDEO_SHARED',
    'NOT_INTERESTED',
    'FEED_MODE_CHANGED'
  )),
  watch_seconds REAL NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_interactions_user_created ON video_interactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_video_interactions_user_video ON video_interactions(user_id, video_id);

CREATE TABLE IF NOT EXISTS feed_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  active_document_session_id TEXT REFERENCES study_sessions(id) ON DELETE SET NULL,
  current_mode TEXT NOT NULL CHECK (current_mode IN (
    'INTEREST_MODE',
    'DOCUMENT_ANALYZING',
    'DOCUMENT_MODE',
    'FALLBACK_PREPARING',
    'DOCUMENT_CONTENT_EXHAUSTED'
  )),
  consecutive_low_batches INTEGER NOT NULL DEFAULT 0,
  last_transition_at TEXT,
  last_transition_reason TEXT,
  last_notified_transition_id TEXT,
  fallback_prepared_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feed_mode_transitions (
  id TEXT PRIMARY KEY,
  feed_session_id TEXT NOT NULL REFERENCES feed_sessions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_mode TEXT NOT NULL,
  to_mode TEXT NOT NULL,
  reason TEXT NOT NULL,
  batch_avg_relevance REAL,
  candidate_count INTEGER NOT NULL DEFAULT 0,
  notification_en TEXT,
  notification_ar TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feed_transitions_user_created ON feed_mode_transitions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_seen_videos (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
  external_video_id TEXT NOT NULL,
  surface TEXT NOT NULL DEFAULT 'reels' CHECK (surface IN ('reels', 'home')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  seen_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, external_video_id)
);
CREATE INDEX IF NOT EXISTS idx_user_seen_videos_user_last ON user_seen_videos(user_id, last_seen_at DESC);
