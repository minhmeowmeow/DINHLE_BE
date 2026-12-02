ALTER TABLE "class_sessions"
  ADD COLUMN "makeup_for_session_id" UUID,
  ADD COLUMN "schedule_cancelled_at" TIMESTAMP(3);
CREATE UNIQUE INDEX "class_sessions_makeup_for_session_id_key" ON "class_sessions" ("makeup_for_session_id");
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_makeup_for_session_id_fkey"
  FOREIGN KEY ("makeup_for_session_id") REFERENCES "class_sessions" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "training_schedule_notifications" (
  "id" UUID NOT NULL,
  "recipient_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "training_schedule_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "training_schedule_notifications_recipient_id_fkey"
    FOREIGN KEY ("recipient_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "training_schedule_notifications_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "class_sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "idx_training_schedule_notifs_recipient" ON "training_schedule_notifications" ("recipient_id", "created_at");
CREATE INDEX "idx_training_schedule_notifs_session" ON "training_schedule_notifications" ("session_id");
