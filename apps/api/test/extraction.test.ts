import { describe, expect, it } from 'vitest';
import { classify, extractFields, fullText, isValidKind, marksInWords, pickBestProfile, type Profile } from '../src/domain/extraction.js';
import { DOCUMENT_TYPES, EXTRACTION_PROFILES } from '../src/seedData.js';
import { checkMarksheet } from '../src/domain/consistency.js';
import { fakeOcr, IDENTITY, INCOME, MARKSHEET } from './helpers.js';

const profile = (type: string) => EXTRACTION_PROFILES.find((p) => p.documentType === type) as unknown as Profile;
const byKey = (fields: ReturnType<typeof extractFields>) => Object.fromEntries(fields.map((f) => [f.key, f]));

describe('classification (M3)', () => {
  it.each([
    [MARKSHEET, 'marksheet'],
    [INCOME, 'income_certificate'],
    [IDENTITY, 'identity'],
  ])('routes sample %# to its profile', (lines, expected) => {
    expect(classify(lines.join('\n'), DOCUMENT_TYPES, 0.6).documentType).toBe(expected);
  });

  it('returns no type when coverage is below threshold', () => {
    const r = classify('a letter about something unrelated', DOCUMENT_TYPES, 0.6);
    expect(r.documentType).toBeNull();
    expect(r.confidence).toBe(0);
  });

  it('refuses to pick between near-tied types', () => {
    const types = [
      { code: 'a', keywords: [{ term: 'alpha', weight: 1 }] },
      { code: 'b', keywords: [{ term: 'alpha', weight: 1 }] },
    ];
    expect(classify('alpha', types, 0.5).documentType).toBeNull();
  });
});

describe('field extraction with confidence (M4)', () => {
  it('extracts every marksheet field and subject row with source regions', () => {
    const fields = byKey(extractFields(fakeOcr(MARKSHEET), profile('marksheet'), 0.85));
    expect(fields.student_name.value).toBe('ANANYA SHARMA');
    expect(fields.roll_number.value).toBe('2410387');
    expect(fields.board.value).toBe('STATE BOARD OF HIGHER SECONDARY EDUCATION');
    expect(fields.total_obtained.value).toBe('441');
    expect(fields.total_max.value).toBe('500');
    expect(fields.percentage.value).toBe('88.20');
    expect(fields['subjects.4.name'].value).toBe('Computer Science');
    expect(fields['subjects.4.obtained'].value).toBe('95');
    expect(Object.keys(fields).filter((k) => k.startsWith('subjects.')).length).toBe(15);
    for (const f of Object.values(fields)) {
      expect(f.status).toBe('auto_accepted');
      expect(f.bbox).toHaveLength(4);
    }
  });

  it('bounding box covers exactly the value words, not the label', () => {
    const fields = byKey(extractFields(fakeOcr(MARKSHEET), profile('marksheet'), 0.85));
    const [x0] = fields.student_name.bbox!;
    // "Name of Candidate:" ends at x=0.262 in the fake layout; the value box must start after it.
    expect(x0).toBeCloseTo(0.272, 3);
  });

  it('routes low-confidence fields to review instead of accepting them', () => {
    const ocr = fakeOcr(MARKSHEET, (w) => (w === '88.20' ? 0.6 : 0.97));
    const f = byKey(extractFields(ocr, profile('marksheet'), 0.85)).percentage;
    expect(f.value).toBe('88.20');
    expect(f.status).toBe('needs_review');
    expect(f.confidence).toMatchObject({ ocr: 0.6, overall: 0.6, threshold: 0.9 });
  });

  it('applies the per-field threshold over the global default', () => {
    const ocr = fakeOcr(MARKSHEET, (w) => (w === '88.20' ? 0.88 : 0.97));
    expect(byKey(extractFields(ocr, profile('marksheet'), 0.85)).percentage.status).toBe('needs_review'); // field threshold 0.9
  });

  it('never invents a missing required value', () => {
    const f = byKey(extractFields(fakeOcr(MARKSHEET.filter((l) => !l.startsWith('Roll'))), profile('marksheet'), 0.85)).roll_number;
    expect(f).toMatchObject({ value: null, status: 'needs_review', confidence: { overall: 0 } });
  });

  it('omits a missing optional field', () => {
    const fields = byKey(extractFields(fakeOcr(MARKSHEET.slice(1)), profile('marksheet'), 0.85));
    expect(fields.board).toBeUndefined();
  });

  it('zeroes confidence when the value fails its type check', () => {
    const lines = INCOME.map((l) => (l.startsWith('Date of Issue') ? 'Date of Issue: 31/02/2026' : l));
    const f = byKey(extractFields(fakeOcr(lines), profile('income_certificate'), 0.85)).issue_date;
    expect(f).toMatchObject({ value: '31/02/2026', status: 'needs_review', confidence: { pattern: 0, overall: 0 } });
  });

  it('extracts income and identity profiles', () => {
    const income = byKey(extractFields(fakeOcr(INCOME), profile('income_certificate'), 0.85));
    expect(income.annual_income.value).toBe('2,40,000');
    expect(income.certificate_number.value).toBe('INC/2026/004512');
    const id = byKey(extractFields(fakeOcr(IDENTITY), profile('identity'), 0.85));
    expect(id.id_number.value).toBe('2345 6789 0124');
    expect(id.date_of_birth.value).toBe('14/08/2007');
  });

  it('joins text across pages', () => {
    expect(fullText(fakeOcr(['a', 'b']))).toBe('a\nb');
  });
});

