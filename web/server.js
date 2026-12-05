// Demo server for the student and professor workspaces backed by a fresh in-memory database.

import express from 'express';
import { fileURLToPath } from 'node:url';
import { db, query, professorMatches, applicantReview, studentApplications, studentMatches } from './db.js';
import { InputError, optionalText, requiredText, numberField, choice, dateField, recordId, formRows } from './validation.js';

export const app = express();
app.set('view engine', 'ejs');
app.set('views', fileURLToPath(new URL('./views', import.meta.url)));
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
app.use(express.urlencoded({ extended: false }));

// Shared view formatting, form validation, and error handling.
// SQL date fields represent calendar dates. Format them in UTC to keep the same day.
const day = d => (d ? new Date(d).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
}) : '');
const iso = d => (d ? new Date(d).toISOString().slice(0, 10) : '');
const num = v => (v === null || v === undefined || v === '' ? '' : String(Number(v)));
const pct = v => (v === null || v === undefined ? '—' : `${Number(v)}%`);
const statusLabels = {
  submitted: 'Submitted', under_review: 'Under Review', interview: 'Interview',
  accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
};
const activeApplicationStatuses = ['submitted', 'under_review', 'interview'];
const browseSorts = { match: 'Qualification match', deadline: 'Application deadline', hours: 'Weekly hours' };
const byDeadline = (a, b) => new Date(a.application_deadline) - new Date(b.application_deadline);
const byMatch = (a, b) => (b.match_percent ?? -1) - (a.match_percent ?? -1) || byDeadline(a, b);
const browseOrder = {
  match: byMatch,
  deadline: byDeadline,
  hours: (a, b) => Number(a.hours_per_week) - Number(b.hours_per_week) || byDeadline(a, b),
};
const projectStatuses = ['planned', 'active', 'completed', 'cancelled'];
const openingStatuses = ['draft', 'open', 'closed', 'filled'];
const workModes = ['Remote', 'In-Person', 'Hybrid'];
const requirementTypes = ['Required', 'Preferred'];
Object.assign(app.locals, { day, iso, num, pct, statusLabels, projectStatuses, openingStatuses, workModes, requirementTypes });

const constraintMessages = {
  '23505': 'An entry with these details already exists. Check for duplicate values.',
  '23503': 'A selected item does not exist. Refresh the page and select it again.',
  '23502': 'Complete all required fields before saving.',
  '23514': 'A value is outside the allowed range. Check the form and try again.',
  '22003': 'A number is outside the allowed range.',
  '22P02': 'A value has an invalid format.',
};

function publicError(error) {
  if (error instanceof InputError) return error;
  const message = constraintMessages[error.code];
  return message ? new InputError(message) : null;
}

// Return to a known form on validation failure, without trusting Referer or exposing SQL errors.
const post = (returnPath, handler) => async (req, res, next) => {
  try {
    await handler(req, res, req.body ?? {});
  } catch (error) {
    const safe = publicError(error);
    if (!safe || safe.status !== 400) return next(error);
    const target = new URL(res.locals.base + returnPath(req), 'http://localhost');
    target.searchParams.set('error', safe.message);
    res.redirect(303, target.pathname + target.search);
  }
};

const hoursFilter = (value, label) => {
  const text = optionalText(value, label);
  return text === null ? null : numberField(text, label, { min: 0 });
};

// Scoped reads and writes use the same 404 when no matching record is visible.
function requireRow(rows, label) {
  if (!rows.length) throw new InputError(`${label} not found.`, 404);
  return rows[0];
}

const openingAvailable = `pg_temp.opening_accepts_applications(
  o.opening_status, p.project_status, o.application_deadline, CURRENT_DATE
)`;

// The demo directory selects a fictional identity by URL. Supabase sign-in lives in live-server.js.
app.get('/', async (_req, res) => {
  const students = await query('SELECT student_pid, name FROM researchdb.student ORDER BY name');
  const professors = await query('SELECT professor_id, name FROM researchdb.professor ORDER BY name');
  res.render('index', { students, professors });
});

// Student workspace
const student = express.Router({ mergeParams: true });
app.use('/student/:pid', async (req, res, next) => {
  const [s] = await query('SELECT * FROM researchdb.student WHERE student_pid = $1', [req.params.pid]);
  if (!s) throw new InputError('Student not found.', 404);
  res.locals.role = 'student';
  res.locals.base = `/student/${encodeURIComponent(s.student_pid)}`;
  res.locals.error = req.query.error;
  req.student = s;
  next();
}, student);

