#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIGRATIONS_DIR="$SCRIPT_DIR/../migrations"
MIGRATION_0001="$MIGRATIONS_DIR/0001_init.sql"
MIGRATION_0002="$MIGRATIONS_DIR/0002_pedagogy_udr.sql"
MIGRATION_0003="$MIGRATIONS_DIR/0003_wave2.sql"
MIGRATION_0004="$MIGRATIONS_DIR/0004_security_grounding.sql"
TMP_DB="$(mktemp "${TMPDIR:-/tmp}/socrates-schema-test-XXXXXX.sqlite")"
trap 'rm -f "$TMP_DB" "$TMP_DB-wal" "$TMP_DB-shm"' EXIT

# Cross-OS SQLite runner: uses system sqlite3 when it has FTS5 (Linux/Homebrew),
# otherwise falls back seamlessly to Node + better-sqlite3 (macOS stock / Windows).
USE_NODE_SQLITE=0
if [ "${FORCE_NODE_SQLITE:-0}" = "1" ] || ! command -v sqlite3 >/dev/null 2>&1 || ! sqlite3 :memory: "CREATE VIRTUAL TABLE t USING fts5(x);" >/dev/null 2>&1; then
  USE_NODE_SQLITE=1
fi

exec_sqlite_file() {
  local sql_file="$1"
  if [ "$USE_NODE_SQLITE" = "1" ]; then
    node -e "
      import('node:fs').then(async ({ default: fs }) => {
        const { default: Database } = await import('better-sqlite3');
        const db = new Database(process.argv[1]);
        try { db.exec(fs.readFileSync(process.argv[2], 'utf8')); } finally { db.close(); }
      }).catch((e) => { console.error(e.message); process.exit(1); });
    " "$TMP_DB" "$sql_file"
  else
    sqlite3 -bail "$TMP_DB" < "$sql_file"
  fi
}

run_sql() {
  if [ "$USE_NODE_SQLITE" = "1" ]; then
    node -e "
      import('better-sqlite3').then(({ default: Database }) => {
        const db = new Database(process.argv[1]);
        try {
          db.pragma('foreign_keys = ON');
          const sql = process.argv[2].trim();
          const hasMultiple = sql.replace(/;\s*$/, '').includes(';');
          if (!hasMultiple && /^SELECT\b/i.test(sql)) {
            const rows = db.prepare(sql).raw().all();
            for (const row of rows) console.log(row.join('|'));
          } else {
            db.exec(sql);
          }
        } finally { db.close(); }
      }).catch((e) => { console.error(e.message); process.exit(1); });
    " "$TMP_DB" "$1"
  else
    sqlite3 -bail "$TMP_DB" "PRAGMA foreign_keys = ON; $1"
  fi
}

expect_fail() {
  local label="$1"
  local sql="$2"
  if run_sql "$sql" >/dev/null 2>&1; then
    echo "FAIL: expected error for [$label], but succeeded!"
    exit 1
  fi
  echo "PASS (blocked as expected): $label"
}

echo "1) Applying 0001_init.sql, 0002_pedagogy_udr.sql, 0003_wave2.sql, 0004_security_grounding.sql in order..."
exec_sqlite_file "$MIGRATION_0001"
echo "PASS: 0001_init.sql applied cleanly"
exec_sqlite_file "$MIGRATION_0002"
echo "PASS: 0002_pedagogy_udr.sql applied cleanly"
exec_sqlite_file "$MIGRATION_0003"
echo "PASS: 0003_wave2.sql applied cleanly"
exec_sqlite_file "$MIGRATION_0004"
echo "PASS: 0004_security_grounding.sql applied cleanly"

