ALTER TABLE "class_sessions" ADD COLUMN "original_session_date" DATE;

CREATE UNIQUE INDEX "idx_class_sessions_original_date"
ON "class_sessions" ("class_id", "original_session_date")
WHERE "original_session_date" IS NOT NULL;

ALTER TABLE "student_profiles"
ADD COLUMN "tuition_credit" DECIMAL(12, 0) NOT NULL DEFAULT 0;

ALTER TABLE "tuition_statements"
ADD COLUMN "tuition_credit_applied" DECIMAL(12, 0) NOT NULL DEFAULT 0,
ADD COLUMN "cancelled_sessions_after_payment" INTEGER NOT NULL DEFAULT 0;
