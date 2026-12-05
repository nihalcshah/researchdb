// Exercises the demo and live Express routes, using disposable database fixtures.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import { app } from '../server.js';
import { db, query } from '../db.js';
import { createLiveApp } from '../live-server.js';

const server = createServer(app);
const alex = '/student/demo-alex';
const blair = '/student/demo-blair';
const casey = '/student/demo-casey';
const prof = '/prof/demo-prof-1';
const pythonTitle = 'Demo Python Research Assistant';
const sqlTitle = 'Demo SQL Research Assistant';
const blairStatement = 'Interested in <distributed systems>.\nI can contribute.';
const seed = readFileSync(new URL('../../seed.sql', import.meta.url), 'utf8');
let dates;

// Send real HTTP messages through the Node parser and Express without binding a port.
function request(path, { method = 'GET', form, headers = {}, httpServer = server } = {}) {
  const chunks = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  socket.setTimeout = () => socket;
  const body = new URLSearchParams(form).toString();
  const fields = { Host: 'localhost', Connection: 'close', ...headers };
  if (form) {
    fields['Content-Type'] = 'application/x-www-form-urlencoded';
    fields['Content-Length'] = Buffer.byteLength(body);
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Timed out waiting for ${method} ${path}`));
    }, 5000);
    socket.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    socket.once('finish', () => {
      clearTimeout(timeout);
      const raw = Buffer.concat(chunks).toString();
      const endOfHeaders = raw.indexOf('\r\n\r\n');
      const [statusLine, ...lines] = raw.slice(0, endOfHeaders).split('\r\n');
      const responseHeaders = new Headers();
      for (const line of lines) {
        const colon = line.indexOf(':');
        responseHeaders.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      socket.destroy();
      resolve({ status: Number(statusLine.split(' ')[1]), headers: responseHeaders, html: raw.slice(endOfHeaders + 4) });
    });
    httpServer.emit('connection', socket);
    const headersText = Object.entries(fields).map(([name, value]) => `${name}: ${value}\r\n`).join('');
    socket.push(`${method} ${path} HTTP/1.1\r\n${headersText}\r\n${body}`);
  });
}

test('the live workspace serves only the signed-in application flow', async () => {
  const config = { supabaseUrl: 'https://researchdb.example.invalid', publishableKey: 'sb_publishable_example' };
  assert.throws(() => createLiveApp({ ...config, publishableKey: 'sb_secret_example' }), /publishable/);
  const httpServer = createServer(createLiveApp(config));
  const page = await request('/', { httpServer });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.html, /data-publishable-key="sb_publishable_example"/);
  assert.match(page.html, /id="sign-in"/);
  assert.match(page.html, /id="reset-password"/);
  assert.match(page.html, /id="set-password"[^>]*hidden/);
  assert.equal((await request('/vendor/supabase.js', { httpServer })).status, 200);
  assert.match(page.html, /id="student-applications" hidden/);
  assert.match(page.html, /id="professor-applications" hidden/);
  assert.equal((await request(alex, { httpServer })).status, 404);
});

const post = (path, form, headers) => request(path, { method: 'POST', form, headers });
const listing = (path, fields) => request(path + '?' + new URLSearchParams(fields));
const profile = overrides => ({
  name: 'Alex Demo',
  academic_year: 'Junior',
  weekly_available_hours: '15',
  email: 'alex@example.invalid',
  previous_experience: 'Fictional Python coursework',
  majors: 'Computer Science',
  minors: 'Mathematics',
  ...overrides,
});
const skillRows = (...rows) => rows.flatMap(([skill, type, min]) => [
  ['skill_name', skill], ['requirement_type', type], ['min_proficiency', min],
]);
const courseRows = (...rows) => rows.flatMap(([course, type]) => [
  ['course_code', course], ['requirement_type', type],
]);
const labForm = overrides => ({
  name: 'Demo Research Lab',
  department_name: 'Computer Science',
  location: 'Demo building',
  description: 'Entirely fictional',
  ...overrides,
});
const projectForm = overrides => ({
  project_title: 'Demo Qualification Matching',
  lab_id: '1',
  project_status: 'active',
  start_date: '2026-09-01',
  end_date: '',
  description: 'Fictional project',
  ...overrides,
});
const openingForm = overrides => ({
  project_id: '1',
  opening_title: pythonTitle,
  opening_status: 'open',
  description: 'Fictional position',
  no_of_positions: '2',
  hours_per_week: '10',
  work_mode: 'Hybrid',
  application_deadline: dates.future,
  ...overrides,
});

function redirect(response, path) {
  assert.equal(response.status, 303, response.html);
  assert.equal(response.headers.get('location'), path);
}

async function formError(response, path, message) {
  assert.equal(response.status, 303, response.html);
  const target = new URL(response.headers.get('location'), 'http://localhost');
  assert.equal(target.origin + target.pathname, 'http://localhost' + path);
  assert.match(target.searchParams.get('error'), message);
  assert.doesNotMatch(target.searchParams.get('error'), /constraint|SQLSTATE|researchdb\./i);
  const page = await request(target.pathname + target.search);
  assert.equal(page.status, 200);
  assert.match(page.html, message);
}

async function assertUnavailable(path, status, message) {
  for (const response of [
    await request(path), await post(path, { statement_of_interest: 'Interested in this opening' }),
  ]) {
    assert.equal(response.status, status, response.html);
    assert.match(response.html, message);
    assert.doesNotMatch(response.html, /Submit Application|SQLSTATE|invalid input syntax/);
  }
}

beforeEach(async () => {
  // Reset the disposable database so each scenario starts with the same demo records.
  await db.exec(`TRUNCATE researchdb.student, researchdb.professor, researchdb.research_area,
    researchdb.skill, researchdb.course, researchdb.research_lab RESTART IDENTITY CASCADE`);
  await db.exec(seed);
  // Keep live tests repeatable as the real date advances beyond the demo fixture's deadline.
  [dates] = await query(`SELECT (CURRENT_DATE - 1)::text AS yesterday, CURRENT_DATE::text AS today,
    (CURRENT_DATE + 30)::text AS future`);
  await query('UPDATE researchdb.research_opening SET application_deadline = $1', [dates.future]);
});

after(async () => {
  await db.close();
});

async function followLinks(paths, include = () => true) {
  for (const path of paths) {
    const response = await request(path);
    assert.equal(response.status, 200, `${path}: ${response.html}`);
    for (const [, href] of response.html.matchAll(/href="(\/[^"]*)"/g)) {
      const target = href.replaceAll('&amp;', '&').split('#')[0];
      if (include(target)) paths.add(target);
    }
  }
}

test('all pages and internal links render, including CSS and empty lists', async () => {
  const paths = new Set([
    '/', '/style.css', alex, alex + '/profile', alex + '/openings', alex + '/applications',
    alex + '/openings/1', alex + '/openings/2', blair + '/applications', prof,
    prof + '/labs', prof + '/projects', prof + '/students', prof + '/applications',
    prof + '/applications?opening=2', prof + '/projects?opening=2',
  ]);
  await followLinks(paths);
  assert.ok(paths.has(prof + '/applications?opening=1'));
  assert.ok(paths.has(prof + '/projects?project=1&opening=2'));
  assert.match((await request(blair + '/applications')).html, /haven’t submitted/);
  assert.match((await request(prof + '/applications?opening=2')).html, /No applications to review/);
  assert.match((await request(prof + '/projects?opening=2')).html, /name="opening_title" required value="Demo SQL/);
});

test('opening filters apply text, department, area, max hours, and work mode', async () => {
  for (const [fields, hasPython, hasSql] of [
    [{ q: 'pYtHoN' }, true, false],
    [{ department: 'Computer Science', area: 'AI' }, true, true],
    [{ department: 'Unknown' }, false, false],
    [{ area: 'Data Systems' }, false, false],
    [{ max_hours: '8', work_mode: 'Remote' }, false, true],
    [{ work_mode: 'Hybrid' }, true, false],
    [{ max_hours: '0' }, false, false],
  ]) {
    const response = await listing(alex + '/openings', fields);
    assert.equal(response.status, 200);
    assert.equal(response.html.includes(pythonTitle), hasPython, JSON.stringify(fields));
    assert.equal(response.html.includes(sqlTitle), hasSql, JSON.stringify(fields));
    if (fields.max_hours === '0') assert.match(response.html, /value="0"/);
  }
  for (const path of ['/openings?max_hours=NaN', '/openings?max_hours=-1', '/openings?max_hours=8&max_hours=9',
    '/openings?work_mode=Unknown']) {
    assert.equal((await request(alex + path)).status, 400, path);
  }
});

test('student search filters apply independently and in combination', async () => {
  for (const [fields, expected] of [
    [{ skill: 'Python' }, ['Alex', 'Blair', 'Casey']],
    [{ course: 'CS 4604' }, ['Casey']],
    [{ area: 'AI' }, ['Alex', 'Blair']],
    [{ major: 'Computer Science' }, ['Alex', 'Blair', 'Casey']],
    [{ year: 'Sophomore' }, ['Blair']],
    [{ hours: '15' }, ['Alex', 'Casey']],
    [{ skill: 'SQL', course: 'CS 3114', area: 'AI', major: 'Computer Science', year: 'Junior', hours: '15' }, ['Alex']],
    [{ year: 'Senior', hours: '25' }, []],
  ]) {
    const response = await listing(prof + '/students', fields);
    assert.equal(response.status, 200);
    const shown = [...response.html.matchAll(/<td>(\w+) Demo<\/td>/g)].map(match => match[1]);
    assert.deepEqual(shown, expected, JSON.stringify(fields));
  }
  for (const value of ['garbage', 'NaN', 'Infinity', '-1', '0x100']) {
    const invalid = await listing(prof + '/students', { hours: value });
    assert.equal(invalid.status, 400);
    assert.match(invalid.html, /minimum weekly hours/);
    assert.doesNotMatch(invalid.html, /invalid input syntax|SQLSTATE/);
  }
});

test('score, eligibility, and missing qualifications are separate on both student pages', async () => {
  for (const path of [alex, alex + '/openings']) {
    const { html, status } = await request(path);
    assert.equal(status, 200);
    assert.match(html, /Qualification match<\/strong> 100%/);
    assert.match(html, /Qualification match<\/strong> 0%/);
    assert.match(html, /Eligibility<\/strong> Eligible/);
    assert.match(html, /Eligibility<\/strong> Ineligible/);
    assert.match(html, /Missing required<\/strong> SQL/);
    assert.match(html, /Missing preferred<\/strong> CS 4604/);
  }
  const { html } = await request(blair);
  assert.match(html, /available hours below requirement/);
  assert.match(html, /Qualification match<\/strong> 40%/);
  assert.match(html, /Missing required<\/strong> Python/);
});

test('profile updates refresh scores and invalid edits roll back the entire profile', async () => {
  const fields = Object.entries(profile({
    name: ' Alex Updated ', email: ' ALEX@example.invalid ', majors: 'Computer Science, Statistics, Computer Science',
    weekly_available_hours: '4.5', previous_experience: 'New experience',
  }));
  const body = fields.concat([
    ['skill_name', 'Python'], ['proficiency_level', '4'], ['years_of_experience', '2.5'],
    ['skill_name', 'SQL'], ['proficiency_level', '4'], ['years_of_experience', '1'],
    ['skill_name', ''], ['proficiency_level', ''], ['years_of_experience', ''],
    ['area_name', 'AI'], ['interest_level', '4'],
    ['area_name', 'Data Systems'], ['interest_level', '3'],
    ['course_code', 'CS 3114'], ['semester', 'Fall 2025'], ['grade', 'A'],
    ['course_code', 'CS 4604'], ['semester', 'Fall 2026'], ['grade', 'F'],
  ]);
  redirect(await post(alex + '/profile', body), alex + '/profile');
  const saved = await request(alex + '/profile');
  for (const content of ['Alex Updated', 'alex@example.invalid', 'Statistics', '4.5', 'New experience',
    'value="F"', 'value="2.5"', 'Data Systems', 'Fall 2026']) assert.ok(saved.html.includes(content), content);
  const { html } = await request(alex + '/openings?q=SQL');
  assert.match(html, /Qualification match<\/strong> 100%/);
  assert.match(html, /Ineligible \(available hours below requirement\)/);
  assert.match(html, /Missing required<\/strong> None/);
  assert.match(html, /Missing preferred<\/strong> None/);

  await formError(await post(alex + '/profile', profile({ weekly_available_hours: '169' })), alex + '/profile', /weekly available hours/);
  await formError(await post(alex + '/profile', profile({ name: ' \t ', email: 'different@example.invalid' })), alex + '/profile', /your name/);
  await formError(await post(alex + '/profile', profile({ email: 'blair@example.invalid' })), alex + '/profile', /entry .* already exists/);
  await formError(await post(alex + '/profile', profile({ skill_name: 'SQL', previous_experience: 'Must not save' })),
    alex + '/profile', /Complete each skill row/);
  const invalidCourse = Object.entries(profile({ name: 'Must not save' }))
    .concat([['course_code', 'NO SUCH COURSE'], ['semester', 'Fall'], ['grade', 'A']]);
  await formError(await post(alex + '/profile', invalidCourse), alex + '/profile', /selected item does not exist/);
  const unchanged = await request(alex + '/profile');
  assert.match(unchanged.html, /Alex Updated/);
  assert.match(unchanged.html, /value="F"/);
  assert.doesNotMatch(unchanged.html, /Must not save/);
  redirect(await post(alex + '/profile', body.map(([key, value]) => [key, key === 'weekly_available_hours' ? '15' : value])),
    alex + '/profile');
  assert.match((await request(alex + '/openings?q=SQL')).html, /Eligibility<\/strong> Eligible/);
});

test('lab, project and opening editors validate and retain the selected opening', async () => {
  const labPath = prof + '/labs';
  redirect(await post(labPath + '/1', labForm({ name: 'Updated Research Lab', website: 'https://example.invalid' })), labPath);
  assert.match((await request(labPath)).html, /Updated Research Lab/);
  await formError(await post(labPath + '/1', labForm({ location: '   ' }), { Referer: 'https://example.invalid/elsewhere' }),
    labPath, /a location/);
  assert.match((await request(alex)).html, /Updated Research Lab/);

  const projectPath = prof + '/projects?project=1';
  redirect(await post(prof + '/projects/1', projectForm({ project_title: 'Updated Matching Project', end_date: '2027-12-01' })),
    projectPath);
  assert.match((await request(projectPath)).html, /Updated Matching Project/);
  for (const [fields, message] of [
    [{ start_date: '2026-02-30' }, /valid start date/],
    [{ end_date: '2026-09-01' }, /end date must be after/],
    [{ project_status: 'invalid' }, /valid project status/],
    [{ lab_id: '9999' }, /selected item does not exist/],
  ]) {
    await formError(await post(prof + '/projects/1', projectForm(fields)), prof + '/projects', message);
  }
  assert.match((await request(projectPath)).html, /Updated Matching Project/);

  const editorPath = prof + '/projects?project=1&opening=1';
  redirect(await post(prof + '/openings/1', openingForm({
    description: 'Updated description', application_deadline: dates.today, no_of_positions: '3', hours_per_week: '9.5',
  })), editorPath);
  const editor = await request(editorPath);
  assert.match(editor.html, /Updated description/);
  assert.match(editor.html, /value="9\.5"/);
  assert.match(editor.html, /value="3"/);
  for (const [fields, message] of [
    [{ opening_title: '\t' }, /an opening title/],
    [{ no_of_positions: '1.5' }, /whole number/],
    [{ hours_per_week: '0' }, /hours per week/],
    [{ work_mode: 'unknown' }, /valid work mode/],
    [{ project_id: '9999' }, /one of your projects/],
  ]) {
    await formError(await post(prof + '/openings/1', openingForm(fields)), prof + '/projects', message);
  }
  assert.match((await request(editorPath)).html, /Updated description/);
  assert.equal((await request(prof + '/projects?project=9999')).status, 404);
  assert.equal((await request(prof + '/projects?project=1&opening=9999')).status, 404);
  redirect(await post(prof + '/openings/1', openingForm()), editorPath);
});

test('skill and course requirement changes recalculate scores and preserve rows on invalid saves', async () => {
  const openingPath = prof + '/openings/1';
  const editor = prof + '/projects?opening=1';
  const browse = alex + '/openings?q=Python';
  const originalSkills = skillRows(['Python', 'Required', '3'], ['SQL', 'Preferred', '3'], ['', 'Required', '']);
  const tougherSkills = skillRows(['Python', 'Required', '5'], ['SQL', 'Preferred', '3'], ['', 'Required', '']);
  redirect(await post(openingPath + '/skills', tougherSkills, { Referer: 'https://example.invalid' }), editor);
  const skillMatch = await request(browse);
  assert.match(skillMatch.html, /Qualification match<\/strong> 60%/);
  assert.match(skillMatch.html, /Missing required<\/strong> Python/);

  redirect(await post(openingPath + '/courses', courseRows(['CS 3114', 'Required'], ['CS 4604', 'Preferred'])), editor);
  assert.match((await request(browse)).html, /Qualification match<\/strong> 50%/);
  await formError(await post(openingPath + '/skills', skillRows(['Python', 'Required', '6'])),
    prof + '/projects', /minimum proficiency/);
  await formError(await post(openingPath + '/skills', skillRows(['Python', 'Required', '3'], ['Python', 'Preferred', '3'])),
    prof + '/projects', /entry .* already exists/);
  await formError(await post(openingPath + '/courses', courseRows(['CS 3114', 'Other'])),
    prof + '/projects', /valid requirement type/);
  await formError(await post(openingPath + '/courses', courseRows(['UNKNOWN', 'Required'])),
    prof + '/projects', /selected item does not exist/);
  await formError(await post(openingPath + '/courses', { course_code: 'CS 3114' }),
    prof + '/projects', /Complete each course requirement row/);
  await formError(await post(openingPath + '/skills', {}), prof + '/projects', /Submit the skill requirements form/);
  await formError(await post(openingPath + '/courses', {}), prof + '/projects', /Submit the course requirements form/);
  assert.match((await request(browse)).html, /Qualification match<\/strong> 50%/);

  redirect(await post(openingPath + '/skills', skillRows(['Python', 'Required', '5'], ['SQL', 'Required', '3'])), editor);
  redirect(await post(openingPath + '/courses', courseRows(['CS 3114', 'Required'])), editor);
  assert.match((await request(browse)).html, /Qualification match<\/strong> 66\.7%/);

  redirect(await post(openingPath + '/skills', skillRows(['', 'Required', ''])), editor);
  redirect(await post(openingPath + '/courses', courseRows(['', 'Required'])), editor);
  const noCriteria = await request(browse);
  assert.match(noCriteria.html, /Qualification match<\/strong> No criteria/);
  assert.match(noCriteria.html, /Eligibility<\/strong> Eligible/);
  redirect(await post(openingPath + '/skills', originalSkills), editor);
  redirect(await post(openingPath + '/courses', courseRows(['CS 3114', 'Required'])), editor);
  assert.match((await request(browse)).html, /Qualification match<\/strong> 100%/);
});

test('application GET and POST enforce opening and project availability and the inclusive deadline', async () => {
  const path = blair + '/openings/1';
  for (const invalidId of ['9999', 'invalid', '9223372036854775808']) {
    await assertUnavailable(blair + '/openings/' + invalidId, 404, /Opening not found/);
  }
  for (const openingStatus of ['closed', 'draft', 'filled']) {
    redirect(await post(prof + '/openings/1', openingForm({ opening_status: openingStatus })),
      prof + '/projects?project=1&opening=1');
    await assertUnavailable(path, 409, /no longer accepting applications/);
  }

  redirect(await post(prof + '/openings/1', openingForm({ application_deadline: dates.yesterday })),
    prof + '/projects?project=1&opening=1');
  await assertUnavailable(path, 409, /no longer accepting applications/);
  for (const page of [blair, blair + '/openings']) {
    assert.doesNotMatch((await request(page)).html, /Demo Python Research Assistant/);
  }
  const profDashboard = await request(prof);
  assert.match(profDashboard.html, /<b>1<\/b><span>Accepting applications/);
  assert.match(profDashboard.html, /<td>Expired<\/td>/);
  assert.match((await request(prof + '/applications?opening=1')).html, /Qualification match<\/strong> 100%/);

  redirect(await post(prof + '/openings/1', openingForm({ application_deadline: dates.today })),
    prof + '/projects?project=1&opening=1');
  assert.match((await request(blair + '/openings')).html, /Demo Python Research Assistant/);
  assert.match((await request(path)).html, /<textarea name="statement_of_interest" rows="5" required/);
  for (const projectStatus of ['planned', 'completed', 'cancelled']) {
    redirect(await post(prof + '/projects/1', projectForm({ project_status: projectStatus })), prof + '/projects?project=1');
    await assertUnavailable(path, 409, /no longer accepting applications/);
    assert.match((await request(prof)).html, /<b>0<\/b><span>Accepting applications/);
    assert.match((await request(prof)).html, /<td>Inactive project<\/td>/);
  }
  assert.equal((await query("SELECT 1 FROM researchdb.application WHERE student_pid = 'demo-blair'")).length, 0);
  redirect(await post(prof + '/projects/1', projectForm()), prof + '/projects?project=1');
});

test('application validation rejects blank fields and handles concurrent duplicates without losing a valid application', async () => {
  const path = blair + '/openings/1';
  for (const body of [{}, { statement_of_interest: '' }, { statement_of_interest: '  \t\n  ' },
    [['statement_of_interest', 'first'], ['statement_of_interest', 'second']]]) {
    const response = await post(path, body);
    assert.equal(response.status, 400);
    assert.match(response.html, /a statement of interest/);
    assert.match(response.html, /Back to opening/);
  }
  assert.equal((await query("SELECT 1 FROM researchdb.application WHERE student_pid = 'demo-blair'")).length, 0);

  // Blair is ineligible. Existing rules let students apply regardless of match or eligibility.
  const statement = `  ${blairStatement}  `;
  const responses = await Promise.all([
    post(path, { statement_of_interest: statement }), post(path, { statement_of_interest: statement }),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [303, 409]);
  redirect(responses.find(response => response.status === 303), blair + '/applications');
  assert.match(responses.find(response => response.status === 409).html, /You already applied to this opening/);

  const [saved] = await query("SELECT statement_of_interest, status FROM researchdb.application WHERE student_pid = 'demo-blair'");
  assert.deepEqual(saved, { statement_of_interest: statement.trim(), status: 'submitted' });
  const alreadyApplied = await request(path);
  assert.equal(alreadyApplied.status, 200);
  assert.match(alreadyApplied.html, /You already applied to this opening/);
  assert.doesNotMatch(alreadyApplied.html, /Submit Application/);
  const duplicate = await post(alex + '/openings/1', { statement_of_interest: 'A changed statement' });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.html, /You already applied to this opening/);
  assert.match((await request(blair + '/applications')).html, /Status: <strong>Submitted<\/strong>/);
});

test('professor applicant review shows statements, filters correctly, and updates every status consistently', async () => {
  redirect(await post(blair + '/openings/1', { statement_of_interest: blairStatement }), blair + '/applications');
  redirect(await post(casey + '/openings/2', { statement_of_interest: 'Casey SQL statement' }), casey + '/applications');
  const filtered = await request(prof + '/applications?opening=1');
  assert.equal(filtered.status, 200);
  assert.match(filtered.html, /Applications for Demo Python Research Assistant/);
  assert.match(filtered.html, /Fictional application for demonstration only/);
  assert.match(filtered.html, /Interested in &lt;distributed systems&gt;\.\nI can contribute\./);
  assert.doesNotMatch(filtered.html, /<distributed systems>|Casey SQL statement/);
  assert.match(filtered.html, /Missing required<\/strong> Python/);
  assert.match(filtered.html, /Missing preferred<\/strong> SQL/);
  const all = await request(prof + '/applications');
  assert.equal(all.status, 200);
  assert.match(all.html, /Casey SQL statement/);
  assert.match(all.html, /Demo SQL Research Assistant/);
  assert.equal((await request(prof + '/applications?opening=9999')).status, 404);

  const [application] = await query("SELECT application_id FROM researchdb.application WHERE student_pid = 'demo-blair'");
  const edit = prof + '/applications/' + application.application_id + '?opening=1';
  const review = prof + '/applications?opening=1';
  for (const [key, label] of [
    ['under_review', 'Under Review'], ['interview', 'Interview'], ['accepted', 'Accepted'],
    ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn'], ['submitted', 'Submitted'],
  ]) {
    redirect(await post(edit, { status: key }, { Referer: 'https://example.invalid' }), review);
    const reviewer = await request(review);
    assert.match(reviewer.html, new RegExp(`value="${key}" selected>${label}</option>`));
    const student = await request(blair + '/applications');
    assert.match(student.html, new RegExp(`Status: <strong>${label}</strong>`));
    assert.doesNotMatch(student.html, />\s*(?:Accepted\/Rejected|under_review)\s*</);
    if (key === 'interview') assert.match((await request(blair)).html, /<b>1<\/b><span>Interview/);
    if (key === 'accepted') assert.match((await request(blair)).html, /<b>1<\/b><span>Accepted/);
  }
  await formError(await post(edit, { status: 'unknown' }), prof + '/applications', /valid application status/);
  assert.equal((await post(prof + '/applications/9999', { status: 'accepted' })).status, 404);
  assert.match((await request(blair + '/applications')).html, /Status: <strong>Submitted<\/strong>/);
});

test('professor edits and review stay within the selected professor’s labs and projects', async () => {
  await query(`INSERT INTO researchdb.professor
    (professor_id, name, email, recruiting_status, department_name)
    VALUES ('demo-prof-2', 'Second Professor', 'second@example.invalid', 'recruiting', 'Computer Science')`);
  const other = '/prof/demo-prof-2';
  const [lab] = await query(`INSERT INTO researchdb.research_lab (name, location, department_name)
    VALUES ('Second Lab', 'Another building', 'Computer Science') RETURNING lab_id`);
  const [project] = await query(`INSERT INTO researchdb.research_project (project_title, start_date, project_status, lab_id)
    VALUES ('Second Project', CURRENT_DATE, 'active', $1) RETURNING project_id`, [lab.lab_id]);
  const [opening] = await query(`INSERT INTO researchdb.research_opening
    (opening_title, description, opening_status, work_mode, no_of_positions, hours_per_week, application_deadline, project_id)
    VALUES ('Second Opening', 'Another position', 'open', 'Remote', 1, 8, $2, $1) RETURNING opening_id`,
  [project.project_id, dates.future]);
  await query("INSERT INTO researchdb.lab_manager VALUES ('demo-prof-2', $1)", [lab.lab_id]);
  await query("INSERT INTO researchdb.project_lead VALUES ('demo-prof-2', $1)", [project.project_id]);
  redirect(await post(blair + '/openings/' + opening.opening_id, { statement_of_interest: 'Only shown with Second Opening' }),
    blair + '/applications');
  const [application] = await query('SELECT application_id FROM researchdb.application WHERE opening_id = $1', [opening.opening_id]);

  assert.match((await request(other + '/labs')).html, /Second Lab/);
  assert.match((await request(other + '/applications')).html, /Only shown with Second Opening/);
  assert.doesNotMatch((await request(prof + '/applications')).html, /Only shown with Second Opening/);
  assert.equal((await request(prof + '/applications?opening=' + opening.opening_id)).status, 404);
  assert.equal((await request(prof + '/projects?opening=' + opening.opening_id)).status, 404);
  for (const [path, form] of [
    ['/labs/' + lab.lab_id, labForm()],
    ['/projects/' + project.project_id, projectForm()],
    ['/openings/' + opening.opening_id, openingForm()],
    ['/openings/' + opening.opening_id + '/skills', skillRows(['Python', 'Required', '3'])],
    ['/openings/' + opening.opening_id + '/courses', courseRows(['CS 3114', 'Required'])],
    ['/applications/' + application.application_id, { status: 'accepted' }],
  ]) {
    assert.equal((await post(prof + path, form)).status, 404, path);
  }
  await formError(await post(prof + '/openings/1', openingForm({ project_id: String(project.project_id) })),
    prof + '/projects', /one of your projects/);
  assert.deepEqual(await query('SELECT status FROM researchdb.application WHERE application_id = $1',
    [application.application_id]), [{ status: 'submitted' }]);
  assert.match((await request(other + '/projects')).html, /Second Opening/);
});

test('suggested students use student identity even when display names are identical', async () => {
  await query(`INSERT INTO researchdb.student (student_pid, name, email, academic_year, weekly_available_hours)
    VALUES ('same-name', 'Casey Demo', 'same-name@example.invalid', 'Senior', 20)`);
  await query(`INSERT INTO researchdb.student_skill VALUES ('same-name', 'SQL', 3, 5)`);
  const dashboard = await request(prof);
  assert.equal(dashboard.status, 200);
  assert.equal([...dashboard.html.matchAll(/<p class="tight">Casey Demo<\/p>/g)].length, 2);
});

test('invalid paths, malformed requests and server failures return readable errors', async t => {
  for (const path of ['/missing-page', '/student/unknown', '/prof/unknown', prof + '/projects/not-a-page']) {
    const response = await request(path);
    assert.equal(response.status, 404);
    assert.match(response.html, /not found/i);
    assert.doesNotMatch(response.html, /Cannot GET|Express|server\.js/);
  }
  assert.equal((await request('/student/%FF/profile')).status, 400);
  const oversize = await post(blair + '/openings/1', { statement_of_interest: 'x'.repeat(110_000) });
  assert.equal(oversize.status, 413, oversize.html.slice(0, 200));
  assert.match(oversize.html, /form is too large/);

  // Simulate an unexpected database error and verify the public response excludes its details.
  const failure = new Error('driver details and internal SQL');
  t.mock.method(db, 'query', async () => { throw failure; });
  const logged = t.mock.method(console, 'error', () => {});
  const response = await request('/');
  assert.equal(response.status, 500);
  assert.match(response.html, /Something went wrong/);
  assert.doesNotMatch(response.html, /driver details|internal SQL|server\.js/);
  assert.equal(logged.mock.callCount(), 1);
});

test('a professor can create a lab, project, and opening and receive an application', async () => {
  const professorId = 'faculty/river lab';
  const creator = '/prof/' + encodeURIComponent(professorId);
  await query(`INSERT INTO researchdb.professor (professor_id, name, email, recruiting_status, department_name)
    VALUES ($1, 'New Professor', 'new@example.invalid', 'recruiting', 'Engineering')`, [professorId]);
  assert.ok((await request('/')).html.includes(`href="${creator}">New Professor`));

  const labPage = await request(creator + '/labs');
  assert.match(labPage.html, /href="[^"]+\/labs\/new">New Lab/);
  const labCreator = await request(creator + '/labs/new');
  assert.equal(labCreator.status, 200);
  assert.match(labCreator.html, /method="post" action="[^"]+\/labs"/);
  assert.match(labCreator.html, /name="department_name" required value="Engineering"/);

  const noLab = await request(creator + '/projects/new');
  assert.equal(noLab.status, 200);
  assert.match(noLab.html, /Create a lab before adding a project/);
  assert.doesNotMatch(noLab.html, /<form/);
  const noProject = await request(creator + '/openings/new');
  assert.equal(noProject.status, 200);
  assert.match(noProject.html, /Create a project before adding an opening/);
  assert.doesNotMatch(noProject.html, /<form/);

  const lab = await post(creator + '/labs', labForm({
    name: '  New Systems Lab  ', department_name: 'Engineering', location: 'North Campus',
  }));
  assert.equal(lab.status, 303, lab.html);
  const [{ lab_id: labId }] = await query('SELECT lab_id FROM researchdb.lab_manager WHERE professor_id = $1', [professorId]);
  redirect(lab, creator + '/labs#lab-' + labId);
  const labList = await request(creator + '/labs');
  assert.match(labList.html, /New Systems Lab/);
  assert.match(labList.html, /New Professor/);
  assert.ok(labList.html.includes(`action="${creator}/labs/${labId}"`));
  redirect(await post(`${creator}/labs/${labId}`, labForm({ name: 'New Systems Lab', location: 'West Campus' })),
    creator + '/labs');
  assert.match((await request(creator + '/labs')).html, /West Campus/);
  assert.doesNotMatch((await request(prof + '/labs')).html, /New Systems Lab/);

  const projectCreator = await request(creator + '/projects/new');
  assert.equal(projectCreator.status, 200);
  assert.match(projectCreator.html, /value="planned" selected/);
  assert.match(projectCreator.html, /New Systems Lab/);
  assert.match(projectCreator.html, /type="checkbox" name="area_name" value="Data Systems"/);
  assert.doesNotMatch(projectCreator.html, /Demo Research Lab/);

  const project = await post(creator + '/projects', Object.entries(projectForm({
    project_title: 'New Systems Project', lab_id: String(labId), start_date: dates.today,
  })).concat([['area_name', 'AI'], ['area_name', 'Data Systems'], ['area_name', 'Data Systems']]));
  assert.equal(project.status, 303, project.html);
  const [{ project_id: projectId }] = await query('SELECT project_id FROM researchdb.project_lead WHERE professor_id = $1',
    [professorId]);
  redirect(project, creator + '/projects?project=' + projectId);
  const projectEditor = await request(creator + '/projects?project=' + projectId);
  assert.equal(projectEditor.status, 200);
  assert.match(projectEditor.html, /New Systems Project/);
  assert.match(projectEditor.html, /New Professor/);
  assert.ok(projectEditor.html.includes(`action="${creator}/projects/${projectId}"`));
  assert.match(projectEditor.html, new RegExp(`/openings/new\\?project=${projectId}"`));
  redirect(await post(`${creator}/projects/${projectId}`, projectForm({ project_title: 'New Systems Project',
    lab_id: String(labId), start_date: dates.today, description: 'Updated project description' })), creator + '/projects?project=' + projectId);
  assert.match((await request(creator + '/projects?project=' + projectId)).html, /Updated project description/);
  assert.match((await request(creator + '/labs')).html, /New Systems Project/);
  assert.deepEqual(await query('SELECT area_name FROM researchdb.project_research_area WHERE project_id = $1 ORDER BY area_name',
    [projectId]), [{ area_name: 'AI' }, { area_name: 'Data Systems' }]);

  const openingCreator = await request(creator + '/openings/new?project=' + projectId);
  assert.equal(openingCreator.status, 200);
  assert.match(openingCreator.html, /value="draft" selected/);
  assert.match(openingCreator.html, new RegExp(`value="${projectId}" selected>New Systems Project`));
  assert.doesNotMatch(openingCreator.html, /Demo Qualification Matching/);

  const openingData = openingForm({
    project_id: String(projectId), opening_title: 'New Systems Opening', opening_status: 'draft',
  });
  const opening = await post(creator + '/openings', openingData);
  assert.equal(opening.status, 303, opening.html);
  const [{ opening_id: openingId }] = await query('SELECT opening_id FROM researchdb.research_opening WHERE project_id = $1',
    [projectId]);
  const editor = `${creator}/projects?project=${projectId}&opening=${openingId}`;
  redirect(opening, editor);
  await query("INSERT INTO researchdb.skill VALUES ('Data  Auditing', 'Research')");
  await query("INSERT INTO researchdb.course VALUES ('STAT  4994', 'Auditing Methods', 3)");
  const openingEditor = await request(editor);
  assert.equal(openingEditor.status, 200);
  assert.match(openingEditor.html, /Skill Requirements/);
  assert.match(openingEditor.html, /Course Requirements/);
  assert.match(openingEditor.html, /value="Data  Auditing"/);
  assert.match(openingEditor.html, /value="STAT  4994"/);
  assert.match((await request(creator)).html, /New Systems Opening/);
  redirect(await post(creator + '/openings/' + openingId + '/skills', skillRows(['Data  Auditing', 'Required', '4'])),
    creator + '/projects?opening=' + openingId);
  redirect(await post(creator + '/openings/' + openingId + '/courses', courseRows(['STAT  4994', 'Preferred'])),
    creator + '/projects?opening=' + openingId);
  const reloadedEditor = await request(editor);
  assert.match(reloadedEditor.html, /value="Data  Auditing" selected/);
  assert.match(reloadedEditor.html, /value="STAT  4994" selected/);

  const browse = alex + '/openings?area=Data+Systems';
  assert.doesNotMatch((await request(browse)).html, /New Systems Opening/);
  await assertUnavailable(alex + '/openings/' + openingId, 409, /no longer accepting applications/);
  redirect(await post(creator + '/openings/' + openingId, { ...openingData, opening_status: 'open' }), editor);
  const published = await request(browse);
  assert.match(published.html, /New Systems Opening/);
  assert.match(published.html, /Missing required<\/strong> Data  Auditing/);
  assert.match(published.html, /Missing preferred<\/strong> STAT  4994/);
  redirect(await post(alex + '/openings/' + openingId, { statement_of_interest: 'Interested in the new systems project.' }),
    alex + '/applications');
  assert.match((await request(creator + '/applications?opening=' + openingId)).html, /Interested in the new systems project/);
  assert.doesNotMatch((await request(prof + '/applications')).html, /Interested in the new systems project/);
  const [{ application_id: applicationId }] = await query('SELECT application_id FROM researchdb.application WHERE opening_id = $1',
    [openingId]);
  const review = creator + '/applications?opening=' + openingId;
  const updateStatus = `${creator}/applications/${applicationId}?opening=${openingId}`;
  assert.ok((await request(review)).html.includes(`action="${updateStatus}"`));
  redirect(await post(updateStatus, { status: 'interview' }), review);
  assert.match((await request(alex + '/applications')).html, /Status: <strong>Interview<\/strong>/);

  const filteredStudents = await request(creator + '/students?skill=Python&year=Junior');
  assert.equal(filteredStudents.status, 200);
  assert.match(filteredStudents.html, /<td>Alex Demo<\/td>/);
  assert.match(filteredStudents.html, /<td>0%<\/td>/);

  const links = new Set([creator]);
  await followLinks(links, path => path.startsWith(creator));
  for (const path of ['/labs', '/labs/new', '/projects', '/projects/new', `/openings/new?project=${projectId}`,
    '/students', '/applications', `/applications?opening=${openingId}`]) {
    assert.ok(links.has(creator + path), path);
  }
});

