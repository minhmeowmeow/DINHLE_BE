ALTER TABLE "class_sessions"
ADD COLUMN "overrides_recurring" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "idx_class_sessions_recurring_override"
ON "class_sessions" ("class_id", "session_date")
WHERE "overrides_recurring" AND "status" <> 'cancelled';