describe('type checks', () => {
  it.each([
    ['number', '2,40,000', true],
    ['number', 'Rs. 1,000', true],
    ['number', '88.20', true],
    ['number', 'eighty', false],
    ['date', '29/02/2024', true],
    ['date', '29/02/2025', false],
    ['id', 'INC/2026/1', true],
    ['text', '1234', false],
  ])('%s %s → %s', (kind, value, ok) => expect(isValidKind(kind, value)).toBe(ok));
});

describe('ICSE Class X format (real layout, fictional candidate)', () => {
  // Lines and confidences mirror what Tesseract returned for a phone photo of an ICSE statement of marks.
  const ICSE = [
    'COUNCIL FOR THE INDIAN SCHOOL CERTIFICATE EXAMINATIONS, NEW DELHI',
    'INDIAN CERTIFICATE OF SECONDARY EDUCATION (CLASS - X) - YEAR 2022',
    'No. TU 10012345',
    'STATEMENT OF MARKS',
    'Name RIYA SEN a',
    "of ST. MARY'S SCHOOL, PUNE r",
    'Unique ID 7654321 |',
    'SUBJECTS PERCENTAGE MARKS',
    'ENGLISH 88 EIGHT EIGHT',
    'ENGLISH LANGUAGE',
    'FEE Ee VE JPG)',
    'HISTORY, CIVICS & GEOGRAPHY 92 NINE TWO',
    'HISTORY & CIVICS 098',
    'SCIENCE 87 EIGHT SEVEN',
    'PHYSICS 083',
    'COMPUTER APPLICATIONS 099 99 NINE NINE',
    'Internal Assessment GRADE',
    'atthe time of (in figures) 21.02.2006 :',
    'RESULT- PASS CERTIFICATE AWARDED',
  ];
  const conf = (w: string) => (['FEE', 'Ee', 'VE', 'JPG)'].includes(w) ? 0.15 : ['a', 'r', '|'].includes(w) ? 0.5 : w === '7654321' ? 0.41 : 0.95);
  const ocr = fakeOcr(ICSE, conf);
  const profiles = EXTRACTION_PROFILES.filter((p) => p.documentType === 'marksheet') as unknown as Array<Profile & { format: string }>;
  const icseFields = () => byKey(pickBestProfile(ocr, profiles, 0.85)!.values);

  it('classifies it as a marksheet through board synonyms', () => {
    expect(classify(fullText(ocr), DOCUMENT_TYPES, 0.6)).toMatchObject({ documentType: 'marksheet', confidence: 1 });
  });

  it('picks the ICSE format for ICSE, and the standard format for the standard sample', () => {
    expect(pickBestProfile(ocr, profiles, 0.85)!.profile.format).toBe('icse-class-x');
    expect(pickBestProfile(fakeOcr(MARKSHEET), profiles, 0.85)!.profile.format).toBe('standard');
  });

  it('reads the candidate fields and keeps OCR noise out of the name', () => {
    const f = icseFields();
    expect(f.student_name).toMatchObject({ value: 'RIYA SEN', status: 'auto_accepted' });
    expect(f.school.value).toBe("ST. MARY'S SCHOOL, PUNE");
    expect(f.exam_year.value).toBe('2022');
    expect(f.certificate_number.value).toBe('TU 10012345');
    expect(f.result.value).toBe('PASS');
    expect(f.date_of_birth).toMatchObject({ value: '21.02.2006', confidence: { pattern: 1 } });
    expect(f.roll_number).toMatchObject({ value: '7654321', status: 'needs_review' }); // read at 41% confidence
  });

  it('reads subject rows, skips paper-level lines and applies the format maximum', () => {
    const f = icseFields();
    expect(f['subjects.0.name'].value).toBe('ENGLISH');
    expect(f['subjects.0.obtained'].value).toBe('88');
    expect(f['subjects.0.words'].value).toBe('EIGHT EIGHT');
    expect(f['subjects.0.max']).toMatchObject({ value: '100', status: 'auto_accepted' });
    expect(f['subjects.2.name'].value).toBe('HISTORY, CIVICS & GEOGRAPHY');
    expect(f['subjects.4.obtained'].value).toBe('99'); // the 099 paper mark before it is not the subject mark
    expect(f['subjects.5.name']).toBeUndefined();
  });

  it('turns an unreadable line inside the table into an empty row for the officer', () => {
    const f = icseFields();
    expect(f['subjects.1.name']).toMatchObject({ value: null, status: 'needs_review' });
    expect(f['subjects.1.obtained']).toMatchObject({ value: null, status: 'needs_review' });
    expect(f['subjects.1.name'].label).toMatch(/line unreadable/);
    expect(f['subjects.1.name'].bbox).toHaveLength(4); // points the officer at the line on the image
  });
});

