// 5-transcript parity test: runs the same 5 transcripts through both
// extension/src/rules.js and website src/lib/rules.ts and fails if they differ.
// Run: node extension/rules-parity.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const extRules = require('./src/rules.js');
Object.assign(globalThis, require('./src/curriculum.js'), require('./src/scheduler.js'));
const { UPLB_CATALOG } = require('./src/catalog.js');
const { amisCourses, plannerCourseList, surplusElectives } = require('./src/requirements.js');

const WEB_CANDIDATES = [
  path.resolve(__dirname, '../../gsw-sem-gwa-seo/src/lib/rules.ts'),
  path.resolve(__dirname, '../../gradesim-website/src/lib/rules.ts'),
];
const webPath = WEB_CANDIDATES.find(p => fs.existsSync(p));

const v = (id, code, title, units, grade) => ({
  id,
  course: { course_code: code, title },
  unit_taken: String(units),
  grade,
});

const TRANSCRIPTS = [
  {
    name: '1. first-year student (BSABME, <15 academic units, HK + NSTP)',
    programCode: 'BSABME',
    track: null,
    excludedIds: [],
    data: {
      student_grades: {
        1251: {
          values: [
            v('fy-1', 'ABME 10', 'Intro to Agribusiness', 3, '1.25'),
            v('fy-2', 'ECON 11', 'General Economics', 3, '1.25'),
            v('fy-3', 'COMM 10', 'Critical Perspectives in Communication', 3, '1.25'),
            v('fy-4', 'MATH 25', 'Elementary Analysis I', 3, '1.25'),
            v('fy-5', 'HK 11', 'Wellness', 2, '1.00'),
            v('fy-6', 'NSTP 1', 'National Service Training Program 1', 3, 'P'),
          ],
        },
      },
    },
  },
  {
    name: '2. returning student (BSCS, multi-term, midyear, SP 190 carried S, surplus electives, light sem)',
    programCode: 'BSCS',
    track: 'sp',
    excludedIds: [],
    data: {
      student_grades: {
        1231: {
          values: [
            v('r-1', 'CMSC 12', 'Foundations of Computer Science', 3, '1.00'),
            v('r-2', 'CMSC 56', 'Discrete Mathematical Structures I', 3, '1.25'),
            v('r-3', 'MATH 27', 'Analytic Geometry and Calculus II', 3, '1.25'),
            v('r-4', 'ETHICS 1', 'Ethics and Moral Reasoning', 3, '1.25'),
            v('r-5', 'STS 1', 'Science, Technology and Society', 3, '1.25'),
            v('r-6', 'HK 11', 'Wellness', 2, '1.00'),
            v('r-7', 'NSTP 1', 'NSTP 1', 3, 'P'),
          ],
        },
        1232: {
          values: [
            v('r-8', 'CMSC 21', 'Fundamentals of Programming', 3, '1.50'),
            v('r-9', 'CMSC 22', 'Object-Oriented Programming', 3, '1.75'),
            v('r-10', 'MATH 28', 'Analytic Geometry and Calculus III', 3, '1.50'),
            v('r-11', 'ARTS 1', 'Critical Perspectives in the Arts', 3, '1.75'),
            v('r-12', 'HK 12', 'Swimming', 2, '1.00'),
          ],
        },
        1233: {
          values: [v('r-13', 'CMSC 198', 'Practicum', 3, '1.00')],
        },
        1241: {
          values: [
            v('r-14', 'CMSC 190', 'Special Problem', 1, 'S'),
            v('r-15', 'SOC 101', 'Elective 1', 3, '1.25'),
            v('r-16', 'SOC 102', 'Elective 2', 3, '1.25'),
            v('r-17', 'SOC 103', 'Elective 3', 3, '1.25'),
            v('r-18', 'SOC 104', 'Elective 4', 3, '1.25'),
            v('r-19', 'SOC 105', 'Elective 5', 3, '1.25'),
            v('r-20', 'SOC 106', 'Elective 6', 3, '1.25'),
            v('r-21', 'SOC 107', 'Surplus Elective', 3, '2.75'),
          ],
        },
        1242: {
          values: [
            v('r-22', 'CMSC 190', 'Special Problem', 2, '1.25'),
            v('r-23', 'CMSC 123', 'Data Structures', 3, '1.00'),
            v('r-24', 'CMSC 124', 'Design and Implementation of Programming Languages', 3, '1.25'),
            v('r-25', 'CMSC 125', 'Operating Systems', 3, '1.25'),
            v('r-26', 'CMSC 127', 'File Processing and Database Systems', 3, '1.25'),
          ],
        },
      },
    },
  },
  {
    name: '3. shifting student (BSABME with excluded prior-program courses)',
    programCode: 'BSABME',
    track: null,
    excludedIds: ['sh-1', 'sh-2'],
    data: {
      student_grades: {
        1231: {
          values: [
            v('sh-1', 'CE 10', 'Civil Engineering Orientation', 3, '2.75'),
            v('sh-2', 'ENSC 11', 'Statics of Rigid Bodies', 3, '3.00'),
            v('sh-3', 'MATH 25', 'Elementary Analysis I', 3, '1.50'),
            v('sh-4', 'COMM 10', 'Communication', 3, '1.50'),
            v('sh-5', 'KAS 1', 'Kasaysayan ng Pilipinas', 3, '1.75'),
            v('sh-6', 'HK 11', 'Wellness', 2, '1.00'),
            v('sh-7', 'NSTP 1', 'NSTP 1', 3, 'S'),
          ],
        },
        1232: {
          values: [
            v('sh-8', 'ABME 10', 'Intro to Agribusiness', 3, '1.25'),
            v('sh-9', 'ECON 11', 'General Economics', 3, '1.25'),
            v('sh-10', 'MGT 101', 'Concepts and Dynamics of Management', 3, '1.50'),
            v('sh-11', 'STAT 101', 'Statistical Methods', 3, '1.25'),
            v('sh-12', 'STS 1', 'STS', 3, '1.50'),
            v('sh-13', 'HK 12', 'Badminton', 2, '1.00'),
            v('sh-14', 'NSTP 2', 'NSTP 2', 3, 'P'),
          ],
        },
      },
    },
  },
  {
    name: '4. student with failed/incomplete grades (probation -> dismissal + HK hold)',
    programCode: 'BSCS',
    track: 'sp',
    excludedIds: [],
    data: {
      student_grades: {
        1241: {
          values: [
            v('f-1', 'CMSC 12', 'Foundations', 3, '5.00'),
            v('f-2', 'CMSC 56', 'Discrete Math', 3, '5.00'),
            v('f-3', 'MATH 27', 'Calculus II', 3, '5.00'),
            v('f-4', 'ETHICS 1', 'Ethics', 3, '2.00'),
            v('f-5', 'STS 1', 'STS', 3, '2.00'),
          ],
        },
        1242: {
          values: [
            v('f-6', 'CMSC 21', 'Programming', 3, '5.00'),
            v('f-7', 'CMSC 22', 'OOP', 3, '5.00'),
            v('f-8', 'MATH 28', 'Calculus III', 3, '5.00'),
            v('f-9', 'ARTS 1', 'Arts', 3, 'INC'),
            v('f-10', 'ENG 10', 'Writing', 3, '4.00'),
            v('f-11', 'KAS 1', 'Kasaysayan', 3, '2.00'),
            v('f-12', 'HK 12', 'Basketball', 2, 'INC'),
          ],
        },
      },
    },
  },
  {
    name: '5. empty transcript',
    programCode: 'BSABME',
    track: null,
    excludedIds: [],
    data: { student_grades: {} },
  },
];

