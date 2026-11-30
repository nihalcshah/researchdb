import express from 'express';
import { fileURLToPath } from 'node:url';
import { db, query, demoMatches, demoApplicantReview } from './db.js';

const app = express();
app.set('view engine', 'ejs');
app.set('views', fileURLToPath(new URL('./views', import.meta.url)));
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
app.use(express.urlencoded({ extended: false }));

// ---------- helpers ----------
const day = d => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
const iso = d => (d ? new Date(d).toISOString().slice(0, 10) : '');
const num = v => (v === null || v === undefined ? '' : String(Number(v)));
const pct = v => (v === null || v === undefined ? '' : `${v}%`);
const blank = v => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const arr = v => (v === undefined ? [] : [].concat(v));
app.locals.day = day;
app.locals.iso = iso;
app.locals.num = num;
app.locals.pct = pct;

// On a database error, go back to the form and show the error message.
const post = handler => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    const back = new URL(req.get('Referer') || '/', 'http://x');
    back.searchParams.set('error', err.message);
    res.redirect(back.pathname + back.search);
  }
};

const APPLICATION_STATUSES = ['submitted', 'under_review', 'interview', 'accepted', 'rejected', 'withdrawn'];

// ---------- choose a user ----------
app.get('/', async (req, res) => {
  const students = await query('SELECT student_pid, name FROM researchdb.student ORDER BY name');
  const professors = await query('SELECT professor_id, name FROM researchdb.professor ORDER BY name');
  res.render('index', { students, professors });
});

// =====================================================================
// Student
// =====================================================================
const student = express.Router({ mergeParams: true });
app.use('/student/:pid', async (req, res, next) => {
  const [s] = await query('SELECT * FROM researchdb.student WHERE student_pid = $1', [req.params.pid]);
  if (!s) return res.status(404).send('Student not found');
  res.locals.role = 'student';
  res.locals.base = `/student/${encodeURIComponent(s.student_pid)}`;
  res.locals.error = req.query.error;
  req.student = s;
  next();
}, student);

async function openingDetails() {
  const rows = await query(`
    SELECT o.*, p.project_title, l.name AS lab_name, l.department_name,
      ARRAY(SELECT area_name FROM researchdb.project_research_area a WHERE a.project_id = p.project_id) AS areas,
      (SELECT string_agg(pr.name, ', ') FROM researchdb.project_lead pl
        JOIN researchdb.professor pr ON pr.professor_id = pl.professor_id
        WHERE pl.project_id = p.project_id) AS leads
    FROM researchdb.research_opening o
    JOIN researchdb.research_project p ON p.project_id = o.project_id
    JOIN researchdb.research_lab l ON l.lab_id = p.lab_id`);
  return new Map(rows.map(o => [Number(o.opening_id), o]));
}

// Dashboard
student.get('/', async (req, res) => {
  const pid = req.student.student_pid;
  const openings = await openingDetails();
  const matches = (await demoMatches())
    .filter(m => m.student_pid === pid)
    .sort((a, b) => (b.match_percent ?? -1) - (a.match_percent ?? -1))
    .map(m => ({ ...m, o: openings.get(m.opening_id) }));
  const [counts] = await query(`
    SELECT count(*) FILTER (WHERE status IN ('submitted','under_review','interview'))::int AS active,
           count(*) FILTER (WHERE status = 'interview')::int AS interview,
           count(*) FILTER (WHERE status = 'accepted')::int AS accepted
    FROM researchdb.application WHERE student_pid = $1`, [pid]);
  res.render('student/dashboard', { tab: 'dashboard', matches, counts });
});

