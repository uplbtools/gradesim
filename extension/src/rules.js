// Shared UPLB academic rules module (synced with website src/lib/rules.ts).
// Single source of truth for GWA, honors GWA, scholar status, Latin honors,
// scholastic standing, and separated academic vs HK/NSTP units.
//
// Sources:
// - UPLB Academic Catalogue, Graduation with Honors (Summa <= 1.20, Magna <= 1.45,
//   Cum Laude <= 1.75; minimum 15 academic units per regular semester).
// - UPLB Academic Catalogue, University & College Scholars (US <= 1.45, CS <= 1.75;
//   minimum 15 academic units, no 4.00, 5.00, or INC).
// - UPLB Academic Catalogue, Scholastic Standing (Warning >= 25%, Probation >= 50%,
//   Dismissal > 75% or two consecutive probations, Permanent Disqualification = 100%).
// - Honor Roll (<= 2.00): college-level practice; unverified university-wide.

const NON_NUMERIC_GRADES = ['S', 'U', 'INC', 'DRP', 'W', 'P', 'DFG'];
const SCHOLAR_MIN_UNITS = 15;
const HONOR_MIN_SEM_UNITS = 15;

const HONORS = [
  { key: 'summa', name: 'Summa cum laude', max: 1.2 },
  { key: 'magna', name: 'Magna cum laude', max: 1.45 },
  { key: 'cum', name: 'Cum laude', max: 1.75 },
];

const SCHOLAR_TIERS = [
  { key: 'university', name: 'University Scholar', max: 1.45 },
  { key: 'college', name: 'College Scholar', max: 1.75 },
  // Unverified university-wide; used by several UPLB colleges.
  { key: 'honor', name: 'Honor Roll', max: 2.0 },
];

const STANDING_NAMES = {
  good: 'Good Standing',
  warning: 'Warning',
  probation: 'Probation',
  dropped: 'Dismissal',
  barred: 'Permanent Disqualification',
};

const STANDING_MESSAGES = {
  warning: "Under UPLB's rules on scholastic standing, that gets a warning from your Dean.",
  probation: 'That puts you on probation next sem, and your Dean may limit your load. Passing more than half your units next sem lifts it.',
  dropped: "Under UPLB's rules that can drop you from your college. Talk to your College Secretary about readmission.",
  barred: "Under UPLB's rules that can bar you from readmission. Talk to your College Secretary soon.",
};

const NON_GWA_PREFIX = /^(NSTP|HK|PE)\b/i;
const HK_PREFIX = /^(HK|PE)\b/i;
const NSTP_PREFIX = /^NSTP\b/i;

