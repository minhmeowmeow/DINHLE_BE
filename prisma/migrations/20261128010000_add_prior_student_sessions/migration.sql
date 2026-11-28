ALTER TABLE "student_profiles" ADD COLUMN "prior_attended_sessions" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "student_profiles_prior_attended_sessions_check" CHECK ("prior_attended_sessions" >= 0);
ALTER TABLE "student_price_history" ADD COLUMN "prior_attended_sessions" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "student_price_history_prior_attended_sessions_check" CHECK ("prior_attended_sessions" >= 0);
