-- Socrates Knowledge Graph, Source-Grounding Gate & FSRS Schema
-- Migration: 0001_init.sql
-- Hardened against Carbon Distinguished Engineer Sign-Off (#1, #2, #5, #7, #9, #11, #12)

PRAGMA foreign_keys = ON;

-- ============================================================================
-- 0. INSTALLED COURSES REGISTRY
-- ============================================================================
CREATE TABLE courses (
  id              TEXT PRIMARY KEY,          -- immutable course UUID
  slug            TEXT NOT NULL UNIQUE,      -- e.g. 'mir-cardiology'
  title           TEXT NOT NULL,
  domain          TEXT NOT NULL,
  content_version TEXT NOT NULL,             -- semver e.g. '1.0.0'
  root_path       TEXT NOT NULL,
  installed_at    TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- ============================================================================
-- 1. SOURCE REGISTRY (Cross-edition resilient PDF matching + SHA-256 cache)
-- ============================================================================
CREATE TABLE sources (
  id              TEXT PRIMARY KEY,
  course_id       TEXT REFERENCES courses(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('pdf','official_key','anki_deck','web_url','course_lesson','user_note')),
  title           TEXT NOT NULL,
  uri_or_path     TEXT,
  content_sha256  TEXT,                      -- fast-path cache only
  page_offset     INTEGER NOT NULL DEFAULT 0,-- calibrated offset across PDF printings
  retrieved_at    TEXT NOT NULL,
  metadata_json   TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX idx_sources_course ON sources(course_id);
CREATE INDEX idx_sources_sha256 ON sources(content_sha256);

-- ============================================================================
-- 2. LAYER 1 KNOWLEDGE GRAPH: CONCEPTS (Immutable UUIDs + Soft-Archive)
-- ============================================================================
CREATE TABLE concepts (
  id                  TEXT PRIMARY KEY,      -- immutable UUID v7
  canonical_key       TEXT UNIQUE,           -- optional cross-course semantic key
  title               TEXT NOT NULL,
  domain              TEXT NOT NULL,
  mastery_level       INTEGER NOT NULL DEFAULT 0 CHECK (mastery_level BETWEEN 0 AND 5),
  independent_checks  INTEGER NOT NULL DEFAULT 0,
  confidence_bias     REAL NOT NULL DEFAULT 0.0,
  last_taught_at      TEXT,
  last_tested_at      TEXT,
  deprecated_at       TEXT,                  -- soft-archive; preserves FSRS & review history
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE INDEX idx_concepts_domain ON concepts(domain);
CREATE INDEX idx_concepts_deprecated ON concepts(deprecated_at);

-- External-content FTS5 index for concepts
CREATE VIRTUAL TABLE concepts_fts USING fts5(
  title,
  domain,
  canonical_key,
  content='concepts',
  content_rowid='rowid'
);

CREATE TRIGGER concepts_fts_ai AFTER INSERT ON concepts BEGIN
  INSERT INTO concepts_fts(rowid, title, domain, canonical_key)
  VALUES (new.rowid, new.title, new.domain, COALESCE(new.canonical_key, ''));
END;

CREATE TRIGGER concepts_fts_ad AFTER DELETE ON concepts BEGIN
  INSERT INTO concepts_fts(concepts_fts, rowid, title, domain, canonical_key)
  VALUES ('delete', old.rowid, old.title, old.domain, COALESCE(old.canonical_key, ''));
END;

CREATE TRIGGER concepts_fts_au AFTER UPDATE ON concepts BEGIN
  INSERT INTO concepts_fts(concepts_fts, rowid, title, domain, canonical_key)
  VALUES ('delete', old.rowid, old.title, old.domain, COALESCE(old.canonical_key, ''));
  INSERT INTO concepts_fts(rowid, title, domain, canonical_key)
  VALUES (new.rowid, new.title, new.domain, COALESCE(new.canonical_key, ''));
END;

CREATE TABLE course_concept_map (
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  course_version  TEXT NOT NULL,
  course_slug     TEXT NOT NULL,
  concept_id      TEXT NOT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  target_level    INTEGER NOT NULL DEFAULT 4 CHECK (target_level BETWEEN 1 AND 5),
  PRIMARY KEY (course_id, course_version, course_slug),
  UNIQUE (course_id, course_version, concept_id) -- Carbon #11: prevents version fan-out duplicates
);

CREATE INDEX idx_course_concept_map_concept ON course_concept_map(concept_id);

CREATE TABLE concept_aliases (
  alias_text      TEXT NOT NULL,
  concept_id      TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  PRIMARY KEY (alias_text, concept_id)
);

CREATE INDEX idx_concept_aliases_concept ON concept_aliases(concept_id);

CREATE TABLE concept_edges (
  from_concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  to_concept_id   TEXT NOT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  relation        TEXT NOT NULL CHECK (relation IN ('requires','related','contrasts_with','part_of')),
  weight          REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (from_concept_id, to_concept_id, relation),
  CHECK (from_concept_id != to_concept_id)
);

CREATE INDEX idx_concept_edges_to ON concept_edges(to_concept_id);

-- ============================================================================
-- 3. LAYER 2 KNOWLEDGE GRAPH: ATOMIC PROPOSITIONS & MULTI-SPAN CITATIONS
-- ============================================================================
CREATE TABLE propositions (
  id                      TEXT PRIMARY KEY,  -- immutable UUID
  concept_id              TEXT NOT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  kind                    TEXT NOT NULL CHECK (kind IN ('fact','reasoning_chain','misconception','procedure')),
  statement               TEXT NOT NULL,
  correction              TEXT,
  verification_status     TEXT NOT NULL DEFAULT 'unverified'
                          CHECK (verification_status IN ('verified_source','human_confirmed','unverified')),
  confidence_when_errored REAL,
  deprecated_at           TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);

CREATE INDEX idx_propositions_concept ON propositions(concept_id);
CREATE INDEX idx_propositions_status ON propositions(verification_status);

-- External-content FTS5 index for propositions
CREATE VIRTUAL TABLE propositions_fts USING fts5(
  statement,
  correction,
  content='propositions',
  content_rowid='rowid'
);

CREATE TRIGGER propositions_fts_ai AFTER INSERT ON propositions BEGIN
  INSERT INTO propositions_fts(rowid, statement, correction)
  VALUES (new.rowid, new.statement, COALESCE(new.correction, ''));
END;

CREATE TRIGGER propositions_fts_ad AFTER DELETE ON propositions BEGIN
  INSERT INTO propositions_fts(propositions_fts, rowid, statement, correction)
  VALUES ('delete', old.rowid, old.statement, COALESCE(old.correction, ''));
END;

CREATE TRIGGER propositions_fts_au AFTER UPDATE ON propositions BEGIN
  INSERT INTO propositions_fts(propositions_fts, rowid, statement, correction)
  VALUES ('delete', old.rowid, old.statement, COALESCE(old.correction, ''));
  INSERT INTO propositions_fts(rowid, statement, correction)
  VALUES (new.rowid, new.statement, COALESCE(new.correction, ''));
END;

-- Carbon #7: per-span contiguous excerpt + match_score (forbids "..." concatenation)
CREATE TABLE proposition_sources (
  proposition_id TEXT NOT NULL REFERENCES propositions(id) ON DELETE CASCADE,
  source_id      TEXT NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  locator        TEXT NOT NULL,              -- heading anchor + page e.g. 'Ch.4 Cardiac Output · p.142'
  excerpt        TEXT NOT NULL,              -- single contiguous verified span
  match_score    REAL NOT NULL CHECK (match_score >= 0.0 AND match_score <= 1.0),
  PRIMARY KEY (proposition_id, source_id, locator)
);

CREATE INDEX idx_prop_sources_source ON proposition_sources(source_id);

-- ============================================================================
-- 4. QUESTION BANK & STAGED ANKI IMPORTS (Carbon #1 & #2 Hardened)
-- ============================================================================
CREATE TABLE question_bank (
  id                  TEXT PRIMARY KEY,
  course_id           TEXT REFERENCES courses(id) ON DELETE SET NULL, -- Carbon #1: nullable + SET NULL allows course uninstall & standalone Anki!
  concept_id          TEXT REFERENCES concepts(id) ON DELETE SET NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('mcq','clinical_vignette','short_answer','anki_cloze','anki_basic')),
  stem                TEXT NOT NULL,
  options_json        TEXT,
  correct_answer      TEXT NOT NULL,
  explanation         TEXT NOT NULL,
  source_id           TEXT REFERENCES sources(id) ON DELETE RESTRICT,
  source_locator      TEXT,
  source_excerpt      TEXT,
  match_score         REAL CHECK (match_score IS NULL OR (match_score >= 0.0 AND match_score <= 1.0)),
  verification_status TEXT NOT NULL DEFAULT 'unverified'
                      CHECK (verification_status IN ('verified_source','human_confirmed','unverified')),
  solver_verified     INTEGER NOT NULL DEFAULT 0 CHECK (solver_verified IN (0, 1)),
  deprecated_at       TEXT,
  tags_json           TEXT NOT NULL DEFAULT '[]',
  -- Carbon #2: verified_source MUST have non-null source_id and match_score >= 0.85
  CHECK (verification_status != 'verified_source' OR (source_id IS NOT NULL AND match_score >= 0.85))
);

CREATE INDEX idx_question_bank_course ON question_bank(course_id);
CREATE INDEX idx_question_bank_concept ON question_bank(concept_id);
CREATE INDEX idx_question_bank_source ON question_bank(source_id);
CREATE INDEX idx_question_bank_status ON question_bank(verification_status);

CREATE TABLE anki_staging (
  id                 TEXT PRIMARY KEY,
  deck_name          TEXT NOT NULL,
  course_id          TEXT REFERENCES courses(id) ON DELETE SET NULL,
  note_guid          TEXT NOT NULL UNIQUE,
  front_html         TEXT NOT NULL,
  back_html          TEXT NOT NULL,
  tags_json          TEXT NOT NULL DEFAULT '[]',
  mapped_question_id TEXT REFERENCES question_bank(id) ON DELETE SET NULL,
  imported_at        TEXT NOT NULL
);

CREATE INDEX idx_anki_staging_course ON anki_staging(course_id);
CREATE INDEX idx_anki_staging_mapped ON anki_staging(mapped_question_id);

-- ============================================================================
-- 5. STUDY SESSIONS (Defined BEFORE review_logs — Carbon #5)
-- ============================================================================
CREATE TABLE study_sessions (
  id              TEXT PRIMARY KEY,
  course_id       TEXT REFERENCES courses(id) ON DELETE SET NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('alvar_learn','socratic_exam','review_strengthen','riddled_write','live_voice','presentation_defense')),
  pinned_provider TEXT,
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  summary_json    TEXT NOT NULL DEFAULT '{}',
  graph_synced    INTEGER NOT NULL DEFAULT 0 CHECK (graph_synced IN (0, 1))
);

CREATE INDEX idx_study_sessions_course ON study_sessions(course_id);

-- ============================================================================
-- 6. FSRS SPACED REPETITION, REVIEW LOGS & GROUNDING TRIGGERS
-- ============================================================================
CREATE TABLE fsrs_cards (
  id              TEXT PRIMARY KEY,
  course_id       TEXT REFERENCES courses(id) ON DELETE SET NULL,
  concept_id      TEXT NOT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  proposition_id  TEXT REFERENCES propositions(id) ON DELETE RESTRICT,
  question_id     TEXT REFERENCES question_bank(id) ON DELETE RESTRICT,
  card_type       TEXT NOT NULL CHECK (card_type IN ('dynamic_recall','mcq','anki_import','socratic_prompt')),
  state           INTEGER NOT NULL DEFAULT 0, -- ts-fsrs: 0=New, 1=Learning, 2=Review, 3=Relearning
  due_at          TEXT NOT NULL,
  stability       REAL NOT NULL DEFAULT 0,    -- pure ts-fsrs math; never clamped by exam_date
  difficulty      REAL NOT NULL DEFAULT 0,
  elapsed_days    INTEGER NOT NULL DEFAULT 0,
  scheduled_days  INTEGER NOT NULL DEFAULT 0,
  reps            INTEGER NOT NULL DEFAULT 0,
  lapses          INTEGER NOT NULL DEFAULT 0,
  last_review_at  TEXT,
  suspended       INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
  suspend_reason  TEXT,
  CHECK (proposition_id IS NOT NULL OR question_id IS NOT NULL)
);

-- Carbon #5: Prevent duplicate active cards & index all FKs + hot due queues
CREATE UNIQUE INDEX idx_fsrs_unique_prop_card
  ON fsrs_cards(proposition_id, card_type) WHERE proposition_id IS NOT NULL AND suspended = 0;
CREATE UNIQUE INDEX idx_fsrs_unique_question_card
  ON fsrs_cards(question_id, card_type) WHERE question_id IS NOT NULL AND suspended = 0;
CREATE INDEX idx_fsrs_due_global ON fsrs_cards(suspended, due_at);
CREATE INDEX idx_fsrs_due_course ON fsrs_cards(course_id, suspended, due_at);
CREATE INDEX idx_fsrs_concept ON fsrs_cards(concept_id);
CREATE INDEX idx_fsrs_proposition ON fsrs_cards(proposition_id);
CREATE INDEX idx_fsrs_question ON fsrs_cards(question_id);

CREATE TABLE review_logs (
  id                   TEXT PRIMARY KEY,
  card_id              TEXT NOT NULL REFERENCES fsrs_cards(id) ON DELETE CASCADE,
  session_id           TEXT REFERENCES study_sessions(id) ON DELETE SET NULL,
  rating               INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4), -- 1=Again, 2=Hard, 3=Good, 4=Easy
  source_event         TEXT NOT NULL CHECK (source_event IN ('fsrs_review','alvar_check','socratic_synthetic_again','offline_drill')),
  stated_confidence    REAL,
  was_correct          INTEGER NOT NULL CHECK (was_correct IN (0, 1)),
  response_ms          INTEGER,
  thinking_field_text  TEXT,
  state_before         INTEGER NOT NULL,
  stability_before     REAL NOT NULL,
  difficulty_before    REAL NOT NULL,
  scheduled_days_after INTEGER NOT NULL,
  reviewed_at          TEXT NOT NULL
);

CREATE INDEX idx_review_logs_card ON review_logs(card_id, reviewed_at);
CREATE INDEX idx_review_logs_session ON review_logs(session_id);
-- Carbon #12: At most 1 synthetic Socratic Again per (card_id, session_id)
CREATE UNIQUE INDEX idx_review_logs_socratic_debounce
  ON review_logs(card_id, session_id)
  WHERE source_event = 'socratic_synthetic_again' AND session_id IS NOT NULL;

-- UNBYPASSABLE SOURCE-GROUNDING & DEPRECATION TRIGGERS
CREATE TRIGGER enforce_grounded_fsrs_insert
BEFORE INSERT ON fsrs_cards
WHEN NEW.suspended = 0
BEGIN
  SELECT CASE
    WHEN (SELECT deprecated_at FROM concepts WHERE id = NEW.concept_id) IS NOT NULL
    THEN RAISE(ABORT, 'DEPRECATED_VIOLATION: cannot schedule card for deprecated concept')
    WHEN NEW.proposition_id IS NOT NULL AND (
      (SELECT deprecated_at FROM propositions WHERE id = NEW.proposition_id) IS NOT NULL
      OR (SELECT verification_status FROM propositions WHERE id = NEW.proposition_id) = 'unverified'
      OR (
        (SELECT verification_status FROM propositions WHERE id = NEW.proposition_id) = 'verified_source'
        AND NOT EXISTS (
          SELECT 1 FROM proposition_sources
          WHERE proposition_id = NEW.proposition_id AND match_score >= 0.85
        )
      )
    )
    THEN RAISE(ABORT, 'GROUNDING_VIOLATION: proposition is unverified, deprecated, or lacks verified source span >= 0.85')
    WHEN NEW.question_id IS NOT NULL AND (
      (SELECT deprecated_at FROM question_bank WHERE id = NEW.question_id) IS NOT NULL
      OR (SELECT verification_status FROM question_bank WHERE id = NEW.question_id) = 'unverified'
      OR (
        (SELECT verification_status FROM question_bank WHERE id = NEW.question_id) = 'verified_source'
        AND (
          (SELECT source_id FROM question_bank WHERE id = NEW.question_id) IS NULL
          OR COALESCE((SELECT match_score FROM question_bank WHERE id = NEW.question_id), 0.0) < 0.85
        )
      )
    )
    THEN RAISE(ABORT, 'GROUNDING_VIOLATION: question is unverified, deprecated, or lacks verified source >= 0.85')
  END;
END;

CREATE TRIGGER enforce_grounded_fsrs_update
BEFORE UPDATE ON fsrs_cards
WHEN NEW.suspended = 0
BEGIN
  SELECT CASE
    WHEN (SELECT deprecated_at FROM concepts WHERE id = NEW.concept_id) IS NOT NULL
    THEN RAISE(ABORT, 'DEPRECATED_VIOLATION: cannot activate card for deprecated concept')
    WHEN NEW.proposition_id IS NOT NULL AND (
      (SELECT deprecated_at FROM propositions WHERE id = NEW.proposition_id) IS NOT NULL
      OR (SELECT verification_status FROM propositions WHERE id = NEW.proposition_id) = 'unverified'
      OR (
        (SELECT verification_status FROM propositions WHERE id = NEW.proposition_id) = 'verified_source'
        AND NOT EXISTS (
          SELECT 1 FROM proposition_sources
          WHERE proposition_id = NEW.proposition_id AND match_score >= 0.85
        )
      )
    )
    THEN RAISE(ABORT, 'GROUNDING_VIOLATION: cannot activate card with unverified/deprecated proposition')
    WHEN NEW.question_id IS NOT NULL AND (
      (SELECT deprecated_at FROM question_bank WHERE id = NEW.question_id) IS NOT NULL
      OR (SELECT verification_status FROM question_bank WHERE id = NEW.question_id) = 'unverified'
      OR (
        (SELECT verification_status FROM question_bank WHERE id = NEW.question_id) = 'verified_source'
        AND (
          (SELECT source_id FROM question_bank WHERE id = NEW.question_id) IS NULL
          OR COALESCE((SELECT match_score FROM question_bank WHERE id = NEW.question_id), 0.0) < 0.85
        )
      )
    )
    THEN RAISE(ABORT, 'GROUNDING_VIOLATION: cannot activate card with unverified/deprecated question')
  END;
END;

-- Carbon #2: Deleting last valid proposition_sources row automatically retracts proposition -> cascades to suspend FSRS cards!
CREATE TRIGGER retract_prop_on_source_delete
AFTER DELETE ON proposition_sources
BEGIN
  UPDATE propositions
  SET verification_status = 'unverified', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  WHERE id = OLD.proposition_id
    AND verification_status = 'verified_source'
    AND NOT EXISTS (
      SELECT 1 FROM proposition_sources
      WHERE proposition_id = OLD.proposition_id AND match_score >= 0.85
    );
END;

CREATE TRIGGER suspend_cards_on_prop_retract
AFTER UPDATE OF verification_status ON propositions
WHEN NEW.verification_status = 'unverified'
BEGIN
  UPDATE fsrs_cards SET suspended = 1, suspend_reason = 'proposition_retracted'
  WHERE proposition_id = NEW.id AND suspended = 0;
END;

CREATE TRIGGER suspend_cards_on_question_retract
AFTER UPDATE OF verification_status ON question_bank
WHEN NEW.verification_status = 'unverified'
BEGIN
  UPDATE fsrs_cards SET suspended = 1, suspend_reason = 'question_retracted'
  WHERE question_id = NEW.id AND suspended = 0;
END;

-- Carbon #11: Auto-suspend active cards when underlying concept/proposition/question is soft-deprecated in v1 -> v2 upgrade
CREATE TRIGGER suspend_cards_on_concept_deprecate
AFTER UPDATE OF deprecated_at ON concepts
WHEN NEW.deprecated_at IS NOT NULL
BEGIN
  UPDATE fsrs_cards SET suspended = 1, suspend_reason = 'content_deprecated'
  WHERE concept_id = NEW.id AND suspended = 0;
END;

CREATE TRIGGER suspend_cards_on_prop_deprecate
AFTER UPDATE OF deprecated_at ON propositions
WHEN NEW.deprecated_at IS NOT NULL
BEGIN
  UPDATE fsrs_cards SET suspended = 1, suspend_reason = 'content_deprecated'
  WHERE proposition_id = NEW.id AND suspended = 0;
END;

CREATE TRIGGER suspend_cards_on_question_deprecate
AFTER UPDATE OF deprecated_at ON question_bank
WHEN NEW.deprecated_at IS NOT NULL
BEGIN
  UPDATE fsrs_cards SET suspended = 1, suspend_reason = 'content_deprecated'
  WHERE question_id = NEW.id AND suspended = 0;
END;

-- ============================================================================
-- 7. EXAM TARGETS (Read-Time Horizon Priority Scorer)
-- ============================================================================
CREATE TABLE exam_targets (
  id               TEXT PRIMARY KEY,
  course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  exam_date        TEXT NOT NULL,
  target_retention REAL NOT NULL DEFAULT 0.93 CHECK (target_retention > 0.5 AND target_retention < 1.0),
  daily_new_cap    INTEGER NOT NULL DEFAULT 25
);

CREATE INDEX idx_exam_targets_course ON exam_targets(course_id);

-- ============================================================================
-- 8. RIDDLED MARGIN THREADS (Immutable UUID Targets + Fuzzy Re-Anchor)
-- ============================================================================
CREATE TABLE margin_threads (
  id              TEXT PRIMARY KEY,
  target_type     TEXT NOT NULL CHECK (target_type IN ('course_lesson','riddled_note')),
  target_id       TEXT NOT NULL,             -- immutable lesson_uuid OR note_uuid
  content_version TEXT,
  anchor_quote    TEXT NOT NULL,
  anchor_prefix   TEXT,
  anchor_suffix   TEXT,
  anchor_status   TEXT NOT NULL DEFAULT 'attached' CHECK (anchor_status IN ('attached','fuzzy_matched','orphaned')),
  mode            TEXT NOT NULL CHECK (mode IN ('when_you_ask','think_with_you','visualize')),
  resolved        INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
  created_at      TEXT NOT NULL
);

CREATE INDEX idx_margin_threads_target ON margin_threads(target_type, target_id);

CREATE TABLE margin_messages (
  id              TEXT PRIMARY KEY,
  thread_id       TEXT NOT NULL REFERENCES margin_threads(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content_md      TEXT NOT NULL,
  visualizer_json TEXT,
  citations_json  TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);

CREATE INDEX idx_margin_messages_thread ON margin_messages(thread_id, created_at);

-- ============================================================================
-- 9. CHECKPOINTED COURSE BUILDS, IDEMPOTENT OFFLINE SYNC & SPEND LEDGER
-- ============================================================================
-- Carbon #9: Resumable course builds + single active build per course
CREATE TABLE course_build_jobs (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL,
  stage           TEXT NOT NULL CHECK (stage IN ('ingest_sources','extract_graph','compile_lessons','generate_questions','verify_grounding','done','failed')),
  checkpoint_json TEXT NOT NULL DEFAULT '{}',
  pinned_provider TEXT,
  status          TEXT NOT NULL CHECK (status IN ('running','paused_quota','completed','failed')),
  error_text      TEXT,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_active_build_per_course
  ON course_build_jobs(course_id) WHERE status IN ('running', 'paused_quota');

-- Carbon #9: Idempotency keys & crash leases for offline sync queue
CREATE TABLE pending_sync_queue (
  id              TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('voice_thinking_field','live_call_transcript','offline_mistake_explain','mastery_staging_proposal')),
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','awaiting_user_approval','done','failed')),
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  locked_at       TEXT,
  next_retry_at   TEXT,
  created_at      TEXT NOT NULL
);

CREATE INDEX idx_pending_sync_status ON pending_sync_queue(status, next_retry_at);

-- Carbon #12: Idempotent spend ledger (supports 15s live_voice heartbeats)
CREATE TABLE spend_ledger (
  id              TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  ts              TEXT NOT NULL,
  role_slot       TEXT NOT NULL,
  provider_id     TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  audio_seconds   INTEGER NOT NULL DEFAULT 0,
  images_count    INTEGER NOT NULL DEFAULT 0,
  estimated_usd   REAL NOT NULL DEFAULT 0.0
);

CREATE INDEX idx_spend_ledger_ts ON spend_ledger(ts);