// Dashboard
student.get('/', async (req, res) => {
  const pid = req.student.student_pid;
  const matches = (await studentMatches(pid)).sort(byMatch);
  const [counts] = await query(`
    SELECT count(*) FILTER (WHERE status = ANY($2::text[]))::int AS active,
           count(*) FILTER (WHERE status <> ALL($2::text[]))::int AS completed,
           count(*) FILTER (WHERE status = 'interview')::int AS interview,
           count(*) FILTER (WHERE status = 'accepted')::int AS accepted
    FROM researchdb.application WHERE student_pid = $1`, [pid, activeApplicationStatuses]);
  res.render('student/dashboard', { tab: 'dashboard', matches, counts });
});

// Browse Openings
student.get('/openings', async (req, res) => {
  const pid = req.student.student_pid;
  const f = {
    q: optionalText(req.query.q, 'search text'),
    department: optionalText(req.query.department, 'department'),
    area: optionalText(req.query.area, 'research area'),
    max_hours: hoursFilter(req.query.max_hours, 'maximum weekly hours'),
    work_mode: optionalText(req.query.work_mode, 'work mode'),
    sort: optionalText(req.query.sort, 'sort order') ?? 'match',
  };
  if (f.work_mode) choice(f.work_mode, workModes, 'work mode');
  choice(f.sort, Object.keys(browseSorts), 'sort order');
  const search = f.q?.toLowerCase();
  const results = (await studentMatches(pid))
    .filter(o =>
      (!search || [o.opening_title, o.description, o.project_title, o.lab_name, ...o.leads, ...o.areas]
        .some(value => value.toLowerCase().includes(search))) &&
      (!f.department || o.department_name === f.department) &&
      (!f.area || o.areas.includes(f.area)) &&
      (f.max_hours === null || Number(o.hours_per_week) <= f.max_hours) &&
      (!f.work_mode || o.work_mode === f.work_mode))
    .sort(browseOrder[f.sort]);
  const departments = await query('SELECT DISTINCT department_name FROM researchdb.research_lab ORDER BY 1');
  const areas = await query('SELECT area_name FROM researchdb.research_area ORDER BY 1');
  res.render('student/browse', { tab: 'browse', f, results, departments, areas, browseSorts });
});

// Apply
function checkAvailability(opening) {
  if (!opening.available) throw new InputError('This opening is no longer accepting applications.', 409);
}

student.get('/openings/:oid', async (req, res) => {
  const openingId = recordId(req.params.oid, 'Opening');
  const pid = req.student.student_pid;
  const o = requireRow(await studentMatches(pid, openingId), 'Opening');
  checkAvailability(o);
  const [p] = await query(`
    SELECT
      (SELECT string_agg(major, ', ' ORDER BY major) FROM researchdb.student_major WHERE student_pid = $1) AS majors,
      (SELECT string_agg(minor, ', ' ORDER BY minor) FROM researchdb.student_minor WHERE student_pid = $1) AS minors,
      (SELECT string_agg(skill_name, ', ' ORDER BY skill_name) FROM researchdb.student_skill WHERE student_pid = $1) AS skills,
      (SELECT string_agg(course_code, ', ' ORDER BY course_code) FROM researchdb.courses_completed WHERE student_pid = $1) AS courses`,
    [pid]);
  res.render('student/apply', { tab: 'browse', o, s: req.student, p });
});

// A short-lived cookie carries submission feedback across the redirect without server-side session state.
const submittedCookie = 'researchdb_submitted';
const submittedCookieOptions = base => ({ path: `${base}/applications`, httpOnly: true, sameSite: 'lax' });

