-- Socrates Pedagogy UDR Upgrades
-- Migration: 0002_pedagogy_udr.sql
-- Additive, non-destructive ALTER TABLE migration for:
--   #3 User-selectable daily review target + soft retention warnings
--   #4 Successive-relearning 3-session consolidation criterion
--   #6 Live confidence-bias calibration + delayed cue-only JOLs

ALTER TABLE concepts
  ADD COLUMN consolidated_sessions INTEGER NOT NULL DEFAULT 0;

ALTER TABLE concepts
  ADD COLUMN last_consolidated_date TEXT;

ALTER TABLE concepts
  ADD COLUMN is_consolidated INTEGER NOT NULL DEFAULT 0 CHECK (is_consolidated IN (0, 1));

ALTER TABLE concepts
  ADD COLUMN calibration_samples INTEGER NOT NULL DEFAULT 0;

ALTER TABLE fsrs_cards
  ADD COLUMN delayed_jol_score REAL CHECK (
    delayed_jol_score IS NULL OR (delayed_jol_score >= 0.0 AND delayed_jol_score <= 1.0)
  );

ALTER TABLE fsrs_cards
  ADD COLUMN delayed_jol_at TEXT;

ALTER TABLE courses
  ADD COLUMN daily_review_target INTEGER NOT NULL DEFAULT 30 CHECK (daily_review_target >= 1);
