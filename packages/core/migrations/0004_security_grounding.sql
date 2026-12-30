-- ============================================================================
-- Socrates Knowledge Engine — Migration 0004 (Security Hardening: Grounding Gate)
-- ============================================================================
-- MED-05: Close the UPDATE bypass on proposition_sources.
-- Mirrors retract_prop_on_source_delete (0001_init.sql) whenever an UPDATE to
-- match_score or proposition_id leaves a proposition without any verified
-- span having match_score >= 0.85. Updating propositions.verification_status
-- to 'unverified' cascades into suspend_cards_on_prop_retract (0001_init.sql),
-- suspending active fsrs_cards for both OLD.proposition_id and NEW.proposition_id.

CREATE TRIGGER IF NOT EXISTS retract_prop_on_source_update
AFTER UPDATE OF match_score, proposition_id ON proposition_sources
BEGIN
  UPDATE propositions
  SET verification_status = 'unverified',
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  WHERE id = OLD.proposition_id
    AND verification_status = 'verified_source'
    AND NOT EXISTS (
      SELECT 1 FROM proposition_sources
      WHERE proposition_id = OLD.proposition_id AND match_score >= 0.85
    );

  UPDATE propositions
  SET verification_status = 'unverified',
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  WHERE id = NEW.proposition_id
    AND NEW.proposition_id != OLD.proposition_id
    AND verification_status = 'verified_source'
    AND NOT EXISTS (
      SELECT 1 FROM proposition_sources
      WHERE proposition_id = NEW.proposition_id AND match_score >= 0.85
    );
END;
