/**
 * M6 — academic recomputation and internal consistency. These checks establish that a document
 * agrees with itself; they say nothing about whether it is genuine.
 */
import { marksInWords } from './extraction.js';

export interface CheckResult {
  code: string;
  label: string;
  status: 'pass' | 'fail' | 'not_applicable';
  expected?: unknown;
  actual?: unknown;
  message: string;
}

export type FieldValues = Record<string, string | null | undefined>;

export const toNumber = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v.replace(/[,₹\s]|Rs\.?/gi, '').replace(/%$/, ''));
  return Number.isFinite(n) ? n : null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Subjects with marks. Subjects that carry only a grade (no marks column) are graded separately by the board and
 * are not part of the marks total, so they are left out here.
 */
function subjectRows(fields: FieldValues) {
  const rows: Array<{ name: string; max: number | null; obtained: number | null; words?: string | null }> = [];
  for (let i = 0; fields[`subjects.${i}.name`] !== undefined; i++) {
    const gradeOnly = fields[`subjects.${i}.grade`] !== undefined && fields[`subjects.${i}.obtained`] === undefined;
    if (gradeOnly) continue;
    rows.push({
      name: fields[`subjects.${i}.name`] ?? `Subject ${i + 1}`,
      max: toNumber(fields[`subjects.${i}.max`]),
      obtained: toNumber(fields[`subjects.${i}.obtained`]),
      words: fields[`subjects.${i}.words`],
    });
  }
  return rows;
}

const gradedSubjects = (fields: FieldValues) => Object.keys(fields).filter((k) => /^subjects\.\d+\.grade$/.test(k)).length;

const DIGIT_WORDS: Record<string, string> = { ZERO: '0', NIL: '0', ONE: '1', TWO: '2', THREE: '3', FOUR: '4', FIVE: '5', SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9' };

/**
 * Marks in words, as boards print them: digit by digit ("EIGHT EIGHT" = 88, "ONE ZERO ZERO" = 100, CISCE) or as a
 * number ("NINETY EIGHT", "ONE HUNDRED", CBSE and most state boards).
 */
export function marksFromWords(words: string): number | null {
  const tokens = words.toUpperCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && tokens[0] === 'HUNDRED') return 100;
  if (tokens.length && tokens.every((t) => t in DIGIT_WORDS)) return Number(tokens.map((t) => DIGIT_WORDS[t]).join(''));
  return marksInWords(words);
}

/**
 * Grade-point transcripts print a CGPA and its equivalent percentage instead of subject marks. The common
 * conversions are CGPA × 10 and (CGPA − 0.75) × 10; a percentage that follows neither is flagged for an officer.
 */
export function checkGradeTranscript(fields: FieldValues, tolerance = 0.1): CheckResult[] {
  const cgpa = toNumber(fields.cgpa);
  const pct = toNumber(fields.percentage);
  const label = 'Printed percentage agrees with the CGPA';
  if (cgpa === null || pct === null) return [{ code: 'percentage_matches_cgpa', label, status: 'not_applicable', message: 'CGPA or equivalent percentage not available' }];
  const outOfRange = cgpa < 0 || cgpa > 10;
  const conversions = [round2(cgpa * 10), round2((cgpa - 0.75) * 10)];
  const ok = !outOfRange && conversions.some((c) => Math.abs(c - pct) <= tolerance);
  return [
    {
      code: 'percentage_matches_cgpa',
      label,
      status: ok ? 'pass' : 'fail',
      expected: conversions[0],
      actual: pct,
      message: outOfRange
        ? `CGPA ${cgpa} is outside the 10-point scale`
        : ok
          ? `${pct}% follows from CGPA ${cgpa}`
          : `${pct}% does not follow from CGPA ${cgpa} (×10 gives ${conversions[0]}%, (CGPA − 0.75)×10 gives ${conversions[1]}%); check the university's conversion`,
    },
  ];
}