student.post('/openings/:oid', async (req, res) => {
  const openingId = recordId(req.params.oid, 'Opening');
  const applicationId = await db.transaction(async tx => {
    // Keep the opening and project stable through the insert. The unique key handles simultaneous submissions.
    const { rows } = await tx.query(`
      SELECT ${openingAvailable} AS available
      FROM researchdb.research_opening o JOIN researchdb.research_project p ON p.project_id = o.project_id
      WHERE o.opening_id = $1 FOR UPDATE OF o, p`, [openingId]);
    checkAvailability(requireRow(rows, 'Opening'));
    res.locals.back = `${res.locals.base}/openings/${openingId}`;
    const statement = requiredText(req.body?.statement_of_interest, 'a statement of interest');
    const result = await tx.query(`
      INSERT INTO researchdb.application (statement_of_interest, student_pid, opening_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (student_pid, opening_id) DO NOTHING
      RETURNING application_id`, [statement, req.student.student_pid, openingId]);
    if (!result.rows.length) throw new InputError('You already applied to this opening.', 409);
    return String(result.rows[0].application_id);
  });
  res.cookie(submittedCookie, applicationId, { ...submittedCookieOptions(res.locals.base), maxAge: 60_000 });
  res.redirect(303, `${res.locals.base}/applications`);
});

// My Applications
student.get('/applications', async (req, res) => {
  const status = optionalText(req.query.status, 'application status');
  if (status) choice(status, Object.keys(statusLabels), 'application status');
  const applications = await studentApplications(req.student.student_pid);
  const cookiePrefix = `${submittedCookie}=`;
  const submittedId = req.get('Cookie')?.split(/;\s*/).find(cookie => cookie.startsWith(cookiePrefix))
    ?.slice(cookiePrefix.length);
  const submitted = applications.find(a => String(a.application_id) === submittedId);
  if (submittedId) res.clearCookie(submittedCookie, submittedCookieOptions(res.locals.base));
  const groups = { Active: [], Completed: [] };
  for (const application of applications) {
    if (status && application.status !== status) continue;
    const group = activeApplicationStatuses.includes(application.status) ? 'Active' : 'Completed';
    groups[group].push(application);
  }
  res.render('student/applications', { tab: 'applications', groups, status, submitted, hasApplications: applications.length > 0 });
});

// My Profile
// Ignore blank template rows and catch duplicate catalog entries before the database write.
function profileRows(body, fields, label) {
  const rows = formRows(body, fields, label).filter(([key]) => optionalText(key, label) !== null);
  if (new Set(rows.map(([key]) => key)).size !== rows.length) {
    throw new InputError(`Remove duplicate entries from your ${label} list.`);
  }
  return rows;
}

student.get('/profile', async (req, res) => {
  const pid = req.student.student_pid;
  res.render('student/profile', {
    tab: 'profile',
    s: req.student,
    majors: (await query('SELECT major FROM researchdb.student_major WHERE student_pid = $1 ORDER BY major', [pid])).map(r => r.major),
    minors: (await query('SELECT minor FROM researchdb.student_minor WHERE student_pid = $1 ORDER BY minor', [pid])).map(r => r.minor),
    interests: await query('SELECT * FROM researchdb.student_interest WHERE student_pid = $1 ORDER BY area_name', [pid]),
    skills: await query('SELECT * FROM researchdb.student_skill WHERE student_pid = $1 ORDER BY skill_name', [pid]),
    courses: await query('SELECT * FROM researchdb.courses_completed WHERE student_pid = $1 ORDER BY course_code', [pid]),
    allSkills: await query('SELECT name FROM researchdb.skill ORDER BY name'),
    allCourses: await query('SELECT course_code FROM researchdb.course ORDER BY course_code'),
    allAreas: await query('SELECT area_name FROM researchdb.research_area ORDER BY area_name'),
  });
});