test('creation rejects invalid fields, missing associations, and records outside the professor’s scope', async () => {
  const other = '/prof/demo-prof-new';
  await query(`INSERT INTO researchdb.professor (professor_id, name, email, recruiting_status, department_name)
    VALUES ('demo-prof-new', 'New Professor', 'new@example.invalid', 'recruiting', 'Engineering')`);

  await formError(await post(prof + '/labs', labForm({ name: '  ' })), prof + '/labs/new', /a lab name/);
  await formError(await post(prof + '/projects', projectForm({ project_title: 'Invalid Date Project', end_date: '2026-08-01' })),
    prof + '/projects/new', /end date must be after/);
  await formError(await post(other + '/projects', projectForm()), other + '/projects/new', /lab you manage/);
  await formError(await post(prof + '/projects', projectForm({ lab_id: '1000' })), prof + '/projects/new', /lab you manage/);
  await formError(await post(prof + '/projects', Object.entries(projectForm({ project_title: 'Rolled Back Project' }))
    .concat([['area_name', 'AI'], ['area_name', 'Missing Research Area']])), prof + '/projects/new', /selected item does not exist/);
  await formError(await post(prof + '/openings', openingForm({ no_of_positions: '0' })), prof + '/openings/new', /number of positions/);
  await formError(await post(prof + '/openings', openingForm({ application_deadline: 'bad-date' })),
    prof + '/openings/new', /valid application deadline/);
  await formError(await post(prof + '/openings', openingForm({ project_id: '9999' })), prof + '/openings/new', /one of your projects/);
  await formError(await post(other + '/openings', openingForm()), other + '/openings/new', /one of your projects/);
  assert.equal((await request(other + '/openings/new?project=1')).status, 404);

  const [counts] = await query(`SELECT
    (SELECT count(*) FROM researchdb.research_lab) AS labs,
    (SELECT count(*) FROM researchdb.lab_manager) AS managers,
    (SELECT count(*) FROM researchdb.research_project) AS projects,
    (SELECT count(*) FROM researchdb.project_lead) AS leads,
    (SELECT count(*) FROM researchdb.project_research_area) AS areas,
    (SELECT count(*) FROM researchdb.research_opening) AS openings`);
  assert.deepEqual(counts, { labs: 1, managers: 1, projects: 1, leads: 1, areas: 1, openings: 2 });
});