function normalizeCode(code) {
  return String(code ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
}

function gradeText(g) {
  return String(g ?? '').toUpperCase().trim();
}

function isNonGwaCode(code) {
  return NON_GWA_PREFIX.test(normalizeCode(code));
}

function isHkCode(code) {
  return HK_PREFIX.test(normalizeCode(code));
}

function isNstpCode(code) {
  return NSTP_PREFIX.test(normalizeCode(code));
}

// Numeric grade between 1 and 5, or null.
function numericGrade(g) {
  const s = gradeText(g);
  if (NON_NUMERIC_GRADES.includes(s)) return null;
  const n = parseFloat(s);
  return Number.isNaN(n) || n < 1 || n > 5 ? null : n;
}

// Absolute term number: academic year start * 3 + (0 = 1st sem, 1 = 2nd, 2 = midyear).
function termKeyToAbs(key) {
  if (key == null) return null;
  let m = String(key).match(/^1(\d\d)([123])$/);
  if (m) return (2000 + Number(m[1])) * 3 + Number(m[2]) - 1;
  m = String(key).match(/^(\d{4})-([123])$/);
  if (m) return Number(m[1]) * 3 + Number(m[2]) - 1;
  return null;
}

const _ruleCodeOf = c => c.code ?? c.courseCode ?? '';
const _ruleTitleOf = c => c.title ?? c.courseTitle ?? '';
const _ruleTermKeyOf = c => String(c.termKey ?? c.termId ?? '');
const _ruleTermLabelOf = c => c.termLabel ?? c.term ?? _ruleTermKeyOf(c);
const _ruleIdOf = c => String(c.id || `${_ruleCodeOf(c) || 'Unknown'}-${_ruleTermKeyOf(c)}`);

// A special problem (190) or thesis (200) is enlisted in parts. The early units
// get an S, and the final passing grade counts for all of them.
function carriedGrade(course, courses) {
  const code = normalizeCode(_ruleCodeOf(course));
  if (gradeText(course.grade) !== 'S' || !/ (190|200[A-Z]?)$/.test(code)) return null;
  let best = null;
  courses.forEach((c, idx) => {
    if (normalizeCode(_ruleCodeOf(c)) !== code) return;
    const g = numericGrade(c.grade);
    if (g == null || g > 3) return;
    const abs = termKeyToAbs(_ruleTermKeyOf(c)) ?? -1;
    if (!best || abs > best.abs || (abs === best.abs && idx > best.idx)) {
      best = { grade: g, abs, idx };
    }
  });
  return best ? best.grade : null;
}

// Weighted GWA. NSTP, HK and PE never count. Non-numeric grades are skipped
// (S still counts as completed). Excluded courses are tallied separately.
function calculateGWARules(courses, excludedIds = new Set()) {
  let weighted = 0;
  let totalUnits = 0;
  let passedUnits = 0;
  let totalCourses = 0;
  let excludedUnits = 0;
  let excludedCount = 0;
  const completedCourses = [];

  courses.forEach(course => {
    const rawCode = _ruleCodeOf(course);
    if (isNonGwaCode(rawCode)) return;
    const norm = normalizeCode(rawCode);
    // A 1-unit thesis sem extends the work and adds no credit.
    const rawUnits = Number(course.units) || 0;
    const units = rawUnits === 1 && / 200[A-Z]?$/.test(norm) ? 0 : rawUnits;
    const gText = gradeText(course.grade);
    const carried = carriedGrade(course, courses);
    if (carried == null && NON_NUMERIC_GRADES.includes(gText)) {
      if (gText === 'S') completedCourses.push({ code: rawCode, title: _ruleTitleOf(course), units, grade: 'S' });
      return;
    }
    const grade = carried ?? numericGrade(course.grade);
    if (grade == null || units === 0) return;
    if (excludedIds.has(_ruleIdOf(course))) {
      excludedUnits += units;
      excludedCount++;
      return;
    }
    weighted += grade * units;
    totalUnits += units;
    totalCourses++;
    // A 4.00 or 5.00 counts in the GWA but doesn't complete the course.
    if (grade <= 3) {
      passedUnits += units;
      completedCourses.push({ code: rawCode, title: _ruleTitleOf(course), units, grade });
    }
  });

  return {
    gwa: totalUnits > 0 ? weighted / totalUnits : 0,
    totalUnits,
    passedUnits,
    totalCourses,
    completedCourses,
    excludedUnits,
    excludedCount,
  };
}

// Honors GWA: overall GWA with surplus elective rows excluded.
function calculateHonorsGWA(courses, surplusRows, excludedIds = new Set()) {
  if (!surplusRows || !surplusRows.length) return calculateGWARules(courses, excludedIds);
  const skip = new Set(surplusRows.map(r => `${r.termId ?? r.termKey ?? ''}:${normalizeCode(r.code)}`));
  return calculateGWARules(
    courses.filter(c => !skip.has(`${_ruleTermKeyOf(c)}:${normalizeCode(_ruleCodeOf(c))}`)),
    excludedIds
  );
}

// GWA of one term or year, skipping excluded and non-GWA courses, and whether it has a 5.00, 4.00 or INC.
function groupGWA(courses, excludedIds = new Set()) {
  let weighted = 0;
  let totalUnits = 0;
  let hasFailOrInc = false;
  let creditedCourses = 0;
  courses.forEach(c => {
    if (excludedIds.has(_ruleIdOf(c)) || isNonGwaCode(_ruleCodeOf(c))) return;
    const gText = gradeText(c.grade);
    if (gText === 'INC') hasFailOrInc = true;
    const g = numericGrade(c.grade);
    if (g == null) return;
    if (g > 3) hasFailOrInc = true;
    const units = Number(c.units) || 0;
    if (!units) return;
    weighted += g * units;
    totalUnits += units;
    creditedCourses++;
  });
  return { gwa: totalUnits > 0 ? weighted / totalUnits : 0, totalUnits, hasFailOrInc, creditedCourses };
}

// Term keys with a failing, 4.00, or INC grade in HK, PE, or NSTP.
function scholarHolds(courses) {
  return new Set(
    courses
      .filter(c => {
        if (!isNonGwaCode(_ruleCodeOf(c))) return false;
        const gText = gradeText(c.grade);
        const n = numericGrade(c.grade);
        return gText === 'INC' || (n != null && n > 3);
      })
      .map(c => _ruleTermKeyOf(c))
  );
}

// Scholar status for one term. University Scholar (<= 1.45), College Scholar
// (<= 1.75), and Honor Roll (<= 2.00) require >= 15 counted academic units
// (no prescribed-load logic) and no 4.00, 5.00, INC, or HK/NSTP hold.
// Below 15 academic units returns a low-unit "<Title> GWA" label with qualified: false.
function scholarStatus(input) {
  if (!input || !(input.gwa > 0) || input.hasFailOrInc || input.hasHold) return null;
  const tier = SCHOLAR_TIERS.find(t => input.gwa <= t.max);
  if (!tier) return null;
  const qualified = (input.totalUnits || 0) >= SCHOLAR_MIN_UNITS;
  return {
    key: tier.key,
    name: tier.name,
    label: qualified ? tier.name : `${tier.name} GWA`,
    qualified,
  };
}

function scholarFor(group) {
  return scholarStatus(group)?.label ?? null;
}

// Latin honor bracket for a GWA (using honors GWA when surplus electives exist). None with zero graded units.
function honorFor(gwa, totalUnits) {
  if (!totalUnits || !(gwa > 0)) return null;
  return HONORS.find(h => gwa <= h.max) ?? null;
}

// Regular sems before the latest with under 15 academic units (midyears left out).
function lightSems(courses) {
  const sems = new Map();
  courses.forEach(c => {
    const abs = termKeyToAbs(_ruleTermKeyOf(c));
    if (abs == null || abs % 3 === 2 || isNonGwaCode(_ruleCodeOf(c)) || ['DRP', 'W'].includes(gradeText(c.grade))) return;
    const sem = sems.get(abs) || { label: _ruleTermLabelOf(c), abs, units: 0 };
    sem.units += Number(c.units) || 0;
    sems.set(abs, sem);
  });
  return [...sems.values()].sort((a, b) => a.abs - b.abs).slice(0, -1).filter(s => s.units < HONOR_MIN_SEM_UNITS);
}

// Full scholastic standing after the latest regular sem (Good Standing, Warning,
// Probation, Dismissal, or Permanent Disqualification), from the share of academic
// units with final grades below 3.00 (UPLB Academic Catalogue, Scholastic Standing).
// Midyears, 4.00, INC, DRP, W, and non-GWA courses are left out.
function scholasticStanding(courses) {
  const sems = new Map();
  courses.forEach(c => {
    const abs = termKeyToAbs(_ruleTermKeyOf(c));
    const n = numericGrade(c.grade);
    if (abs == null || abs % 3 === 2 || isNonGwaCode(_ruleCodeOf(c)) || n == null || n === 4) return;
    const sem = sems.get(abs) || { label: _ruleTermLabelOf(c), abs, units: 0, low: 0 };
    sem.units += Number(c.units) || 0;
    if (n > 3) sem.low += Number(c.units) || 0;
    sems.set(abs, sem);
  });
  const [last, prev] = [...sems.values()].filter(s => s.units > 0).sort((a, b) => b.abs - a.abs);
  if (!last) return null;
  const share = s => s.low / s.units;
  const onProbation = !!prev && share(prev) >= 0.5 && share(prev) <= 0.75;
  const p = share(last);
  const level = p === 1
    ? 'barred'
    : p > 0.75 || (onProbation && p >= 0.5)
      ? 'dropped'
      : p >= 0.5
        ? 'probation'
        : p >= 0.25
          ? 'warning'
          : 'good';
  return { ...last, level, name: STANDING_NAMES[level] };
}

// Delinquency standing only (Warning, Probation, Dismissal, Permanent Disqualification), or null when in Good Standing.
function standingFor(courses) {
  const s = scholasticStanding(courses);
  return s && s.level !== 'good' ? s : null;
}

// Separate academic units passed/required from HK (2 units/course) and NSTP (3 units/course)
// so academic requirement totals (e.g. BSABME 137) are never conflated with HK (8) + NSTP (6).
function unitsBreakdown(courses, program, excludedIds = new Set()) {
  const academic = calculateGWARules(courses, excludedIds).passedUnits;
  let hk = 0;
  let nstp = 0;
  courses.forEach(c => {
    const code = _ruleCodeOf(c);
    const isHk = isHkCode(code);
    const isNstp = !isHk && isNstpCode(code);
    if (!isHk && !isNstp) return;
    const gText = gradeText(c.grade);
    const n = numericGrade(c.grade);
    const passed = gText === 'S' || gText === 'P' || (n != null && n <= 3);
    if (!passed) return;
    const u = Number(c.units) || 0;
    if (isHk) hk += u;
    else nstp += u;
  });
  return {
    academic,
    academicRequired: Number(program && program.totalUnitsRequired) || 0,
    hk,
    hkRequired: (Number(program && program.hkCoursesRequired) || 0) * 2,
    nstp,
    nstpRequired: (Number(program && program.nstpCoursesRequired) || 0) * 3,
  };
}

// Standing label and 5-step bracket tier for a semester or cumulative GWA card.
function simpleStanding(mode, gwa, opts = {}) {
  if (mode === 'sem') {
    const status =
      opts && 'scholar' in opts && opts.scholar === null && opts.hasFailOrInc === undefined && opts.hasHold === undefined
        ? null
        : scholarStatus({
            gwa,
            totalUnits: opts.units || 0,
            hasFailOrInc: opts.hasFailOrInc,
            hasHold: opts.hasHold,
          });
    if (status && status.key === 'university') return { key: 'university', label: status.label, filled: 5, highlighted: true };
    if (status && status.key === 'college') return { key: 'college', label: status.label, filled: 4, highlighted: true };
    if (status && status.key === 'honor') return { key: 'honor', label: status.label, filled: 3, highlighted: true };
    return gwa > 0 && gwa <= 3
      ? { key: 'good', label: 'Good Standing', filled: 2, highlighted: false }
      : { key: 'needs-improvement', label: 'Needs Improvement', filled: 1, highlighted: false };
  }
  const honor = honorFor(gwa, opts.units ?? 1);
  if (honor && honor.key === 'summa') return { key: 'summa', label: 'Summa cum laude track', filled: 5, highlighted: true };
  if (honor && honor.key === 'magna') return { key: 'magna', label: 'Magna cum laude track', filled: 4, highlighted: true };
  if (honor && honor.key === 'cum') return { key: 'cum', label: 'Cum laude track', filled: 3, highlighted: true };
  return gwa > 0 && gwa <= 3.0
    ? { key: 'good', label: 'Good standing', filled: 2, highlighted: false }
    : { key: 'keep-going', label: 'Keep going', filled: 1, highlighted: false };
}

// Active tier key for the academic standing guide scale, from a semester GWA.
function standingGuideTier(gwa) {
  if (!(gwa > 0)) return null;
  const tier = SCHOLAR_TIERS.find(t => gwa <= t.max);
  if (tier) return tier.key;
  return gwa <= 3 ? 'good' : 'needs-improvement';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    NON_NUMERIC_GRADES,
    SCHOLAR_MIN_UNITS,
    HONOR_MIN_SEM_UNITS,
    HONORS,
    SCHOLAR_TIERS,
    STANDING_NAMES,
    STANDING_MESSAGES,
    normalizeCode,
    gradeText,
    isNonGwaCode,
    isHkCode,
    isNstpCode,
    numericGrade,
    termKeyToAbs,
    carriedGrade,
    calculateGWA: calculateGWARules,
    calculateGWARules,
    calculateHonorsGWA,
    groupGWA,
    scholarHolds,
    scholarStatus,
    scholarFor,
    semesterScholar: scholarFor,
    honorFor,
    lightSems,
    scholasticStanding,
    standingFor,
    unitsBreakdown,
    simpleStanding,
    standingGuideTier,
  };
}
