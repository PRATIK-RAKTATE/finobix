const select = (id) => document.getElementById(id);
const signIn = select('sign-in');
const signOut = select('sign-out');
const dashboard = select('dashboard');
const login = select('login');
const loginError = select('login-error');
const dashboardError = select('dashboard-error');
const metrics = select('metrics');
const rows = select('user-rows');
const refresh = select('refresh');
const previous = select('previous');
const next = select('next');
const pageStatus = select('page-status');
const mailboxDialog = select('mailbox-dialog');
const mailboxStatus = select('mailbox-status');
const mailboxResults = select('mailbox-results');
const mailboxRows = select('mailbox-rows');

const PAGE_SIZE = 25;
const SESSION_KEY = 'finobix_admin_session';
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
let token = null;
let cursorTrail = [null];
let nextCursor = null;
let loading = false;
let mailboxRequest;

async function api(path, { accessToken, body, method = 'GET', signal } = {}) {
  const response = await fetch('/v1' + path, {
    method,
    signal,
    credentials: 'omit',
    headers: {
      Accept: 'application/json',
      ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.detail || 'The server could not complete the request.'), { status: response.status });
  }
  return payload.data;
}

function message(element, text) {
  element.textContent = text;
  element.hidden = !text;
}

function showSignIn(error = '') {
  token = null;
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* Storage may be blocked. */ }
  if (mailboxDialog.open) mailboxDialog.close();
  cursorTrail = [null];
  nextCursor = null;
  loading = false;
  rows.replaceChildren();
  metrics.hidden = true;
  dashboard.hidden = true;
  signOut.hidden = true;
  signIn.hidden = false;
  login.reset();
  message(loginError, error);
  select('email').focus();
}

async function showDashboard(accessToken) {
  token = accessToken;
  signIn.hidden = true;
  signOut.hidden = false;
  dashboard.hidden = false;
  select('dashboard-title').focus();
  await loadPage([null]);
}

login.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = login.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  message(loginError, '');
  try {
    const session = await api('/auth/login', {
      method: 'POST',
      body: { email: select('email').value, password: select('password').value, client: 'web', deviceName: 'Admin dashboard' },
    });
    if (!session.user.isAdmin) {
      await api('/auth/logout', { method: 'POST', accessToken: session.accessToken }).catch(() => {});
      message(loginError, 'This Finobix account does not have admin access.');
      return;
    }
    try { sessionStorage.setItem(SESSION_KEY, session.accessToken); } catch { /* Storage may be blocked. */ }
    login.reset();
    await showDashboard(session.accessToken);
  } catch (error) {
    message(loginError, error.message);
  } finally {
    select('password').value = '';
    button.disabled = false;
  }
});

signOut.addEventListener('click', async () => {
  const accessToken = token;
  showSignIn();
  try {
    await api('/auth/logout', { method: 'POST', accessToken });
  } catch {
    if (!token) message(loginError, 'The server could not end this session.');
  }
});

function dateRange(oldest, newest) {
  if (!oldest || !newest) return 'No retained mail';
  const first = date.format(new Date(oldest));
  const last = date.format(new Date(newest));
  return first === last ? first : first + ' – ' + last;
}

function formatBytes(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes) + ' ' + units[unit];
}

function cell(row, value, className = '') {
  const cell = row.insertCell();
  cell.className = className;
  cell.textContent = value;
  return cell;
}

mailboxDialog.addEventListener('close', () => {
  if (mailboxDialog.open) return;
  mailboxRequest?.abort();
  mailboxRows.replaceChildren();
});

function renderMailbox(mailbox, label, status) {
  const row = mailboxRows.insertRow();
  const identity = cell(row, '', 'identity');
  const name = document.createElement('strong');
  name.textContent = label;
  identity.append(name);
  if (status) {
    const detail = document.createElement('small');
    detail.textContent = status;
    identity.append(detail);
  }
  for (const mail of [mailbox.mailCopies, mailbox.financialEmails]) {
    cell(row, number.format(mail.count), 'number');
    cell(row, dateRange(mail.oldestMailAt, mail.newestMailAt), 'date');
  }
}

async function openMailboxes(user) {
  const accessToken = token;
  mailboxRequest?.abort();
  const request = new AbortController();
  mailboxRequest = request;
  select('mailbox-user').textContent = user.name ? user.name + ' · ' + user.email : user.email;
  mailboxRows.replaceChildren();
  mailboxResults.hidden = true;
  select('mailbox-unassigned-note').hidden = true;
  mailboxStatus.classList.remove('error');
  mailboxStatus.textContent = 'Loading mailboxes…';
  mailboxDialog.showModal();
  try {
    const { mailboxes, unassigned } = await api('/admin/users/' + encodeURIComponent(user.id) + '/mailboxes', {
      accessToken, signal: request.signal,
    });
    if (request.signal.aborted || token !== accessToken || !mailboxDialog.open) return;
    for (const mailbox of mailboxes) {
      renderMailbox(mailbox, mailbox.email, mailbox.status === 'error' ? 'Needs attention' : 'Connected');
    }
    const hasUnassigned = unassigned.mailCopies.count > 0 || unassigned.financialEmails.count > 0;
    if (hasUnassigned) {
      renderMailbox(unassigned, 'Unassigned mailbox');
      select('mailbox-unassigned-note').hidden = false;
    }
    mailboxResults.hidden = !mailboxes.length && !hasUnassigned;
    mailboxStatus.textContent = mailboxes.length ? '' : 'No Gmail mailboxes connected.';
  } catch (error) {
    if (request.signal.aborted || token !== accessToken || !mailboxDialog.open) return;
    if ([401, 403].includes(error.status)) showSignIn(error.message);
    else {
      mailboxStatus.classList.add('error');
      mailboxStatus.textContent = error.message;
    }
  }
}

