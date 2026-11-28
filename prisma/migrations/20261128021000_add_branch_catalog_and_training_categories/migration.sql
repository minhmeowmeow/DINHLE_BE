BEGIN;

CREATE TYPE "TrainingGroupType" AS ENUM ('family', 'friends');

ALTER TABLE "branches" ADD COLUMN "code" VARCHAR(8);
CREATE UNIQUE INDEX "branches_code_key" ON "branches"("code");

ALTER TABLE "users" ADD COLUMN "branch_id" INTEGER,
  ADD CONSTRAINT "users_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "student_profiles" ADD COLUMN "branch_id" INTEGER,
  ADD COLUMN "group_type" "TrainingGroupType",
  ADD CONSTRAINT "student_profiles_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "student_profiles_branch_id_idx" ON "student_profiles"("branch_id");

ALTER TABLE "training_classes" ADD COLUMN "group_type" "TrainingGroupType";

CREATE TABLE "student_code_sequences" (
  "branch_id" INTEGER NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "category" VARCHAR(5) NOT NULL,
  "last_number" INTEGER NOT NULL,
  PRIMARY KEY ("branch_id", "category")
);

-- Archive the old demo locations while retaining historical bookings and classes.
UPDATE "branches" SET "is_active" = false
WHERE "code" IS NULL AND "name" IN ('BadmintonHub Cầu Giấy', 'BadmintonHub Thanh Xuân', 'BadmintonHub Long Biên');

UPDATE "courts" SET "available" = false
WHERE "branch_id" IN (
  SELECT id FROM "branches"
  WHERE "code" IS NULL AND "name" IN ('BadmintonHub Cầu Giấy', 'BadmintonHub Thanh Xuân', 'BadmintonHub Long Biên')
);

-- The original seed supplied explicit IDs, so it may have left the sequences behind.
SELECT setval(pg_get_serial_sequence('branches', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 3) FROM "branches"), 3, nextval(pg_get_serial_sequence('branches', 'id'))));
SELECT setval(pg_get_serial_sequence('courts', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 7) FROM "courts"), 7, nextval(pg_get_serial_sequence('courts', 'id'))));

WITH locations(code, name, court_count) AS (
  VALUES
    ('V1', 'VIN OCEAN PARK 1', 4),
    ('V3', 'VIN OCEAN PARK 3', 6),
    ('ĐT', 'ĐA TỐN', 2),
    ('HVNN', 'HỌC VIỆN NÔNG NGHIỆP VIỆT NAM', 7),
    ('TB', 'THCS THẠCH BÀN', 4),
    ('PBC', 'THCS PHAN BỘI CHÂU', 4),
    ('GQ', 'THCS GIA QUẤT', 4),
    ('TT1', 'THCS THƯỢNG THANH 1', 4),
    ('TT2', 'THCS THƯỢNG THANH 2', 4),
    ('CVA', 'TIỂU HỌC CHU VĂN AN', 4),
    ('ĐG', 'TIỂU HỌC ĐỨC GIANG', 4)
), inserted AS (
  INSERT INTO "branches" ("code", "name", "address", "lat", "lng")
  SELECT code, name, '', 0, 0 FROM locations
  RETURNING id, code
)
INSERT INTO "courts" ("name", "branch_id", "price", "available")
SELECT 'Sân ' || n, inserted.id, 0, false
FROM inserted
JOIN locations USING (code)
CROSS JOIN LATERAL generate_series(1, locations.court_count) AS numbers(n);

COMMIT;