describe('other Class X layouts: subjects read by meaning, not by a fixed pattern', () => {
  const profiles = EXTRACTION_PROFILES.filter((p) => p.documentType === 'marksheet') as unknown as Array<Profile & { format: string }>;

  // Line layout of a CBSE Secondary School marks statement (fictional candidate): code, subject, theory, internal,
  // total, total in words, grade.
  const CBSE = [
    'CENTRAL BOARD OF SECONDARY EDUCATION',
    'SECONDARY SCHOOL EXAMINATION, 2024',
    'MARKS STATEMENT CUM CERTIFICATE',
    'This is to certify that AARAV MEHTA',
    'Roll No. 12345678',
    "Mother's Name SEEMA MEHTA",
    "Father's/Guardian's Name RAJIV MEHTA",
    'Date of Birth 05/09/2008',
    'School 54321 DELHI PUBLIC SCHOOL',
    'SUB CODE SUBJECT THEORY IA/PR TOTAL TOTAL IN WORDS POSITIONAL GRADE',
    '184 ENGLISH LNG & LIT. 078 020 098 NINETY EIGHT A1',
    '085 HINDI COURSE-B 070 019 089 EIGHTY NINE A2',
    '041 MATHEMATICS STANDARD 076 020 096 NINETY SIX A1',
    '086 SCIENCE 069 020 089 EIGHTY NINE A2',
    '087 SOCIAL SCIENCE 072 020 092 NINETY TWO A1',
    '402 INFORMATION TECHNOLOGY 050 050 100 ONE HUNDRED A1',
    'Result PASS',
  ];
  const cbse = () => pickBestProfile(fakeOcr(CBSE), profiles, 0.85)!;

  it('classifies a CBSE marks statement and picks the CBSE format', () => {
    expect(classify(CBSE.join('\n'), DOCUMENT_TYPES, 0.6).documentType).toBe('marksheet');
    expect(cbse().profile.format).toBe('cbse-class-x');
  });

  it('reads the CBSE candidate fields', () => {
    const f = byKey(cbse().values);
    expect(f.student_name.value).toBe('AARAV MEHTA');
    expect(f.roll_number.value).toBe('12345678');
    expect(f.exam_year.value).toBe('2024');
    expect(f.mother_name.value).toBe('SEEMA MEHTA');
    expect(f.father_name.value).toBe('RAJIV MEHTA');
    expect(f.result.value).toBe('PASS');
  });

  it('reads every CBSE subject with its total, not the theory or internal mark', () => {
    const f = byKey(cbse().values);
    const rows = [0, 1, 2, 3, 4, 5].map((i) => [f[`subjects.${i}.name`].value, f[`subjects.${i}.obtained`].value, f[`subjects.${i}.max`].value]);
    expect(rows).toEqual([
      ['ENGLISH LNG & LIT', '98', '100'],
      ['HINDI COURSE-B', '89', '100'],
      ['MATHEMATICS STANDARD', '96', '100'],
      ['SCIENCE', '89', '100'],
      ['SOCIAL SCIENCE', '92', '100'],
      ['INFORMATION TECHNOLOGY', '100', '100'],
    ]);
    expect(f['subjects.0.words'].value).toBe('NINETY EIGHT');
    expect(f['subjects.6.name']).toBeUndefined(); // header and result lines are not subjects
  });

  it('gives different documents different results (nothing is fixed to the sample)', () => {
    const other = CBSE.map((l) => l.replace('AARAV MEHTA', 'NEHA GUPTA').replace('078 020 098 NINETY EIGHT', '061 018 079 SEVENTY NINE'));
    const f = byKey(pickBestProfile(fakeOcr(other), profiles, 0.85)!.values);
    expect(f.student_name.value).toBe('NEHA GUPTA');
    expect(f['subjects.0.obtained'].value).toBe('79');
  });

  it('reads a state-board layout with maximum, pass mark and marks obtained', () => {
    const STATE = [
      'MAHARASHTRA STATE BOARD OF SECONDARY AND HIGHER SECONDARY EDUCATION',
      'SECONDARY SCHOOL CERTIFICATE EXAMINATION MARCH 2024',
      'STATEMENT OF MARKS',
      'Seat No. M123456',
      "Candidate's Full Name PRIYA DESHMUKH",
      'Subject Maximum Marks Marks Obtained',
      'ENGLISH 100 35 81',
      'MARATHI 100 35 88',
      'MATHEMATICS 100 35 92',
      'SCIENCE AND TECHNOLOGY 100 35 85',
      'SOCIAL SCIENCES 100 35 79',
      'Total Marks 425 / 500',
      'Percentage 85.00',
      'Result PASS',
    ];
    const best = pickBestProfile(fakeOcr(STATE), profiles, 0.85)!;
    const f = byKey(best.values);
    expect(best.profile.format).toBe('state-board');
    expect(f.student_name.value).toBe('PRIYA DESHMUKH');
    expect(f.roll_number.value).toBe('M123456');
    expect(f.total_obtained.value).toBe('425');
    expect(f.total_max.value).toBe('500');
    expect([0, 1, 2, 3, 4].map((i) => f[`subjects.${i}.obtained`].value)).toEqual(['81', '88', '92', '85', '79']);
    expect(f['subjects.0.max'].value).toBe('100');
  });

  it.each([
    ['NINETY EIGHT', 98],
    ['ONE HUNDRED', 100],
    ['EIGHT EIGHT', 88],
    ['FORTY', 40],
    ['NOT A NUMBER', null],
  ])('reads marks in words: %s', (words, n) => expect(marksInWords(words)).toBe(n));
});

