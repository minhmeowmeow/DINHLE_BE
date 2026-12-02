import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const prisma = new PrismaClient();

const DEFAULT_XLSX_PATH =
  process.env.XLSX_PATH ||
  'C:\\Users\\minh1\\.gemini\\antigravity\\brain\\b4c6e9e1-dd76-43cf-b807-1c162d56362a\\.user_uploaded\\media_1796122551452_fa23c18a.xlsx';

const EXTRACT_DIR = path.join(os.tmpdir(), 'dinhle_xlsx_inspect');

type SectionKind = 'gachien' | 'nhi' | 'lon' | 'rieng';

interface MergeRange {
  topRow: number;
  bottomRow: number;
  leftCol: string;
  rightCol: string;
}

interface ParsedRow {
  rowNum: number;
  section: SectionKind;
  rawName: string;
  cleanName: string;
  studentKey: string;
  contact: string;
  schedule: string;
  sessions: number;
  baseFee: number;
  actualFee: number;
  note: string;
  dob: Date | null;
  address: string;
  explicitDays: number[];
  colorStatus: 'left' | 'paused' | null;
}

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}
function colToNum(col: string): number {
  let num = 0;
  for (let i = 0; i < col.length; i++) num = num * 26 + (col.charCodeAt(i) - 64);
  return num;
}
function numToCol(num: number): string {
  let s = '';
  let n = num;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
function cleanStudentName(rawName: string): string {
  return rawName
    .replace(/\r|\n/g, ' ')
    .replace(/^\(\s*(?:150k|120k|100k|70k|Nhí)\s*\)\s*/i, '')
    .replace(/\s*\(Ken\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function normalizeKey(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}
function parseDob(rawVal: string | undefined): Date | null {
  if (!rawVal) return null;
  const num = Number(rawVal.trim());
  if (!Number.isFinite(num)) return null;
  if (num >= 1950 && num <= 2025) return new Date(Date.UTC(Math.round(num), 0, 1));
  if (num >= 20000 && num <= 50000) return new Date(Date.UTC(1899, 11, 30) + Math.round(num) * 86400 * 1000);
  return null;
}
function parseExplicitDays(note: string): number[] {
  const days: number[] = [];
  const paren = note.match(/\(([^)]+)\)/);
  if (paren) {
    const inner = paren[1];
    if (!/(?:từ|tu|\d{1,2}\/\d{1,2})/i.test(inner)) {
      const nums = inner
        .replace(/giá\s*cũ.*$/i, '')
        .split(/[,\s+]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 30);
      days.push(...nums);
    }
  }
  if (days.length === 0 && /^\d+(?:\.0)?$/.test(note.trim())) {
    const n = Number(note.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 30) days.push(n);
  }
  return Array.from(new Set(days)).sort((a, b) => a - b);
}
function parseWeekdays(schedule: string): number[] {
  if (!schedule || /linh\s*hoạt/i.test(schedule)) return [];
  const days = new Set<number>();
  if (/\bT2\b/i.test(schedule)) days.add(1);
  if (/\bT3\b/i.test(schedule)) days.add(2);
  if (/\bT4\b/i.test(schedule)) days.add(3);
  if (/\bT5\b/i.test(schedule)) days.add(4);
  if (/\bT6\b/i.test(schedule)) days.add(5);
  if (/\bT7\b/i.test(schedule)) days.add(6);
  if (/\bCN\b/i.test(schedule)) days.add(0);
  return Array.from(days).sort();
}
function mapClasses(section: SectionKind, schedule: string, contact: string) {
  const days = parseWeekdays(schedule);
  if (section === 'gachien') return [{ classCode: 'V1-GACHIEN', registeredWeekdays: [6, 0] }];
  if (section === 'nhi') {
    const res: Array<{ classCode: string; registeredWeekdays: number[] }> = [];
    const t35 = days.filter((d) => d === 2 || d === 4);
    if (t35.length > 0) res.push({ classCode: 'V1-NHI-T35', registeredWeekdays: t35 });
    const t7cn = days.filter((d) => d === 6 || d === 0);
    if (t7cn.length > 0) res.push({ classCode: 'V1-NHI-T7CN', registeredWeekdays: t7cn });
    if (res.length === 0) res.push({ classCode: 'V1-NHI-T7CN', registeredWeekdays: [6, 0] });
    return res;
  }
  if (section === 'lon') {
    if (/8-10h|sáng/i.test(schedule)) return [{ classCode: 'V1-LON-SANG', registeredWeekdays: [2, 5] }];
    const evening = days.filter((d) => d >= 1 && d <= 6);
    const res: Array<{ classCode: string; registeredWeekdays: number[] }> = [];
    if (evening.length > 0) res.push({ classCode: 'V1-LON-TOI', registeredWeekdays: evening });
    if (days.includes(0)) res.push({ classCode: 'V1-LON-CN', registeredWeekdays: [0] });
    if (res.length === 0) res.push({ classCode: 'V1-LON-TOI', registeredWeekdays: [2, 4] });
    return res;
  }
  if (/Lớp cầu lông Vin sáng/i.test(contact)) {
    return [{ classCode: 'V1-RIENG-SANGT4', registeredWeekdays: [3] }];
  }
  return [{ classCode: 'V1-RIENG-1121', registeredWeekdays: days.length ? days : [6, 0] }];
}

function parseT11Sheet(): ParsedRow[] {
  if (!fs.existsSync(path.join(EXTRACT_DIR, 'xl', 'sharedStrings.xml'))) {
    if (fs.existsSync(EXTRACT_DIR)) fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
    execSync(
      `powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${DEFAULT_XLSX_PATH.replace(/'/g, "''")}', '${EXTRACT_DIR.replace(/'/g, "''")}')"`,
      { stdio: 'inherit' },
    );
  }
  const wbXml = fs.readFileSync(path.join(EXTRACT_DIR, 'xl', 'workbook.xml'), 'utf8');
  const relsXml = fs.readFileSync(path.join(EXTRACT_DIR, 'xl', '_rels', 'workbook.xml.rels'), 'utf8');
  const relMap = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    relMap.set(m[1], m[2].replace(/^\/?xl\//, ''));
  }
  let t11Path = '';
  for (const m of wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    if (decodeXml(m[1]).trim() === 'Vin T11') {
      t11Path = path.join(EXTRACT_DIR, 'xl', relMap.get(m[2])!);
    }
  }
  const ssXml = fs.readFileSync(path.join(EXTRACT_DIR, 'xl', 'sharedStrings.xml'), 'utf8');
  const sharedStrings = [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')),
  );
  const stylesXml = fs.readFileSync(path.join(EXTRACT_DIR, 'xl', 'styles.xml'), 'utf8');
  const fontsBlock = (stylesXml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/) || [])[1] || '';
  const fontRgbs = [...fontsBlock.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map(
    (m) => ((m[1] || '').match(/<color\b[^>]*\brgb="([^"]+)"/) || [])[1]?.toUpperCase() || '',
  );
  const cellXfsBlock = (stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
  const styleFonts = [...cellXfsBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)].map(
    (m) => fontRgbs[Number(((m[1] || '').match(/\bfontId="(\d+)"/) || [])[1] || 0)] || '',
  );

  const xml = fs.readFileSync(t11Path, 'utf8');
  const mergeByCell = new Map<string, MergeRange>();
  for (const m of xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const range: MergeRange = { leftCol: m[1], topRow: Number(m[2]), rightCol: m[3], bottomRow: Number(m[4]) };
    for (let r = range.topRow; r <= range.bottomRow; r++) {
      for (let c = colToNum(range.leftCol); c <= colToNum(range.rightCol); c++) {
        mergeByCell.set(`${numToCol(c)}${r}`, range);
      }
    }
  }
  const rawRows = new Map<number, Record<string, string>>();
  const rawStyles = new Map<number, Record<string, number>>();
  for (const r of xml.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const rn = Number(r[1]);
    const cells: Record<string, string> = {};
    const st: Record<string, number> = {};
    for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] || '';
      const col = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
      if (!col) continue;
      const sAttr = (attrs.match(/\bs="(\d+)"/) || [])[1];
      if (sAttr !== undefined) st[col] = Number(sAttr);
      if (!body) continue;
      const t = (attrs.match(/\bt="([^"]+)"/) || [])[1];
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      const isVal = (body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/) || [])[1];
      let val = v ?? isVal ?? '';
      if (t === 's' && val !== '') val = sharedStrings[Number(val)] ?? '';
      else if (t === 'b') val = val === '1' ? 'TRUE' : 'FALSE';
      else if (t === 'str' || t === 'inlineStr') val = decodeXml(val);
      if (val !== '') cells[col] = val;
    }
    if (Object.keys(cells).length > 0) {
      rawRows.set(rn, cells);
      rawStyles.set(rn, st);
    }
  }
  const getCell = (rn: number, col: string) => {
    const direct = rawRows.get(rn)?.[col];
    if (direct !== undefined && direct !== '') return direct;
    const merge = mergeByCell.get(`${col}${rn}`);
    return merge ? rawRows.get(merge.topRow)?.[merge.leftCol] ?? '' : '';
  };

  let sec: SectionKind | null = null;
  const maxRow = Math.max(...rawRows.keys());
  const out: ParsedRow[] = [];
  for (let rn = 3; rn <= maxRow; rn++) {
    const cells = rawRows.get(rn);
    if (!cells) continue;
    const colA = (cells['A'] || '').trim();
    if (/^GÀ\s*CHIẾN/i.test(colA)) { sec = 'gachien'; continue; }
    if (/^LỚP\s*NHÍ/i.test(colA)) { sec = 'nhi'; continue; }
    if (/^LỚP\s*LỚN/i.test(colA)) { sec = 'lon'; continue; }
    if (/^LỚP\s*KÈM\s*RIÊNG/i.test(colA)) { sec = 'rieng'; continue; }
    if (/^TỔNG$/i.test(colA) || !sec) continue;
    const rawName = (cells['B'] || '').replace(/\r|\n/g, ' ').trim();
    if (!rawName) continue;
    const cleanName = cleanStudentName(rawName);
    const note = getCell(rn, 'I').replace(/\r|\n/g, ' ').trim();
    const sIdx = rawStyles.get(rn)?.['B'];
    const fontRgb = sIdx !== undefined ? styleFonts[sIdx] : '';
    const colorStatus: 'left' | 'paused' | null =
      fontRgb === 'FFFF0000' ? 'left' : fontRgb === 'FFFF00FF' ? 'paused' : null;
    out.push({
      rowNum: rn,
      section: sec,
      rawName,
      cleanName,
      studentKey: `${normalizeKey(cleanName)}#${sec === 'rieng' ? 'private' : 'monthly'}`,
      contact: getCell(rn, 'C').replace(/\r|\n/g, ' ').trim(),
      schedule: getCell(rn, 'D').replace(/\r|\n/g, ' ').trim(),
      sessions: Math.round(Number(getCell(rn, 'E') || 0)) || 0,
      baseFee: Math.round(Number(getCell(rn, 'F') || 0)) || 0,
      actualFee: Math.round(Number(cells['G'] || 0)) || 0,
      note,
      dob: parseDob(cells['J']) ?? parseDob(cells['I']),
      address: getCell(rn, 'K').replace(/\r|\n/g, ' ').trim(),
      explicitDays: parseExplicitDays(note),
      colorStatus,
    });
  }
  return out;
}

async function main() {
  const t11Rows = parseT11Sheet().filter((r) => r.colorStatus !== 'left');
  const branchV1 = await prisma.branch.findFirst({ where: { code: 'V1' } });
  if (!branchV1) throw new Error('Missing branch V1');
  const adminUser = await prisma.user.findFirst({ where: { role: 'admin' } });
  if (!adminUser) throw new Error('Missing admin user');

  const [pkgNhi, pkgLon, classes, existingStudents, existingUsers] = await Promise.all([
    prisma.trainingPackage.findFirst({ where: { code: 'GOI-NHI' } }),
    prisma.trainingPackage.findFirst({ where: { code: 'GOI-LON' } }),
    prisma.trainingClass.findMany({ where: { branchId: branchV1.id } }),
    prisma.studentProfile.findMany({
      include: {
        user: { select: { id: true, fullName: true, phone: true } },
        statements: { where: { periodMonth: '2026-11' }, select: { id: true } },
      },
    }),
    prisma.user.findMany({ select: { username: true, email: true, phone: true } }),
  ]);

  const classByCode = new Map(classes.map((c) => [c.code, c]));
  const studentByKey = new Map(
    existingStudents.map((s) => [
      `${normalizeKey(s.user.fullName)}#${s.trainingMode}`,
      s,
    ]),
  );
  const usedUsernames = new Set(existingUsers.map((u) => u.username.toLowerCase()));
  const usedEmails = new Set(existingUsers.map((u) => u.email.toLowerCase()));
  const usedPhones = new Set(existingUsers.map((u) => u.phone));
  let syntheticPhoneSeq = 500;
  const studentPassHash = await bcrypt.hash('Student@2026!', 10);

  let createdStudentsCount = 0;
  let createdStatementsCount = 0;
  let createdAttendancesCount = 0;

  for (const row of t11Rows) {
    let student = studentByKey.get(row.studentKey);
    const isKid = row.section === 'gachien' || row.section === 'nhi';
    const lockedPrice = row.section === 'rieng' ? 300000 : isKid ? 120000 : 150000;

    if (!student) {
      const category = { rieng: 'RIENG', gachien: 'GA', nhi: 'NHI', lon: 'LON' }[row.section];
      const seq = await prisma.studentCodeSequence.upsert({
        where: { branchId_category: { branchId: branchV1.id, category } },
        update: { lastNumber: { increment: 1 } },
        create: { branchId: branchV1.id, category, lastNumber: 1 },
      });
      const studentCode = `V1-${category}-${String(seq.lastNumber).padStart(4, '0')}`;

      const baseSlug = `hv_${normalizeKey(row.cleanName).slice(0, 32)}`;
      let username = baseSlug;
      let suffix = 2;
      while (usedUsernames.has(username.toLowerCase())) {
        username = `${baseSlug.slice(0, 44)}_${suffix++}`;
      }
      usedUsernames.add(username.toLowerCase());
      let email = `${username}@student.badmintonhub.local`;
      while (usedEmails.has(email.toLowerCase())) {
        email = `${username}_${suffix++}@student.badmintonhub.local`;
      }
      usedEmails.add(email.toLowerCase());

      const phoneMatch = row.contact.match(/0\d{8,10}/);
      let userPhone = phoneMatch && !usedPhones.has(phoneMatch[0]) ? phoneMatch[0] : '';
      if (!userPhone) {
        do {
          userPhone = `HV${String(syntheticPhoneSeq++).padStart(8, '0')}`;
        } while (usedPhones.has(userPhone));
      }
      usedPhones.add(userPhone);

      const user = await prisma.user.create({
        data: {
          username,
          passwordHash: studentPassHash,
          fullName: row.cleanName.slice(0, 100),
          email,
          phone: userPhone,
          role: 'student',
          branchId: null,
          dateOfBirth: row.dob,
        },
      });
      const packageId = row.section === 'rieng' ? null : isKid ? pkgNhi?.id ?? null : pkgLon?.id ?? null;
      const profile = await prisma.studentProfile.create({
        data: {
          userId: user.id,
          studentCode,
          branchId: branchV1.id,
          trainingMode: row.section === 'rieng' ? 'private' : 'monthly',
          audience: isKid ? 'kid' : 'adult',
          isGaChien: row.section === 'gachien',
          packageId,
          packageTotalSessions: row.section === 'rieng' ? 10 : null,
          lockedPricePerSession: lockedPrice,
          startDate: new Date('2026-11-01T00:00:00.000Z'),
          guardianPhone: phoneMatch?.[0] ?? null,
          note: [row.note || null, row.address ? `ĐC: ${row.address}` : null].filter(Boolean).join(' | ') || null,
          status: row.colorStatus ?? 'active',
        },
        include: {
          user: { select: { id: true, fullName: true, phone: true } },
          statements: { where: { periodMonth: '2026-11' }, select: { id: true } },
        },
      });
      await prisma.studentPriceHistory.create({
        data: {
          studentId: user.id,
          packageId,
          lockedPrice,
          packageTotalSessions: row.section === 'rieng' ? 10 : null,
          priorAttendedSessions: 0,
          reason: 'Bổ sung học viên đang học T11/2026 từ Excel',
          lockedById: adminUser.id,
        },
      });
      const enrs = mapClasses(row.section, row.schedule, row.contact);
      for (const enr of enrs) {
        const cls = classByCode.get(enr.classCode);
        if (!cls) continue;
        await prisma.classEnrollment.upsert({
          where: { classId_studentId: { classId: cls.id, studentId: user.id } },
          update: { isActive: true, registeredWeekdays: enr.registeredWeekdays },
          create: {
            classId: cls.id,
            studentId: user.id,
            registeredWeekdays: enr.registeredWeekdays,
            startDate: new Date('2026-11-01T00:00:00.000Z'),
            isActive: true,
          },
        });
      }
      student = profile;
      studentByKey.set(row.studentKey, student);
      createdStudentsCount += 1;
      console.log(`+ Created missing active student: ${studentCode} ${row.cleanName} (${row.section})`);
    }

    // Check if student needs T11 attendance & unpaid statement
    const effectiveSessions = row.explicitDays.length > 0 ? row.explicitDays.length : row.sessions;
    if (effectiveSessions <= 0 || student.statements.length > 0) continue;

    const enrs = mapClasses(row.section, row.schedule, row.contact);
    const primaryCls =
      classByCode.get(enrs[0].classCode) ??
      classes.find((c) => c.classType === student!.trainingMode && c.isActive) ??
      classes[0];
    if (!primaryCls) continue;

    const dateTokens = row.explicitDays.map((d) => `2026-11-${String(d).padStart(2, '0')}`);
    const unitPrice = Number(student.lockedPricePerSession) || lockedPrice;
    const totalFee = effectiveSessions * unitPrice;
    const stmtCode = `BKHP-202611-${student.studentCode}`.slice(0, 30);
    const invCode = `INV-202611-${student.studentCode}`.slice(0, 30);
    const issuedAt = new Date('2026-11-30T10:00:00.000Z');

    const stmt = await prisma.tuitionStatement.create({
      data: {
        code: stmtCode,
        studentId: student.userId,
        periodMonth: '2026-11',
        billingType: student.trainingMode,
        scheduledSessions: effectiveSessions,
        scheduledDates: dateTokens,
        attendedCount: dateTokens.length || effectiveSessions,
        makeupCount: 0,
        absentCount: 0,
        extraSessionsCount: 0,
        extraSessionsAmount: 0,
        reservedDeductedCount: 0,
        baseTuitionAmount: totalFee,
        unitPriceSnapshot: unitPrice,
        totalAmount: totalFee,
        status: 'issued',
        paymentMethod: null,
        note: row.note || null,
        issuedAt,
        paidAt: null,
      },
    });
    createdStatementsCount += 1;

    const inv = await prisma.invoice.create({
      data: {
        code: invCode,
        tuitionStatementId: stmt.id,
        customerName: student.user.fullName.slice(0, 100),
        customerPhone: (student.guardianPhone || student.user.phone).slice(0, 15),
        subtotalSnapshot: totalFee,
        totalSnapshot: totalFee,
        paymentMethod: 'transfer',
        status: 'unpaid',
      },
    });
    await prisma.invoiceItem.create({
      data: {
        invoiceId: inv.id,
        description: `Học phí 2026-11 - ${student.user.fullName}`.slice(0, 255),
        quantity: Math.max(effectiveSessions, 1),
        unitPriceSnapshot: unitPrice,
        lineTotalSnapshot: totalFee,
      },
    });

    for (const dt of dateTokens) {
      const sessionDate = new Date(`${dt}T00:00:00.000Z`);
      const finalizedAt = new Date(`${dt}T14:00:00.000Z`);
      let sess = await prisma.classSession.findUnique({
        where: {
          classId_sessionDate_timeStart: {
            classId: primaryCls.id,
            sessionDate,
            timeStart: primaryCls.timeStart,
          },
        },
      });
      if (!sess) {
        sess = await prisma.classSession.create({
          data: {
            classId: primaryCls.id,
            courtId: primaryCls.courtId,
            sessionDate,
            timeStart: primaryCls.timeStart,
            timeEnd: primaryCls.timeEnd,
            status: 'completed',
            scheduledHeadcount: 1,
            approvedLeaveCount: 0,
            effectiveHeadcount: 1,
            takenById: primaryCls.coachId,
            takenAt: finalizedAt,
            finalizedAt,
          },
        });
      }
      await prisma.attendance.upsert({
        where: { sessionId_studentId: { sessionId: sess.id, studentId: student.userId } },
        update: { status: 'present', chargeable: true, unitPriceSnapshot: unitPrice, amount: unitPrice, statementId: stmt.id },
        create: {
          sessionId: sess.id,
          studentId: student.userId,
          status: 'present',
          chargeable: true,
          unitPriceSnapshot: unitPrice,
          amount: unitPrice,
          statementId: stmt.id,
          updatedById: primaryCls.coachId,
        },
      });
      createdAttendancesCount += 1;
    }
    console.log(
      `+ Added T11 statement & ${dateTokens.length} attendances: ${student.studentCode} ${student.user.fullName} (${dateTokens.join(', ')}) = ${totalFee.toLocaleString('en-US')} VND [issued/unpaid]`,
    );
  }

  console.log(
    `\n=== PATCH T11 DONE: createdStudents=${createdStudentsCount}, createdStatements=${createdStatementsCount}, createdAttendances=${createdAttendancesCount} ===`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