echo "2) Seeding course, source, concepts, proposition, question..."
run_sql "
INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
  VALUES ('c1','mir-cardio','MIR Cardiology','medicine','1.0.0','/courses/mir-cardio','2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
  VALUES ('s1','c1','pdf','CTO Cardio','private/cto.pdf','abc123',0,'2026-12-17T00:00:00Z','{}');
INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, last_taught_at, last_tested_at, deprecated_at, created_at, updated_at)
  VALUES ('k1','cardio.frank-starling','Frank-Starling Law','medicine',0,0,0.0,NULL,NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, last_taught_at, last_tested_at, deprecated_at, created_at, updated_at)
  VALUES ('k2','cardio.preload','Preload','medicine',2,1,0.0,NULL,NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO course_concept_map (course_id, course_version, course_slug, concept_id, target_level)
  VALUES ('c1','1.0.0','cardio/frank-starling','k1',4);
INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, confidence_when_errored, deprecated_at, created_at, updated_at)
  VALUES ('p_unv','k1','fact','Uncited claim',NULL,'unverified',NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, confidence_when_errored, deprecated_at, created_at, updated_at)
  VALUES ('p_ver','k1','fact','Increased preload increases stroke volume',NULL,'verified_source',NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
  VALUES ('p_ver','s1','Ch.1 · p.12','Increased preload increases stroke volume',0.97);
INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation, source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, deprecated_at, tags_json)
  VALUES ('q_mir','c1','k1','mcq','Stem','[\"A\",\"B\"]','A','Exp','s1','p.12','excerpt',0.95,'verified_source',1,NULL,'[]');
"

echo "3) Verifying Grounding Gate blocks unverified propositions & source-less verified questions..."
expect_fail "unverified proposition into fsrs_cards" \
  "INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended, suspend_reason) VALUES ('f_bad1','c1','k1','p_unv',NULL,'dynamic_recall',0,'2026-12-18T00:00:00Z',0,0,0,0,0,0,NULL,0,NULL);"

expect_fail "verified_source question with NULL source_id (Carbon #2)" \
  "INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation, source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, deprecated_at, tags_json) VALUES ('q_bad','c1','k1','mcq','Stem','[]','A','Exp',NULL,NULL,NULL,0.95,'verified_source',1,NULL,'[]');"