describe('university transcript (grade points, no subject marks)', () => {
  const profiles = EXTRACTION_PROFILES.filter((p) => p.documentType === 'marksheet') as unknown as Array<Profile & { format: string }>;
  // Line structure as Tesseract returned it for a real two-column provisional transcript (fictional student).
  const TRANSCRIPT = [
    'FESSION,',
    "'gap (BOVELY",
    '8 =) [BJROFESSIONAL SJ',
    'Provisional Academic Transcript',
    'Student Name : Rohan verma Programme : P132:: Bachelor of Technology (Computer',
    'Science and Engineering)',
    'Registration No. : 12400001',
    "Father's Name : Mr. Suresh Verma Mode : Regular",
    "Mother's Name ;_ Ms. Anita Verma Date of initial registration : August, 2024",
    'Term: IV TGPA : 7.52 Equivalent percentage : 75.20 %',
    '[1 [CSE211 :: COMPUTER ORGANIZATION AND DESIGN',
    '[2 __[eSE3107: PROGRAMMING INJAVA',
    'This is a provisional transcript and is valid till a regular transcript is issued CGPA : 7.04',
    'Student yet not completed the programme. Equivalent percentage : 70.4 %',
    'Division of Examination',
    'Lovely Professional University',
  ];
  const ocr = fakeOcr(TRANSCRIPT);

  it('is classified as a marksheet with confidence', () => {
    expect(classify(fullText(ocr), DOCUMENT_TYPES, 0.6)).toMatchObject({ documentType: 'marksheet' });
    expect(classify(fullText(ocr), DOCUMENT_TYPES, 0.6).confidence).toBeGreaterThanOrEqual(0.8);
  });

  it('picks the transcript layout and reads the student, CGPA and cumulative percentage', () => {
    const best = pickBestProfile(ocr, profiles, 0.85)!;
    expect(best.profile.format).toBe('university-transcript');
    expect(best.coverage).toBe(1);
    const f = byKey(best.values);
    expect(f.student_name.value).toBe('Rohan verma'); // stops before the "Programme" column
    expect(f.roll_number.value).toBe('12400001');
    expect(f.father_name.value).toBe('Suresh Verma'); // title dropped, "Mode" column not included
    expect(f.mother_name.value).toBe('Anita Verma');
    expect(f.cgpa.value).toBe('7.04');
    expect(f.percentage.value).toBe('70.4'); // the cumulative figure, not the term's 75.20
    expect(f.term_gpa.value).toBe('7.52');
    expect(f.term_percentage.value).toBe('75.20');
    expect(f.term.value).toBe('IV');
    expect(f.board.value).toBe('Lovely Professional University');
  });

  it('checks the percentage against the CGPA instead of reporting missing subject marks', () => {
    expect(checkMarksheet({ cgpa: '7.04', percentage: '70.4' }, 0.05)).toEqual([expect.objectContaining({ code: 'percentage_matches_cgpa', status: 'pass' })]);
    expect(checkMarksheet({ cgpa: '8.0', percentage: '72.5' }, 0.05)[0]).toMatchObject({ status: 'pass' }); // (8.0 - 0.75) x 10
    expect(checkMarksheet({ cgpa: '7.04', percentage: '79.0' }, 0.05)[0]).toMatchObject({ status: 'fail', message: expect.stringMatching(/does not follow from CGPA 7.04/) });
    expect(checkMarksheet({ cgpa: '7.04' }, 0.05)[0]).toMatchObject({ status: 'not_applicable' });
  });
});

