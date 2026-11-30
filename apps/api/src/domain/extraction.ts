import type { OcrResult, OcrWord } from '../ocr/client.js';

/** M3 — classification and M4 — field extraction with per-field confidence. Pure functions over OCR output. */

export type FieldKind = 'text' | 'number' | 'date' | 'id';

export interface ProfileField {
  key: string;
  label: string;
  kind: FieldKind;
  pattern: string;
  required: boolean;
  threshold?: number | null;
  /** Value printed below its label: a line matching labelPattern, then valuePattern on one of the next two lines. */
  labelPattern?: string | null;
  valuePattern?: string | null;
}

export interface Profile {
  format?: string | null;
  version?: number | null;
  /** A general layout for any board: it loses ties to a layout written for the specific board. */
  fallback?: boolean | null;
  fields: ProfileField[];
  table?: {
    key?: string | null;
    label?: string | null;
    rowPattern?: string | null;
    columns: Array<{ key?: string | null; kind?: string | null; fixed?: string | null }>;
  } | null;
}

export interface ExtractedValue {
  key: string;
  label: string;
  kind: FieldKind;
  group?: string;
  row?: number;
  value: string | null;
  page: number;
  bbox?: [number, number, number, number];
  confidence: { ocr: number; pattern: number; overall: number; threshold: number };
  status: 'auto_accepted' | 'needs_review';
  required: boolean;
}

export interface DocumentTypeDef {
  code: string;
  keywords: Array<{ term?: string | null; weight?: number | null }>;
}

export const fullText = (ocr: OcrResult) => ocr.pages.flatMap((p) => p.lines.map((l) => l.text)).join('\n');