student.post('/profile', post(() => '/profile', async (req, res, b) => {
  const pid = req.student.student_pid;
  const name = requiredText(b.name, 'your name');
  const academicYear = requiredText(b.academic_year, 'your academic year');
  const hours = numberField(b.weekly_available_hours, 'weekly available hours', { min: 0, max: 168 });
  const email = requiredText(b.email, 'your email address').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
  const experience = optionalText(b.previous_experience, 'previous experience');
  const list = (value, label) => [...new Set((optionalText(value, label) ?? '').split(',').map(x => x.trim()).filter(Boolean))];
  const majors = list(b.majors, 'majors');
  const minors = list(b.minors, 'minors');
  const interests = profileRows(b, ['area_name', 'interest_level'], 'research interest');
  const skills = profileRows(b, ['skill_name', 'years_of_experience', 'proficiency_level'], 'skill');
  const courses = profileRows(b, ['course_code', 'semester', 'grade'], 'completed course');

  // Replace the profile and its related lists together. Invalid rows roll back the whole edit.
  await db.transaction(async tx => {
    await tx.query(`UPDATE researchdb.student SET name = $2, academic_year = $3, weekly_available_hours = $4,
      email = $5, previous_experience = $6 WHERE student_pid = $1`,
      [pid, name, academicYear, hours, email, experience]);
    await tx.query('DELETE FROM researchdb.student_major WHERE student_pid = $1', [pid]);
    for (const major of majors) await tx.query('INSERT INTO researchdb.student_major VALUES ($1, $2)', [pid, major]);
    await tx.query('DELETE FROM researchdb.student_minor WHERE student_pid = $1', [pid]);
    for (const minor of minors) await tx.query('INSERT INTO researchdb.student_minor VALUES ($1, $2)', [pid, minor]);

    await tx.query('DELETE FROM researchdb.student_interest WHERE student_pid = $1', [pid]);
    for (const [area, level] of interests) {
      const value = numberField(level, 'interest level', { min: 1, max: 5, integer: true });
      await tx.query('INSERT INTO researchdb.student_interest VALUES ($1, $2, $3)', [pid, area, value]);
    }
    await tx.query('DELETE FROM researchdb.student_skill WHERE student_pid = $1', [pid]);
    for (const [skill, years, proficiency] of skills) {
      const experienceYears = numberField(years, 'years of experience', { min: 0, max: 999.99 });
      const level = numberField(proficiency, 'skill proficiency', { min: 1, max: 5, integer: true });
      await tx.query('INSERT INTO researchdb.student_skill VALUES ($1, $2, $3, $4)', [pid, skill, experienceYears, level]);
    }
    await tx.query('DELETE FROM researchdb.courses_completed WHERE student_pid = $1', [pid]);
    for (const [course, semester, grade] of courses) {
      await tx.query('INSERT INTO researchdb.courses_completed VALUES ($1, $2, $3, $4)',
        [pid, course, optionalText(semester, 'semester') ?? '', optionalText(grade, 'grade') ?? '']);
    }
  });
  res.redirect(303, `${res.locals.base}/profile`);
}));

// Professor workspace
const prof = express.Router({ mergeParams: true });
app.use('/prof/:id', async (req, res, next) => {
  const [p] = await query('SELECT * FROM researchdb.professor WHERE professor_id = $1', [req.params.id]);
  if (!p) throw new InputError('Professor not found.', 404);
  res.locals.role = 'prof';
  res.locals.base = `/prof/${encodeURIComponent(p.professor_id)}`;
  res.locals.error = req.query.error;
  req.prof = p;
  next();
}, prof);

// Dashboard
prof.get('/', async (req, res) => {
  const id = req.prof.professor_id;
  const [stats] = await query(`
    SELECT
      (SELECT count(*) FROM researchdb.research_project p JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
        WHERE pl.professor_id = $1 AND p.project_status = 'active')::int AS active_projects,
      (SELECT count(*) FROM researchdb.research_opening o
        JOIN researchdb.research_project p ON p.project_id = o.project_id
        JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
        WHERE pl.professor_id = $1 AND ${openingAvailable})::int AS open_openings,
      (SELECT count(*) FROM researchdb.application a JOIN researchdb.research_opening o ON o.opening_id = a.opening_id
        JOIN researchdb.project_lead pl ON pl.project_id = o.project_id WHERE pl.professor_id = $1)::int AS applications,
      (SELECT count(*) FROM researchdb.application a JOIN researchdb.research_opening o ON o.opening_id = a.opening_id
        JOIN researchdb.project_lead pl ON pl.project_id = o.project_id
        WHERE pl.professor_id = $1 AND a.status = 'submitted')::int AS not_reviewed`, [id]);
  const openings = await query(`
    SELECT o.opening_id, o.opening_title, o.no_of_positions, o.application_deadline,
      CASE WHEN o.opening_status <> 'open' THEN initcap(o.opening_status)
           WHEN p.project_status <> 'active' THEN 'Inactive project'
           WHEN o.application_deadline < CURRENT_DATE THEN 'Expired'
           ELSE 'Open' END AS availability_label,
      p.project_id, p.project_title,
      (SELECT count(*) FROM researchdb.application a WHERE a.opening_id = o.opening_id)::int AS apps
    FROM researchdb.research_opening o
    JOIN researchdb.research_project p ON p.project_id = o.project_id
    JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
    WHERE pl.professor_id = $1 ORDER BY o.opening_id`, [id]);
  const suggested = new Map();
  for (const match of await professorMatches(id)) {
    if (match.eligible) suggested.set(match.student_pid, match.name);
  }
  res.render('prof/dashboard', { tab: 'dashboard', stats, openings, suggested: [...suggested.values()] });
});

