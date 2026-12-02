-- CreateTable
CREATE TABLE IF NOT EXISTS "user_activity_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "username" VARCHAR(50) NOT NULL,
    "user_full_name" VARCHAR(100) NOT NULL,
    "user_role" VARCHAR(30) NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "path" VARCHAR(255) NOT NULL,
    "module" VARCHAR(50) NOT NULL,
    "action" VARCHAR(255) NOT NULL,
    "status_code" INTEGER NOT NULL DEFAULT 200,
    "ip_address" VARCHAR(64),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_activity_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_activity_log_user_created" ON "user_activity_logs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_activity_log_created" ON "user_activity_logs"("created_at");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_activity_logs_user_id_fkey'
  ) THEN
    ALTER TABLE "user_activity_logs" ADD CONSTRAINT "user_activity_logs_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