export function classify(text: string, types: DocumentTypeDef[], threshold: number, margin = 0.15) {
  const haystack = text.toLowerCase();
  const scores: Record<string, number> = {};
  for (const t of types) {
    const total = t.keywords.reduce((s, k) => s + (k.weight ?? 1), 0);
    // A term may list synonyms separated by `|` ("roll number|unique id"): any one of them counts once.
    const found = (term: string) => term.toLowerCase().split('|').some((alt) => haystack.includes(alt.trim()));
    const hit = t.keywords.filter((k) => k.term && found(k.term)).reduce((s, k) => s + (k.weight ?? 1), 0);
    scores[t.code] = total ? Math.round((hit / total) * 1000) / 1000 : 0;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  const confidence = top?.[1] ?? 0;
  // A near-tie between two types is ambiguous: a human decides rather than the system guessing.
  const ambiguous = second !== undefined && confidence - second[1] < margin;
  return { documentType: top && confidence >= threshold && !ambiguous ? top[0] : null, confidence, scores };
}

export function isValidKind(kind: FieldKind | string, value: string): boolean {
  const v = value.trim();
  switch (kind) {
    case 'number':
      return /^(?:₹|Rs\.?)?\s*\d[\d,]*(?:\.\d+)?%?$/i.test(v);
    case 'date': {
      const m = v.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
      if (!m) return false;
      const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return d.getDate() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1;
    }
    case 'id':
      return /^[A-Z0-9][A-Z0-9 /-]{3,}$/i.test(v);
    default:
      return /\p{L}/u.test(v);
  }
}

interface IndexedLine {
  page: number;
  text: string;
  words: OcrWord[];
  spans: Array<[number, number]>;
}

function indexLines(ocr: OcrResult): IndexedLine[] {
  return ocr.pages.flatMap((p) =>
    p.lines.map((l) => {
      const spans: Array<[number, number]> = [];
      let text = '';
      for (const w of l.words) {
        if (text) text += ' ';
        spans.push([text.length, text.length + w.text.length]);
        text += w.text;
      }
      return { page: p.index, text, words: l.words, spans };
    }),
  );
}

function locate(line: IndexedLine, start: number, end: number) {
  const words = line.words.filter((_, i) => line.spans[i][0] < end && line.spans[i][1] > start);
  if (!words.length) return { conf: 0, bbox: undefined };
  const bbox: [number, number, number, number] = [
    Math.min(...words.map((w) => w.bbox[0])),
    Math.min(...words.map((w) => w.bbox[1])),
    Math.max(...words.map((w) => w.bbox[2])),
    Math.max(...words.map((w) => w.bbox[3])),
  ];
  return { conf: Math.min(...words.map((w) => w.conf)), bbox };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

function build(
  meta: { key: string; label: string; kind: FieldKind; required: boolean; group?: string; row?: number },
  threshold: number,
  hit?: { value: string; page: number; conf: number; bbox?: [number, number, number, number] },
): ExtractedValue {
  if (!hit) {
    return { ...meta, value: null, page: 0, confidence: { ocr: 0, pattern: 0, overall: 0, threshold }, status: 'needs_review' };
  }
  const pattern = isValidKind(meta.kind, hit.value) ? 1 : 0;
  const overall = round(hit.conf * pattern);
  return {
    ...meta,
    value: hit.value.trim(),
    page: hit.page,
    bbox: hit.bbox,
    confidence: { ocr: round(hit.conf), pattern, overall, threshold },
    status: overall >= threshold ? 'auto_accepted' : 'needs_review',
  };
}

/**
 * Extracts every profile field. A field that is missing, fails its type check, or falls below its
 * confidence threshold is returned as `needs_review` — the extractor never fills a value it did not read.
 */
export function extractFields(ocr: OcrResult, profile: Profile, defaultThreshold: number, unreadableBelow = 0.5): ExtractedValue[] {
  const lines = indexLines(ocr);
  const out: ExtractedValue[] = [];

  for (const f of profile.fields) {
    const re = new RegExp(f.pattern, 'id');
    let hit: Parameters<typeof build>[2];
    for (const line of lines) {
      const m = re.exec(line.text);
      if (m?.indices?.[1] && m[1]) {
        const [s, e] = m.indices[1];
        hit = { value: m[1], page: line.page, ...locate(line, s, e) };
        break;
      }
    }
    if (!hit && f.labelPattern && f.valuePattern) {
      const label = new RegExp(f.labelPattern, 'i');
      const value = new RegExp(f.valuePattern, 'id');
      for (let i = 0; i < lines.length && !hit; i++) {
        if (!label.test(lines[i].text)) continue;
        for (const next of lines.slice(i + 1, i + 3)) {
          if (next.page !== lines[i].page) break;
          const m = value.exec(next.text);
          if (m?.indices?.[1] && m[1]) {
            hit = { value: m[1], page: next.page, ...locate(next, m.indices[1][0], m.indices[1][1]) };
            break;
          }
        }
      }
    }
    const threshold = f.threshold ?? defaultThreshold;
    if (!hit && !f.required) continue;
    out.push(build({ key: f.key, label: f.label, kind: f.kind, required: f.required }, threshold, hit));
  }

  const t = profile.table;
  const tableStart = out.length;
  if (t?.rowPattern && t.key) {
    const re = new RegExp(t.rowPattern, 'id');
    const matched = lines.map((line) => re.exec(line.text));
    const first = matched.findIndex(Boolean);
    const last = matched.findLastIndex(Boolean);
    let row = 0;
    for (let i = first; first >= 0 && i <= last; i++) {
      const line = lines[i];
      const m = matched[i];
      // A line inside the table that OCR could barely read may be a whole subject: it becomes an empty row
      // for the officer to fill, instead of being dropped from the totals without anyone noticing.
      const unreadable = !m && line.words.length > 0 && line.words.reduce((s, w) => s + w.conf, 0) / line.words.length < unreadableBelow;
      if (!m && !unreadable) continue;
      let group = 1;
      for (const c of t.columns) {
        const meta = { key: `${t.key}.${row}.${c.key}`, label: `${t.label ?? t.key} ${row + 1} — ${c.key}`, kind: (c.kind as FieldKind) ?? 'text', required: true, group: t.key!, row };
        if (c.fixed) {
          out.push(build({ ...meta, label: `${meta.label} (set by format)` }, defaultThreshold, { value: c.fixed, page: line.page, conf: 1 }));
          continue;
        }
        const idx = m?.indices?.[group];
        const value = m?.[group];
        group++;
        const hit = idx && value ? { value, page: line.page, ...locate(line, idx[0], idx[1]) } : undefined;
        const field = build(meta, defaultThreshold, hit);
        // Point the officer at the unreadable line even though no value was read from it.
        if (unreadable) Object.assign(field, { page: line.page, bbox: locate(line, 0, line.text.length).bbox, label: `${meta.label} (line unreadable)` });
        out.push(field);
      }
      row++;
    }
  }
  // Boards print subject rows in many layouts. When the profile's own row pattern finds nothing, read the rows
  // by meaning instead: a known subject name followed by marks.
  if (t?.key && out.length === tableStart) out.push(...readSubjectRows(lines, t, defaultThreshold));
  return out;
}

// ── Layout-independent subject rows ─────────────────────────────────────────────────────────────────

/** Words that name a school subject. A line is a subject row only if its name contains one of them. */
const SUBJECT_WORDS = [
  'english', 'hindi', 'sanskrit', 'urdu', 'punjabi', 'bengali', 'bangla', 'marathi', 'tamil', 'telugu', 'kannada', 'malayalam', 'gujarati',
  'odia', 'oriya', 'assamese', 'nepali', 'french', 'german', 'spanish', 'japanese', 'arabic', 'persian', 'language', 'literature',
  'mathematics', 'maths', 'math', 'science', 'sciences', 'social', 'studies', 'history', 'geography', 'civics', 'political', 'economics',
  'physics', 'chemistry', 'biology', 'botany', 'zoology', 'computer', 'computers', 'information', 'technology', 'artificial', 'intelligence',
  'environmental', 'environment', 'evs', 'physical', 'education', 'health', 'yoga', 'home', 'painting', 'drawing', 'music', 'dance', 'art',
  'arts', 'commerce', 'commercial', 'accountancy', 'accounts', 'business', 'agriculture', 'statistics', 'psychology', 'sociology',
  'philosophy', 'sst', 'work', 'experience', 'applications', 'mechanical', 'electrical', 'electronics', 'retail', 'tourism', 'banking',
  // Further languages of the Eighth Schedule and subjects common on state boards.
  'konkani', 'manipuri', 'sindhi', 'kashmiri', 'dogri', 'maithili', 'santali', 'bodo', 'mizo', 'khasi', 'garo', 'tibetan', 'pali', 'prakrit',
  'algebra', 'geometry', 'arithmetic', 'hygiene', 'moral', 'craft', 'vocational', 'ict', 'sciences', 'biological', 'defence', 'safety',
  'self', 'development', 'citizenship', 'value', 'environmental', 'textile', 'nutrition', 'entrepreneurship', 'healthcare', 'automobile',
];
const SUBJECT_RE = new RegExp(`\\b(?:${SUBJECT_WORDS.join('|')})\\b`, 'i');
/** Header and summary lines that mention subjects but carry no marks for one. */
const NOT_A_ROW = /\b(?:total|grand|aggregate|percentage|result|maximum|minimum|obtained|division|grade point|cgpa|roll|name|date|school|stream)\b/i;
/**
 * A graded subject line: optional code ("P1", "085"), the subject name, then a grade at the end (A+, A1, B2, C, D+,
 * E, O). A "*" or "-" in the marks column is allowed between them.
 */
const GRADE_ROW = /^\s*(?:[A-Z]?\d{1,3}\s+)?([A-Za-z][A-Za-z .&()/,'-]+?)\s+(?:[*\-–]\s+)*(A\+|B\+|C\+|D\+|[A-E][12]|[ABCDE]|O)\s*$/d;

const UNITS: Record<string, number> = { zero: 0, nil: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORD = new RegExp(`\\b(?:${[...Object.keys(UNITS), ...Object.keys(TENS), 'hundred', 'only'].join('|')})\\b`, 'i');
/** Number words, longest first so "ninety" is not read as "nine" + "ty". */
const NUMBER_WORD_ALTS = [...Object.keys(UNITS), ...Object.keys(TENS), 'hundred', 'only', 'and'].sort((a, b) => b.length - a.length).join('|');
const JOINED_NUMBER_WORDS = new RegExp(NUMBER_WORD_ALTS, 'g');
/** One or more number words, separated by spaces or hyphens or printed joined, as a whole token sequence. */
const NUMBER_WORDS_RUN = new RegExp(`((?:\\b(?:${NUMBER_WORD_ALTS})+\\b[\\s-]*)+)`, 'i');

/**
 * Marks written in words. Boards write them two ways: as a number ("NINETY EIGHT", "ONE HUNDRED") or digit by
 * digit ("NINE EIGHT", CISCE). Returns null when the words do not form a number.
 */
export function marksInWords(text: string): number | null {
  // Some boards print the words joined ("EIGHTYSIX", "NINETYTHREE"): split each token into known number words.
  const words = text
    .toLowerCase()
    .replace(/-/g, ' ')
    .split(/\s+/)
    .flatMap((t) => t.match(JOINED_NUMBER_WORDS) ?? [t])
    .filter((w) => w && w !== 'only' && w !== 'and');
  if (!words.length || !words.every((w) => w in UNITS || w in TENS || w === 'hundred')) return null;
  if (words.length > 1 && words.every((w) => w in UNITS && UNITS[w] <= 9)) return Number(words.map((w) => UNITS[w]).join(''));
  let total = 0;
  let current = 0;
  for (const w of words) {
    if (w === 'hundred') current = (current || 1) * 100;
    else current += UNITS[w] ?? TENS[w];
  }
  total += current;
  return total <= 999 ? total : null;
}

type Column = NonNullable<Profile['table']>['columns'][number];

/**
 * Reads subject rows from any layout: an optional subject code, a subject name containing a known subject word,
 * then marks, optionally marks in words and a grade. The mark obtained is, in order of trust: the number the
 * words spell; a total that equals the sum of two other marks (theory + internal); the number beside a printed
 * maximum; the last mark on the line. A maximum is taken from the line when one is printed (100, 80, 50 ...),
 * from the profile when the format fixes it, and otherwise left for an officer.
 */
export function readSubjectRows(lines: IndexedLine[], t: NonNullable<Profile['table']>, threshold: number): ExtractedValue[] {
  const out: ExtractedValue[] = [];
  const fixedMax = t.columns.find((c: Column) => c.key === 'max' && c.fixed)?.fixed ?? null;
  const key = t.key!;
  const label = t.label ?? key;
  let row = 0;
  for (const line of lines) {
    const text = line.text;
    const code = /^\s*\d{2,3}\s+(?=[A-Za-z])/.exec(text);
    const nameStart = code ? code[0].length : 0;
    // The first stand-alone mark: not part of "1ST", "2/3" or "(2", which belong to the subject name.
    const firstNum = /(?:^|\s)(\d{1,3})(?=\s|$|[,;:|])/g;
    firstNum.lastIndex = nameStart;
    const n0 = firstNum.exec(text);
    if (!n0) {
      // Graded subjects (Kerala SSLC, Maharashtra P-subjects, CBSE additional subjects): a subject name and a grade only.
      const g = GRADE_ROW.exec(text);
      if (g) {
        const name = g[1].replace(/[\s*:|\-–.,(]+$/, '').trim();
        if (name.length >= 3 && SUBJECT_RE.test(name) && !NOT_A_ROW.test(name)) {
          const meta = (col: string) => ({ key: `${key}.${row}.${col}`, label: `${label} ${row + 1} — ${col}`, kind: 'text' as FieldKind, required: true, group: key, row });
          const [nameStart] = g.indices![1]!;
          const [gradeStart, gradeEnd] = g.indices![2]!;
          out.push(build(meta('name'), threshold, { value: name, page: line.page, ...locate(line, nameStart, nameStart + name.length) }));
          out.push(build(meta('grade'), threshold, { value: g[2].toUpperCase(), page: line.page, ...locate(line, gradeStart, gradeEnd) }));
          row++;
        }
      }
      continue;
    }
    const numsStart = n0.index + (n0[0].length - n0[1].length);
    const rawName = text.slice(nameStart, numsStart).replace(/[\s:|\-–.,(]+$/, '').trim();
    if (rawName.length < 3 || !SUBJECT_RE.test(rawName) || NOT_A_ROW.test(rawName) || NUMBER_WORD.test(rawName)) continue;

    // Marks: 1-3 digit numbers after the name, with their positions on the line.
    const marks: Array<{ v: number; s: number; e: number }> = [];
    for (const m of text.slice(numsStart).matchAll(/(?<![\w./])(\d{1,3})(?![\w./])/g)) {
      const s = numsStart + m.index!;
      marks.push({ v: Number(m[1]), s, e: s + m[1].length });
    }
    if (!marks.length) continue;
    // Marks in words: the longest run of number words after the last digit group.
    const tail = text.slice(marks.at(-1)!.e);
    const wordsMatch = NUMBER_WORDS_RUN.exec(tail);
    const wordsText = wordsMatch ? wordsMatch[1].trim() : '';
    const wordsValue = wordsText ? marksInWords(wordsText) : null;
    const wordsStart = wordsMatch ? marks.at(-1)!.e + wordsMatch.index : -1;

    const values = marks.map((m) => m.v);
    // A printed maximum is a usual maximum that no other mark on the line exceeds ("100 33 78", "78 100").
    // Also a leading round number no smaller than the other marks ("KANNADA 125 112": first language out of 125).
    const isMax = (v: number, i: number) => values.every((o, j) => j === i || o <= v);
    const printedMax =
      values.length >= 2
        ? (values.find((v, i) => [100, 200, 150, 125, 80, 75, 70, 60, 50, 40, 30, 25, 20].includes(v) && isMax(v, i)) ??
          (values[0] % 5 === 0 && values[0] >= 20 && isMax(values[0], 0) ? values[0] : undefined))
        : undefined;
    let obtained: (typeof marks)[number] | undefined;
    if (wordsValue !== null) obtained = [...marks].reverse().find((m) => m.v === wordsValue);
    if (!obtained && marks.length >= 3) {
      obtained = marks.find((c, k) => marks.some((a, i) => marks.some((b, j) => i !== j && i !== k && j !== k && a.v + b.v === c.v && c.v > 0)));
    }
    if (!obtained && printedMax !== undefined) obtained = [...marks].reverse().find((m) => m.v !== printedMax);
    obtained ??= marks.at(-1);
    const maxMark = printedMax !== undefined ? marks.find((m) => m.v === printedMax) : undefined;

    const meta = (col: string, kind: FieldKind) => ({ key: `${key}.${row}.${col}`, label: `${label} ${row + 1} — ${col}`, kind, required: true, group: key, row });
    out.push(build(meta('name', 'text'), threshold, { value: rawName, page: line.page, ...locate(line, nameStart, numsStart) }));
    // A mark above its maximum is kept as read: the consistency check flags it for the officer.
    out.push(build(meta('obtained', 'number'), threshold, obtained ? { value: String(obtained.v), page: line.page, ...locate(line, obtained.s, obtained.e) } : undefined));
    if (maxMark) out.push(build(meta('max', 'number'), threshold, { value: String(maxMark.v), page: line.page, ...locate(line, maxMark.s, maxMark.e) }));
    else if (fixedMax) out.push(build({ ...meta('max', 'number'), label: `${meta('max', 'number').label} (set by format)` }, threshold, { value: fixedMax, page: line.page, conf: 1 }));
    else out.push(build({ ...meta('max', 'number'), label: `${meta('max', 'number').label} (not printed)` }, threshold));
    if (wordsValue !== null) out.push(build(meta('words', 'text'), threshold, { value: wordsText.toUpperCase(), page: line.page, ...locate(line, wordsStart, wordsStart + wordsText.length) }));
    row++;
  }
  return out;
}

/**
 * A document type can have several layouts. Every active format is tried and the one that finds the
 * largest share of its required fields wins; ties go to the higher average confidence.
 */
export function pickBestProfile<P extends Profile>(ocr: OcrResult, profiles: P[], defaultThreshold: number, unreadableBelow = 0.5) {
  let best: { profile: P; values: ExtractedValue[]; coverage: number; meanConfidence: number; specific: number } | undefined;
  for (const profile of profiles) {
    const values = extractFields(ocr, profile, defaultThreshold, unreadableBelow);
    const required = profile.fields.filter((f) => f.required);
    const found = required.filter((f) => values.some((v) => v.key === f.key && v.value !== null)).length;
    const tableFound = values.some((v) => v.group && v.value !== null && !v.label.endsWith('(set by format)')) ? 1 : 0;
    const coverage = (found + tableFound) / (required.length + (profile.table?.key ? 1 : 0) || 1);
    const read = values.filter((v) => v.value !== null);
    const meanConfidence = read.length ? read.reduce((s, v) => s + v.confidence.overall, 0) / read.length : 0;
    // On equal coverage the more specific layout wins: one with its own subject-row pattern, then one written for a
    // particular board, then the general any-board fallback. Then the higher mean confidence wins.
    const specific = profile.table?.rowPattern ? 2 : profile.fallback ? 0 : 1;
    const rounded = Math.round(coverage * 1000) / 1000;
    if (!best || rounded > best.coverage || (rounded === best.coverage && (specific > best.specific || (specific === best.specific && meanConfidence > best.meanConfidence)))) {
      best = { profile, values, coverage: rounded, meanConfidence, specific };
    }
  }
  return best && { profile: best.profile, values: best.values, coverage: best.coverage, meanConfidence: best.meanConfidence };
}