export function checkMarksheet(fields: FieldValues, tolerance: number): CheckResult[] {
  const rows = subjectRows(fields);
  // A grade-point transcript has no subject marks to recompute: check the CGPA instead of reporting missing marks.
  if (!rows.length && fields.cgpa !== undefined) return checkGradeTranscript(fields);
  const na = (code: string, label: string, message: string): CheckResult => ({ code, label, status: 'not_applicable', message });
  if (!rows.length && gradedSubjects(fields)) {
    const msg = `This marksheet gives grades for ${gradedSubjects(fields)} subjects, not marks, so totals and a percentage cannot be recomputed`;
    return [
      na('subject_marks_within_max', 'Each subject mark is within its maximum', msg),
      na('total_matches_marks', 'Printed total equals the sum of subject marks', msg),
      na('percentage_matches_marks', 'Printed percentage agrees with subject marks', msg),
    ];
  }
  if (!rows.length || rows.some((r) => r.max === null || r.obtained === null)) {
    const msg = 'Subject marks are missing or unreadable; recomputation is not possible until they are reviewed';
    return [
      na('subject_marks_within_max', 'Each subject mark is within its maximum', msg),
      na('total_matches_marks', 'Printed total equals the sum of subject marks', msg),
      na('percentage_matches_marks', 'Printed percentage agrees with subject marks', msg),
    ];
  }

  let sumObtained = rows.reduce((s, r) => s + r.obtained!, 0);
  let sumMax = rows.reduce((s, r) => s + r.max!, 0);
  // Some boards (Maharashtra SSC, CBSE) total only the best N subjects, N given by the printed maximum ("460 / 500"
  // with six subjects of 100). When the printed figures fit that rule exactly, recompute on the best N instead.
  let bestOf: number | null = null;
  const printedMaxTotal = toNumber(fields.total_max);
  const per = rows[0]?.max;
  if (printedMaxTotal && per && rows.every((r) => r.max === per) && printedMaxTotal % per === 0) {
    const n = printedMaxTotal / per;
    if (n < rows.length && n > 0) {
      const best = rows.map((r) => r.obtained!).sort((a, b) => b - a).slice(0, n).reduce((s, v) => s + v, 0);
      if (best === toNumber(fields.total_obtained)) {
        bestOf = n;
        sumObtained = best;
        sumMax = printedMaxTotal;
      }
    }
  }
  const bestNote = bestOf ? ` (best ${bestOf} of ${rows.length} subjects)` : '';
  const over = rows.filter((r) => r.obtained! > r.max!);
  const checks: CheckResult[] = [
    {
      code: 'subject_marks_within_max',
      label: 'Each subject mark is within its maximum',
      status: over.length ? 'fail' : 'pass',
      message: over.length ? `Marks exceed maximum in: ${over.map((r) => r.name).join(', ')}` : `All ${rows.length} subjects within maximum`,
    },
  ];

  const printedTotal = toNumber(fields.total_obtained);
  checks.push(
    printedTotal === null
      ? na('total_matches_marks', 'Printed total equals the sum of subject marks', 'Printed total not available')
      : {
          code: 'total_matches_marks',
          label: 'Printed total equals the sum of subject marks',
          status: printedTotal === sumObtained ? 'pass' : 'fail',
          expected: sumObtained,
          actual: printedTotal,
          message: printedTotal === sumObtained ? `Total ${printedTotal} matches${bestNote}` : `Subject marks sum to ${sumObtained}, printed total is ${printedTotal}`,
        },
  );

  const recomputed = round2((sumObtained / sumMax) * 100);
  const printedPct = toNumber(fields.percentage);
  checks.push(
    printedPct === null
      ? { ...na('percentage_matches_marks', 'Printed percentage agrees with subject marks', 'Printed percentage not available'), expected: recomputed }
      : {
          code: 'percentage_matches_marks',
          label: 'Printed percentage agrees with subject marks',
          status: Math.abs(printedPct - recomputed) <= tolerance ? 'pass' : 'fail',
          expected: recomputed,
          actual: printedPct,
          message:
            Math.abs(printedPct - recomputed) <= tolerance
              ? `Recomputed ${recomputed}% matches printed ${printedPct}%${bestNote}`
              : `Recomputed ${recomputed}% (${sumObtained}/${sumMax}) disagrees with printed ${printedPct}%`,
        },
  );
  const worded = rows.filter((r) => r.words);
  if (worded.length) {
    const mismatched = worded.filter((r) => marksFromWords(r.words!) !== r.obtained);
    checks.push({
      code: 'marks_words_match_figures',
      label: 'Marks in words agree with marks in figures',
      status: mismatched.length ? 'fail' : 'pass',
      message: mismatched.length
        ? `Words and figures disagree for: ${mismatched.map((r) => `${r.name} (${r.obtained} vs "${r.words}")`).join(', ')}`
        : `All ${worded.length} subjects agree`,
    });
  }
  return checks;
}