// Lab management is scoped through the lab_manager relationship.
const managedLabs = professorId => query(`SELECT l.* FROM researchdb.research_lab l
    JOIN researchdb.lab_manager lm ON lm.lab_id = l.lab_id
    WHERE lm.professor_id = $1 ORDER BY l.lab_id`, [professorId]);

// Each form parser returns validated values in the order used by its SQL parameters.
function labFields(body) {
  return [requiredText(body.name, 'a lab name'), requiredText(body.department_name, 'a department'),
    requiredText(body.location, 'a location'), optionalText(body.website, 'website'),
    optionalText(body.description, 'description')];
}

prof.get('/labs', async (req, res) => {
  const labs = await managedLabs(req.prof.professor_id);
  for (const lab of labs) {
    lab.professors = await query(`SELECT p.name FROM researchdb.lab_manager lm
      JOIN researchdb.professor p ON p.professor_id = lm.professor_id WHERE lm.lab_id = $1 ORDER BY p.name`, [lab.lab_id]);
    lab.projects = await query('SELECT project_title FROM researchdb.research_project WHERE lab_id = $1 ORDER BY project_id', [lab.lab_id]);
  }
  res.render('prof/labs', { tab: 'labs', labs });
});

prof.get('/labs/new', (req, res) => {
  res.render('prof/create', {
    tab: 'labs', recordType: 'Lab', action: '/labs', fields: 'lab-fields',
    values: { lab: { department_name: req.prof.department_name } },
  });
});

prof.post('/labs', post(() => '/labs/new', async (req, res, b) => {
  // Create the management record with the lab so it immediately appears in My Labs.
  const [{ lab_id }] = await query(`
    WITH created AS (
      INSERT INTO researchdb.research_lab (name, department_name, location, website, description)
      VALUES ($1, $2, $3, $4, $5) RETURNING lab_id
    )
    INSERT INTO researchdb.lab_manager (professor_id, lab_id)
    SELECT $6, lab_id FROM created RETURNING lab_id`, [...labFields(b), req.prof.professor_id]);
  res.redirect(303, `${res.locals.base}/labs#lab-${lab_id}`);
}));

prof.post('/labs/:lab', post(() => '/labs', async (req, res, b) => {
  const labId = recordId(req.params.lab, 'Lab');
  requireRow(await query(`UPDATE researchdb.research_lab l SET name = $2, department_name = $3, location = $4,
    website = $5, description = $6 WHERE l.lab_id = $1
    AND EXISTS (SELECT 1 FROM researchdb.lab_manager WHERE lab_id = l.lab_id AND professor_id = $7)
    RETURNING l.lab_id`,
    [labId, ...labFields(b), req.prof.professor_id]), 'Lab');
  res.redirect(303, `${res.locals.base}/labs`);
}));

// Projects & Openings
const ledProjects = professorId => query(`SELECT p.* FROM researchdb.research_project p
  JOIN researchdb.project_lead pl ON pl.project_id = p.project_id
  WHERE pl.professor_id = $1 ORDER BY p.project_id`, [professorId]);