// Browse Openings
student.get('/openings', async (req, res) => {
  const pid = req.student.student_pid;
  const f = {
    q: blank(req.query.q), department: blank(req.query.department), area: blank(req.query.area),
    max_hours: blank(req.query.max_hours), work_mode: blank(req.query.work_mode),
  };
  const openings = await openingDetails();
  const results = (await demoMatches())
    .filter(m => m.student_pid === pid)
    .map(m => ({ ...m, o: openings.get(m.opening_id) }))
    .filter(({ o }) =>
      (!f.q || o.opening_title.toLowerCase().includes(f.q.toLowerCase())) &&
      (!f.department || o.department_name === f.department) &&
      (!f.area || o.areas.includes(f.area)) &&
      (!f.max_hours || Number(o.hours_per_week) <= Number(f.max_hours)) &&
      (!f.work_mode || o.work_mode === f.work_mode));
  const departments = await query('SELECT DISTINCT department_name FROM researchdb.research_lab ORDER BY 1');
  const areas = await query('SELECT area_name FROM researchdb.research_area ORDER BY 1');
  res.render('student/browse', { tab: 'browse', f, results, departments, areas });
});

// Apply
student.get('/openings/:oid', async (req, res) => {
  const o = (await openingDetails()).get(Number(req.params.oid));
  if (!o) return res.status(404).send('Opening not found');
  const pid = req.student.student_pid;
  const [p] = await query(`
    SELECT
      (SELECT string_agg(major, ', ') FROM researchdb.student_major WHERE student_pid = $1) AS majors,
      (SELECT string_agg(minor, ', ') FROM researchdb.student_minor WHERE student_pid = $1) AS minors,
      (SELECT string_agg(skill_name, ', ') FROM researchdb.student_skill WHERE student_pid = $1) AS skills,
      (SELECT string_agg(course_code, ', ') FROM researchdb.courses_completed WHERE student_pid = $1) AS courses`, [pid]);
  res.render('student/apply', { tab: 'browse', o, s: req.student, p });
});

student.post('/openings/:oid', post(async (req, res) => {
  const inserted = await query(`INSERT INTO researchdb.application (statement_of_interest, student_pid, opening_id)
    SELECT $1, $2, o.opening_id
    FROM researchdb.research_opening o
    JOIN researchdb.research_project p ON p.project_id = o.project_id
    WHERE o.opening_id = $3 AND o.opening_status = 'open' AND p.project_status = 'active'
      AND o.application_deadline >= CURRENT_DATE
    RETURNING application_id`, [req.body.statement_of_interest, req.student.student_pid, Number(req.params.oid)]);
  if (!inserted.length) throw new Error('This opening is not accepting applications.');
  res.redirect(`${res.locals.base}/applications`);
}));

// My Applications
student.get('/applications', async (req, res) => {
  const applications = await query(`
    SELECT a.application_id, a.status, o.opening_title
    FROM researchdb.application a
    JOIN researchdb.research_opening o ON o.opening_id = a.opening_id
    WHERE a.student_pid = $1 ORDER BY a.applied_at`, [req.student.student_pid]);
  res.render('student/applications', { tab: 'applications', applications });
});

// My Profile
student.get('/profile', async (req, res) => {
  const pid = req.student.student_pid;
  res.render('student/profile', {
    tab: 'profile',
    s: req.student,
    majors: (await query('SELECT major FROM researchdb.student_major WHERE student_pid = $1', [pid])).map(r => r.major),
    minors: (await query('SELECT minor FROM researchdb.student_minor WHERE student_pid = $1', [pid])).map(r => r.minor),
    interests: await query('SELECT * FROM researchdb.student_interest WHERE student_pid = $1', [pid]),
    skills: await query('SELECT * FROM researchdb.student_skill WHERE student_pid = $1', [pid]),
    courses: await query('SELECT * FROM researchdb.courses_completed WHERE student_pid = $1', [pid]),
    allSkills: await query('SELECT name FROM researchdb.skill ORDER BY name'),
    allCourses: await query('SELECT course_code FROM researchdb.course ORDER BY course_code'),
    allAreas: await query('SELECT area_name FROM researchdb.research_area ORDER BY area_name'),
  });
});

