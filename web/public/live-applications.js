// Manages sign-in, application submission, and applicant review in the browser.

import { applicationApi } from './application-api.js';
import { createApplicationSession } from './application-session.js';

const workspace = document.querySelector('[data-supabase-url]');
const status = document.querySelector('#workspace-status');
const error = document.querySelector('#workspace-error');
const signIn = document.querySelector('#sign-in');
const signInButton = signIn.querySelector('button');
const resetPassword = document.querySelector('#reset-password');
const setPassword = document.querySelector('#set-password');
const savePassword = setPassword.querySelector('button');
const signOut = document.querySelector('#sign-out');
const student = document.querySelector('#student-applications');
const professor = document.querySelector('#professor-applications');
const studentList = document.querySelector('#student-application-list');
const professorList = document.querySelector('#professor-application-list');
const form = document.querySelector('#application-form');
const select = document.querySelector('#application-opening');
const openingDetails = document.querySelector('#opening-details');
const openingDescription = document.querySelector('#opening-description');
const openingsEmpty = document.querySelector('#openings-empty');
const submitButton = form.querySelector('button');
// Format timestamps for campus time and keep date-only deadlines on their stored day.
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/New_York' });
const deadline = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
let currentView;

function showError(message = '') {
  error.textContent = message;
  error.hidden = !message;
}

function client(session, signal) {
  const { supabaseUrl, publishableKey } = workspace.dataset;
  return applicationApi({ supabaseUrl, publishableKey, accessToken: session.accessToken, signal });
}

