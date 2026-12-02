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
  topKey: string;
}

interface ParsedExcelRow {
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
  isPaid: boolean;
  note: string;
  dob: Date | null;
  address: string;
  explicitDays: number[];
  startDayFilter: number | null;
  endDayFilter: number | null;
  colorStatus: 'left' | 'paused' | null;
}

interface StyleColorInfo {
  fontRgb: string;
  fillRgb: string;
}

interface SheetSummary {
  periodMonth: string;
  rows: ParsedExcelRow[];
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
  for (let i = 0; i < col.length; i++) {
    num = num * 26 + (col.charCodeAt(i) - 64);
  }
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

function ensureXlsxExtracted(): string {
  const ssPath = path.join(EXTRACT_DIR, 'xl', 'sharedStrings.xml');
  if (fs.existsSync(ssPath)) {
    return EXTRACT_DIR;
  }
  if (!fs.existsSync(DEFAULT_XLSX_PATH)) {
    throw new Error(`Không tìm thấy file Excel tại: ${DEFAULT_XLSX_PATH}`);
  }
  if (fs.existsSync(EXTRACT_DIR)) {
    fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
  }
  const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${DEFAULT_XLSX_PATH.replace(/'/g, "''")}', '${EXTRACT_DIR.replace(/'/g, "''")}')`;
  execSync(`powershell.exe -NoProfile -Command "${psCmd}"`, { stdio: 'inherit' });
  return EXTRACT_DIR;
}

function resolveSheetTargets(extractDir: string): Record<string, string> {
  const wbXml = fs.readFileSync(path.join(extractDir, 'xl', 'workbook.xml'), 'utf8');
  const relsXml = fs.readFileSync(
    path.join(extractDir, 'xl', '_rels', 'workbook.xml.rels'),
    'utf8',
  );
  const relMap = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    relMap.set(m[1], m[2].replace(/^\/?xl\//, ''));
  }
  const sheetPaths: Record<string, string> = {};
  for (const m of wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const name = decodeXml(m[1]).trim();
    const target = relMap.get(m[2]);
    if (target) {
      sheetPaths[name] = path.join(extractDir, 'xl', target);
    }
  }
  return sheetPaths;
}

function parseSharedStrings(extractDir: string): string[] {
  const ssXml = fs.readFileSync(path.join(extractDir, 'xl', 'sharedStrings.xml'), 'utf8');
  return [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')),
  );
}

function parseStyleColors(extractDir: string): StyleColorInfo[] {
  const stylesPath = path.join(extractDir, 'xl', 'styles.xml');
  if (!fs.existsSync(stylesPath)) return [];
  const xml = fs.readFileSync(stylesPath, 'utf8');

  const fontsBlock = (xml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/) || [])[1] || '';
  const fontRgbs = [...fontsBlock.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map(
    (m) => {
      const body = m[1] || '';
      return ((body.match(/<color\b[^>]*\brgb="([^"]+)"/) || [])[1] || '').toUpperCase();
    },
  );

  const fillsBlock = (xml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/) || [])[1] || '';
  const fillRgbs = [...fillsBlock.matchAll(/<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g)].map(
    (m) => {
      const body = m[1] || '';
      const pat = (body.match(/\bpatternType="([^"]+)"/) || [])[1] || '';
      if (pat !== 'solid') return '';
      return ((body.match(/<fgColor\b[^>]*\brgb="([^"]+)"/) || [])[1] || '').toUpperCase();
    },
  );

  const cellXfsBlock = (xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
  return [...cellXfsBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => {
    const attrs = m[1] || '';
    const fontId = Number((attrs.match(/\bfontId="(\d+)"/) || [])[1] || 0);
    const fillId = Number((attrs.match(/\bfillId="(\d+)"/) || [])[1] || 0);
    return {
      fontRgb: fontRgbs[fontId] || '',
      fillRgb: fillRgbs[fillId] || '',
    };
  });
}

function cleanStudentName(rawName: string): string {
  return rawName
    .replace(/\r|\n/g, ' ')
    .replace(/^\(\s*(?:150k|120k|100k|70k|Nhí)\s*\)\s*/i, '')
    .replace(/\s*\(Ken\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeVietnameseKey(str: string): string {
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
  const s = rawVal.trim();
  if (!s) return null;
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  if (num >= 1950 && num <= 2025) {
    return new Date(Date.UTC(Math.round(num), 0, 1));
  }
  if (num >= 20000 && num <= 50000) {
    // Excel 1900 epoch serial -> UTC Date
    const ms = Math.round(num) * 86400 * 1000;
    return new Date(Date.UTC(1899, 11, 30) + ms);
  }
  return null;
}

function parseDayFilterAndExplicitDays(
  note: string,
  periodMonth: string,
): {
  explicitDays: number[];
  startDayFilter: number | null;
  endDayFilter: number | null;
} {
  const targetMonth = Number(periodMonth.split('-')[1]);
  let startDayFilter: number | null = null;
  let endDayFilter: number | null = null;
  const explicitDays: number[] = [];

  const startMatch = note.match(/(?:từ|tu)\s*(\d{1,2})\/(\d{1,2})/i);
  if (startMatch && Number(startMatch[2]) === targetMonth) {
    startDayFilter = Number(startMatch[1]);
  }

  const endMatch = note.match(/hết\s*(\d{1,2})\/(\d{1,2})/i);
  if (endMatch && Number(endMatch[2]) === targetMonth) {
    endDayFilter = Number(endMatch[1]);
  }

  // Case 1: Mixed cross-month note like "(27/9 + 11, 18, 25/10 + 1/11)"
  if (note.includes('27/9') || note.includes('/10') || note.includes('/11')) {
    if (periodMonth === '2026-10') {
      if (note.includes('11, 18, 25/10')) {
        explicitDays.push(11, 18, 25);
      }
    } else if (periodMonth === '2026-11') {
      if (note.includes('1/11')) explicitDays.push(1);
    }
  }

  // Case 2: Standard list inside parens like "(4, 11, 18, 25)" or "(1, 8 giá cũ...)"
  const parenMatch = note.match(/\(([^)]+)\)/);
  if (parenMatch && explicitDays.length === 0) {
    const inner = parenMatch[1];
    if (!/(?:từ|tu|\d{1,2}\/\d{1,2})/i.test(inner)) {
      const nums = inner
        .replace(/giá\s*cũ.*$/i, '')
        .split(/[,\s+]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31);
      explicitDays.push(...nums);
    }
  }

  // Case 3: Pure number note like "24.0", "15.0", "19.0" (day of month, not birth year)
  if (explicitDays.length === 0 && /^\d+(?:\.0)?$/.test(note.trim())) {
    const n = Number(note.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 31) {
      explicitDays.push(n);
    }
  }

  return {
    explicitDays: Array.from(new Set(explicitDays)),
    startDayFilter,
    endDayFilter,
  };
}

function parseBoolFlag(val: string | undefined): boolean | null {
  if (!val) return null;
  const upper = val.trim().toUpperCase();
  if (upper === 'TRUE' || upper === '1') return true;
  if (upper === 'FALSE' || upper === '0') return false;
  return null;
}

function parseNum(val: string | undefined): number {
  if (!val) return 0;
  const n = Number(val.trim());
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function parseExcelSheet(
  sheetFile: string,
  sharedStrings: string[],
  styleColors: StyleColorInfo[],
  periodMonth: string,
): SheetSummary {
  const xml = fs.readFileSync(sheetFile, 'utf8');

  const mergeByCell = new Map<string, MergeRange>();
  for (const m of xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const leftCol = m[1];
    const topRow = Number(m[2]);
    const rightCol = m[3];
    const bottomRow = Number(m[4]);
    const range: MergeRange = {
      topRow,
      bottomRow,
      leftCol,
      rightCol,
      topKey: `${leftCol}${topRow}`,
    };
    for (let r = topRow; r <= bottomRow; r++) {
      for (let c = colToNum(leftCol); c <= colToNum(rightCol); c++) {
        mergeByCell.set(`${numToCol(c)}${r}`, range);
      }
    }
  }

  const rawRows = new Map<number, Record<string, string>>();
  const rawStyles = new Map<number, Record<string, number>>();
  for (const r of xml.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const rn = Number(r[1]);
    const cells: Record<string, string> = {};
    const styles: Record<string, number> = {};
    for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const body = c[2] || '';
      const col = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
      if (!col) continue;
      const sAttr = (attrs.match(/\bs="(\d+)"/) || [])[1];
      if (sAttr !== undefined) styles[col] = Number(sAttr);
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
      rawStyles.set(rn, styles);
    }
  }

  const getRawOrMerged = (rowNum: number, col: string): string => {
    const direct = rawRows.get(rowNum)?.[col];
    if (direct !== undefined && direct !== '') return direct;
    const merge = mergeByCell.get(`${col}${rowNum}`);
    if (merge) {
      return rawRows.get(merge.topRow)?.[merge.leftCol] ?? '';
    }
    return '';
  };

  // Precompute merged G allocations so row totals match merged cells cleanly
  const rowGAllocation = new Map<number, { sessions: number; baseFee: number; actualFee: number }>();
  const visitedGMerges = new Set<string>();

  for (const [cellKey, merge] of mergeByCell.entries()) {
    if (!cellKey.startsWith('G') || merge.topRow <= 2 || visitedGMerges.has(merge.topKey)) {
      continue;
    }
    visitedGMerges.add(merge.topKey);
    const gVal = parseNum(rawRows.get(merge.topRow)?.['G']);
    const spanRows: number[] = [];
    for (let rr = merge.topRow; rr <= merge.bottomRow; rr++) {
      spanRows.push(rr);
    }
    const eMerge = mergeByCell.get(`E${merge.topRow}`);
    const fMerge = mergeByCell.get(`F${merge.topRow}`);
    const isCaseAPair =
      eMerge &&
      fMerge &&
      eMerge.topRow === merge.topRow &&
      eMerge.bottomRow === merge.bottomRow &&
      fMerge.topRow === merge.topRow &&
      fMerge.bottomRow === merge.bottomRow;

    if (isCaseAPair) {
      const eTop = parseNum(rawRows.get(merge.topRow)?.['E']);
      const fTop = parseNum(rawRows.get(merge.topRow)?.['F']);
      const count = spanRows.length;
      let fRem = fTop;
      let gRem = gVal;
      spanRows.forEach((rr, idx) => {
        const isLast = idx === count - 1;
        const baseShare = isLast ? fRem : Math.round(fTop / count);
        const actualShare = isLast ? gRem : Math.round(gVal / count);
        fRem -= baseShare;
        gRem -= actualShare;
        rowGAllocation.set(rr, {
          sessions: eTop,
          baseFee: baseShare,
          actualFee: actualShare,
        });
      });
    } else {
      // Case B: per-row E & F, shared G across siblings/friends
      const rowBase = spanRows.map((rr) => ({
        rowNum: rr,
        sessions: parseNum(rawRows.get(rr)?.['E']),
        baseFee: parseNum(rawRows.get(rr)?.['F']),
      }));
      const sumBase = rowBase.reduce((acc, item) => acc + item.baseFee, 0);
      let gRem = gVal;
      rowBase.forEach((item, idx) => {
        const isLast = idx === rowBase.length - 1;
        let actualShare = 0;
        if (gVal > 0 && sumBase > 0) {
          actualShare = isLast ? gRem : Math.round((gVal * item.baseFee) / sumBase);
          gRem -= actualShare;
        } else if (gVal > 0 && sumBase === 0) {
          actualShare = isLast ? gRem : Math.round(gVal / rowBase.length);
          gRem -= actualShare;
        }
        rowGAllocation.set(item.rowNum, {
          sessions: item.sessions,
          baseFee: item.baseFee,
          actualFee: actualShare,
        });
      });
    }
  }

  let currentSection: SectionKind | null = null;
  const maxRow = Math.max(...rawRows.keys());
  const rows: ParsedExcelRow[] = [];

  for (let rn = 3; rn <= maxRow; rn++) {
    const cells = rawRows.get(rn);
    if (!cells) continue;
    const colA = (cells['A'] || '').trim();
    if (/^GÀ\s*CHIẾN/i.test(colA)) {
      currentSection = 'gachien';
      continue;
    }
    if (/^LỚP\s*NHÍ/i.test(colA)) {
      currentSection = 'nhi';
      continue;
    }
    if (/^LỚP\s*LỚN/i.test(colA)) {
      currentSection = 'lon';
      continue;
    }
    if (/^LỚP\s*KÈM\s*RIÊNG/i.test(colA)) {
      currentSection = 'rieng';
      continue;
    }
    if (/^TỔNG$/i.test(colA)) {
      continue;
    }
    if (!currentSection) continue;

    const rawName = (cells['B'] || '').replace(/\r|\n/g, ' ').trim();
    if (!rawName) continue;

    const cleanName = cleanStudentName(rawName);
    const nameNorm = normalizeVietnameseKey(cleanName);
    const studentKey = `${nameNorm}#${currentSection === 'rieng' ? 'private' : 'monthly'}`;

    const contact = getRawOrMerged(rn, 'C').replace(/\r|\n/g, ' ').trim();
    const schedule = getRawOrMerged(rn, 'D').replace(/\r|\n/g, ' ').trim();
    const note = getRawOrMerged(rn, 'I').replace(/\r|\n/g, ' ').trim();
    const address = getRawOrMerged(rn, 'K').replace(/\r|\n/g, ' ').trim();
    const dob = parseDob(cells['J']) ?? parseDob(cells['I']);

    const alloc = rowGAllocation.get(rn);
    const sessions = alloc ? alloc.sessions : parseNum(getRawOrMerged(rn, 'E'));
    const baseFee = alloc ? alloc.baseFee : parseNum(getRawOrMerged(rn, 'F'));
    const actualFee = alloc ? alloc.actualFee : parseNum(cells['G']);

    let paidFlag = parseBoolFlag(getRawOrMerged(rn, 'H'));
    if (paidFlag === null) {
      const gMerge = mergeByCell.get(`G${rn}`);
      if (gMerge) {
        paidFlag = parseBoolFlag(getRawOrMerged(gMerge.topRow, 'H'));
      }
    }
    const isPaid = paidFlag === true && actualFee > 0;

    const { explicitDays, startDayFilter, endDayFilter } = parseDayFilterAndExplicitDays(
      note,
      periodMonth,
    );

    const bStyleIdx = rawStyles.get(rn)?.['B'];
    const bColor = bStyleIdx !== undefined ? styleColors[bStyleIdx] : undefined;
    let colorStatus: 'left' | 'paused' | null = null;
    if (bColor?.fontRgb === 'FFFF0000' || bColor?.fillRgb === 'FFFF0000') {
      colorStatus = 'left'; // Đỏ = nghỉ hẳn
    } else if (bColor?.fontRgb === 'FFFF00FF' || bColor?.fillRgb === 'FFFF00FF') {
      colorStatus = 'paused'; // Hồng = học xong nghỉ ngang
    }

    rows.push({
      rowNum: rn,
      section: currentSection,
      rawName,
      cleanName,
      studentKey,
      contact,
      schedule,
      sessions,
      baseFee,
      actualFee,
      isPaid,
      note,
      dob,
      address,
      explicitDays,
      startDayFilter,
      endDayFilter,
      colorStatus,
    });
  }

  return { periodMonth, rows };
}

function extractPhoneAndGuardian(
  contact: string,
  isKid: boolean,
): { phone: string | null; guardianName: string | null } {
  if (!contact) return { phone: null, guardianName: null };
  const phoneMatches = contact.match(/0\d{8,10}/g);
  const phone = phoneMatches && phoneMatches.length > 0 ? phoneMatches[0] : null;
  const cleanedLabel = contact
    .replace(/0\d{8,10}/g, '')
    .replace(/\bPH\b/gi, '')
    .replace(/[\/:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const guardianName =
    isKid && cleanedLabel && !/^(?:Lớp|Kèm|Anh Phương)/i.test(cleanedLabel)
      ? cleanedLabel.slice(0, 100)
      : isKid && cleanedLabel
        ? cleanedLabel.slice(0, 100)
        : null;
  return { phone, guardianName };
}

function parseWeekdaysFromSchedule(schedule: string): number[] {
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

function formatDateToken(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getMonthDatesMatchingWeekdays(
  year: number,
  month: number,
  weekdays: number[],
  startDay: number | null,
  endDay: number | null,
): string[] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const res: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    if (startDay !== null && d < startDay) continue;
    if (endDay !== null && d > endDay) continue;
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (weekdays.includes(dow)) {
      res.push(formatDateToken(year, month, d));
    }
  }
  return res;
}

function mapStudentClasses(
  section: SectionKind,
  schedule: string,
  contact: string,
): Array<{ classCode: string; registeredWeekdays: number[] }> {
  const days = parseWeekdaysFromSchedule(schedule);

  if (section === 'gachien') {
    const reg = days.filter((d) => d === 6 || d === 0);
    return [{ classCode: 'V1-GACHIEN', registeredWeekdays: reg.length ? reg : [6, 0] }];
  }

  if (section === 'nhi') {
    const res: Array<{ classCode: string; registeredWeekdays: number[] }> = [];
    const t35 = days.filter((d) => d === 2 || d === 4);
    if (t35.length > 0) {
      res.push({ classCode: 'V1-NHI-T35', registeredWeekdays: t35 });
    }
    if (/T7\s*ca\s*8-10h/i.test(schedule)) {
      res.push({ classCode: 'V1-NHI-SANGT7', registeredWeekdays: [6] });
    }
    const weekendT7 = days.includes(6) && !/T7\s*ca\s*8-10h/i.test(schedule);
    const t7cn: number[] = [];
    if (weekendT7) t7cn.push(6);
    if (days.includes(0)) t7cn.push(0);
    if (t7cn.length > 0) {
      res.push({ classCode: 'V1-NHI-T7CN', registeredWeekdays: t7cn });
    }
    if (res.length === 0) {
      res.push({ classCode: 'V1-NHI-T7CN', registeredWeekdays: [6, 0] });
    }
    return res;
  }

  if (section === 'lon') {
    const res: Array<{ classCode: string; registeredWeekdays: number[] }> = [];
    if (/8-10h|sáng/i.test(schedule)) {
      const morningDays = days.filter((d) => d === 2 || d === 5);
      res.push({
        classCode: 'V1-LON-SANG',
        registeredWeekdays: morningDays.length > 0 ? morningDays : [2, 5],
      });
      return res;
    }
    const eveningDays = days.filter((d) => d >= 1 && d <= 6);
    if (eveningDays.length > 0) {
      res.push({ classCode: 'V1-LON-TOI', registeredWeekdays: eveningDays });
    }
    if (days.includes(0)) {
      res.push({ classCode: 'V1-LON-CN', registeredWeekdays: [0] });
    }
    if (res.length === 0) {
      res.push({ classCode: 'V1-LON-TOI', registeredWeekdays: [2, 4] });
    }
    return res;
  }

  // section === 'rieng'
  if (/Lớp cầu lông Vin sáng/i.test(contact)) {
    return [{ classCode: 'V1-RIENG-SANGT4', registeredWeekdays: [3] }];
  }
  return [
    {
      classCode: 'V1-RIENG-1121',
      registeredWeekdays: days.length > 0 ? days : [6, 0],
    },
  ];
}

async function runInBatches<T, R>(
  items: T[],
  batchSize: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const out = await Promise.all(chunk.map((item, j) => worker(item, i + j)));
    results.push(...out);
  }
  return results;
}

async function main() {
  const extractDir = ensureXlsxExtracted();
  const sheetPaths = resolveSheetTargets(extractDir);
  const sharedStrings = parseSharedStrings(extractDir);
  const styleColors = parseStyleColors(extractDir);

  const t10Path = sheetPaths['Vin T10'];
  const t11Path = sheetPaths['Vin T11'];
  if (!t10Path || !t11Path) {
    throw new Error(
      `Không tìm thấy sheet Vin T10 / Vin T11. Sheets hiện có: ${Object.keys(sheetPaths).join(', ')}`,
    );
  }

  const t10 = parseExcelSheet(t10Path, sharedStrings, styleColors, '2026-10');
  const t11 = parseExcelSheet(t11Path, sharedStrings, styleColors, '2026-11');
  console.log(`Parsed Excel: Vin T10=${t10.rows.length} rows, Vin T11=${t11.rows.length} rows`);

  const branchV1 = await prisma.branch.findFirst({ where: { code: 'V1' } });
  if (!branchV1) throw new Error('Không tìm thấy chi nhánh V1 trong DB.');
  const branchId = branchV1.id;

  const courts = await prisma.court.findMany({
    where: { branchId },
    orderBy: { id: 'asc' },
  });
  if (courts.length < 4) {
    throw new Error(`Chi nhánh V1 phải có tối thiểu 4 sân, hiện có ${courts.length}`);
  }
  const courtByNum = new Map<number, number>();
  courts.forEach((c, idx) => courtByNum.set(idx + 1, c.id));

  const adminUser = await prisma.user.findFirst({ where: { role: 'admin' } });
  if (!adminUser) throw new Error('Không tìm thấy tài khoản admin.');

  // 1. Clean ALL old training classes, trial lessons, sessions, attendances, statements, and old students across ALL branches
  console.log('Cleaning ALL old training classes, trial lessons, sessions, attendances, statements, and old students...');
  const oldStudents = await prisma.studentProfile.findMany({
    select: { userId: true },
  });
  const oldStudentIds = oldStudents.map((s) => s.userId);

  const oldTrainingInvoices = await prisma.invoice.findMany({
    where: { tuitionStatementId: { not: null } },
    select: { id: true },
  });
  const oldInvoiceIds = oldTrainingInvoices.map((i) => i.id);
  if (oldInvoiceIds.length > 0) {
    await prisma.payment.deleteMany({ where: { invoiceId: { in: oldInvoiceIds } } });
    await prisma.invoiceItem.deleteMany({ where: { invoiceId: { in: oldInvoiceIds } } });
    await prisma.invoice.deleteMany({ where: { id: { in: oldInvoiceIds } } });
  }

  await prisma.attendance.updateMany({
    data: { makeupForId: null, statementId: null },
  });
  await prisma.attendance.deleteMany({});
  await prisma.studentLeaveRequest.deleteMany({});
  await prisma.tuitionStatement.deleteMany({});
  await prisma.classSession.deleteMany({});
  await prisma.classEnrollment.deleteMany({});
  await prisma.studentPriceHistory.deleteMany({});
  await prisma.trainingConsultation.updateMany({
    data: { classId: null, trialLessonId: null },
  });
  await prisma.trainingTrialLesson.deleteMany({});
  await prisma.studentProfile.deleteMany({});
  if (oldStudentIds.length > 0) {
    // Delete orphan student users without blocking bookings/orders
    for (const userId of oldStudentIds) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => null);
    }
  }
  await prisma.trainingClass.deleteMany({});
  await prisma.studentCodeSequence.deleteMany({});

  // Upsert standard monthly training packages: Lớp Nhí = 120k, Lớp Lớn = 150k
  const pkgNhi = await prisma.trainingPackage.upsert({
    where: { code: 'GOI-NHI' },
    update: {
      name: 'Gói Nhí (6 - 12 tuổi)',
      audience: 'kid',
      pricePerSession: 120000,
      totalSessions: 12,
      isTrial: false,
      isActive: true,
      deletedAt: null,
    },
    create: {
      code: 'GOI-NHI',
      name: 'Gói Nhí (6 - 12 tuổi)',
      audience: 'kid',
      description: 'Lớp Nhí theo tháng (120.000đ/buổi).',
      pricePerSession: 120000,
      totalSessions: 12,
      isTrial: false,
      isActive: true,
    },
  });
  const pkgLon = await prisma.trainingPackage.upsert({
    where: { code: 'GOI-LON' },
    update: {
      name: 'Gói Lớp Lớn (Trên 12 tuổi & Người lớn)',
      audience: 'adult',
      pricePerSession: 150000,
      totalSessions: 12,
      isTrial: false,
      isActive: true,
      deletedAt: null,
    },
    create: {
      code: 'GOI-LON',
      name: 'Gói Lớp Lớn (Trên 12 tuổi & Người lớn)',
      audience: 'adult',
      description: 'Lớp Lớn theo tháng (150.000đ/buổi).',
      pricePerSession: 150000,
      totalSessions: 12,
      isTrial: false,
      isActive: true,
    },
  });

  // 2. Upsert 3 new coaches & collect all coaches
  const coachPassRaw = 'Coach@2026!';
  const coachPassHash = await bcrypt.hash(coachPassRaw, 10);
  const newCoachesSeed = [
    {
      username: 'hlv_phuong',
      fullName: 'HLV Nguyễn Anh Phương',
      email: 'hlv_phuong@coach.badmintonhub.local',
      phone: '0989001101',
    },
    {
      username: 'hlv_dat',
      fullName: 'HLV Đạt',
      email: 'hlv_dat@coach.badmintonhub.local',
      phone: '0989001102',
    },
    {
      username: 'hlv_vin_trogiang',
      fullName: 'HLV Trợ Giảng Vin 1',
      email: 'hlv_vin_trogiang@coach.badmintonhub.local',
      phone: '0989001103',
    },
  ];

  const createdCoachTsvLines: string[] = [];
  const coachMap = new Map<string, string>();
  const existingCoaches = await prisma.user.findMany({
    where: { role: 'coach' },
    select: { id: true, username: true },
  });
  existingCoaches.forEach((c) => coachMap.set(c.username, c.id));

  for (const c of newCoachesSeed) {
    const upserted = await prisma.user.upsert({
      where: { username: c.username },
      update: {
        fullName: c.fullName,
        role: 'coach',
        branchId: null,
        passwordHash: coachPassHash,
      },
      create: {
        username: c.username,
        passwordHash: coachPassHash,
        fullName: c.fullName,
        email: c.email,
        phone: c.phone,
        role: 'coach',
        branchId: null,
      },
    });
    coachMap.set(c.username, upserted.id);
    createdCoachTsvLines.push(
      `coach\t${c.username}\t${c.fullName}\t${c.phone}\t${coachPassRaw}\tV1`,
    );
  }

  const getCoachId = (username: string): string => {
    const id = coachMap.get(username);
    if (id) return id;
    const first = existingCoaches[0]?.id || coachMap.values().next().value;
    if (!first) throw new Error(`Không tìm thấy coach ${username}`);
    return first;
  };

  // 3. Create 9 real training classes for V1: Lớp Nhí = 120k, Lớp Lớn = 150k, Lớp Kèm Riêng = 300k
  const classDefs: Array<{
    code: string;
    name: string;
    classType: 'monthly' | 'private';
    groupType: 'family' | 'friends' | null;
    audience: 'kid' | 'adult';
    pricePerSession: number;
    extraSessionFee: number;
    packageId: number | null;
    coachId: string;
    courtId: number;
    weekdays: number[];
    timeStart: string;
    timeEnd: string;
    capacity: number;
  }> = [
    {
      code: 'V1-GACHIEN',
      name: 'Lớp Gà Chiến (T7 - CN 14:00-16:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'kid',
      pricePerSession: 120000,
      extraSessionFee: 120000,
      packageId: pkgNhi.id,
      coachId: getCoachId('hlv_phuong'),
      courtId: courtByNum.get(1)!,
      weekdays: [6, 0],
      timeStart: '14:00',
      timeEnd: '16:00',
      capacity: 14,
    },
    {
      code: 'V1-NHI-T35',
      name: 'Lớp Nhí (T3 - T5 17:00-19:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'kid',
      pricePerSession: 120000,
      extraSessionFee: 120000,
      packageId: pkgNhi.id,
      coachId: getCoachId('hlv_nguyen'),
      courtId: courtByNum.get(1)!,
      weekdays: [2, 4],
      timeStart: '17:00',
      timeEnd: '19:00',
      capacity: 20,
    },
    {
      code: 'V1-NHI-T7CN',
      name: 'Lớp Nhí (T7 - CN 16:00-18:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'kid',
      pricePerSession: 120000,
      extraSessionFee: 120000,
      packageId: pkgNhi.id,
      coachId: getCoachId('hlv_phuong'),
      courtId: courtByNum.get(2)!,
      weekdays: [6, 0],
      timeStart: '16:00',
      timeEnd: '18:00',
      capacity: 24,
    },
    {
      code: 'V1-NHI-SANGT7',
      name: 'Lớp Nhí Sáng T7 (08:00-10:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'kid',
      pricePerSession: 120000,
      extraSessionFee: 120000,
      packageId: pkgNhi.id,
      coachId: getCoachId('hlv_dat'),
      courtId: courtByNum.get(1)!,
      weekdays: [6],
      timeStart: '08:00',
      timeEnd: '10:00',
      capacity: 14,
    },
    {
      code: 'V1-LON-SANG',
      name: 'Lớp Lớn Sáng (T3 - T6 08:00-10:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'adult',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      packageId: pkgLon.id,
      coachId: getCoachId('hlv_vin_trogiang'),
      courtId: courtByNum.get(3)!,
      weekdays: [2, 5],
      timeStart: '08:00',
      timeEnd: '10:00',
      capacity: 16,
    },
    {
      code: 'V1-LON-TOI',
      name: 'Lớp Lớn Tối (T2 - T7 20:00-22:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'adult',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      packageId: pkgLon.id,
      coachId: getCoachId('hvl_tranduyanh'),
      courtId: courtByNum.get(3)!,
      weekdays: [1, 2, 3, 4, 5, 6],
      timeStart: '20:00',
      timeEnd: '22:00',
      capacity: 40,
    },
    {
      code: 'V1-LON-CN',
      name: 'Lớp Lớn Chủ Nhật (18:00-20:00)',
      classType: 'monthly',
      groupType: null,
      audience: 'adult',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      packageId: pkgLon.id,
      coachId: getCoachId('hlv_dat'),
      courtId: courtByNum.get(3)!,
      weekdays: [0],
      timeStart: '18:00',
      timeEnd: '20:00',
      capacity: 18,
    },
    {
      code: 'V1-RIENG-SANGT4',
      name: 'Lớp Kèm Riêng - Vin Sáng T4 (09:00-11:00)',
      classType: 'private',
      groupType: 'friends',
      audience: 'adult',
      pricePerSession: 300000,
      extraSessionFee: 300000,
      packageId: null,
      coachId: getCoachId('hlv_vin_trogiang'),
      courtId: courtByNum.get(4)!,
      weekdays: [3],
      timeStart: '09:00',
      timeEnd: '11:00',
      capacity: 6,
    },
    {
      code: 'V1-RIENG-1121',
      name: 'Lớp Kèm Riêng 1:1 & 2:1 (V1)',
      classType: 'private',
      groupType: null,
      audience: 'adult',
      pricePerSession: 300000,
      extraSessionFee: 300000,
      packageId: null,
      coachId: getCoachId('hlv1'),
      courtId: courtByNum.get(4)!,
      weekdays: [3, 6, 0],
      timeStart: '15:00',
      timeEnd: '17:00',
      capacity: 8,
    },
  ];

  const classByCode = new Map<
    string,
    { id: number; code: string; coachId: string; courtId: number; timeStart: string; timeEnd: string; weekdays: number[]; pricePerSession: number }
  >();
  for (const def of classDefs) {
    const created = await prisma.trainingClass.create({
      data: {
        ...def,
        branchId,
        isGaChien: def.code === 'V1-GACHIEN',
        isActive: true,
      },
    });
    classByCode.set(def.code, {
      id: created.id,
      code: created.code,
      coachId: created.coachId!,
      courtId: created.courtId!,
      timeStart: created.timeStart,
      timeEnd: created.timeEnd,
      weekdays: def.weekdays,
      pricePerSession: def.pricePerSession,
    });
  }

  // 4. Aggregate unique students across T10 & T11
  interface MergedStudent {
    key: string;
    fullName: string;
    rawNames: string[];
    primarySection: SectionKind;
    contact: string;
    schedule: string;
    note: string;
    dob: Date | null;
    address: string;
    t10Row?: ParsedExcelRow;
    t11Row?: ParsedExcelRow;
  }

  const studentMap = new Map<string, MergedStudent>();
  for (const row of t10.rows) {
    const existing = studentMap.get(row.studentKey);
    if (!existing) {
      studentMap.set(row.studentKey, {
        key: row.studentKey,
        fullName: row.cleanName,
        rawNames: [row.rawName],
        primarySection: row.section,
        contact: row.contact,
        schedule: row.schedule,
        note: row.note,
        dob: row.dob,
        address: row.address,
        t10Row: row,
      });
    } else {
      existing.t10Row = row;
    }
  }
  for (const row of t11.rows) {
    const existing = studentMap.get(row.studentKey);
    if (!existing) {
      studentMap.set(row.studentKey, {
        key: row.studentKey,
        fullName: row.cleanName,
        rawNames: [row.rawName],
        primarySection: row.section,
        contact: row.contact,
        schedule: row.schedule,
        note: row.note,
        dob: row.dob,
        address: row.address,
        t11Row: row,
      });
    } else {
      existing.rawNames.push(row.rawName);
      existing.primarySection = row.section;
      if (row.contact) existing.contact = row.contact;
      if (row.schedule) existing.schedule = row.schedule;
      if (row.note) existing.note = row.note;
      if (row.dob) existing.dob = row.dob;
      if (row.address) existing.address = row.address;
      existing.t11Row = row;
    }
  }

  console.log(`Unique students merged across T10 & T11: ${studentMap.size}`);

  // Preload existing users to guarantee username/email/phone uniqueness
  const existingUsers = await prisma.user.findMany({
    select: { username: true, email: true, phone: true },
  });
  const usedUsernames = new Set(existingUsers.map((u) => u.username.toLowerCase()));
  const usedEmails = new Set(existingUsers.map((u) => u.email.toLowerCase()));
  const usedPhones = new Set(existingUsers.map((u) => u.phone));

  const studentPassRaw = 'Student@2026!';
  const studentPassHash = await bcrypt.hash(studentPassRaw, 10);

  const categoryCounters: Record<string, number> = {
    NHI: 0,
    GA: 0,
    LON: 0,
    RIENG: 0,
  };

  interface StudentCreatedRecord {
    merged: MergedStudent;
    userId: string;
    username: string;
    studentCode: string;
    userPhone: string;
    guardianPhone: string | null;
    lockedPrice: number;
    status: 'active' | 'paused' | 'left';
    enrollments: Array<{ classCode: string; registeredWeekdays: number[] }>;
  }

  const allStudents = Array.from(studentMap.values()).filter(
    (st) =>
      (st.t10Row?.actualFee ?? 0) > 0 ||
      (st.t11Row?.actualFee ?? 0) > 0 ||
      (st.t10Row?.sessions ?? 0) > 0 ||
      (st.t11Row?.sessions ?? 0) > 0 ||
      (st.t10Row?.explicitDays.length ?? 0) > 0 ||
      (st.t11Row?.explicitDays.length ?? 0) > 0 ||
      (st.t11Row !== undefined && st.t11Row.colorStatus === null),
  );
  console.log(`Students included (paid, attended, or active in T11): ${allStudents.length}`);
  let syntheticPhoneSeq = 1;

  // Prepare student metadata deterministically before DB writes
  const preparedStudents = allStudents.map((st) => {
    const hasNhiTag = st.rawNames.some((n) => /\(nhí\)/i.test(n));
    const isKid = st.primarySection === 'gachien' || st.primarySection === 'nhi';
    const category = { rieng: 'RIENG', gachien: 'GA', nhi: 'NHI', lon: 'LON' }[st.primarySection];
    const packageId = st.primarySection === 'rieng' ? null : isKid ? pkgNhi.id : pkgLon.id;
    const packageTotalSessions = st.primarySection === 'rieng' ? 10 : null;
    categoryCounters[category] += 1;
    const seqNum = categoryCounters[category];
    const studentCode = `V1-${category}-${String(seqNum).padStart(4, '0')}`;

    const baseSlug = `hv_${normalizeVietnameseKey(st.fullName).slice(0, 32)}`;
    let username = baseSlug;
    let suffix = 2;
    while (usedUsernames.has(username.toLowerCase())) {
      username = `${baseSlug.slice(0, 44)}_${suffix}`;
      suffix++;
    }
    usedUsernames.add(username.toLowerCase());

    let email = `${username}@student.badmintonhub.local`;
    while (usedEmails.has(email.toLowerCase())) {
      email = `${username}_${suffix}@student.badmintonhub.local`;
      suffix++;
    }
    usedEmails.add(email.toLowerCase());

    const { phone: realPhone, guardianName } = extractPhoneAndGuardian(st.contact, isKid);
    let userPhone: string;
    if (realPhone && !usedPhones.has(realPhone)) {
      userPhone = realPhone;
    } else {
      do {
        userPhone = `HV${String(syntheticPhoneSeq).padStart(8, '0')}`;
        syntheticPhoneSeq++;
      } while (usedPhones.has(userPhone));
    }
    usedPhones.add(userPhone);

    // Lớp Nhí và Lớp Gà Chiến cùng đơn giá 120k, Lớp Lớn 150k, Lớp Kèm Riêng 300k.
    const lockedPrice = st.primarySection === 'rieng' ? 300000 : isKid ? 120000 : 150000;

    const latestRow = st.t11Row ?? st.t10Row!;
    const status: 'active' | 'paused' | 'left' = latestRow.colorStatus ?? 'active';

    const classSourceRow =
      st.t11Row && st.t11Row.schedule
        ? st.t11Row
        : st.t10Row && st.t10Row.schedule
          ? st.t10Row
          : latestRow;
    const enrollments = mapStudentClasses(
      st.primarySection,
      classSourceRow.schedule,
      st.contact,
    );

    const startDate = st.t10Row
      ? new Date('2026-10-01T00:00:00.000Z')
      : new Date('2026-11-01T00:00:00.000Z');

    const leftAt =
      status === 'paused'
        ? new Date('2026-11-15T00:00:00.000Z')
        : status === 'left'
          ? st.t11Row && st.t11Row.sessions > 0
            ? new Date('2026-11-30T00:00:00.000Z')
            : new Date('2026-10-31T00:00:00.000Z')
          : null;

    const statusTag =
      status === 'paused'
        ? '[Học xong nghỉ ngang]'
        : status === 'left'
          ? '[Nghỉ hẳn]'
          : null;

    const noteParts = [
      statusTag,
      hasNhiTag && !isKid ? 'Học viên nhí học ca Lớp Lớn' : null,
      st.note ? st.note : null,
      st.address ? `ĐC: ${st.address}` : null,
      st.contact && !realPhone ? `LH: ${st.contact}` : null,
    ].filter(Boolean);

    return {
      st,
      username,
      email,
      userPhone,
      guardianPhone: realPhone,
      guardianName,
      studentCode,
      isKid,
      packageId,
      packageTotalSessions,
      lockedPrice,
      status,
      leftAt,
      enrollments,
      startDate,
      noteText: noteParts.length ? noteParts.join(' | ') : null,
    };
  });

  // 5. Insert Users, StudentProfiles, StudentPriceHistory, and ClassEnrollments in small concurrent batches
  const createdStudents: StudentCreatedRecord[] = await runInBatches(
    preparedStudents,
    6,
    async (item) => {
      const user = await prisma.user.create({
        data: {
          username: item.username,
          passwordHash: studentPassHash,
          fullName: item.st.fullName.slice(0, 100),
          email: item.email,
          phone: item.userPhone,
          role: 'student',
          branchId: null,
          dateOfBirth: item.st.dob,
        },
      });

      await prisma.studentProfile.create({
        data: {
          userId: user.id,
          studentCode: item.studentCode,
          branchId,
          trainingMode: item.st.primarySection === 'rieng' ? 'private' : 'monthly',
          audience: item.isKid ? 'kid' : 'adult',
          isGaChien: item.st.primarySection === 'gachien',
          packageId: item.packageId,
          packageTotalSessions: item.packageTotalSessions,
          lockedPricePerSession: item.lockedPrice,
          startDate: item.startDate,
          guardianName: item.guardianName,
          guardianPhone: item.guardianPhone,
          note: item.noteText,
          status: item.status,
        },
      });

      await prisma.studentPriceHistory.create({
        data: {
          studentId: user.id,
          packageId: item.packageId,
          lockedPrice: item.lockedPrice,
          packageTotalSessions: item.packageTotalSessions,
          priorAttendedSessions: 0,
          reason: 'Import phân lớp & đơn giá chuẩn T10-T11/2026',
          lockedById: adminUser.id,
        },
      });

      for (const enr of item.enrollments) {
        const cls = classByCode.get(enr.classCode)!;
        await prisma.classEnrollment.create({
          data: {
            classId: cls.id,
            studentId: user.id,
            registeredWeekdays: enr.registeredWeekdays,
            startDate: item.startDate,
            leftAt: item.leftAt,
            isActive: item.status === 'active',
          },
        });
      }

      return {
        merged: item.st,
        userId: user.id,
        username: item.username,
        studentCode: item.studentCode,
        userPhone: item.userPhone,
        guardianPhone: item.guardianPhone,
        lockedPrice: item.lockedPrice,
        status: item.status,
        enrollments: item.enrollments,
      };
    },
  );

  // Save StudentCodeSequence
  for (const [category, lastNumber] of Object.entries(categoryCounters)) {
    if (lastNumber > 0) {
      await prisma.studentCodeSequence.upsert({
        where: { branchId_category: { branchId, category } },
        update: { lastNumber },
        create: { branchId, category, lastNumber },
      });
    }
  }

  // 6. Plan ClassSessions & Attendances for 2026-10 and 2026-11
  interface PlannedAttendance {
    classCode: string;
    dateToken: string;
    studentId: string;
    periodMonth: string;
    unitPrice: number;
    amount: number;
  }

  interface PlannedStatement {
    student: StudentCreatedRecord;
    periodMonth: string;
    row: ParsedExcelRow;
    attendanceDates: string[];
  }

  const plannedStatements: PlannedStatement[] = [];
  const plannedAttendances: PlannedAttendance[] = [];

  for (const stRec of createdStudents) {
    const months: Array<{ periodMonth: string; year: number; month: number; row?: ParsedExcelRow }> = [
      { periodMonth: '2026-10', year: 2026, month: 10, row: stRec.merged.t10Row },
      { periodMonth: '2026-11', year: 2026, month: 11, row: stRec.merged.t11Row },
    ];

    for (const m of months) {
      const row = m.row;
      if (!row) continue;
      const effectiveSessions =
        row.explicitDays.length > 0 ? row.explicitDays.length : row.sessions;
      const hasActivity = row.actualFee > 0 || effectiveSessions > 0;
      if (!hasActivity) continue;
      const computedBaseFee =
        row.baseFee > 0 ? row.baseFee : effectiveSessions * stRec.lockedPrice;
      const computedActualFee =
        row.actualFee > 0 ? row.actualFee : computedBaseFee;
      const normalizedRow: ParsedExcelRow = {
        ...row,
        sessions: effectiveSessions,
        baseFee: computedBaseFee,
        actualFee: computedActualFee,
      };

      const enrList = mapStudentClasses(normalizedRow.section, normalizedRow.schedule || stRec.merged.schedule, stRec.merged.contact);
      const selectedDatePairs: Array<{ classCode: string; dateToken: string }> = [];

      if (normalizedRow.explicitDays.length > 0) {
        const primaryClassCode = enrList[0].classCode;
        const daysInMonth = new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
        for (const day of normalizedRow.explicitDays) {
          if (day >= 1 && day <= daysInMonth) {
            selectedDatePairs.push({
              classCode: primaryClassCode,
              dateToken: formatDateToken(m.year, m.month, day),
            });
          }
        }
      } else if (normalizedRow.sessions > 0) {
        // Generate regular dates across enrolled classes for that month
        const candidatePool: Array<{ classCode: string; dateToken: string }> = [];
        for (const enr of enrList) {
          const dates = getMonthDatesMatchingWeekdays(
            m.year,
            m.month,
            enr.registeredWeekdays,
            normalizedRow.startDayFilter,
            normalizedRow.endDayFilter,
          );
          for (const dt of dates) {
            candidatePool.push({ classCode: enr.classCode, dateToken: dt });
          }
        }
        candidatePool.sort((a, b) => a.dateToken.localeCompare(b.dateToken));

        // Dedup by dateToken first
        const seenDt = new Set<string>();
        const uniquePool = candidatePool.filter((p) => {
          if (seenDt.has(p.dateToken)) return false;
          seenDt.add(p.dateToken);
          return true;
        });

        for (const p of uniquePool.slice(0, normalizedRow.sessions)) {
          selectedDatePairs.push(p);
        }

        // If row.sessions exceeds registered weekday occurrences (e.g. extra sessions), fill from full class schedule
        if (selectedDatePairs.length < normalizedRow.sessions) {
          const fallbackCls = classByCode.get(enrList[0].classCode)!;
          const allClassDates = getMonthDatesMatchingWeekdays(
            m.year,
            m.month,
            fallbackCls.weekdays,
            null,
            null,
          );
          for (const dt of allClassDates) {
            if (selectedDatePairs.length >= normalizedRow.sessions) break;
            if (!seenDt.has(dt)) {
              seenDt.add(dt);
              selectedDatePairs.push({ classCode: fallbackCls.code, dateToken: dt });
            }
          }
        }
      }

      const attDates = selectedDatePairs.map((p) => p.dateToken).sort();
      const unitAttAmount =
        selectedDatePairs.length > 0 && normalizedRow.actualFee > 0
          ? Math.round(normalizedRow.actualFee / selectedDatePairs.length)
          : stRec.lockedPrice;

      for (const pair of selectedDatePairs) {
        plannedAttendances.push({
          classCode: pair.classCode,
          dateToken: pair.dateToken,
          studentId: stRec.userId,
          periodMonth: m.periodMonth,
          unitPrice: stRec.lockedPrice,
          amount: normalizedRow.actualFee > 0 ? unitAttAmount : 0,
        });
      }

      if (normalizedRow.sessions > 0 || normalizedRow.baseFee > 0 || normalizedRow.actualFee > 0) {
        plannedStatements.push({
          student: stRec,
          periodMonth: m.periodMonth,
          row: normalizedRow,
          attendanceDates: attDates,
        });
      }
    }
  }

  // Create unique ClassSessions
  const uniqueSessionKeys = new Map<string, { classCode: string; dateToken: string; count: number }>();
  for (const att of plannedAttendances) {
    const key = `${att.classCode}::${att.dateToken}`;
    const existing = uniqueSessionKeys.get(key);
    if (existing) existing.count += 1;
    else uniqueSessionKeys.set(key, { classCode: att.classCode, dateToken: att.dateToken, count: 1 });
  }

  const sessionMap = new Map<string, string>();
  const createdSessions = await runInBatches(
    Array.from(uniqueSessionKeys.entries()),
    8,
    async ([key, info]) => {
      const cls = classByCode.get(info.classCode)!;
      const sessionDate = new Date(`${info.dateToken}T00:00:00.000Z`);
      const finalizedAt = new Date(`${info.dateToken}T14:00:00.000Z`);
      const sess = await prisma.classSession.create({
        data: {
          classId: cls.id,
          courtId: cls.courtId,
          sessionDate,
          timeStart: cls.timeStart,
          timeEnd: cls.timeEnd,
          status: 'completed',
          scheduledHeadcount: info.count,
          approvedLeaveCount: 0,
          effectiveHeadcount: info.count,
          takenById: cls.coachId,
          takenAt: finalizedAt,
          finalizedAt,
        },
      });
      return { key, id: sess.id };
    },
  );
  createdSessions.forEach((s) => sessionMap.set(s.key, s.id));

  // 7. Create TuitionStatements + Invoices + InvoiceItems + Payments
  const statementIdMap = new Map<string, string>(); // `${studentId}::${periodMonth}` -> statementId

  await runInBatches(plannedStatements, 6, async (ps) => {
    const ymCompact = ps.periodMonth.replace('-', '');
    const stmtCode = `BKHP-${ymCompact}-${ps.student.studentCode}`.slice(0, 30);
    const invCode = `INV-${ymCompact}-${ps.student.studentCode}`.slice(0, 30);
    const issuedAt =
      ps.periodMonth === '2026-10'
        ? new Date('2026-10-31T10:00:00.000Z')
        : new Date('2026-11-30T10:00:00.000Z');
    const isCash = /tiền\s*mặt|\btm\b/i.test(ps.row.note);
    const paymentMethod = ps.row.isPaid ? (isCash ? 'cash' : 'transfer') : null;
    const unitSnapshot =
      ps.row.sessions > 0 ? Math.round(ps.row.baseFee / ps.row.sessions) : ps.student.lockedPrice;

    const stmt = await prisma.tuitionStatement.create({
      data: {
        code: stmtCode,
        studentId: ps.student.userId,
        periodMonth: ps.periodMonth,
        billingType: ps.student.merged.primarySection === 'rieng' ? 'private' : 'monthly',
        scheduledSessions: ps.row.sessions,
        scheduledDates: ps.attendanceDates,
        attendedCount: ps.attendanceDates.length || ps.row.sessions,
        makeupCount: 0,
        absentCount: 0,
        extraSessionsCount: 0,
        extraSessionsAmount: 0,
        reservedDeductedCount: 0,
        baseTuitionAmount: ps.row.baseFee,
        unitPriceSnapshot: unitSnapshot,
        totalAmount: ps.row.actualFee,
        status: ps.row.isPaid ? 'paid' : 'issued',
        paymentMethod,
        note: ps.row.note || null,
        issuedAt,
        paidAt: null,
      },
    });
    statementIdMap.set(`${ps.student.userId}::${ps.periodMonth}`, stmt.id);

    const inv = await prisma.invoice.create({
      data: {
        code: invCode,
        tuitionStatementId: stmt.id,
        customerName: ps.student.merged.fullName.slice(0, 100),
        customerPhone: (ps.student.guardianPhone || ps.student.userPhone).slice(0, 15),
        subtotalSnapshot: ps.row.baseFee,
        totalSnapshot: ps.row.actualFee,
        paymentMethod: paymentMethod ?? 'transfer',
        status: ps.row.isPaid ? 'paid' : 'unpaid',
      },
    });

    await prisma.invoiceItem.create({
      data: {
        invoiceId: inv.id,
        description: `Học phí ${ps.periodMonth} - ${ps.student.merged.fullName}`.slice(0, 255),
        quantity: Math.max(ps.row.sessions, 1),
        unitPriceSnapshot:
          ps.row.sessions > 0 ? Math.round(ps.row.actualFee / ps.row.sessions) : ps.row.actualFee,
        lineTotalSnapshot: ps.row.actualFee,
      },
    });

    if (ps.row.isPaid && ps.row.actualFee > 0) {
      await prisma.payment.create({
        data: {
          invoiceId: inv.id,
          method: paymentMethod!,
          amount: ps.row.actualFee,
          status: 'success',
          transactionRef: `TX-${stmtCode}`.slice(0, 100),
          createdAt: issuedAt,
        },
      });
    }
  });

  // 8. Create Attendances in batch (deduplicated by sessionId + studentId)
  const attDedup = new Map<
    string,
    {
      sessionId: string;
      studentId: string;
      status: 'present';
      chargeable: boolean;
      unitPriceSnapshot: number;
      amount: number;
      statementId: string | null;
      updatedById: string;
    }
  >();

  for (const att of plannedAttendances) {
    const sessionId = sessionMap.get(`${att.classCode}::${att.dateToken}`);
    if (!sessionId) continue;
    const dedupKey = `${sessionId}::${att.studentId}`;
    if (attDedup.has(dedupKey)) continue;
    const cls = classByCode.get(att.classCode)!;
    const statementId = statementIdMap.get(`${att.studentId}::${att.periodMonth}`) ?? null;
    attDedup.set(dedupKey, {
      sessionId,
      studentId: att.studentId,
      status: 'present',
      chargeable: true,
      unitPriceSnapshot: att.unitPrice,
      amount: att.amount,
      statementId,
      updatedById: cls.coachId,
    });
  }

  const attRows = Array.from(attDedup.values());
  if (attRows.length > 0) {
    await prisma.attendance.createMany({
      data: attRows,
      skipDuplicates: true,
    });
  }

  // 9. Write local credential handoff TSV (git-ignored backups/ directory)
  const backupDir = path.join(__dirname, '..', 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const tsvLines = [
    'role\tusername\tfullName\tphone\tpassword\tbranch_or_code',
    ...createdCoachTsvLines,
    ...createdStudents.map(
      (s) =>
        `student\t${s.username}\t${s.merged.fullName}\t${s.guardianPhone || s.userPhone}\t${studentPassRaw}\t${s.studentCode}`,
    ),
  ];
  const tsvPath = path.join(backupDir, 'tai_khoan_import_vin_t10_t11.tsv');
  fs.writeFileSync(tsvPath, tsvLines.join('\n'), 'utf8');

  // 10. Summary verification report
  const sumStats = {
    t10Count: 0,
    t10PaidCount: 0,
    t10UnpaidCount: 0,
    t10Paid: 0,
    t10Unpaid: 0,
    t11Count: 0,
    t11PaidCount: 0,
    t11UnpaidCount: 0,
    t11Paid: 0,
    t11Unpaid: 0,
    t10BySection: {} as Record<string, { count: number; total: number }>,
    t11BySection: {} as Record<string, { count: number; total: number }>,
  };

  for (const ps of plannedStatements) {
    if (ps.periodMonth === '2026-10') {
      sumStats.t10Count += 1;
      if (ps.row.isPaid) {
        sumStats.t10Paid += ps.row.actualFee;
        sumStats.t10PaidCount += 1;
      } else {
        sumStats.t10Unpaid += ps.row.actualFee;
        sumStats.t10UnpaidCount += 1;
      }
      const sec = ps.row.section;
      sumStats.t10BySection[sec] = sumStats.t10BySection[sec] || { count: 0, total: 0 };
      sumStats.t10BySection[sec].count += 1;
      sumStats.t10BySection[sec].total += ps.row.actualFee;
    } else {
      sumStats.t11Count += 1;
      if (ps.row.isPaid) {
        sumStats.t11Paid += ps.row.actualFee;
        sumStats.t11PaidCount += 1;
      } else {
        sumStats.t11Unpaid += ps.row.actualFee;
        sumStats.t11UnpaidCount += 1;
      }
      const sec = ps.row.section;
      sumStats.t11BySection[sec] = sumStats.t11BySection[sec] || { count: 0, total: 0 };
      sumStats.t11BySection[sec].count += 1;
      sumStats.t11BySection[sec].total += ps.row.actualFee;
    }
  }

  const statusCounts = {
    active: createdStudents.filter((s) => s.status === 'active').length,
    paused: createdStudents.filter((s) => s.status === 'paused').length,
    left: createdStudents.filter((s) => s.status === 'left').length,
  };
  const groupPriceCounts = {
    nhi120k: createdStudents.filter((s) => s.studentCode.includes('-NHI-') && s.lockedPrice === 120000).length,
    gaChien120k: createdStudents.filter((s) => s.studentCode.includes('-GA-') && s.lockedPrice === 120000).length,
    lon150k: createdStudents.filter((s) => s.studentCode.includes('-LON-') && s.lockedPrice === 150000).length,
    rieng300k: createdStudents.filter((s) => s.studentCode.includes('-RIENG-') && s.lockedPrice === 300000).length,
  };

  console.log('\n=== IMPORT V1 T10 & T11 COMPLETED ===');
  console.log(`Coaches created/updated: ${newCoachesSeed.map((c) => c.username).join(', ')}`);
  console.log(`Classes created at V1: ${classDefs.length}`);
  console.log(
    `Students created at V1: ${createdStudents.length} (active=${statusCounts.active}, paused/Hồng=${statusCounts.paused}, left/Đỏ=${statusCounts.left})`,
  );
  console.log(`Students by group & lockedPrice: ${JSON.stringify(groupPriceCounts)}`);
  console.log(`ClassSessions created: ${sessionMap.size}`);
  console.log(`Attendances created: ${attRows.length}`);
  console.log(
    `T10 Statements (${sumStats.t10Count}): paid=${sumStats.t10PaidCount} HV (${sumStats.t10Paid.toLocaleString('en-US')} VND), unpaid=${sumStats.t10UnpaidCount} HV (${sumStats.t10Unpaid.toLocaleString('en-US')} VND), total=${(sumStats.t10Paid + sumStats.t10Unpaid).toLocaleString('en-US')} VND`,
  );
  console.log('T10 By Section:', JSON.stringify(sumStats.t10BySection));
  console.log(
    `T11 Statements (${sumStats.t11Count}): paid=${sumStats.t11PaidCount} HV (${sumStats.t11Paid.toLocaleString('en-US')} VND), unpaid=${sumStats.t11UnpaidCount} HV (${sumStats.t11Unpaid.toLocaleString('en-US')} VND), total=${(sumStats.t11Paid + sumStats.t11Unpaid).toLocaleString('en-US')} VND`,
  );
  console.log('T11 By Section:', JSON.stringify(sumStats.t11BySection));
  console.log(`Credentials TSV written to: ${tsvPath}`);
}

main()
  .catch((err) => {
    console.error('IMPORT ERROR:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
