ALTER TABLE "training_classes" ADD COLUMN "is_ga_chien" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "student_profiles"
    ADD COLUMN "is_ga_chien" BOOLEAN NOT NULL DEFAULT FALSE,
    ALTER COLUMN "student_code" TYPE VARCHAR(24);
ALTER TABLE "student_code_sequences" ALTER COLUMN "category" TYPE VARCHAR(8);

UPDATE "training_classes"
SET "is_ga_chien" = TRUE,
    "name" = regexp_replace("name", '^Lớp Nhí[[:space:]]*[-–·][[:space:]]*Gà Chiến', 'Lớp Gà Chiến', 'i')
WHERE "class_type" = 'monthly' AND "audience" = 'kid' AND "group_type" IS NULL
    AND ("code" ~* '(^|-)GACHIEN(-|$)' OR "name" ~* 'gà[[:space:]]+chiến');

WITH latest_class AS (
    SELECT DISTINCT ON (e."student_id") e."student_id", c."is_ga_chien"
    FROM "class_enrollments" e
    JOIN "training_classes" c ON c."id" = e."class_id"
    WHERE c."class_type" = 'monthly' AND c."audience" = 'kid' AND c."group_type" IS NULL
    ORDER BY e."student_id", e."is_active" DESC, e."joined_at" DESC, c."id"
)
UPDATE "student_profiles" s
SET "is_ga_chien" = TRUE
FROM latest_class c
WHERE s."user_id" = c."student_id" AND c."is_ga_chien"
    AND s."training_mode" = 'monthly' AND s."audience" = 'kid' AND s."group_type" IS NULL;