student.post('/profile', post(async (req, res) => {
  const pid = req.student.student_pid;
  const b = req.body;
  const list = v => (v || '').split(',').map(x => x.trim()).filter(Boolean);
  await db.transaction(async tx => {
    const q = (sql, params) => tx.query(sql, params);
    await q(`UPDATE researchdb.student SET name = $2, academic_year = $3, weekly_available_hours = $4,
      email = $5, previous_experience = $6 WHERE student_pid = $1`,
      [pid, b.name, b.academic_year, b.weekly_available_hours, b.email, blank(b.previous_experience)]);
    await q('DELETE FROM researchdb.student_major WHERE student_pid = $1', [pid]);
    for (const m of list(b.majors)) await q('INSERT INTO researchdb.student_major VALUES ($1, $2)', [pid, m]);
    await q('DELETE FROM researchdb.student_minor WHERE student_pid = $1', [pid]);
    for (const m of list(b.minors)) await q('INSERT INTO researchdb.student_minor VALUES ($1, $2)', [pid, m]);

    await q('DELETE FROM researchdb.student_interest WHERE student_pid = $1', [pid]);
    const areas = arr(b.area_name), levels = arr(b.interest_level);
    for (let i = 0; i < areas.length; i++) {
      if (blank(areas[i])) await q('INSERT INTO researchdb.student_interest VALUES ($1, $2, $3)', [pid, areas[i], levels[i]]);
    }
    await q('DELETE FROM researchdb.student_skill WHERE student_pid = $1', [pid]);
    const skills = arr(b.skill_name), years = arr(b.years_of_experience), prof = arr(b.proficiency_level);
    for (let i = 0; i < skills.length; i++) {
      if (blank(skills[i])) await q('INSERT INTO researchdb.student_skill VALUES ($1, $2, $3, $4)', [pid, skills[i], years[i], prof[i]]);
    }
    await q('DELETE FROM researchdb.courses_completed WHERE student_pid = $1', [pid]);
    const codes = arr(b.course_code), sems = arr(b.semester), grades = arr(b.grade);
    for (let i = 0; i < codes.length; i++) {
      if (blank(codes[i])) await q('INSERT INTO researchdb.courses_completed VALUES ($1, $2, $3, $4)', [pid, codes[i], sems[i], grades[i]]);
    }
  });
  res.redirect(`${res.locals.base}/profile`);
}));

// =====================================================================
// Professor
// =====================================================================
const prof = express.Router({ mergeParams: true });
app.use('/prof/:id', async (req, res, next) => {
  const [p] = await query('SELECT * FROM researchdb.professor WHERE professor_id = $1', [req.params.id]);
  if (!p) return res.status(404).send('Professor not found');
  res.locals.role = 'prof';
  res.locals.base = `/prof/${encodeURIComponent(p.professor_id)}`;
  res.locals.error = req.query.error;
  req.prof = p;
  next();
}, prof);

const myOpeningIds = async id => (await query(`
  SELECT o.opening_id FROM researchdb.research_opening o
  JOIN researchdb.project_lead pl ON pl.project_id = o.project_id
  WHERE pl.professor_id = $1`, [id])).map(r => Number(r.opening_id));

