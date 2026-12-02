-- Multi-coach & multi-court support for training classes (keeping primary coach_id & court_id for backward compatibility)
CREATE TABLE IF NOT EXISTS "training_class_coaches" (
  "class_id" INTEGER NOT NULL,
  "coach_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "training_class_coaches_pkey" PRIMARY KEY ("class_id", "coach_id"),
  CONSTRAINT "training_class_coaches_class_id_fkey"
    FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "training_class_coaches_coach_id_fkey"
    FOREIGN KEY ("coach_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_training_class_coaches_coach" ON "training_class_coaches"("coach_id");

INSERT INTO "training_class_coaches" ("class_id", "coach_id")
SELECT "id", "coach_id" FROM "training_classes"
WHERE "coach_id" IS NOT NULL
ON CONFLICT ("class_id", "coach_id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "training_class_courts" (
  "class_id" INTEGER NOT NULL,
  "court_id" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "training_class_courts_pkey" PRIMARY KEY ("class_id", "court_id"),
  CONSTRAINT "training_class_courts_class_id_fkey"
    FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "training_class_courts_court_id_fkey"
    FOREIGN KEY ("court_id") REFERENCES "courts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_training_class_courts_court" ON "training_class_courts"("court_id");

INSERT INTO "training_class_courts" ("class_id", "court_id")
SELECT "id", "court_id" FROM "training_classes"
WHERE "court_id" IS NOT NULL
ON CONFLICT ("class_id", "court_id") DO NOTHING;