// Use textContent so statements and titles display as text even if they contain markup.
function text(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function renderList(container, applications, forProfessor) {
  const cards = applications.map(application => {
    const card = document.createElement('article');
    card.className = 'box';
    const applied = date.format(new Date(application.applied_at));
    const label = application.status.replaceAll('_', ' ');
    card.append(text('h3', application.opening_title),
      text('p', application.project_title), text('p', `Status ${label} · ${applied}`));
    if (forProfessor) {
      const statement = text('p', application.statement_of_interest);
      statement.className = 'statement';
      card.append(text('h4', application.applicant_name), statement);
    }
    return card;
  });
  container.replaceChildren(...(cards.length ? cards : [text('p', 'No applications yet.')]));
}

function renderStudent(openings, applications) {
  renderList(studentList, applications, false);
  const appliedTo = new Set(applications.map(application => application.opening_id));
  const available = openings.filter(opening => !appliedTo.has(opening.opening_id));
  select.replaceChildren(...available.map(opening => new Option(opening.opening_title, opening.opening_id)));
  select.onchange = () => {
    const opening = available.find(row => row.opening_id === select.value);
    openingDetails.textContent = opening ? `${opening.project_title} · ${opening.work_mode} · ` +
      `${opening.hours_per_week} hours/week · Apply by ${deadline.format(new Date(opening.application_deadline))}` : '';
    openingDescription.textContent = opening?.description ?? '';
  };
  select.onchange();
  openingsEmpty.hidden = available.length > 0;
  form.hidden = available.length === 0;
  student.hidden = false;
}

// Cancel stale requests and clear personal data before loading a new session or role.
async function loadWorkspace(notice = '') {
  currentView?.controller.abort();
  const controller = new AbortController();
  const view = { controller, userId: null };
  currentView = view;
  student.hidden = true;
  professor.hidden = true;
  studentList.replaceChildren();
  professorList.replaceChildren();
  select.replaceChildren();
  select.onchange = null;
  openingDetails.textContent = '';
  openingDescription.textContent = '';
  form.reset();
  submitButton.disabled = false;
  showError();
  status.textContent = notice || 'Checking your session…';
  try {
    const session = await applicationSession.getSession();
    if (controller.signal.aborted) return;
    if (!session?.accessToken || !session.userId) {
      status.textContent = 'Sign in to view applications.';
      return;
    }
    view.userId = session.userId;
    const api = client(session, controller.signal);
    const role = await api.viewer();
    if (controller.signal.aborted) return;
    if (role === 'student') {
      const [openings, applications] = await Promise.all([api.openings(), api.myApplications()]);
      if (controller.signal.aborted) return;
      renderStudent(openings, applications);
    } else if (role === 'professor') {
      const applications = await api.projectApplications();
      if (controller.signal.aborted) return;
      renderList(professorList, applications, true);
      professor.hidden = false;
    } else {
      status.textContent = 'This account has no student or professor profile.';
      return;
    }
    status.textContent = notice;
  } catch (problem) {
    if (controller.signal.aborted) return;
    status.textContent = notice;
    showError(problem.message);
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const view = currentView;
  if (!view?.userId || submitButton.disabled) return;
  const fields = new FormData(form);
  const statement = fields.get('statement').trim();
  if (!statement) {
    showError('Enter a statement of interest.');
    return;
  }
  submitButton.disabled = true;
  showError();
  try {
    const session = await applicationSession.getSession();
    if (view.controller.signal.aborted) return;
    // Check that the account did not change between rendering and submitting the form.
    if (!session?.accessToken || session.userId !== view.userId) {
      await loadWorkspace();
      return;
    }
    await client(session, view.controller.signal).submit(fields.get('opening'), statement);
    if (!view.controller.signal.aborted) await loadWorkspace('Application submitted.');
  } catch (problem) {
    if (!view.controller.signal.aborted) showError(problem.message);
  } finally {
    if (view === currentView) submitButton.disabled = false;
  }
});

// Supabase email invitations and recovery links can open the password setup view.
const linkParams = new URLSearchParams(window.location.hash.slice(1));
const linkType = linkParams.get('type');
let settingPassword = linkParams.has('access_token') && ['invite', 'recovery'].includes(linkType);
const { auth } = window.supabase.createClient(workspace.dataset.supabaseUrl, workspace.dataset.publishableKey);
const applicationSession = createApplicationSession(auth);
let signedInUser;

signIn.addEventListener('submit', async event => {
  event.preventDefault();
  const email = signIn.elements.namedItem('email');
  if (!email.reportValidity()) return;
  showError();
  signInButton.disabled = true;
  resetPassword.disabled = true;
  try {
    const address = email.value.trim();
    const resetting = event.submitter === resetPassword;
    const { error } = resetting
      ? await auth.resetPasswordForEmail(address, { redirectTo: new URL('/', window.location.href).href })
      : await auth.signInWithPassword({ email: address, password: new FormData(signIn).get('password') });
    if (error) throw error;
    if (resetting) status.textContent = 'If you have an account, check your email for a password reset link.';
    else signIn.reset();
  } catch (problem) {
    showError(problem.message);
  } finally {
    signInButton.disabled = false;
    resetPassword.disabled = false;
  }
});

setPassword.addEventListener('submit', async event => {
  event.preventDefault();
  showError();
  savePassword.disabled = true;
  try {
    const { error } = await auth.updateUser({ password: new FormData(setPassword).get('password') });
    if (error) throw error;
    settingPassword = false;
    setPassword.reset();
    setPassword.hidden = true;
    await loadWorkspace('Password saved.');
  } catch (problem) {
    showError(problem.message);
  } finally {
    savePassword.disabled = false;
  }
});

signOut.addEventListener('click', async () => {
  showError();
  signOut.disabled = true;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (error) throw error;
  } catch (problem) {
    showError(problem.message);
  } finally {
    signOut.disabled = false;
  }
});

applicationSession.subscribe((userId, event) => {
  const recovering = event === 'PASSWORD_RECOVERY';
  if (userId === signedInUser && !recovering) return;
  signedInUser = userId;
  settingPassword = userId !== null && (settingPassword || recovering);
  signIn.hidden = userId !== null;
  signOut.hidden = userId === null;
  setPassword.hidden = !settingPassword;
  if (settingPassword) {
    currentView?.controller.abort();
    student.hidden = true;
    professor.hidden = true;
    status.textContent = '';
    showError();
    return;
  }
  // Read the session after Supabase finishes delivering the auth event.
  setTimeout(() => { void loadWorkspace(); }, 0);
});
