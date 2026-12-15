-- Only new leads enqueue follow-ups. Existing visitors are not emailed retroactively.
CREATE TABLE trial_followups (
  submission_key TEXT NOT NULL REFERENCES trial_leads(submission_key),
  kind TEXT NOT NULL CHECK (kind IN ('confirmation', 'contact')),
  created_at INTEGER NOT NULL,
  provider_id TEXT,
  completed_at INTEGER,
  first_attempt_at INTEGER,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (submission_key, kind)
);
CREATE INDEX trial_followups_pending ON trial_followups(next_attempt_at) WHERE completed_at IS NULL;
CREATE TRIGGER trial_lead_followups AFTER INSERT ON trial_leads BEGIN
  INSERT INTO trial_followups(submission_key, kind, created_at)
  VALUES (NEW.submission_key, 'confirmation', NEW.created_at), (NEW.submission_key, 'contact', NEW.created_at);
END;
