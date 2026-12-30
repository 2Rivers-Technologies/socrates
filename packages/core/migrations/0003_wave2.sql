-- Socrates Wave 2 Core Schema
-- Migration: 0003_wave2.sql
-- Additive, non-destructive schema additions for:
--   #4  Course default question format (MIR MCQ-first vs mixed)
--   #5  Weekly milestone contracts
--   #8  Non-destructive lesson visual overlays
--   #12 Sycophancy audit logs
--   #14 Elaborated retrieval / #15 Delayed unassisted exam + question tiers
--   #16 KG implicit prerequisite reinforcement + completed courses
--   #17 DKT vertical model persistence

-- ============================================================================
-- 1. COURSES: completion + default question format
-- ============================================================================
ALTER TABLE courses ADD COLUMN completed_at TEXT;

ALTER TABLE courses
  ADD COLUMN default_question_format TEXT NOT NULL DEFAULT 'mixed'
  CHECK (default_question_format IN ('mcq_primary', 'mixed'));

-- ============================================================================
-- 2. REVIEW LOGS: retrieval mode / elapsed time / unassisted flag
-- ============================================================================
ALTER TABLE review_logs
  ADD COLUMN retrieval_mode TEXT NOT NULL DEFAULT 'standard'
  CHECK (retrieval_mode IN (
    'standard',
    'elaborated_why_apply',
    'delayed_unassisted_exam',
    'maintenance_exam',
    'point_identify_3d',
    'curve_match'
  ));

ALTER TABLE review_logs ADD COLUMN elapsed_since_last_days REAL;

ALTER TABLE review_logs
  ADD COLUMN unassisted INTEGER NOT NULL DEFAULT 1
  CHECK (unassisted IN (0, 1));

-- ============================================================================
-- 3. QUESTION BANK: transfer tiers + interaction types + metadata
-- ============================================================================
ALTER TABLE question_bank
  ADD COLUMN exam_tier TEXT NOT NULL DEFAULT 'standard'
  CHECK (exam_tier IN ('standard', 'transfer_1w', 'transfer_1m', 'transfer_6m', 'maintenance'));

ALTER TABLE question_bank
  ADD COLUMN interaction_type TEXT NOT NULL DEFAULT 'standard'
  CHECK (interaction_type IN (
    'standard',
    'mcq_optional_reasoning',
    '3d_point_identify',
    'curve_match',
    'interactive_slider'
  ));

ALTER TABLE question_bank ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';

-- ============================================================================
-- 4. WEEKLY MILESTONE CONTRACTS (#5 — no If-Then Plan box)
-- ============================================================================
CREATE TABLE weekly_milestones (
  id              TEXT PRIMARY KEY,
  course_id       TEXT REFERENCES courses(id) ON DELETE CASCADE,
  week_start_iso  TEXT NOT NULL,             -- YYYY-MM-DD Monday UTC
  target_reviews  INTEGER NOT NULL DEFAULT 100 CHECK (target_reviews >= 1),
  target_sessions INTEGER NOT NULL DEFAULT 5 CHECK (target_sessions >= 1),
  target_concepts INTEGER NOT NULL DEFAULT 5 CHECK (target_concepts >= 0),
  notes           TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_weekly_milestones_course_week
  ON weekly_milestones(COALESCE(course_id, '__global__'), week_start_iso);

-- ============================================================================
-- 5. KG IMPLICIT PREREQUISITE REINFORCEMENT (#16)
-- ============================================================================
CREATE TABLE kg_implicit_reinforcements (
  id                TEXT PRIMARY KEY,
  source_concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  prereq_concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  review_log_id     TEXT REFERENCES review_logs(id) ON DELETE SET NULL,
  credit_factor     REAL NOT NULL CHECK (credit_factor > 0.0 AND credit_factor <= 1.0),
  stability_before  REAL NOT NULL,
  stability_after   REAL NOT NULL,
  credited_at       TEXT NOT NULL
);

CREATE INDEX idx_kg_implicit_reinforcements_prereq
  ON kg_implicit_reinforcements(prereq_concept_id, credited_at);

-- ============================================================================
-- 6. LESSON VISUAL OVERLAYS (#8 — canonical lesson markdown is NEVER mutated)
-- ============================================================================
CREATE TABLE lesson_visual_overlays (
  id                     TEXT PRIMARY KEY,
  course_id              TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_id              TEXT NOT NULL,
  anchor_paragraph_hash  TEXT NOT NULL,
  anchor_quote           TEXT NOT NULL,
  visual_kind            TEXT NOT NULL CHECK (visual_kind IN (
    'diagram',
    'interactive_schema',
    'layered_svg',
    'step_diagram',
    'explainer_clip',
    'three_cad'
  )),
  title                  TEXT NOT NULL,
  payload_json           TEXT NOT NULL,
  layout_align           TEXT NOT NULL DEFAULT 'center'
                         CHECK (layout_align IN ('center', 'right_sticky')),
  user_confirmed         INTEGER NOT NULL DEFAULT 1 CHECK (user_confirmed = 1),
  estimated_usd          REAL NOT NULL DEFAULT 0.0,
  created_at             TEXT NOT NULL,
  deleted_at             TEXT
);

CREATE INDEX idx_lesson_visual_overlays_lookup
  ON lesson_visual_overlays(course_id, lesson_id, deleted_at);

-- ============================================================================
-- 7. DKT VERTICAL MODELS (#17 — persistence owned by W2-B, table owned here)
-- ============================================================================
CREATE TABLE dkt_vertical_models (
  vertical             TEXT PRIMARY KEY,
  model_version        INTEGER NOT NULL DEFAULT 1,
  hidden_dim           INTEGER NOT NULL,
  weights_json         TEXT NOT NULL,
  concept_vocab_json   TEXT NOT NULL,
  trained_samples      INTEGER NOT NULL DEFAULT 0,
  validation_auc       REAL,
  updated_at           TEXT NOT NULL
);

-- ============================================================================
-- 8. SYCOPHANCY AUDIT LOGS (#12)
-- ============================================================================
CREATE TABLE sycophancy_audit_logs (
  id                   TEXT PRIMARY KEY,
  session_id           TEXT REFERENCES study_sessions(id) ON DELETE SET NULL,
  primary_model        TEXT NOT NULL,
  auditor_model        TEXT NOT NULL,
  audit_mode           TEXT NOT NULL CHECK (audit_mode IN ('cross_model', 'adversarial_same_model')),
  sycophancy_detected  INTEGER NOT NULL CHECK (sycophancy_detected IN (0, 1)),
  severity             TEXT NOT NULL CHECK (severity IN ('none', 'mild', 'severe')),
  findings_json        TEXT NOT NULL DEFAULT '[]',
  audited_at           TEXT NOT NULL
);
