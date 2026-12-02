-- Normalize legacy Gà Chiến student codes and reserve numbers for new enrollments.
WITH candidates AS (
    SELECT s."user_id", s."student_code" AS old_code, b."id" AS branch_id, b."code" AS branch_code,
        row_number() OVER (PARTITION BY b."id" ORDER BY s."student_code") AS position
    FROM "student_profiles" s
    JOIN "branches" b ON b."id" = s."branch_id"
    WHERE s."is_ga_chien" AND s."training_mode" = 'monthly' AND s."audience" = 'kid'
        AND s."group_type" IS NULL
        AND starts_with(s."student_code", b."code" || '-')
        AND substring(s."student_code" FROM length(b."code") + 1) ~ '^-(NHI|GACHIEN)-[0-9]+$'
), branch_totals AS (
    SELECT branch_id, branch_code, count(*)::integer AS candidate_count
    FROM candidates
    GROUP BY branch_id, branch_code
), occupied_codes AS (
    SELECT "student_code" AS code FROM "student_profiles"
    UNION ALL
    SELECT "username" AS code FROM "users"
), branch_limits AS (
    SELECT t.branch_id, t.candidate_count,
        COALESCE(max(substring(substring(o.code FROM length(t.branch_code) + 5) FROM '^[0-9]+$')::integer), 0) AS last_used
    FROM branch_totals t
    LEFT JOIN occupied_codes o ON starts_with(o.code, t.branch_code || '-GA-')
    GROUP BY t.branch_id, t.candidate_count
), reserved AS (
    INSERT INTO "student_code_sequences" AS seq ("branch_id", "category", "last_number")
    SELECT branch_id, 'GA', last_used + candidate_count
    FROM branch_limits
    ORDER BY branch_id
    ON CONFLICT ("branch_id", "category") DO UPDATE SET "last_number" =
        GREATEST(seq."last_number" + (SELECT candidate_count FROM branch_limits WHERE branch_id = seq."branch_id"),
            EXCLUDED."last_number")
    RETURNING "branch_id", "last_number"
), assignments AS (
    SELECT c."user_id", c.old_code, c.branch_code,
        (r."last_number" - t.candidate_count + c.position)::text AS number
    FROM candidates c
    JOIN reserved r ON r."branch_id" = c.branch_id
    JOIN branch_totals t ON t.branch_id = c.branch_id
)
UPDATE "student_profiles" s
SET "student_code" = a.branch_code || '-GA-' || lpad(a.number, GREATEST(4, length(a.number)), '0'),
    "updated_at" = CURRENT_TIMESTAMP
FROM assignments a
WHERE s."user_id" = a."user_id" AND s."student_code" = a.old_code AND s."is_ga_chien";