test('one matching query accepts different reference dates and can include expired applications', async () => {
  await query('UPDATE researchdb.research_opening SET application_deadline = $1 WHERE opening_id = 1', [dates.today]);
  const matchesAt = (date, includeUnavailable = false) => query(`
    SELECT opening_title, match_percent, eligible FROM pg_temp.qualification_matches($1, $2)
    WHERE student_pid = $3 ORDER BY opening_id`, [date, includeUnavailable, 'demo-alex']);

  const dueToday = await matchesAt(dates.today);
  assert.deepEqual(dueToday.map(match => match.opening_title), [pythonTitle, sqlTitle]);
  assert.deepEqual(await matchesAt(dates.future), [dueToday[1]]);
  assert.deepEqual(await matchesAt(dates.future, true), dueToday);
});

test('professor matches stay scoped when adjacent bigint opening IDs would round to the same number', async () => {
  const professorId = 'another-faculty-member';
  await query(`INSERT INTO researchdb.professor (professor_id, name, email, recruiting_status, department_name)
    VALUES ($1, 'Another Faculty Member', 'faculty@example.invalid', 'recruiting', 'Engineering')`, [professorId]);
  const [{ project_id: projectId }] = await query(`INSERT INTO researchdb.research_project
    (project_title, start_date, project_status, lab_id) VALUES ('Other Research', CURRENT_DATE, 'active', 1)
    RETURNING project_id`);
  await query('INSERT INTO researchdb.project_lead VALUES ($1, $2)', [professorId, projectId]);

  const ownOpeningId = '9007199254740992';
  const otherOpeningId = '9007199254740993';
  await query(`INSERT INTO researchdb.research_opening
    (opening_id, opening_title, description, opening_status, work_mode, no_of_positions, hours_per_week,
     application_deadline, project_id) OVERRIDING SYSTEM VALUE
    VALUES ($1, 'Own Large ID', 'Research', 'open', 'Remote', 1, 8, $4, $3),
           ($2, 'Other Large ID', 'Research', 'open', 'Remote', 1, 8, $4, 1)`,
  [ownOpeningId, otherOpeningId, projectId, dates.future]);
  await query(`INSERT INTO researchdb.required_skill VALUES
    ($1, 'SQL', 'Required', 4), ($2, 'Python', 'Required', 3)`, [ownOpeningId, otherOpeningId]);

  const base = '/prof/' + professorId;
  const dashboard = await request(base);
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.html, /Own Large ID/);
  assert.doesNotMatch(dashboard.html, /Other Large ID|Alex Demo/);
  const students = await request(base + '/students?year=Junior');
  assert.equal(students.status, 200);
  assert.match(students.html, /<td>Alex Demo<\/td>/);
  assert.match(students.html, /<td>0%<\/td>/);
  assert.doesNotMatch(students.html, /<td>100%<\/td>/);
});

