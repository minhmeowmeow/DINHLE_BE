BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "map_url" VARCHAR(500),
  ADD COLUMN "display_order" INTEGER;

ALTER TABLE "courts"
  ADD COLUMN "archived_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "courts_archived_not_available" CHECK ("archived_at" IS NULL OR NOT "available");

UPDATE "branches" AS branch
SET "name" = location.name,
    "address" = location.address,
    "map_url" = location.map_url,
    "display_order" = location.display_order
FROM (
  VALUES
    ('ĐT', 'SÂN CẦU LÔNG ĐA TỐN', 'Ngõ 15 Đa Tốn - Gia Lâm', 'https://maps.app.goo.gl/J3Ken42pKW2ywk6u9', 1),
    ('V1', 'SÂN VINHOMES OCEAN PARK 1', 'Hải Đăng 9.25 - Khu đô thị Vinhomes Ocean Park 1', 'https://maps.app.goo.gl/So5be5KUqRYc6eQF9', 2),
    ('V3', 'SÂN VINHOMES OCEAN PARK 3', 'Đại Tài - Nghĩa Trụ - Hưng Yên', 'https://maps.app.goo.gl/VC81gm9n1kSxy2Ek6', 3),
    ('HVNN', 'NHÀ THỂ CHẤT HỌC VIỆN NÔNG NGHIỆP', 'Ngô Xuân Quảng - Trâu Quỳ - Gia Lâm', 'https://maps.app.goo.gl/UsfsPy6PGgnJt9439', 4),
    ('TB', 'TIỂU HỌC THẠCH BÀN B', 'Số 114 ngõ 318 phố Ngọc Trì - tổ dân phố Ngô 2 - phường Long Biên', 'https://maps.app.goo.gl/osZkt2auUYr2HKHy6', 5),
    ('GQ', 'THCS GIA QUẤT', 'Tổ dân phố số 6 cụm Thượng Thanh - phường Bồ Đề', 'https://maps.app.goo.gl/skM86oV9AqxQoctL7', 6),
    ('ĐG', 'TIỂU HỌC ĐỨC GIANG (Thượng Thanh cũ)', 'Ngõ 94 phố Thượng Thanh - tổ dân phố Thượng Thanh 2 - phường Việt Hưng', 'https://maps.app.goo.gl/toAThqmdyE6HZ9cj9', 7),
    ('TT1', 'THCS THƯỢNG THANH 1', 'Số 74 ngõ 94 phố Thượng Thanh - tổ dân phố Thượng Thanh 2 - phường Việt Hưng', 'https://maps.app.goo.gl/FHiT9Te7N47tUU16A', 8),
    ('TT2', 'THCS THƯỢNG THANH 2 (Thanh Am cũ)', 'Tổ dân phố Thượng Thanh 7 - cụm Thượng Thanh - phường Việt Hưng', 'https://maps.app.goo.gl/YA7ZthVnGJzuFAJd7', 9),
    ('PBC', 'THCS PHAN BỘI CHÂU', 'Số 214 đường Cổ Linh - tổ dân phố số 20 - phường Long Biên', 'https://maps.app.goo.gl/1NEBgT3rz6d1RBrz6', 10),
    ('CVA', 'TIỂU HỌC CHU VĂN AN', 'Số 70 phố Kẻ Tạnh - phường Việt Hưng', 'https://www.google.com/maps/search/?api=1&query=70%20ph%E1%BB%91%20K%E1%BA%BB%20T%E1%BA%A1nh%2C%20Vi%E1%BB%87t%20H%C6%B0ng%2C%20H%C3%A0%20N%E1%BB%99i', 11)
) AS location(code, name, address, map_url, display_order)
WHERE branch.code = location.code;

DO $$
DECLARE
  branch_ids INTEGER[];
  court_ids INTEGER[];
  today DATE := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;
BEGIN
  SELECT ARRAY_AGG(id ORDER BY id) INTO branch_ids
  FROM "branches"
  WHERE code IN ('ĐG', 'TT1');

  SELECT ARRAY(
    SELECT id FROM "courts"
    WHERE branch_id = ANY(branch_ids) AND name = 'Sân 4' AND archived_at IS NULL
    ORDER BY id FOR NO KEY UPDATE
  ) INTO court_ids;

  IF cardinality(court_ids) <> 2 OR
     (SELECT COUNT(DISTINCT branch_id) FROM "courts" WHERE id = ANY(court_ids)) <> 2 THEN
    RAISE EXCEPTION 'Expected one Sân 4 in each of ĐG and TT1';
  END IF;

  IF EXISTS (SELECT 1 FROM "bookings" WHERE court_id = ANY(court_ids) AND booking_date >= today AND status <> 'cancelled')
    OR EXISTS (SELECT 1 FROM "court_slots" WHERE court_id = ANY(court_ids) AND slot_date >= today)
    OR EXISTS (SELECT 1 FROM "fixed_schedule_occurrences" WHERE court_id = ANY(court_ids) AND occurrence_date >= today AND status IN ('scheduled', 'rescheduled'))
    OR EXISTS (SELECT 1 FROM "training_classes" WHERE court_id = ANY(court_ids) AND is_active)
    OR EXISTS (SELECT 1 FROM "class_sessions" WHERE court_id = ANY(court_ids) AND session_date >= today AND status = 'scheduled') THEN
    RAISE EXCEPTION 'A court to archive still has active reservations';
  END IF;

  UPDATE "courts"
  SET "available" = FALSE, "archived_at" = CURRENT_TIMESTAMP, "updated_at" = CURRENT_TIMESTAMP
  WHERE id = ANY(court_ids);

  IF EXISTS (
    SELECT 1 FROM UNNEST(branch_ids) AS location(id)
    WHERE (SELECT COUNT(*) FROM "courts" WHERE branch_id = location.id AND archived_at IS NULL) <> 3
  ) THEN
    RAISE EXCEPTION 'Expected three courts at ĐG and TT1 after archiving';
  END IF;
END $$;

COMMIT;
