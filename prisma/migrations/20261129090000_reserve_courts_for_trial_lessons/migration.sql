ALTER TABLE "training_trial_lessons"
  ADD COLUMN "court_id" INTEGER,
  ADD COLUMN "coach_id" UUID,
  ADD CONSTRAINT "training_trial_lessons_court_id_fkey"
    FOREIGN KEY ("court_id") REFERENCES "courts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "training_trial_lessons_coach_id_fkey"
    FOREIGN KEY ("coach_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "idx_trial_lessons_court_start" ON "training_trial_lessons"("court_id", "starts_at");
CREATE INDEX "idx_fixed_occurrences_court_date" ON "fixed_schedule_occurrences"("court_id", "occurrence_date");