describe('Maharashtra SSC statement of marks (bilingual card, values under their labels)', () => {
  const profiles = EXTRACTION_PROFILES.filter((p) => p.documentType === 'marksheet') as unknown as Array<Profile & { format: string }>;
  // Layout of the Maharashtra State Board SSC card (fictional candidate). Devanagari lines come out of English OCR as noise.
  const MH = [
    'मह्राष्ट्र राज्य माध्यमिक व उच्च माध्यमिक शिक्षण मंडळ',
    'Maharashtra State Board Of',
    'Secondary and Higher Secondary Education, Pune',
    'SECONDARY SCHOOL CERTIFICATE EXAMINATION - STATEMENT OF MARKS',
    'SEAT NO CENTRE NO DIST. & SCHOOL NO. YEAR OF EXAM (MAR) SR.NO. OF STATEMENT',
    'J012345 1326 06.01.254 2021 067764',
    "उमेदवाराचे संपूर्ण नाव / CANDIDATE'S FULL NAME (SURNAME FIRST)",
    'Patil Rahul Suresh',
    "उमेदवाराच्या आईचे नाव / CANDIDATE'S MOTHER'S NAME Sunita",
    'Subject Code No. and Subject Name Max. Marks Marks Obtained In Figures In Words',
    '01 ENGLISH (1ST LANG) 100 090 NINETY',
    '16 MARATHI (2/3 LANG) 100 086 EIGHTYSIX',
    '15 HINDI (2/3 LANG) 100 086 EIGHTYSIX',
    '71 MATHEMATICS 100 093 NINETYTHREE',
    '72 SCIENCE & TECHNOLOGY 100 097 NINETYSEVEN',
    '73 SOCIAL SCIENCES 100 094 NINETYFOUR',
    'P1 HEALTH & PHYSICAL EDUCATION * A',
    'P5 CIVIL DEFENCE & ROAD SAFETY * A',
    'Percentage 92.00 Total Marks 500 460 FOUR HUNDRED AND SIXTY',
    'Result PASS',
  ];
  const ocr = fakeOcr(MH);
  const best = () => pickBestProfile(ocr, profiles, 0.85)!;

  it('is classified as a marksheet and read with the Maharashtra layout', () => {
    expect(classify(fullText(ocr), DOCUMENT_TYPES, 0.6).documentType).toBe('marksheet');
    expect(best().profile.format).toBe('maharashtra-ssc');
    expect(best().coverage).toBe(1);
  });

  it('reads values printed under their labels', () => {
    const f = byKey(best().values);
    expect(f.student_name.value).toBe('Patil Rahul Suresh');
    expect(f.roll_number.value).toBe('J012345');
    expect(f.exam_year.value).toBe('2021');
    expect(f.mother_name.value).toBe('Sunita');
    expect(f.percentage.value).toBe('92.00');
    expect(f.total_max.value).toBe('500');
    expect(f.total_obtained.value).toBe('460');
    expect(f.result.value).toBe('PASS');
  });

  it('reads the six marked subjects with joined words, and the grade-only subjects', () => {
    const f = byKey(best().values);
    const rows = [0, 1, 2, 3, 4, 5].map((i) => [f[`subjects.${i}.name`].value, f[`subjects.${i}.obtained`].value, f[`subjects.${i}.max`].value, f[`subjects.${i}.words`]?.value]);
    expect(rows).toEqual([
      ['ENGLISH (1ST LANG)', '90', '100', 'NINETY'],
      ['MARATHI (2/3 LANG)', '86', '100', 'EIGHTYSIX'],
      ['HINDI (2/3 LANG)', '86', '100', 'EIGHTYSIX'],
      ['MATHEMATICS', '93', '100', 'NINETYTHREE'],
      ['SCIENCE & TECHNOLOGY', '97', '100', 'NINETYSEVEN'],
      ['SOCIAL SCIENCES', '94', '100', 'NINETYFOUR'],
    ]);
    // P1/P5 carry only a grade: read as graded subjects, kept out of the marks total.
    expect([f['subjects.6.name'].value, f['subjects.6.grade'].value, f['subjects.6.obtained']]).toEqual(['HEALTH & PHYSICAL EDUCATION', 'A', undefined]);
    expect(f['subjects.7.name'].value).toBe('CIVIL DEFENCE & ROAD SAFETY');
  });

  it('passes every consistency check', () => {
    const values = Object.fromEntries(best().values.map((v) => [v.key, v.value]));
    const checks = checkMarksheet(values, 0.05);
    expect(checks.map((c) => [c.code, c.status])).toEqual([
      ['subject_marks_within_max', 'pass'],
      ['total_matches_marks', 'pass'],
      ['percentage_matches_marks', 'pass'],
      ['marks_words_match_figures', 'pass'],
    ]);
  });

  it.each([['EIGHTYSIX', 86], ['NINETYTHREE', 93], ['FOURHUNDREDANDSIXTY', 460]])('reads joined number words: %s', (w, n) => expect(marksInWords(w)).toBe(n));
});

