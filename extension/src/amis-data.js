(function () {
  'use strict';
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const key = (term, course, section, type) => JSON.stringify([String(term), normalize(course), normalize(section), normalize(type)]);

  function instructors(rows, term) {
    const names = Object.create(null);
    for (const row of rows) {
      const course = row.course?.course_code || row.course_code;
      for (let c = row; c && course; c = c.parent) {
        if (!c.section || !c.type || c.hide_faculty || (c.term_id != null && String(c.term_id) !== String(term))) continue;
        const id = key(term, course, c.section, c.type);
        const users = (c.class_dates || []).map(date => date.faculty?.user);
        for (const entry of c.faculties || []) users.push(entry.faculty?.user);
        if (c.faculty?.user) users.push(c.faculty.user);
        for (const user of users) {
          if (!user) continue;
          const name = user.formatted_name || [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(' ');
          if (typeof name !== 'string' || !name.trim()) continue;
          names[id] ||= [];
          if (!names[id].includes(name.trim())) names[id].push(name.trim());
        }
      }
    }
    return names;
  }

  const dates = row => (row?.class_dates || []).map(({ date, start_time, end_time }) => ({ date, start_time, end_time }));
  const offering = row => {
    const compact = {
      course: { course_code: row.course?.course_code || row.course_code, title: row.course?.title },
      id: row.id, section: row.section, type: row.type, term_id: row.term_id, facility_id: row.facility_id,
      class_dates: dates(row),
    };
    if (row.parent) {
      compact.parent = { id: row.parent.id, section: row.parent.section, type: row.parent.type,
        term_id: row.parent.term_id, facility_id: row.parent.facility_id, class_dates: dates(row.parent) };
    }
    return compact;
  };

  // Room TBA reads course_code on the section and inherits it for embedded
  // lectures. Adapt at send time so previously cached offerings work too.
  const roomTbaClasses = classes => classes.map(row => ({
    ...row,
    course_code: row.course?.course_code || row.course_code,
  }));

  // One-way per extension profile. Never store a student ID or class details.
  // A later empty render, login change, or planner retry cannot clear it.
  function enrollmentLock(onLock) {
    const key = 'amisEnrollmentLocked';
    const message = 'AMIS has enlisted courses. Apply to AMIS is permanently disabled in this browser profile.';
    let locked = false;
    function stop() {
      if (locked) return;
      locked = true;
      document.documentElement?.setAttribute?.('data-gradesim-enrollment-locked', 'true');
      onLock(message);
    }
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === 'local' && changes[key]?.newValue === true) stop();
    });
    const ready = chrome.storage.local.get(key).then(values => {
      if (values?.[key] === true) stop();
    }).catch(stop);
    function protect() {
      if (locked) return;
      const save = () => chrome.storage.local.set({ [key]: true });
      void save().catch(() => {
        // Retry on the next page activation if storage was temporarily unavailable.
        globalThis.addEventListener?.('pageshow', () => void save().catch(() => {}), { once: true });
      });
      stop();
    }
    return { ready, protect, message, get locked() { return locked; } };
  }

  globalThis.GradeSimAmis = {
    enrollmentLock, key, instructors, offering, roomTbaClasses, maxAge: 60 * 60 * 1000 };
})();