test('Browse filters live metadata and sorts scored, zero-score and unscored openings', async () => {
  await query('UPDATE researchdb.research_opening SET application_deadline = $1 WHERE opening_id = 2', [dates.today]);
  const created = await post(prof + '/openings', openingForm({ opening_title: 'Unscored Posting' }));
  assert.equal(created.status, 303);
  const path = alex + '/openings';

  function titles(page) {
    assert.equal(page.status, 200);
    return [...page.html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(match => match[1]);
  }
  assert.deepEqual(titles(await listing(path, { sort: 'match' })), [pythonTitle, sqlTitle, 'Unscored Posting']);
  assert.deepEqual(titles(await listing(path, { sort: 'deadline' })), [sqlTitle, pythonTitle, 'Unscored Posting']);
  await query('UPDATE researchdb.research_opening SET hours_per_week = 2 WHERE opening_title = $1', ['Unscored Posting']);
  assert.deepEqual(titles(await listing(path, { sort: 'hours' })), ['Unscored Posting', sqlTitle, pythonTitle]);
  const dashboard = await request(alex);
  assert.ok(dashboard.html.indexOf(pythonTitle) < dashboard.html.indexOf(sqlTitle));
  assert.ok(dashboard.html.indexOf(sqlTitle) < dashboard.html.indexOf('Unscored Posting'));

  for (const q of ['mORGAN Demo', 'Demo Qualification Matching', 'Demo Research Lab', 'Fictional position', 'AI']) {
    assert.equal(titles(await listing(path, { q })).length, 3, q);
  }
  assert.deepEqual(titles(await listing(path, {
    department: 'Computer Science', area: 'AI', max_hours: '8', work_mode: 'Remote', sort: 'deadline',
  })), [sqlTitle]);
  assert.deepEqual(titles(await listing(path, { q: 'no such opening' })), []);
  assert.match((await listing(path, { q: 'no such opening' })).html, /No openings match these filters/);
  for (const queryString of ['sort=unknown', 'sort=match&sort=deadline']) {
    assert.equal((await request(path + '?' + queryString)).status, 400);
  }

  const python = await listing(path, { q: 'Python' });
  for (const text of ['Demo Qualification Matching', 'Demo Research Lab', 'Dr. Morgan Demo',
    'Computer Science', 'Research areas:</strong> AI', 'Hybrid', '10 hrs/week', 'Deadline:', 'Already applied',
    'Required qualifications', 'Preferred qualifications', 'Satisfied', 'Minimum proficiency 3/5', 'Grade A']) {
    assert.ok(python.html.includes(text), text);
  }
  const sql = await listing(path, { q: 'SQL' });
  assert.match(sql.html, /Not yet applied/);
  assert.match(sql.html, /\(skill\) — Missing/);
  assert.match(sql.html, /Your proficiency 3\/5/);
  const unscored = await listing(path, { q: 'Unscored' });
  assert.match(unscored.html, /Qualification match<\/strong> No criteria/);
  assert.match(unscored.html, /Eligibility<\/strong> Eligible/);
  assert.doesNotMatch(unscored.html, /Qualification breakdown/);
  await query("UPDATE researchdb.research_project SET project_status = 'completed'");
  assert.match((await request(alex)).html, /No openings are currently accepting applications/);
});

test('profile rows support bulk edits and removals with database-backed options and duplicate validation', async () => {
  await query("INSERT INTO researchdb.skill VALUES ('Research  Methods', 'Research')");
  await query("INSERT INTO researchdb.course VALUES ('STAT  3000', 'Statistics', 3)");
  await query("INSERT INTO researchdb.research_area VALUES ('New  Area', NULL)");
  const path = alex + '/profile';
  const initial = await request(path);
  assert.equal(initial.status, 200);
  assert.match(initial.html, /action="\/student\/demo-alex\/profile"/);
  for (const text of ['Add interest', 'Add skill', 'Add course', 'Remove skill', 'Research  Methods', 'STAT  3000', 'New  Area']) {
    assert.ok(initial.html.includes(text), text);
  }
  const script = await request('/profile.js');
  assert.equal(script.status, 200);
  assert.match(script.html, /row\.remove\(\)/);

  const personal = Object.entries(profile({
    name: 'Alex Student', academic_year: 'Senior', majors: 'Statistics, Computer Science', minors: 'Music, Mathematics',
    previous_experience: 'Field study', weekly_available_hours: '17.5',
  }));
  const interests = [{ area_name: 'AI', interest_level: '4' }, { area_name: 'New  Area', interest_level: '2' }];
  const skills = [
    { skill_name: 'Python', proficiency_level: '5', years_of_experience: '3.5' },
    { skill_name: 'Research  Methods', proficiency_level: '4', years_of_experience: '1' },
  ];
  const courses = [
    { course_code: 'CS 3114', semester: 'Fall', grade: 'B' },
    { course_code: 'STAT  3000', semester: 'Spring', grade: 'Pass' },
  ];
  const form = (...rows) => personal.concat(rows.flatMap(Object.entries));
  redirect(await post(path, form(...interests, ...skills, ...courses)), path);
  const saved = await request(path);
  for (const text of ['Alex Student', 'Senior', 'Computer Science, Statistics', 'Mathematics, Music', '17.5', 'Field study',
    'value="Research  Methods" selected', 'value="STAT  3000" selected', 'value="New  Area" selected', 'value="Pass"']) {
    assert.ok(saved.html.includes(text), text);
  }

  for (const [row, label] of [
    [skills[0], /duplicate entries from your skill list/],
    [courses[0], /duplicate entries from your completed course list/],
    [interests[0], /duplicate entries from your research interest list/],
  ]) {
    await formError(await post(path, form(row, row)), path, label);
  }
  await formError(await post(path, form({ ...skills[0], proficiency_level: '6' })), path, /skill proficiency/);
  await formError(await post(path, form({ ...interests[0], interest_level: '-1' })), path, /interest level/);
  assert.match((await request(path)).html, /value="STAT  3000" selected/);

  redirect(await post(path, form({ ...skills[1], proficiency_level: '2', years_of_experience: '0.5' },
    { ...courses[1], semester: 'Summer', grade: 'A' }, { ...interests[1], interest_level: '5' })), path);
  const edited = await request(path);
  assert.doesNotMatch(edited.html, /value="Python" selected|value="CS 3114" selected|value="AI" selected|value="Pass"/);
  assert.match(edited.html, /value="Summer"/);
  assert.match(edited.html, /value="0\.5"/);
  assert.match(edited.html, /name="interest_level"[^>]*value="5"/);
  redirect(await post(path, profile({ majors: '', minors: '', previous_experience: '' })), path);
  const empty = await request(path);
  assert.doesNotMatch(empty.html, /value="Research  Methods" selected|value="STAT  3000" selected|value="New  Area" selected/);
  assert.match(empty.html, /name="majors"[^>]*value=""/);
  assert.match(empty.html, /name="minors"[^>]*value=""/);
});

test('My Applications filters grouped records, shows dates, and keeps dashboard statistics current', async () => {
  const path = alex + '/applications';
  const submitted = await post(alex + '/openings/2', { statement_of_interest: 'Interested in the SQL opening.' });
  redirect(submitted, path);
  const cookie = submitted.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^researchdb_submitted=\d+$/);
  assert.match(submitted.headers.get('set-cookie'), /Path=\/student\/demo-alex\/applications/);
  const notice = await request(path, { headers: { Cookie: cookie } });
  assert.match(notice.html, /Application submitted for <strong>Demo SQL Research Assistant<\/strong>/);
  assert.match(notice.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
  assert.doesNotMatch((await request(path)).html, /Application submitted for/);
  assert.doesNotMatch((await request(blair + '/applications', { headers: { Cookie: cookie } })).html, /Application submitted for/);

  const [{ application_id: id }] = await query("SELECT application_id FROM researchdb.application WHERE student_pid = 'demo-alex' AND opening_id = 2");
  redirect(await post(prof + '/applications/1', { status: 'interview' }), prof + '/applications');
  redirect(await post(prof + '/applications/' + id, { status: 'accepted' }), prof + '/applications');
  const all = await request(path);
  assert.equal(all.status, 200);
  assert.match(all.html, /Active applications[\s\S]+Demo Python Research Assistant[\s\S]+Status: <strong>Interview/);
  assert.match(all.html, /Completed applications[\s\S]+Demo SQL Research Assistant[\s\S]+Status: <strong>Accepted/);
  assert.match(all.html, /Demo Qualification Matching · <strong>Professors:<\/strong> Dr\. Morgan Demo/);
  assert.match(all.html, /<time datetime="\d{4}-\d{2}-\d{2}">/);
  assert.match(all.html, /href="\/student\/demo-alex\/openings\/1"/);

  const accepted = await listing(path, { status: 'accepted' });
  assert.match(accepted.html, /value="accepted" selected/);
  assert.match(accepted.html, /Clear filter/);
  assert.match(accepted.html, /Completed applications/);
  assert.doesNotMatch(accepted.html, /Demo Python Research Assistant/);
  assert.match((await listing(path, { status: 'withdrawn' })).html, /No applications match this status/);
  assert.equal((await listing(path, { status: 'unknown' })).status, 400);
  assert.equal((await request(path + '?status=accepted&status=interview')).status, 400);

  const dashboard = await request(alex);
  assert.match(dashboard.html, /<b>1<\/b><span>Active/);
  assert.match(dashboard.html, /<b>1<\/b><span>Interview/);
  assert.match(dashboard.html, /<b>1<\/b><span>Accepted/);
  assert.match(dashboard.html, /1 completed/);
  assert.match(dashboard.html, /href="\/student\/demo-alex\/applications">View My Applications/);
  await query("UPDATE researchdb.research_opening SET opening_status = 'closed' WHERE opening_id = 2");
  const archived = await listing(path, { status: 'accepted' });
  assert.match(archived.html, /Demo SQL Research Assistant/);
  assert.doesNotMatch(archived.html, /href="\/student\/demo-alex\/openings\/2"/);
});

test('a professor-created opening follows discovery, profile matching, submission and review through both interfaces', async () => {
  const studentId = 'student/field researcher';
  const base = '/student/' + encodeURIComponent(studentId);
  await query(`INSERT INTO researchdb.student (student_pid, name, email, academic_year, weekly_available_hours)
    VALUES ($1, 'Field Researcher', 'field@example.invalid', 'Senior', 12)`, [studentId]);
  await query("INSERT INTO researchdb.skill VALUES ('Survey Analysis', 'Research')");
  await query("INSERT INTO researchdb.course VALUES ('STAT 4020', 'Survey Practice', 3)");

  const title = 'Field Survey Assistant';
  const create = await post(prof + '/openings', openingForm({ opening_title: title, description: 'Prepare field surveys' }));
  assert.equal(create.status, 303);
  const id = new URL(create.headers.get('location'), 'http://localhost').searchParams.get('opening');
  assert.ok(id);
  const requirementPath = prof + '/projects?opening=' + id;
  redirect(await post(prof + '/openings/' + id + '/skills', skillRows(['Survey Analysis', 'Required', '4'])), requirementPath);
  redirect(await post(prof + '/openings/' + id + '/courses', courseRows(['STAT 4020', 'Preferred'])), requirementPath);

  const browse = () => listing(base + '/openings', { q: title });
  const before = await browse();
  assert.match(before.html, /Field Survey Assistant/);
  assert.match(before.html, /Qualification match<\/strong> 0%/);
  assert.match(before.html, /Eligibility<\/strong> Ineligible/);

  const personal = Object.entries(profile({ name: 'Field Researcher', academic_year: 'Senior', email: 'field@example.invalid',
    weekly_available_hours: '12', majors: 'Statistics', minors: 'Geography' }));
  const skill = Object.entries({ skill_name: 'Survey Analysis', proficiency_level: '4', years_of_experience: '2' });
  redirect(await post(base + '/profile', personal.concat(skill)), base + '/profile');
  const partial = await browse();
  assert.match(partial.html, /Qualification match<\/strong> 66\.7%/);
  assert.match(partial.html, /Eligibility<\/strong> Eligible/);
  assert.match(partial.html, /Missing preferred<\/strong> STAT 4020/);
  const course = Object.entries({ course_code: 'STAT 4020', semester: 'Spring 2026', grade: 'B' });
  redirect(await post(base + '/profile', personal.concat(skill, course)), base + '/profile');
  assert.match((await browse()).html, /Qualification match<\/strong> 100%/);

  const detailsPath = base + '/openings/' + id;
  const details = await request(detailsPath);
  assert.equal(details.status, 200);
  for (const text of ['Prepare field surveys', 'Lab location:', 'Positions:', 'From My Profile',
    'Field Researcher', 'Geography', 'Your proficiency 4/5', '2 years of experience', 'Spring 2026 · Grade B']) {
    assert.ok(details.html.includes(text), text);
  }
  const submission = await post(detailsPath, { statement_of_interest: 'I have experience preparing surveys.' });
  redirect(submission, base + '/applications');
  const receipt = await request(base + '/applications', { headers: { Cookie: submission.headers.get('set-cookie').split(';')[0] } });
  assert.match(receipt.html, /Application submitted for <strong>Field Survey Assistant/);
  assert.match((await browse()).html, /Already applied/);
  assert.match((await request(detailsPath)).html, /You already applied/);

  const professorReview = prof + '/applications?opening=' + id;
  const review = await request(professorReview);
  assert.match(review.html, /Field Researcher/);
  assert.match(review.html, /I have experience preparing surveys/);
  assert.match(review.html, /Qualification match<\/strong> 100%/);
  const [{ application_id: applicationId }] = await query('SELECT application_id FROM researchdb.application WHERE student_pid = $1',
    [studentId]);
  redirect(await post(prof + '/applications/' + applicationId + '?opening=' + id, { status: 'under_review' }), professorReview);
  const filtered = await listing(base + '/applications', { status: 'under_review' });
  assert.match(filtered.html, /Status: <strong>Under Review/);
  await followLinks(new Set([base]), path => path.startsWith(base));
});