prof.get('/projects', async (req, res) => {
  const projects = await ledProjects(req.prof.professor_id);
  for (const p of projects) {
    p.openings = await query('SELECT opening_id, opening_title FROM researchdb.research_opening WHERE project_id = $1 ORDER BY opening_id', [p.project_id]);
  }
  // Opening links can select their project without depending on the order of the sidebar.
  const projectId = req.query.project === undefined ? null : recordId(req.query.project, 'Project');
  const openingId = req.query.opening === undefined ? null : recordId(req.query.opening, 'Opening');
  let project = projects[0];
  if (projectId) {
    project = projects.find(p => String(p.project_id) === projectId);
  } else if (openingId) {
    project = projects.find(p => p.openings.some(o => String(o.opening_id) === openingId));
  }
  if (!project && (projectId || openingId)) throw new InputError(openingId ? 'Opening not found.' : 'Project not found.', 404);
  let leads = '', opening, skills = [], courses = [];
  if (project) {
    leads = (await query(`SELECT string_agg(pr.name, ', ') AS leads FROM researchdb.project_lead pl
      JOIN researchdb.professor pr ON pr.professor_id = pl.professor_id WHERE pl.project_id = $1`, [project.project_id]))[0].leads;
    const selected = openingId ? project.openings.find(o => String(o.opening_id) === openingId) : project.openings[0];
    if (openingId && !selected) throw new InputError('Opening not found.', 404);
    if (selected) {
      const oid = selected.opening_id;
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

function projectFields(b) {
  const start = dateField(b.start_date, 'start date');
  const end = dateField(b.end_date, 'end date', { optional: true });
  if (end !== null && end <= start) throw new InputError('The end date must be after the start date.');
  return [requiredText(b.project_title, 'a project title'), recordId(b.lab_id, 'lab', 400), start,
    end, choice(b.project_status, projectStatuses, 'project status'), optionalText(b.description, 'description')];
}

prof.get('/projects/new', async (req, res) => {
  const labs = await managedLabs(req.prof.professor_id);
  const researchAreas = await query('SELECT area_name FROM researchdb.research_area ORDER BY area_name');
  res.render('prof/create', {
    tab: 'projects', recordType: 'Project', action: '/projects', fields: 'project-fields',
    values: { project: { project_status: 'planned' }, labs, leads: undefined, researchAreas },
    prerequisite: labs.length ? null : { message: 'Create a lab before adding a project.', path: '/labs/new', label: 'New Lab' },
  });
});

prof.post('/projects', post(() => '/projects/new', async (req, res, b) => {
  const values = projectFields(b);
  const professorId = req.prof.professor_id;
  const researchAreas = [...new Set([].concat(b.area_name ?? []).map(area => requiredText(area, 'a research area')))];
  const projectId = await db.transaction(async tx => {
    // Save the project, its lead, and any area links together.
    const { rows: [project] } = await tx.query(`
      INSERT INTO researchdb.research_project (project_title, lab_id, start_date, end_date, project_status, description)
      SELECT $1, lab_id, $3, $4, $5, $6 FROM researchdb.lab_manager
      WHERE lab_id = $2 AND professor_id = $7 RETURNING project_id`, [...values, professorId]);
    if (!project) throw new InputError('Select a lab you manage.');
    await tx.query('INSERT INTO researchdb.project_lead (professor_id, project_id) VALUES ($1, $2)',
      [professorId, project.project_id]);
    for (const area of researchAreas) {
      await tx.query('INSERT INTO researchdb.project_research_area (project_id, area_name) VALUES ($1, $2)',
        [project.project_id, area]);
    }
    return project.project_id;
  });
  res.redirect(303, `${res.locals.base}/projects?project=${projectId}`);
}));

prof.post('/projects/:pid', post(req => `/projects?project=${encodeURIComponent(req.params.pid)}`, async (req, res, b) => {
  const projectId = recordId(req.params.pid, 'Project');
  requireRow(await query(`
    UPDATE researchdb.research_project p SET project_title = $2, lab_id = $3, start_date = $4,
      end_date = $5, project_status = $6, description = $7 WHERE p.project_id = $1
    AND EXISTS (SELECT 1 FROM researchdb.project_lead WHERE project_id = p.project_id AND professor_id = $8)
    RETURNING p.project_id`,
    [projectId, ...projectFields(b), req.prof.professor_id]), 'Project');
  res.redirect(303, `${res.locals.base}/projects?project=${projectId}`);
}));

const openingEditor = req => `/projects?opening=${encodeURIComponent(req.params.oid)}`;

function openingFields(b) {
  return [choice(b.opening_status, openingStatuses, 'opening status'), requiredText(b.opening_title, 'an opening title'),
    requiredText(b.description, 'a description'),
    numberField(b.no_of_positions, 'number of positions', { min: 1, max: 2147483647, integer: true }),
    numberField(b.hours_per_week, 'hours per week', { min: 0.01, max: 168 }),
    choice(b.work_mode, workModes, 'work mode'), dateField(b.application_deadline, 'application deadline')];
}

prof.get('/openings/new', async (req, res) => {
  const projects = await ledProjects(req.prof.professor_id);
  const projectId = req.query.project === undefined ? null : recordId(req.query.project, 'Project');
  const selected = projectId ? projects.find(p => String(p.project_id) === projectId) : projects[0];
  if (projectId && !selected) throw new InputError('Project not found.', 404);
  res.render('prof/create', {
    tab: 'projects', recordType: 'Opening', action: '/openings', fields: 'opening-fields',
    values: { opening: { project_id: selected?.project_id, opening_status: 'draft', no_of_positions: 1 }, projects },
    prerequisite: projects.length ? null : { message: 'Create a project before adding an opening.', path: '/projects/new', label: 'New Project' },
  });
});

prof.post('/openings', post(() => '/openings/new', async (req, res, b) => {
  const projectId = recordId(b.project_id, 'project', 400);
  const [opening] = await query(`
    INSERT INTO researchdb.research_opening (project_id, opening_status, opening_title, description,
      no_of_positions, hours_per_week, work_mode, application_deadline)
    SELECT project_id, $2, $3, $4, $5, $6, $7, $8 FROM researchdb.project_lead
    WHERE project_id = $1 AND professor_id = $9 RETURNING opening_id`,
    [projectId, ...openingFields(b), req.prof.professor_id]);
  if (!opening) throw new InputError('Select one of your projects.');
  res.redirect(303, `${res.locals.base}/projects?project=${projectId}&opening=${opening.opening_id}`);
}));

prof.post('/openings/:oid', post(openingEditor, async (req, res, b) => {
  const openingId = recordId(req.params.oid, 'Opening');
  const projectId = recordId(b.project_id, 'project', 400);
  const professorId = req.prof.professor_id;
  const [project] = await query('SELECT 1 FROM researchdb.project_lead WHERE project_id = $1 AND professor_id = $2',
    [projectId, professorId]);
  if (!project) throw new InputError('Select one of your projects.');
  requireRow(await query(`
    UPDATE researchdb.research_opening o SET project_id = $2, opening_status = $3, opening_title = $4,
      description = $5, no_of_positions = $6, hours_per_week = $7, work_mode = $8, application_deadline = $9
    WHERE o.opening_id = $1
    AND EXISTS (SELECT 1 FROM researchdb.project_lead WHERE project_id = o.project_id AND professor_id = $10)
    RETURNING o.opening_id`,
    [openingId, projectId, ...openingFields(b), professorId]), 'Opening');
  res.redirect(303, `${res.locals.base}/projects?project=${projectId}&opening=${openingId}`);
}));

// Check project leadership before reading an opening. Editors also lock the row
// while replacing its requirements so concurrent edits cannot interleave.
async function professorOpening(database, openingId, professorId, { lock = false } = {}) {
  const result = await database.query(`
    SELECT o.opening_title FROM researchdb.research_opening o
    JOIN researchdb.project_lead l ON l.project_id = o.project_id
    WHERE o.opening_id = $1 AND l.professor_id = $2
    ${lock ? 'FOR UPDATE OF o' : ''}`, [openingId, professorId]);
  return requireRow(result.rows, 'Opening');
}

prof.post('/openings/:oid/skills', post(openingEditor, async (req, res, b) => {
  const openingId = recordId(req.params.oid, 'Opening');
  const skills = formRows(b, ['skill_name', 'requirement_type', 'min_proficiency'], 'skill requirement');
  if (!skills.length) throw new InputError('Submit the skill requirements form.');
  await db.transaction(async tx => {
    await professorOpening(tx, openingId, req.prof.professor_id, { lock: true });
    await tx.query('DELETE FROM researchdb.required_skill WHERE opening_id = $1', [openingId]);
    for (const [skill, type, proficiency] of skills) {
      if (optionalText(skill, 'skill')) {
        await tx.query('INSERT INTO researchdb.required_skill VALUES ($1, $2, $3, $4)',
          [openingId, skill, choice(type, requirementTypes, 'requirement type'),
            numberField(proficiency, 'minimum proficiency', { min: 1, max: 5, integer: true })]);
      }
    }
  });
  res.redirect(303, res.locals.base + openingEditor(req));
}));

prof.post('/openings/:oid/courses', post(openingEditor, async (req, res, b) => {
  const openingId = recordId(req.params.oid, 'Opening');
  const courses = formRows(b, ['course_code', 'requirement_type'], 'course requirement');
  if (!courses.length) throw new InputError('Submit the course requirements form.');
  await db.transaction(async tx => {
    await professorOpening(tx, openingId, req.prof.professor_id, { lock: true });
    await tx.query('DELETE FROM researchdb.required_course WHERE opening_id = $1', [openingId]);
    for (const [course, type] of courses) {
      if (optionalText(course, 'course')) {
        await tx.query('INSERT INTO researchdb.required_course VALUES ($1, $2, $3)',
          [openingId, course, choice(type, requirementTypes, 'requirement type')]);
      }
    }
  });
  res.redirect(303, res.locals.base + openingEditor(req));
}));

// application review is scoped to openings on the selected professor's projects.
prof.get('/applications', async (req, res) => {
  const openingId = req.query.opening === undefined ? null : recordId(req.query.opening, 'Opening');
  const opening = openingId ? await professorOpening(db, openingId, req.prof.professor_id) : null;
  const rows = await applicantReview(req.prof.professor_id, openingId);
  res.render('prof/applications', { tab: 'applications', rows, opening, openingId });
});

const reviewPage = req => typeof req.query.opening === 'string'
  ? `/applications?opening=${encodeURIComponent(req.query.opening)}` : '/applications';

prof.post('/applications/:aid', post(reviewPage, async (req, res, b) => {
  const applicationId = recordId(req.params.aid, 'Application');
  if (req.query.opening !== undefined) {
    await professorOpening(db, recordId(req.query.opening, 'Opening'), req.prof.professor_id);
  }
  requireRow(await query(`
    UPDATE researchdb.application a SET status = $2
    FROM researchdb.research_opening o
    JOIN researchdb.project_lead l ON l.project_id = o.project_id
    WHERE a.application_id = $1 AND o.opening_id = a.opening_id AND l.professor_id = $3
    RETURNING a.application_id`,
    [applicationId, choice(b.status, Object.keys(statusLabels), 'application status'), req.prof.professor_id]),
    'Application');
  res.redirect(303, res.locals.base + reviewPage(req));
}));

// finding students
prof.get('/students', async (req, res) => {
  const f = {
    skill: optionalText(req.query.skill, 'skill'), course: optionalText(req.query.course, 'course'),
    area: optionalText(req.query.area, 'research area'), major: optionalText(req.query.major, 'major'),
    year: optionalText(req.query.year, 'academic year'), hours: hoursFilter(req.query.hours, 'minimum weekly hours'),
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
  // Matches are sorted highest first, so the first score per student is their best.
  const bestScores = new Map();
  for (const { student_pid, match_percent } of await professorMatches(req.prof.professor_id)) {
    if (match_percent !== null && !bestScores.has(student_pid)) bestScores.set(student_pid, match_percent);
  }
  for (const student of students) student.match_percent = bestScores.get(student.student_pid) ?? null;
  res.render('prof/students', {
    tab: 'students', f, students,
    allSkills: await query('SELECT name FROM researchdb.skill ORDER BY name'),
    allCourses: await query('SELECT course_code FROM researchdb.course ORDER BY course_code'),
    allAreas: await query('SELECT area_name FROM researchdb.research_area ORDER BY area_name'),
    allMajors: await query('SELECT DISTINCT major FROM researchdb.student_major ORDER BY major'),
    allYears: await query('SELECT DISTINCT academic_year FROM researchdb.student ORDER BY academic_year'),
  });
});

app.use((req, res) => {
  res.status(404).render('error', { tab: '', message: 'Page not found.' });
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const safe = publicError(error);
  const requestErrors = {
    400: 'The request could not be read. Check the form and try again.',
    413: 'The form is too large to submit.',
    415: 'The form uses an unsupported format.',
  };
  const status = safe?.status ?? (requestErrors[error.status] ? error.status : 500);
  if (status === 500) console.error(error);
  res.status(status).render('error', {
    tab: '', message: safe?.message ?? requestErrors[status] ?? 'Something went wrong. Please try again.',
  });
});

// Importing the app for tests does not open a listening socket.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(Number(process.env.PORT) || 3000);
}