describe('any state board: one general layout', () => {
  const profiles = EXTRACTION_PROFILES.filter((p) => p.documentType === 'marksheet') as unknown as Array<Profile & { format: string }>;
  const read = (lines: string[]) => {
    const ocr = fakeOcr(lines);
    const best = pickBestProfile(ocr, profiles, 0.85)!;
    return { type: classify(fullText(ocr), DOCUMENT_TYPES, 0.6).documentType, format: best.profile.format, coverage: best.coverage, f: byKey(best.values) };
  };
  const subjects = (f: Record<string, { value: string | null }>) => {
    const out: Array<[string | null, string | null]> = [];
    for (let i = 0; f[`subjects.${i}.name`]; i++) out.push([f[`subjects.${i}.name`].value, (f[`subjects.${i}.obtained`] ?? f[`subjects.${i}.grade`]).value]);
    return out;
  };

  it('Uttar Pradesh: high school marksheet, name and roll on the same line, marks with words', () => {
    const r = read([
      'BOARD OF HIGH SCHOOL AND INTERMEDIATE EDUCATION UTTAR PRADESH',
      'HIGH SCHOOL EXAMINATION 2023',
      'MARKSHEET CUM CERTIFICATE',
      'Name of the Candidate : ANKIT YADAV Roll No. : 2312345678',
      "Father's Name : Shri RAMESH YADAV",
      "Mother's Name : Smt SAVITRI DEVI",
      'HINDI 100 078 SEVENTY EIGHT',
      'ENGLISH 100 065 SIXTY FIVE',
      'MATHEMATICS 100 081 EIGHTY ONE',
      'SCIENCE 100 072 SEVENTY TWO',
      'SOCIAL SCIENCE 100 069 SIXTY NINE',
      'Grand Total 365 / 500',
      'Result PASSED',
    ]);
    expect([r.type, r.format, r.coverage]).toEqual(['marksheet', 'state-board', 1]);
    expect([r.f.student_name.value, r.f.roll_number.value, r.f.exam_year.value, r.f.father_name.value, r.f.mother_name.value]).toEqual(['ANKIT YADAV', '2312345678', '2023', 'RAMESH YADAV', 'SAVITRI DEVI']);
    expect([r.f.total_obtained.value, r.f.total_max.value, r.f.result.value]).toEqual(['365', '500', 'PASSED']);
    expect(subjects(r.f)).toEqual([['HINDI', '78'], ['ENGLISH', '65'], ['MATHEMATICS', '81'], ['SCIENCE', '72'], ['SOCIAL SCIENCE', '69']]);
  });

  it('Tamil Nadu: register number and marks with maximum and pass mark', () => {
    const r = read([
      'GOVERNMENT OF TAMIL NADU',
      'DEPARTMENT OF GOVERNMENT EXAMINATIONS',
      'SECONDARY SCHOOL LEAVING CERTIFICATE EXAMINATION MARCH 2024',
      'MARK SHEET',
      'Name of the Candidate KAVIN KUMAR',
      'Register No. 4123456',
      'Date of Birth 12/06/2008',
      'TAMIL 100 35 091',
      'ENGLISH 100 35 084',
      'MATHEMATICS 100 35 095',
      'SCIENCE 100 35 088',
      'SOCIAL SCIENCE 100 35 090',
      'Total Marks 448 / 500',
    ]);
    expect([r.type, r.format, r.coverage]).toEqual(['marksheet', 'state-board', 1]);
    expect([r.f.student_name.value, r.f.roll_number.value, r.f.exam_year.value, r.f.date_of_birth.value]).toEqual(['KAVIN KUMAR', '4123456', '2024', '12/06/2008']);
    expect(subjects(r.f).map((s) => s[1])).toEqual(['91', '84', '95', '88', '90']);
  });

  it('Karnataka: SSLC marks card with the values under a header row', () => {
    const r = read([
      'KARNATAKA SCHOOL EXAMINATION AND ASSESSMENT BOARD',
      'S.S.L.C. EXAMINATION APRIL 2024 MARKS CARD',
      'REGISTER NO YEAR OF EXAMINATION',
      '20240012345 2024',
      'CANDIDATE NAME',
      'SNEHA RAO',
      'FIRST LANGUAGE KANNADA 125 112',
      'SECOND LANGUAGE ENGLISH 100 88',
      'THIRD LANGUAGE HINDI 100 90',
      'MATHEMATICS 100 94',
      'SCIENCE 100 91',
      'SOCIAL SCIENCE 100 89',
      'GRAND TOTAL 564 / 625',
      'Percentage 90.24',
    ]);
    expect([r.type, r.format, r.coverage]).toEqual(['marksheet', 'state-board', 1]);
    expect([r.f.student_name.value, r.f.roll_number.value, r.f.exam_year.value]).toEqual(['SNEHA RAO', '20240012345', '2024']);
    expect(subjects(r.f)).toEqual([
      ['FIRST LANGUAGE KANNADA', '112'], ['SECOND LANGUAGE ENGLISH', '88'], ['THIRD LANGUAGE HINDI', '90'], ['MATHEMATICS', '94'], ['SCIENCE', '91'], ['SOCIAL SCIENCE', '89'],
    ]);
    const checks = Object.fromEntries(checkMarksheet(Object.fromEntries(Object.entries(r.f).map(([k, v]) => [k, v.value])), 0.05).map((c) => [c.code, c.status]));
    expect(checks).toMatchObject({ total_matches_marks: 'pass', percentage_matches_marks: 'pass' });
  });

  it('Kerala: SSLC with grades only, no marks', () => {
    const r = read([
      'KERALA PAREEKSHA BHAVAN',
      'SECONDARY SCHOOL LEAVING CERTIFICATE EXAMINATION MARCH 2024',
      'Name of Candidate ANJALI NAIR',
      'Register No. 512345',
      'FIRST LANGUAGE PAPER I MALAYALAM A+',
      'ENGLISH A',
      'HINDI B+',
      'SOCIAL SCIENCE A+',
      'PHYSICS A',
      'CHEMISTRY A+',
      'BIOLOGY A',
      'MATHEMATICS B+',
      'INFORMATION TECHNOLOGY A+',
    ]);
    expect([r.type, r.format, r.coverage]).toEqual(['marksheet', 'state-board', 1]);
    expect(subjects(r.f)).toHaveLength(9);
    expect(subjects(r.f)[0]).toEqual(['FIRST LANGUAGE PAPER I MALAYALAM', 'A+']);
    const checks = checkMarksheet(Object.fromEntries(Object.entries(r.f).map(([k, v]) => [k, v.value])), 0.05);
    expect(checks[0]).toMatchObject({ status: 'not_applicable', message: expect.stringMatching(/gives grades for 9 subjects, not marks/) });
  });

  it('West Bengal: Madhyamik with roll and number on the same line, total out of 700', () => {
    const r = read([
      'WEST BENGAL BOARD OF SECONDARY EDUCATION',
      'MADHYAMIK PARIKSHA (SECONDARY EXAMINATION), 2024',
      'MARKSHEET',
      'Name : SOUMYA DAS Roll : 123456 No. : 7890',
      'Roll No. 1234567890',
      'FIRST LANGUAGE BENGALI 100 88',
      'SECOND LANGUAGE ENGLISH 100 79',
      'MATHEMATICS 100 92',
      'PHYSICAL SCIENCE 100 85',
      'LIFE SCIENCE 100 90',
      'HISTORY 100 81',
      'GEOGRAPHY 100 86',
      'Total 601 / 700',
    ]);
    expect([r.type, r.format, r.coverage]).toEqual(['marksheet', 'state-board', 1]);
    expect(r.f.student_name.value).toBe('SOUMYA DAS');
    expect(subjects(r.f)).toHaveLength(7);
    expect(r.f.total_obtained.value).toBe('601');
  });
});