echo "4) Verifying valid grounded cards insert cleanly + Carbon #1 standalone Anki deck + overlay confirmation + DELETE FROM courses..."
run_sql "
INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended, suspend_reason)
  VALUES ('f_prop','c1','k1','p_ver',NULL,'dynamic_recall',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended, suspend_reason)
  VALUES ('f_q','c1','k1',NULL,'q_mir','mcq',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
-- Standalone Anki import (course_id IS NULL, human_confirmed — Carbon #1)
INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation, source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, deprecated_at, tags_json)
  VALUES ('q_anki',NULL,'k1','anki_basic','Front',NULL,'Back','Exp',NULL,NULL,NULL,NULL,'human_confirmed',0,NULL,'[\"anki\"]');
INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended, suspend_reason)
  VALUES ('f_anki',NULL,'k1',NULL,'q_anki','anki_import',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
INSERT INTO lesson_visual_overlays (id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote, visual_kind, title, payload_json, layout_align, user_confirmed, estimated_usd, created_at)
  VALUES ('ov1','c1','lesson-1','sha256-abc','Increased preload increases stroke volume','layered_svg','Preload diagram','{\"svg\":\"<svg/>\"}','right_sticky',1,0.0,'2026-12-17T00:00:00Z');
"
expect_fail "lesson_visual_overlays rejects user_confirmed = 0" \
  "INSERT INTO lesson_visual_overlays (id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote, visual_kind, title, payload_json, layout_align, user_confirmed, estimated_usd, created_at) VALUES ('ov_bad','c1','lesson-1','sha256-abc','quote','diagram','Unconfirmed','{}','center',0,0.0,'2026-12-17T00:00:00Z');"
OVERLAY_COUNT="$(run_sql "SELECT COUNT(*) FROM lesson_visual_overlays WHERE id = 'ov1' AND deleted_at IS NULL;")"
[ "$OVERLAY_COUNT" = "1" ] || { echo "FAIL: lesson_visual_overlays row missing"; exit 1; }
echo "PASS: #8 lesson_visual_overlays stores confirmed overlays and rejects unconfirmed inserts"

run_sql "DELETE FROM courses WHERE id = 'c1';"
REMAINING="$(run_sql "SELECT COUNT(*) FROM fsrs_cards WHERE id = 'f_q' AND course_id IS NULL;")"
[ "$REMAINING" = "1" ] || { echo "FAIL: f_q missing or course_id not nulled after course delete"; exit 1; }
OVERLAYS_AFTER_DELETE="$(run_sql "SELECT COUNT(*) FROM lesson_visual_overlays WHERE id = 'ov1';")"
[ "$OVERLAYS_AFTER_DELETE" = "0" ] || { echo "FAIL: overlay did not cascade with course delete"; exit 1; }
echo "PASS: Carbon #1 (DELETE FROM courses succeeds & standalone Anki works; overlays cascade)"

echo "5) Verifying Carbon #2 (DELETE FROM proposition_sources auto-retracts & suspends FSRS card)..."
run_sql "DELETE FROM proposition_sources WHERE proposition_id = 'p_ver';"
SUSPENDED="$(run_sql "SELECT suspended || ':' || suspend_reason FROM fsrs_cards WHERE id = 'f_prop';")"
[ "$SUSPENDED" = "1:proposition_retracted" ] || { echo "FAIL: expected 1:proposition_retracted, got $SUSPENDED"; exit 1; }
expect_fail "re-activating retracted card must abort" \
  "UPDATE fsrs_cards SET suspended = 0 WHERE id = 'f_prop';"
echo "PASS: Carbon #2 (source deletion retracts proposition & suspends active FSRS card cleanly)"

echo "6) Verifying Carbon #5 (FTS5 search & Socratic synthetic Again debounce #12)..."
FTS_HITS="$(run_sql "SELECT COUNT(*) FROM concepts_fts WHERE concepts_fts MATCH 'Starling';")"
[ "$FTS_HITS" = "1" ] || { echo "FAIL: concepts_fts returned $FTS_HITS"; exit 1; }
run_sql "
INSERT INTO study_sessions (id, course_id, mode, pinned_provider, started_at, ended_at, summary_json, graph_synced)
  VALUES ('sess1',NULL,'socratic_exam','opencode','2026-12-17T00:00:00Z',NULL,'{}',0);
INSERT INTO review_logs (id, card_id, session_id, rating, source_event, stated_confidence, was_correct, response_ms, thinking_field_text, state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at)
  VALUES ('r1','f_q','sess1',1,'socratic_synthetic_again',0.8,0,1200,'thought',0,1.0,5.0,1,'2026-12-17T00:01:00Z');
"
expect_fail "second synthetic Socratic Again on same (card, session) (Carbon #12)" \
  "INSERT INTO review_logs (id, card_id, session_id, rating, source_event, stated_confidence, was_correct, response_ms, thinking_field_text, state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at) VALUES ('r2','f_q','sess1',1,'socratic_synthetic_again',0.8,0,1200,'thought2',0,1.0,5.0,1,'2026-12-17T00:02:00Z');"
echo "PASS: Carbon #5 & #12 (FTS5 works + Socratic debounce enforced)"

echo "7) Verifying Carbon #11 (deprecation auto-suspends active cards)..."
run_sql "UPDATE concepts SET deprecated_at = '2026-12-17T01:00:00Z' WHERE id = 'k1';"
DEP="$(run_sql "SELECT suspended || ':' || suspend_reason FROM fsrs_cards WHERE id = 'f_q';")"
[ "$DEP" = "1:content_deprecated" ] || { echo "FAIL: expected 1:content_deprecated, got $DEP"; exit 1; }
echo "PASS: Carbon #11 (deprecation auto-suspends FSRS cards)"

echo "8) Verifying Wave 2 schema tables & constraints..."
run_sql "
INSERT INTO weekly_milestones (id, course_id, week_start_iso, target_reviews, target_sessions, target_concepts, notes, created_at, updated_at)
  VALUES ('wm1',NULL,'2026-12-14',120,6,4,'Weekly contract','2026-12-14T00:00:00Z','2026-12-14T00:00:00Z');
INSERT INTO kg_implicit_reinforcements (id, source_concept_id, prereq_concept_id, review_log_id, credit_factor, stability_before, stability_after, credited_at)
  VALUES ('kg1','k1','k2','r1',0.35,2.0,2.175,'2026-12-17T00:05:00Z');
INSERT INTO dkt_vertical_models (vertical, model_version, hidden_dim, weights_json, concept_vocab_json, trained_samples, validation_auc, updated_at)
  VALUES ('cardio',1,16,'{\"w\":[]}','[\"k1\",\"k2\"]',100,0.82,'2026-12-17T00:00:00Z');
INSERT INTO sycophancy_audit_logs (id, session_id, primary_model, auditor_model, audit_mode, sycophancy_detected, severity, findings_json, audited_at)
  VALUES ('sa1','sess1','model-a','model-b','cross_model',0,'none','[]','2026-12-17T00:06:00Z');
"
expect_fail "duplicate weekly milestone for same (course, week)" \
  "INSERT INTO weekly_milestones (id, course_id, week_start_iso, target_reviews, target_sessions, target_concepts, notes, created_at, updated_at) VALUES ('wm2',NULL,'2026-12-14',100,5,5,NULL,'2026-12-14T00:00:00Z','2026-12-14T00:00:00Z');"
expect_fail "weekly_milestones rejects target_reviews < 1" \
  "INSERT INTO weekly_milestones (id, course_id, week_start_iso, target_reviews, target_sessions, target_concepts, notes, created_at, updated_at) VALUES ('wm_bad',NULL,'2026-12-21',0,5,5,NULL,'2026-12-21T00:00:00Z','2026-12-21T00:00:00Z');"
expect_fail "kg_implicit_reinforcements rejects credit_factor > 1.0" \
  "INSERT INTO kg_implicit_reinforcements (id, source_concept_id, prereq_concept_id, review_log_id, credit_factor, stability_before, stability_after, credited_at) VALUES ('kg_bad','k1','k2','r1',1.2,2.0,2.4,'2026-12-17T00:05:00Z');"
expect_fail "review_logs rejects unknown retrieval_mode" \
  "INSERT INTO review_logs (id, card_id, session_id, rating, source_event, stated_confidence, was_correct, response_ms, thinking_field_text, state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at, retrieval_mode) VALUES ('r_bad','f_anki','sess1',3,'fsrs_review',NULL,1,500,NULL,0,1.0,5.0,1,'2026-12-17T00:03:00Z','bogus_mode');"
WM_COUNT="$(run_sql "SELECT COUNT(*) FROM weekly_milestones WHERE id = 'wm1';")"
KG_COUNT="$(run_sql "SELECT COUNT(*) FROM kg_implicit_reinforcements WHERE id = 'kg1';")"
DKT_COUNT="$(run_sql "SELECT COUNT(*) FROM dkt_vertical_models WHERE vertical = 'cardio' AND validation_auc = 0.82;")"
SA_COUNT="$(run_sql "SELECT COUNT(*) FROM sycophancy_audit_logs WHERE id = 'sa1' AND severity = 'none';")"
[ "$WM_COUNT" = "1" ] && [ "$KG_COUNT" = "1" ] && [ "$DKT_COUNT" = "1" ] && [ "$SA_COUNT" = "1" ] || {
  echo "FAIL: wave2 table verification failed (wm=$WM_COUNT kg=$KG_COUNT dkt=$DKT_COUNT sa=$SA_COUNT)"
  exit 1
}
echo "PASS: Wave 2 tables (weekly_milestones, kg_implicit_reinforcements, dkt_vertical_models, sycophancy_audit_logs) & constraints verified"

echo "9) Verifying MED-05 (AFTER UPDATE match_score < 0.85 retracts & suspends FSRS card)..."
run_sql "
INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, confidence_when_errored, deprecated_at, created_at, updated_at)
  VALUES ('p_upd','k2','fact','Preload stretch law',NULL,'verified_source',NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
  VALUES ('p_upd','s1','Ch.1 · p.14','Preload stretch law',0.95);
INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended, suspend_reason)
  VALUES ('f_upd',NULL,'k2','p_upd',NULL,'dynamic_recall',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
UPDATE proposition_sources SET match_score = 0.50 WHERE proposition_id = 'p_upd';
"
UPD_SUSPENDED="$(run_sql "SELECT suspended || ':' || suspend_reason FROM fsrs_cards WHERE id = 'f_upd';")"
[ "$UPD_SUSPENDED" = "1:proposition_retracted" ] || { echo "FAIL: expected 1:proposition_retracted on match_score drop, got $UPD_SUSPENDED"; exit 1; }
echo "PASS: MED-05 (UPDATE match_score < 0.85 auto-retracts proposition & suspends FSRS card)"

echo "ALL SOCRATES SCHEMA VERIFICATION CHECKS PASSED."