// Dashboard
prof.get('/', async (req, res) => {
  const id = req.prof.professor_id;
  const [stats] = await query(`
    SELECT
      (SELECT count(*) FROM researchdb.research_project p JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
        WHERE pl.professor_id = $1 AND p.project_status = 'active')::int AS active_projects,
      (SELECT count(*) FROM researchdb.research_opening o JOIN researchdb.project_lead pl ON pl.project_id = o.project_id
        WHERE pl.professor_id = $1 AND o.opening_status = 'open')::int AS open_openings,
      (SELECT count(*) FROM researchdb.application a JOIN researchdb.research_opening o ON o.opening_id = a.opening_id
        JOIN researchdb.project_lead pl ON pl.project_id = o.project_id WHERE pl.professor_id = $1)::int AS applications,
      (SELECT count(*) FROM researchdb.application a JOIN researchdb.research_opening o ON o.opening_id = a.opening_id
        JOIN researchdb.project_lead pl ON pl.project_id = o.project_id
        WHERE pl.professor_id = $1 AND a.status = 'submitted')::int AS not_reviewed`, [id]);
  const openings = await query(`
    SELECT o.opening_id, o.opening_title, o.opening_status, o.no_of_positions, o.application_deadline,
      p.project_id, p.project_title,
      (SELECT count(*) FROM researchdb.application a WHERE a.opening_id = o.opening_id)::int AS apps
    FROM researchdb.research_opening o
    JOIN researchdb.research_project p ON p.project_id = o.project_id
    JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
    WHERE pl.professor_id = $1 ORDER BY o.opening_id`, [id]);
  const mine = await myOpeningIds(id);
  const suggested = [];
  for (const m of (await demoMatches())
    .filter(m => mine.includes(m.opening_id) && m.eligible)
    .sort((a, b) => (b.match_percent ?? -1) - (a.match_percent ?? -1))) {
    if (!suggested.includes(m.name)) suggested.push(m.name);
  }
  res.render('prof/dashboard', { tab: 'dashboard', stats, openings, suggested });
});

// My Labs
prof.get('/labs', async (req, res) => {
  const labs = await query(`SELECT l.* FROM researchdb.research_lab l
    JOIN researchdb.lab_manager lm ON lm.lab_id = l.lab_id
    WHERE lm.professor_id = $1 ORDER BY l.lab_id`, [req.prof.professor_id]);
  for (const lab of labs) {
    lab.professors = await query(`SELECT p.name FROM researchdb.lab_manager lm
      JOIN researchdb.professor p ON p.professor_id = lm.professor_id WHERE lm.lab_id = $1 ORDER BY p.name`, [lab.lab_id]);
    lab.projects = await query('SELECT project_title FROM researchdb.research_project WHERE lab_id = $1 ORDER BY project_id', [lab.lab_id]);
  }
  res.render('prof/labs', { tab: 'labs', labs });
});

prof.post('/labs/:lab', post(async (req, res) => {
  const b = req.body;
  await query(`UPDATE researchdb.research_lab SET name = $2, department_name = $3, location = $4,
    website = $5, description = $6 WHERE lab_id = $1`,
    [Number(req.params.lab), b.name, b.department_name, b.location, blank(b.website), blank(b.description)]);
  res.redirect(`${res.locals.base}/labs`);
}));

// Projects & Openings
prof.get('/projects', async (req, res) => {
  const id = req.prof.professor_id;
  const projects = await query(`SELECT p.* FROM researchdb.research_project p
    JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
    WHERE pl.professor_id = $1 ORDER BY p.project_id`, [id]);
  for (const p of projects) {
    p.openings = await query('SELECT opening_id, opening_title FROM researchdb.research_opening WHERE project_id = $1 ORDER BY opening_id', [p.project_id]);
  }
  const project = projects.find(p => String(p.project_id) === req.query.project) || projects[0];
  let leads = '', opening, skills = [], courses = [];
  if (project) {
    leads = (await query(`SELECT string_agg(pr.name, ', ') AS leads FROM researchdb.project_lead pl
      JOIN researchdb.professor pr ON pr.professor_id = pl.professor_id WHERE pl.project_id = $1`, [project.project_id]))[0].leads;
    const oid = project.openings.find(o => String(o.opening_id) === req.query.opening)?.opening_id ?? project.openings[0]?.opening_id;
    if (oid !== undefined) {
      [opening] = await query('SELECT * FROM researchdb.research_opening WHERE opening_id = $1', [oid]);
      skills = await query('SELECT * FROM researchdb.required_skill WHERE opening_id = $1', [oid]);
      courses = await query('SELECT * FROM researchdb.required_course WHERE opening_id = $1', [oid]);
    }
  }
  res.render('prof/projects', {
    tab: 'projects', projects, project, leads, opening, skills, courses,
    labs: await query('SELECT lab_id, name FROM researchdb.research_lab ORDER BY lab_id'),
    allSkills: await query('SELECT name FROM researchdb.skill ORDER BY name'),
    allCourses: await query('SELECT course_code FROM researchdb.course ORDER BY course_code'),
  });
});