function renderUser(user) {
  const row = rows.insertRow();
  const identity = cell(row, '', 'identity');
  const name = document.createElement('strong');
  name.textContent = user.name || user.email;
  identity.append(name);
  if (user.name) {
    const email = document.createElement('small');
    email.textContent = user.email;
    identity.append(email);
  }
  cell(row, user.signedIn ? 'Signed in' : 'Signed out', user.signedIn ? 'session active' : 'session');
  if (user.connectedAccounts || user.syncedMails || user.financialEmailRecords) {
    const mailboxes = document.createElement('button');
    mailboxes.type = 'button';
    mailboxes.className = 'mailbox-button';
    mailboxes.textContent = 'View mailboxes';
    mailboxes.setAttribute('aria-label', 'View Gmail mailboxes for ' + user.email);
    mailboxes.addEventListener('click', () => openMailboxes(user));
    identity.append(mailboxes);
  }
  cell(row, number.format(user.connectedAccounts), 'number');
  cell(row, number.format(user.syncedMails), 'number');
  cell(row, number.format(user.financialEmailRecords), 'number');
  cell(row, dateRange(user.oldestMailAt, user.newestMailAt), 'date');

  const storage = cell(row, '', 'storage');
  const result = document.createElement('output');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Measure';
  button.setAttribute('aria-label', 'Measure storage for ' + user.email);
  storage.append(result, button);
  button.addEventListener('click', async () => {
    const accessToken = token;
    button.disabled = true;
    result.textContent = 'Measuring…';
    try {
      const usage = await api('/admin/users/' + encodeURIComponent(user.id) + '/storage', { accessToken });
      result.replaceChildren();
      for (const [label, bytes] of [['Files', usage.objectBytes], ['Mail DB', usage.mailDatabaseBytes]]) {
        const line = document.createElement('span');
        line.textContent = label + ' ' + formatBytes(bytes);
        line.title = number.format(bytes) + ' bytes';
        result.append(line);
      }
      button.hidden = true;
    } catch (error) {
      if (accessToken === token && [401, 403].includes(error.status)) showSignIn(error.message);
      result.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

async function loadPage(trail) {
  if (loading || !token) return;
  const accessToken = token;
  const after = trail.at(-1);
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (after) params.set('after', after);
  loading = true;
  refresh.disabled = previous.disabled = next.disabled = true;
  pageStatus.textContent = 'Loading users…';
  message(dashboardError, '');
  try {
    const data = await api('/admin/overview?' + params, { accessToken });
    if (token !== accessToken) return;
    const { summary, users } = data;
    select('registered-users').textContent = number.format(summary.registeredUsers);
    select('signed-in-users').textContent = number.format(summary.signedInUsers);
    select('connected-accounts').textContent = number.format(summary.connectedAccounts);
    select('synced-mails').textContent = number.format(summary.syncedMails);
    select('financial-records').textContent = number.format(summary.financialEmailRecords) + ' financial email records';
    select('mail-coverage').textContent = dateRange(summary.oldestMailAt, summary.newestMailAt);
    select('snapshot').textContent = 'Totals as of ' + timestamp.format(new Date(summary.asOf)) + ' UTC';
    metrics.hidden = false;
    rows.replaceChildren();
    users.forEach(renderUser);
    cursorTrail = trail;
    nextCursor = data.nextCursor;
    pageStatus.textContent = users.length ? 'Page ' + trail.length + ' · ' + users.length + ' users' : 'No users on this page';
  } catch (error) {
    if (token !== accessToken) return;
    if ([401, 403].includes(error.status)) showSignIn(error.message);
    else {
      message(dashboardError, error.message);
      pageStatus.textContent = 'Could not load users.';
    }
  } finally {
    if (token === accessToken) {
      loading = false;
      refresh.disabled = false;
      previous.disabled = cursorTrail.length < 2;
      next.disabled = !nextCursor;
    }
  }
}

refresh.addEventListener('click', () => loadPage(cursorTrail));
previous.addEventListener('click', () => loadPage(cursorTrail.slice(0, -1)));
next.addEventListener('click', () => loadPage([...cursorTrail, nextCursor]));

let savedSession;
try { savedSession = sessionStorage.getItem(SESSION_KEY); } catch { /* Storage may be blocked. */ }
if (savedSession) void showDashboard(savedSession);