function parseToExtCourses(data) {
  const courses = [];
  for (const [termId, termData] of Object.entries((data && data.student_grades) || {})) {
    for (const row of (termData && termData.values) || []) {
      courses.push({
        id: row.id,
        termId,
        term: `Term ${termId}`,
        courseCode: row.course.course_code,
        courseTitle: row.course.title,
        units: parseInt(row.unit_taken, 10) || 0,
        grade: row.grade,
      });
    }
  }
  return courses;
}

function parseToWebCourses(data) {
  const courses = [];
  const keys = Object.keys((data && data.student_grades) || {}).sort((a, b) => (extRules.termKeyToAbs(b) ?? -1) - (extRules.termKeyToAbs(a) ?? -1));
  for (const termKey of keys) {
    for (const row of (data.student_grades[termKey] && data.student_grades[termKey].values) || []) {
      courses.push({
        id: row.id,
        termKey,
        termLabel: `Term ${termKey}`,
        code: row.course.course_code,
        title: row.course.title,
        units: parseInt(row.unit_taken, 10) || 0,
        grade: String(row.grade ?? '').toUpperCase().trim(),
      });
    }
  }
  return courses;
}

function evaluate(rules, courses, tc) {
  const excluded = new Set(tc.excludedIds);
  const program = UPLB_PROGRAMS[tc.programCode];
  const planCourses = plannerCourseList(program, tc.track, UPLB_CATALOG);
  const passedRows = amisCourses(tc.data).filter(r => r.result === 'passed');
  const surplus = surplusElectives(planCourses, passedRows);

  const gwa = rules.calculateGWA(courses, excluded);
  const honorsGwa = rules.calculateHonorsGWA(courses, surplus, excluded);
  const holds = rules.scholarHolds(courses);

  const byTerm = new Map();
  courses.forEach(c => {
    const k = String(c.termKey ?? c.termId);
    if (!byTerm.has(k)) byTerm.set(k, []);
    byTerm.get(k).push(c);
  });
  const termKeys = [...byTerm.keys()].sort((a, b) => (rules.termKeyToAbs(b) ?? -1) - (rules.termKeyToAbs(a) ?? -1));
  const terms = termKeys.map(k => {
    const list = byTerm.get(k);
    const stats = rules.groupGWA(list, excluded);
    const hasHold = holds.has(k);
    return {
      key: k,
      gwa: Number(stats.gwa.toFixed(8)),
      totalUnits: stats.totalUnits,
      hasFailOrInc: stats.hasFailOrInc,
      creditedCourses: stats.creditedCourses,
      hasHold,
      scholar: rules.scholarStatus({ ...stats, hasHold }),
      simple: rules.simpleStanding('sem', stats.gwa, {
        units: stats.totalUnits,
        hasFailOrInc: stats.hasFailOrInc,
        hasHold,
      }),
    };
  });

  return {
    gwa: {
      gwa: Number(gwa.gwa.toFixed(8)),
      totalUnits: gwa.totalUnits,
      passedUnits: gwa.passedUnits,
      totalCourses: gwa.totalCourses,
      excludedUnits: gwa.excludedUnits,
      excludedCount: gwa.excludedCount,
    },
    honorsGwa: {
      gwa: Number(honorsGwa.gwa.toFixed(8)),
      totalUnits: honorsGwa.totalUnits,
    },
    honor: rules.honorFor(honorsGwa.gwa, honorsGwa.totalUnits),
    lightSems: rules.lightSems(courses),
    scholasticStanding: rules.scholasticStanding(courses),
    standingFor: rules.standingFor(courses),
    units: rules.unitsBreakdown(courses, program, excluded),
    terms,
  };
}

(async () => {
  const webRules = webPath ? await import(pathToFileURL(webPath).href) : null;

  for (const tc of TRANSCRIPTS) {
    const extOut = evaluate(extRules, parseToExtCourses(tc.data), tc);
    if (webRules) {
      const webOut = evaluate(webRules, parseToWebCourses(tc.data), tc);
      assert.deepStrictEqual(extOut, webOut, `Parity mismatch on ${tc.name}`);
    }
  }

  // Spot-check Daniela's BSABME 137 vs 151 separation.
  const firstYear = evaluate(extRules, parseToExtCourses(TRANSCRIPTS[0].data), TRANSCRIPTS[0]);
  assert.deepStrictEqual(firstYear.units, {
    academic: 12,
    academicRequired: 137,
    hk: 2,
    hkRequired: 8,
    nstp: 3,
    nstpRequired: 6,
  });
  assert.strictEqual(firstYear.terms[0].scholar.label, 'University Scholar GWA');
  assert.strictEqual(firstYear.terms[0].scholar.qualified, false);

  console.log(`rules-parity.test.js: 5 of 5 transcripts pass${webRules ? ' (extension == website)' : ' (extension standalone)'}`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