const parseDate = (v: string | null | undefined) => {
  const m = v?.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]))) : null;
};

export function checkIncomeCertificate(fields: FieldValues, now = new Date(), validityDays = 366): CheckResult[] {
  const income = toNumber(fields.annual_income);
  const issued = parseDate(fields.issue_date);
  const ageDays = issued ? (now.getTime() - issued.getTime()) / 86_400_000 : null;
  return [
    {
      code: 'income_is_numeric',
      label: 'Annual income is a valid amount',
      status: income !== null && income >= 0 ? 'pass' : 'fail',
      actual: fields.annual_income ?? null,
      message: income !== null && income >= 0 ? `Income read as ${income}` : 'Annual income could not be read as an amount',
    },
    ageDays === null
      ? { code: 'certificate_current', label: 'Certificate issued within the last 12 months', status: 'not_applicable', message: 'Issue date not available' }
      : {
          code: 'certificate_current',
          label: 'Certificate issued within the last 12 months',
          status: ageDays >= 0 && ageDays <= validityDays ? 'pass' : 'fail',
          actual: fields.issue_date,
          message: ageDays < 0 ? 'Issue date is in the future' : ageDays <= validityDays ? 'Certificate is current' : `Certificate is older than ${validityDays} days`,
        },
  ];
}

// Verhoeff checksum used by 12-digit national ID numbers.
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export const verhoeffValid = (digits: string) =>
  /^\d+$/.test(digits) && digits.split('').reverse().reduce((c, d, i) => D[c][P[i % 8][Number(d)]], 0) === 0;

export function checkIdentity(fields: FieldValues, now = new Date(), ages: { min: number; max: number } = { min: 10, max: 100 }): CheckResult[] {
  const id = fields.id_number?.replace(/\s/g, '') ?? '';
  const dob = parseDate(fields.date_of_birth);
  const age = dob ? (now.getTime() - dob.getTime()) / (365.25 * 86_400_000) : null;
  return [
    /^\d{12}$/.test(id)
      ? { code: 'id_checksum', label: 'ID number checksum is valid', status: verhoeffValid(id) ? 'pass' : 'fail', message: verhoeffValid(id) ? 'Checksum valid' : 'Checksum digit does not match — likely a misread or mistyped number' }
      : { code: 'id_checksum', label: 'ID number checksum is valid', status: 'not_applicable', message: 'ID number is not a 12-digit number' },
    age === null
      ? { code: 'dob_plausible', label: 'Date of birth is plausible', status: 'not_applicable', message: 'Date of birth not available' }
      : { code: 'dob_plausible', label: 'Date of birth is plausible', status: age >= ages.min && age <= ages.max ? 'pass' : 'fail', message: `Age computed as ${Math.floor(age)} years` },
  ];
}

export interface ConsistencyOptions {
  certificateValidityDays?: number;
  minPlausibleAge?: number;
  maxPlausibleAge?: number;
}

export function runConsistencyChecks(documentType: string | null, fields: FieldValues, tolerance: number, opts: ConsistencyOptions = {}): CheckResult[] {
  switch (documentType) {
    case 'marksheet':
      return checkMarksheet(fields, tolerance);
    case 'income_certificate':
      return checkIncomeCertificate(fields, new Date(), opts.certificateValidityDays);
    case 'identity':
      return checkIdentity(fields, new Date(), { min: opts.minPlausibleAge ?? 10, max: opts.maxPlausibleAge ?? 100 });
    default:
      return [];
  }
}