prof.post('/projects/:pid', post(async (req, res) => {
  const b = req.body;
  await query(`UPDATE researchdb.research_project SET project_title = $2, lab_id = $3, start_date = $4,
    end_date = $5, project_status = $6, description = $7 WHERE project_id = $1`,
    [Number(req.params.pid), b.project_title, b.lab_id, b.start_date, blank(b.end_date), b.project_status, blank(b.description)]);
  res.redirect(`${res.locals.base}/projects?project=${req.params.pid}`);
}));

prof.post('/openings/:oid', post(async (req, res) => {
  const b = req.body;
  await query(`UPDATE researchdb.research_opening SET project_id = $2, opening_status = $3, opening_title = $4,
    description = $5, no_of_positions = $6, hours_per_week = $7, work_mode = $8, application_deadline = $9
    WHERE opening_id = $1`,
    [Number(req.params.oid), b.project_id, b.opening_status, b.opening_title, b.description,
      b.no_of_positions, b.hours_per_week, b.work_mode, b.application_deadline]);
  res.redirect(`${res.locals.base}/projects?project=${b.project_id}&opening=${req.params.oid}`);
}));

prof.post('/openings/:oid/skills', post(async (req, res) => {
  const oid = Number(req.params.oid);
  const names = arr(req.body.skill_name), types = arr(req.body.requirement_type), mins = arr(req.body.min_proficiency);
  await db.transaction(async tx => {
    await tx.query('DELETE FROM researchdb.required_skill WHERE opening_id = $1', [oid]);
    for (let i = 0; i < names.length; i++) {
      if (blank(names[i])) await tx.query('INSERT INTO researchdb.required_skill VALUES ($1, $2, $3, $4)', [oid, names[i], types[i], mins[i]]);
    }
  });
  res.redirect(req.get('Referer') || `${res.locals.base}/projects`);
}));

prof.post('/openings/:oid/courses', post(async (req, res) => {
  const oid = Number(req.params.oid);
  const codes = arr(req.body.course_code), types = arr(req.body.requirement_type);
  await db.transaction(async tx => {
    await tx.query('DELETE FROM researchdb.required_course WHERE opening_id = $1', [oid]);
    for (let i = 0; i < codes.length; i++) {
      if (blank(codes[i])) await tx.query('INSERT INTO researchdb.required_course VALUES ($1, $2, $3)', [oid, codes[i], types[i]]);
    }
  });
  res.redirect(req.get('Referer') || `${res.locals.base}/projects`);
}));

// Applications (from the Projects & Openings tab)
prof.get('/applications', async (req, res) => {
  const reviewed = await demoApplicantReview(req.prof.professor_id);
  const extra = new Map((await query(`
        SELECT a.application_id, a.student_pid, a.opening_id, a.statement_of_interest, s.academic_year,
      (SELECT string_agg(major, ', ') FROM researchdb.student_major m WHERE m.student_pid = a.student_pid) AS majors
    FROM researchdb.application a JOIN researchdb.student s ON s.student_pid = a.student_pid`))
    .map(r => [Number(r.application_id), r]));
  const missing = new Map();
  for (const r of await query(`
    SELECT a.application_id, rs.skill_name AS item FROM researchdb.application a
    JOIN researchdb.required_skill rs ON rs.opening_id = a.opening_id
    WHERE NOT EXISTS (SELECT 1 FROM researchdb.student_skill ss WHERE ss.student_pid = a.student_pid
      AND ss.skill_name = rs.skill_name AND ss.proficiency_level >= rs.min_proficiency)
    UNION ALL
    SELECT a.application_id, rc.course_code FROM researchdb.application a
    JOIN researchdb.required_course rc ON rc.opening_id = a.opening_id
    WHERE NOT EXISTS (SELECT 1 FROM researchdb.courses_completed cc WHERE cc.student_pid = a.student_pid
      AND cc.course_code = rc.course_code)`)) {
    const k = Number(r.application_id);
    missing.set(k, [...(missing.get(k) || []), r.item]);
  }
  const matches = await demoMatches();
  const rows = reviewed
    .map(r => {
      const e = extra.get(Number(r.application_id));
      const m = matches.find(x => x.student_pid === e.student_pid && x.opening_id === Number(e.opening_id));
      return { ...r, ...e, match_percent: m ? m.match_percent : null, missing: (missing.get(Number(r.application_id)) || []).join(', ') };
    })
    .filter(r => !req.query.opening || String(r.opening_id) === req.query.opening);
  res.render('prof/applications', { tab: 'projects', rows, statuses: APPLICATION_STATUSES });
});

