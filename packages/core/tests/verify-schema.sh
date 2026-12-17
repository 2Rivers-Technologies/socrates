#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIGRATION="$SCRIPT_DIR/../migrations/0001_init.sql"
TMP_DB="$(mktemp /tmp/socrates-schema-test-XXXXXX.sqlite)"
trap 'rm -f "$TMP_DB" "$TMP_DB-wal" "$TMP_DB-shm"' EXIT

run_sql() {
  sqlite3 -bail "$TMP_DB" "PRAGMA foreign_keys = ON; $1"
}

expect_fail() {
  local label="$1"
  local sql="$2"
  if sqlite3 -bail "$TMP_DB" "PRAGMA foreign_keys = ON; $sql" >/dev/null 2>&1; then
    echo "FAIL: expected error for [$label], but succeeded!"
    exit 1
  fi
  echo "PASS (blocked as expected): $label"
}

echo "1) Applying 0001_init.sql..."
sqlite3 -bail "$TMP_DB" < "$MIGRATION"
echo "PASS: 0001_init.sql applied cleanly"

echo "2) Seeding course, source, concept, proposition, question..."
run_sql "
INSERT INTO courses VALUES ('c1','mir-cardio','MIR Cardiology','medicine','1.0.0','/courses/mir-cardio','2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO sources VALUES ('s1','c1','pdf','CTO Cardio','private/cto.pdf','abc123',0,'2026-12-17T00:00:00Z','{}');
INSERT INTO concepts VALUES ('k1','cardio.frank-starling','Frank-Starling Law','medicine',0,0,0.0,NULL,NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO course_concept_map VALUES ('c1','1.0.0','cardio/frank-starling','k1',4);
INSERT INTO propositions VALUES ('p_unv','k1','fact','Uncited claim',NULL,'unverified',NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO propositions VALUES ('p_ver','k1','fact','Increased preload increases stroke volume',NULL,'verified_source',NULL,NULL,'2026-12-17T00:00:00Z','2026-12-17T00:00:00Z');
INSERT INTO proposition_sources VALUES ('p_ver','s1','Ch.1 · p.12','Increased preload increases stroke volume',0.97);
INSERT INTO question_bank VALUES ('q_mir','c1','k1','mcq','Stem','[\"A\",\"B\"]','A','Exp','s1','p.12','excerpt',0.95,'verified_source',1,NULL,'[]');
"

echo "3) Verifying Grounding Gate blocks unverified propositions & source-less verified questions..."
expect_fail "unverified proposition into fsrs_cards" \
  "INSERT INTO fsrs_cards VALUES ('f_bad1','c1','k1','p_unv',NULL,'dynamic_recall',0,'2026-12-18T00:00:00Z',0,0,0,0,0,0,NULL,0,NULL);"

expect_fail "verified_source question with NULL source_id (Carbon #2)" \
  "INSERT INTO question_bank VALUES ('q_bad','c1','k1','mcq','Stem','[]','A','Exp',NULL,NULL,NULL,0.95,'verified_source',1,NULL,'[]');"

echo "4) Verifying valid grounded cards insert cleanly + Carbon #1 standalone Anki deck + DELETE FROM courses..."
run_sql "
INSERT INTO fsrs_cards VALUES ('f_prop','c1','k1','p_ver',NULL,'dynamic_recall',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
INSERT INTO fsrs_cards VALUES ('f_q','c1','k1',NULL,'q_mir','mcq',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
-- Standalone Anki import (course_id IS NULL, human_confirmed — Carbon #1)
INSERT INTO question_bank VALUES ('q_anki',NULL,'k1','anki_basic','Front',NULL,'Back','Exp',NULL,NULL,NULL,NULL,'human_confirmed',0,NULL,'[\"anki\"]');
INSERT INTO fsrs_cards VALUES ('f_anki',NULL,'k1',NULL,'q_anki','anki_import',0,'2026-12-18T00:00:00Z',1.0,5.0,0,1,1,0,NULL,0,NULL);
-- Uninstalling course must NOT crash on FK (Carbon #1)!
DELETE FROM courses WHERE id = 'c1';
"
REMAINING="$(run_sql "SELECT COUNT(*) FROM fsrs_cards WHERE id = 'f_q' AND course_id IS NULL;")"
[ "$REMAINING" = "1" ] || { echo "FAIL: f_q missing or course_id not nulled after course delete"; exit 1; }
echo "PASS: Carbon #1 (DELETE FROM courses succeeds & standalone Anki works)"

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
INSERT INTO study_sessions VALUES ('sess1',NULL,'socratic_exam','opencode','2026-12-17T00:00:00Z',NULL,'{}',0);
INSERT INTO review_logs VALUES ('r1','f_q','sess1',1,'socratic_synthetic_again',0.8,0,1200,'thought',0,1.0,5.0,1,'2026-12-17T00:01:00Z');
"
expect_fail "second synthetic Socratic Again on same (card, session) (Carbon #12)" \
  "INSERT INTO review_logs VALUES ('r2','f_q','sess1',1,'socratic_synthetic_again',0.8,0,1200,'thought2',0,1.0,5.0,1,'2026-12-17T00:02:00Z');"
echo "PASS: Carbon #5 & #12 (FTS5 works + Socratic debounce enforced)"

echo "7) Verifying Carbon #11 (deprecation auto-suspends active cards)..."
run_sql "UPDATE concepts SET deprecated_at = '2026-12-17T01:00:00Z' WHERE id = 'k1';"
DEP="$(run_sql "SELECT suspended || ':' || suspend_reason FROM fsrs_cards WHERE id = 'f_q';")"
[ "$DEP" = "1:content_deprecated" ] || { echo "FAIL: expected 1:content_deprecated, got $DEP"; exit 1; }
echo "PASS: Carbon #11 (deprecation auto-suspends FSRS cards)"

echo "ALL SOCRATES SCHEMA VERIFICATION CHECKS PASSED."