prof.post('/applications/:aid', post(async (req, res) => {
  const updated = await query(`UPDATE researchdb.application SET status = $2
    WHERE application_id = $1 AND opening_id IN (
      SELECT o.opening_id FROM researchdb.research_opening o
      JOIN researchdb.project_lead pl ON pl.project_id = o.project_id
      WHERE pl.professor_id = $3)
    RETURNING application_id`, [Number(req.params.aid), req.body.status, req.prof.professor_id]);
  if (!updated.length) throw new Error('You can only update applications for projects you lead.');
  res.redirect(req.get('Referer') || `${res.locals.base}/applications`);
}));

// Find Students
prof.get('/students', async (req, res) => {
  const f = {
    skill: blank(req.query.skill), course: blank(req.query.course), area: blank(req.query.area),
    major: blank(req.query.major), year: blank(req.query.year), hours: blank(req.query.hours),
  };
  const students = await query(`
    SELECT s.student_pid, s.name, s.academic_year, s.weekly_available_hours,
      (SELECT string_agg(major, ', ') FROM researchdb.student_major m WHERE m.student_pid = s.student_pid) AS majors,
      (SELECT string_agg(skill_name, ', ') FROM researchdb.student_skill k WHERE k.student_pid = s.student_pid) AS skills
    FROM researchdb.student s
    WHERE ($1::text IS NULL OR EXISTS (SELECT 1 FROM researchdb.student_skill x WHERE x.student_pid = s.student_pid AND x.skill_name = $1))
      AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM researchdb.courses_completed x WHERE x.student_pid = s.student_pid AND x.course_code = $2))
      AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM researchdb.student_interest x WHERE x.student_pid = s.student_pid AND x.area_name = $3))
      AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM researchdb.student_major x WHERE x.student_pid = s.student_pid AND x.major = $4))
      AND ($5::text IS NULL OR s.academic_year = $5)
      AND ($6::numeric IS NULL OR s.weekly_available_hours >= $6)
    ORDER BY s.name`, [f.skill, f.course, f.area, f.major, f.year, f.hours]);
  const mine = await myOpeningIds(req.prof.professor_id);
  const matches = (await demoMatches()).filter(m => mine.includes(m.opening_id) && m.match_percent !== null);
  for (const s of students) {
    const scores = matches.filter(m => m.student_pid === s.student_pid).map(m => m.match_percent);
    s.match_percent = scores.length ? Math.max(...scores) : null;
  }
  res.render('prof/students', {
    tab: 'students', f, students,
    allSkills: await query('SELECT name FROM researchdb.skill ORDER BY name'),
    allCourses: await query('SELECT course_code FROM researchdb.course ORDER BY course_code'),
    allAreas: await query('SELECT area_name FROM researchdb.research_area ORDER BY area_name'),
    allMajors: await query('SELECT DISTINCT major FROM researchdb.student_major ORDER BY major'),
    allYears: await query('SELECT DISTINCT academic_year FROM researchdb.student ORDER BY academic_year'),
  });
});

app.listen(Number(process.env.PORT) || 3000);
