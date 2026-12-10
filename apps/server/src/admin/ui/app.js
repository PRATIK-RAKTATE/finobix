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
const accountDialog = select('account-dialog');
const accountConfirm = select('account-confirm');
const accountActions = select('account-actions');
const accountStatus = select('account-status');
const accountFrame = select('account-frame');
const accountSync = select('account-sync');
const accountAi = select('account-ai');
const syncList = select('sync-list');
const syncTotals = select('sync-totals');
const syncServer = select('sync-server');
const syncError = select('sync-error');
const syncRefresh = select('sync-refresh');
const syncAuto = select('sync-auto');
const syncEvents = select('sync-events');
const costDays = select('cost-days');
const costRefresh = select('cost-refresh');
const costError = select('cost-error');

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
let targetAccount;
let accountToken;
let accountTimer;
let accountGeneration = 0;
let syncTimer;
let syncLoading = false;
const SYNC_REFRESH_MS = 30_000;
const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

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
  if (accountDialog.open) {
    resetAccountView();
    accountDialog.close();
  }
  cursorTrail = [null];
  nextCursor = null;
  loading = false;
  rows.replaceChildren();
  clearInterval(syncTimer);
  syncTimer = undefined;
  syncList.replaceChildren();
  syncTotals.replaceChildren();
  syncEvents.replaceChildren();
  for (const id of ['cost-totals', 'cost-days-chart', 'cost-users', 'cost-kinds', 'cost-models']) select(id).replaceChildren();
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
  startSyncTimer();
  void loadSync();
  void loadCost();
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

function resetAccountView() {
  accountGeneration++;
  if (accountToken) void api('/auth/logout', { method: 'POST', accessToken: accountToken }).catch(() => {});
  accountToken = undefined;
  clearTimeout(accountTimer);
  accountFrame.replaceChildren();
  accountActions.hidden = true;
  accountConfirm.hidden = false;
  accountDialog.classList.remove('account-open');
  accountConfirm.reset();
  accountStatus.textContent = '';
}

function openAccount(user, passwordOnly) {
  resetAccountView();
  targetAccount = user;
  for (const field of ['account-code', 'account-reason']) {
    select(field + '-field').hidden = passwordOnly;
    select(field).disabled = passwordOnly;
  }
  select('account-user').textContent = user.email;
  accountDialog.showModal();
  if (!('credentialless' in HTMLIFrameElement.prototype)) {
    accountStatus.textContent = 'Use Chrome or Edge to open an isolated account view.';
  }
}

accountDialog.addEventListener('close', resetAccountView);

accountConfirm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!('credentialless' in HTMLIFrameElement.prototype)) return;
  const button = accountConfirm.querySelector('button');
  if (button.disabled || !token || !targetAccount) return;
  const generation = accountGeneration;
  const user = targetAccount;
  const body = {
    email: user.email,
    password: select('account-password').value,
    ...(!select('account-code').disabled ? {
      reason: select('account-reason').value,
      code: select('account-code').value,
    } : {}),
  };
  select('account-password').value = '';
  select('account-code').value = '';
  button.disabled = true;
  accountStatus.textContent = 'Opening account…';
  try {
    const session = await api('/admin/account-access', { method: 'POST', accessToken: token, body });
    if (generation !== accountGeneration || !accountDialog.open) {
      void api('/auth/logout', { method: 'POST', accessToken: session.accessToken }).catch(() => {});
      return;
    }
    accountToken = session.accessToken;
    accountConfirm.hidden = true;
    accountActions.hidden = false;
    accountDialog.classList.add('account-open');

    const frame = document.createElement('iframe');
    frame.title = 'Finobix dashboard for ' + user.email;
    frame.credentialless = true;
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-downloads');
    frame.src = '/admin/account-view';
    accountFrame.replaceChildren(frame);
    accountTimer = setTimeout(() => {
      if (generation === accountGeneration) {
        resetAccountView();
        accountStatus.textContent = 'The account session expired. Open it again to continue.';
      }
    }, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
  } catch (error) {
    if (generation === accountGeneration) accountStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

window.addEventListener('message', (event) => {
  const frame = accountFrame.querySelector('iframe');
  if (!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin || !accountToken) return;
  if (event.data?.type === 'finobix-account-ready' && !frame.dataset.authorized) {
    frame.dataset.authorized = 'true';
    frame.contentWindow.postMessage({ type: 'finobix-account-session', accessToken: accountToken }, window.location.origin);
  }
  if (event.data?.type === 'finobix-account-opened') {
    accountStatus.textContent = 'Read-only account session. Gmail sync and mail AI actions are audited.';
  }
});

async function runAccountWork(button, action) {
  if (!token || !accountToken || button.disabled) return;
  const generation = accountGeneration;
  button.disabled = true;
  try {
    const result = await api('/admin/account-access/work', {
      method: 'POST', accessToken: token, body: { action, accountToken },
    });
    if (generation !== accountGeneration) return;
    accountStatus.textContent = action === 'sync'
      ? result.started ? 'Gmail sync scheduled for ' + number.format(result.started) + ' mailbox(es).' : 'No Gmail sync scheduled. Mailboxes may already be running, disconnected, or waiting for a slot.'
      : (result.processing ? 'Mail AI is processing available work.' : 'Mail AI is unavailable.') +
        (result.requeued ? ' Requeued ' + number.format(result.requeued) + ' failed emails.' : '');
    void loadSync();
  } catch (error) {
    if (generation === accountGeneration) accountStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

accountSync.addEventListener('click', () => runAccountWork(accountSync, 'sync'));
accountAi.addEventListener('click', () => runAccountWork(accountAi, 'resume-ai'));

function renderUser(user, canOpenAccounts, passwordOnly) {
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
  cell(row, usd(user.aiCostUsd30d ?? 0), 'number').title = number.format(user.aiCalls30d ?? 0) + ' AI calls in the last 30 days';

  const storage = cell(row, '', 'storage');
  const result = document.createElement('output');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Measure';
  button.setAttribute('aria-label', 'Measure storage for ' + user.email);
  storage.append(result, button);
  const account = cell(row, '', 'storage');
  if (canOpenAccounts) {
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open account';
    open.setAttribute('aria-label', 'Open account for ' + user.email);
    open.addEventListener('click', () => openAccount(user, passwordOnly));
    account.append(open);
  }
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
    users.forEach(user => renderUser(user, data.accountAccess, Boolean(data.accountAccessPasswordOnly)));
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

function ago(value) {
  if (!value) return 'never';
  const ms = Date.now() - new Date(value).getTime();
  if (ms < 60_000) return 'just now';
  const m = Math.round(ms / 60_000);
  if (m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  return h < 48 ? h + ' h ' + (m % 60) + ' min ago' : Math.floor(h / 24) + ' days ago';
}

function when(value) {
  return value ? localTime.format(new Date(value)) + ' (' + ago(value) + ')' : '—';
}

function duration(minutes) {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes < 60) return minutes + ' min';
  const h = Math.floor(minutes / 60);
  return h < 48 ? h + ' h ' + (minutes % 60) + ' min' : Math.floor(h / 24) + ' days';
}

function percentOf(part, whole) {
  return whole ? Math.floor((part / whole) * 100) + '%' : '—';
}

function dl(className, pairs) {
  const list = document.createElement('dl');
  list.className = className;
  for (const [label, value] of pairs) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value === null || value === undefined || value === '' ? '—' : String(value);
    list.append(term, detail);
  }
  return list;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TAB_LABELS = {
  primary: 'Primary', promotions: 'Promotions', social: 'Social', updates: 'Updates',
  forums: 'Forums', sent: 'Sent', archived: 'Archived / other',
};

/** Stored copies against Gmail's total: exact once the history is listed, Gmail's estimate before. */
function storedOfGmail(c, d) {
  if (!d) return number.format(c.total) + ' stored · Gmail total not known yet';
  if (d.done) return number.format(c.total) + ' of ' + number.format(c.total + d.failedMessages) + ' in Gmail' + (d.failedMessages ? ' (' + number.format(d.failedMessages) + ' still retrying)' : ' — all stored');
  if (!d.estimatedTotal) return number.format(c.total) + ' stored · Gmail has not reported its total yet';
  return number.format(c.total) + ' of about ' + number.format(Math.max(d.estimatedTotal, c.total)) + ' in Gmail · about ' + number.format(Math.max(d.estimatedTotal - d.listed, 0)) + ' left to download';
}

function timeLeft(left, etaMinutes, perMinute) {
  if (!left) return 'nothing left';
  if (etaMinutes === null || etaMinutes === undefined) return number.format(left) + ' left · no progress in the last minutes, so no estimate';
  return number.format(left) + ' left · about ' + duration(etaMinutes) + ' at ' + number.format(perMinute) + ' / min';
}

function tabTable(tabs) {
  const table = element('table', 'tab-counts');
  table.createCaption().textContent = 'Stored copies by Gmail tab';
  const head = table.createTHead().insertRow();
  const body = table.createTBody().insertRow();
  for (const [tab, label] of Object.entries(TAB_LABELS)) {
    const th = element('th', 'number', label);
    th.scope = 'col';
    head.append(th);
    cell(body, number.format(tabs?.[tab] ?? 0), 'number');
  }
  const scroll = element('div', 'table-scroll');
  scroll.append(table);
  return scroll;
}

const STATE_LABELS = {
  off: 'Off', reconnect: 'Reconnect needed', not_started: 'Not started', waiting: 'Waiting for a slot',
  downloading: 'Downloading', stalled: 'Stalled', error: 'Error', up_to_date: 'Up to date', behind: 'Behind',
};

function eventList(events) {
  const list = element('ol', 'event-list');
  for (const event of events) {
    const item = document.createElement('li');
    const time = element('time', '', localTime.format(new Date(event.at)));
    time.dateTime = event.at;
    item.append(time, document.createTextNode(event.kind.replaceAll('_', ' ') + ': ' + event.message));
    list.append(item);
  }
  return list;
}

function renderSyncMailbox(box) {
  const card = element('article', 'mailbox-card');
  const header = document.createElement('header');
  const who = document.createElement('div');
  who.append(element('strong', '', box.email));
  who.append(element('small', '', (box.user.name ? box.user.name + ' · ' : '') + (box.user.email || box.user.id) + ' · connected ' + (box.connectedAt ? localTime.format(new Date(box.connectedAt)) : '—')));
  header.append(who, element('span', 'badge ' + box.verdict.state, STATE_LABELS[box.verdict.state] || box.verdict.state));
  card.append(header, element('p', 'verdict', box.verdict.text));

  const d = box.download;
  if (d) {
    const percent = d.percent ?? 0;
    const bar = element('div', 'progress');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(percent));
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-label', 'History download for ' + box.email);
    const fill = document.createElement('span');
    fill.style.width = percent + '%';
    bar.append(fill);
    const label = d.done
      ? 'History downloaded: ' + number.format(d.listed) + ' messages listed, finished ' + ago(d.finishedAt)
      : 'Listed ' + number.format(d.listed) + (d.estimatedTotal ? ' of about ' + number.format(d.estimatedTotal) + ' (' + percent + '%, Gmail\'s estimate)' : '') +
        (d.etaMinutes !== null ? ' · about ' + duration(d.etaMinutes) + ' left at this speed' : '');
    card.append(bar, element('p', 'progress-label', label));
  }

  const c = box.copies;
  const ai = box.ai;
  const f = box.financeSync;
  card.append(dl('facts', [
    ['Speed now', number.format(c.perMinute) + ' / min (' + number.format(c.last5m) + ' in 5 min, ' + number.format(c.last60m) + ' in 1 h)'],
    ['Stored in Finobix', storedOfGmail(c, d)],
    ['Download time left', d?.done ? 'done' : d?.estimatedTotal ? timeLeft(Math.max(d.estimatedTotal - d.listed, 0), d.etaMinutes, c.perMinute) : '—'],
    ['AI sorting time left', timeLeft(ai.waiting, ai.etaMinutes, ai.perMinute)],
    ['Processed by AI', number.format(ai.processed) + ' of ' + number.format(c.total) + ' (' + percentOf(ai.processed, c.total) + ') · ' + number.format(ai.extracted) + ' finance read'],
    ['AI calls (user, 90 days)', number.format(ai.userCalls.classify + ai.userCalls.extract) + ' — ' + number.format(ai.userCalls.classify) + ' sort, ' + number.format(ai.userCalls.extract) + ' read, ' + number.format(ai.userCalls.failed) + ' failed · ' + usd(ai.userCalls.costUsd)],
    ['Mail dates stored', dateRange(c.oldestMailAt, c.newestMailAt)],
    ['Last copy saved', ago(c.lastSavedAt)],
    ['New mail checked', ago(d?.newMailCheckedAt)],
    ['AI waiting', number.format(ai.waiting) + (ai.waitingLowPriority ? ' (' + number.format(ai.waitingLowPriority) + ' low priority)' : '')],
    ['AI today (user)', number.format(ai.userClassifiedLast24h) + (ai.dailyLimit ? ' of ' + number.format(ai.dailyLimit) + (ai.dailyLimitReached ? ' — limit reached' : '') : ' (no limit)')],
    ['Finance-only sync', f.pausedForFullDownload ? 'Paused while the full download runs' : (f.status + (f.readThrough ? ', read through ' + date.format(new Date(f.readThrough)) : ''))],
  ]));
  card.append(tabTable(c.tabs));

  const details = document.createElement('details');
  details.append(element('summary', '', 'All details'));
  const t = box.gmailThrottle;
  details.append(dl('kv', [
    ['Mailbox id', box.accountId],
    ['Account status', box.accountStatus],
    ['Download window', d ? (d.window.after ? 'after ' + date.format(new Date(d.window.after)) : '') + (d.window.before ? ' before ' + date.format(new Date(d.window.before)) : '') : '—'],
    ['Listing started', when(d?.startedAt)],
    ['Listing finished', when(d?.finishedAt)],
    ['Saved Gmail position', d ? (d.hasSavedPosition ? 'yes (resumes from it)' : 'no') : '—'],
    ['Last run ended', when(d?.lastRunAt)],
    ['Last error', d?.lastError],
    ['Messages failing (retried each run)', d ? number.format(d.failedMessages) : '—'],
    ['Lease', d ? (d.lease.active ? 'held until ' + localTime.format(new Date(d.lease.until)) : 'free') : '—'],
    ['Running on this server', d?.runningOnThisServer ? (d.runningOnThisServer.backfill ? 'history download' : 'new-mail check') + ' since ' + when(d.runningOnThisServer.startedAt) : 'no'],
    ['This run so far', d?.runningOnThisServer?.thisRun ? Object.entries(d.runningOnThisServer.thisRun).map(([k, v]) => k + ' ' + number.format(v)).join(', ') : '—'],
    ['Gmail throttle', t ? t.inFlight + ' in flight of ' + t.limit + ' (max ' + t.maxInFlight + '), ' + t.queued + ' queued, ' + t.unitsPerSecond + ' units/s' + (t.pausedForMs ? ', paused ' + Math.ceil(t.pausedForMs / 1000) + ' s' : '') : 'no Gmail calls on this server yet'],
    ['Gmail rate-limit answers', t ? number.format(t.rateLimitHits) + (t.lastRateLimitAt ? ', last ' + ago(t.lastRateLimitAt) : '') : '—'],
    ['AI: finance to read', number.format(ai.toExtract)],
    ['AI: finance read', number.format(ai.extracted)],
    ['AI: not finance', number.format(ai.notFinance)],
    ['AI: failed', number.format(ai.failed)],
    ['AI classified (this mailbox, 24 h)', number.format(ai.classifiedLast24h)],
    ['Finance-only sync status', f.status + (f.leaseActive ? ' (running)' : '')],
    ['Finance-only sync last run', when(f.lastSyncedAt)],
    ['Finance-only sync error', f.lastError],
    ['Finance-only sync failing messages', number.format(f.failedMessages)],
  ]));
  if (box.events.length) {
    details.append(element('p', 'sync-note', 'Recent problems for this mailbox'));
    details.append(eventList(box.events));
  }
  card.append(details);
  return card;
}

function startSyncTimer() {
  clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    if (syncAuto.checked && token && !document.hidden) void loadSync();
  }, SYNC_REFRESH_MS);
}

async function loadSync() {
  if (syncLoading || !token) return;
  const accessToken = token;
  syncLoading = true;
  syncRefresh.disabled = true;
  try {
    const report = await api('/admin/sync', { accessToken });
    if (token !== accessToken) return;
    message(syncError, '');
    const totals = report.totals;
    const calls = totals.aiCalls;
    syncTotals.replaceChildren(...[
      ['Mail collected', number.format(totals.collected)],
      ['Mail processed by AI', number.format(totals.processed) + ' (' + percentOf(totals.processed, totals.collected) + ')'],
      ['Finance mail read', number.format(totals.financeRead)],
      ['AI waiting', number.format(totals.aiWaiting)], ['AI failed', number.format(totals.aiFailed)],
      ['AI calls (' + calls.days + ' days)', number.format(calls.classify + calls.extract)],
      ['Sort / read calls', number.format(calls.classify) + ' / ' + number.format(calls.extract)],
      ['Failed calls', number.format(calls.failed)], ['Mail AI cost', usd(calls.costUsd)],
      ['Mailboxes', number.format(totals.mailboxes)], ['Downloading', number.format(totals.downloading)], ['Waiting', number.format(totals.waiting)],
      ['Up to date', number.format(totals.upToDate)], ['Need attention', number.format(totals.needsAttention)],
      ['Copies / 5 min', number.format(totals.copiesLast5m)], ['Copies / hour', number.format(totals.copiesLast60m)],
    ].map(([label, value]) => {
      const box = document.createElement('div');
      box.append(element('dt', '', label), element('dd', '', value));
      return box;
    }));
    const s = report.server;
    syncServer.textContent = 'Server ' + s.instance + (s.commit ? ' · commit ' + s.commit : '') + ' · up ' + duration(s.uptimeMinutes) +
      ' (started ' + localTime.format(new Date(s.startedAt)) + ') · ' + s.memoryMb + ' MB · full download ' + (s.mailEnabled ? 'on' : 'OFF') +
      ' · workers ' + (s.workersEnabled ? 'on' : 'OFF') + ' · ' + s.backfillsRunning + ' of ' + (s.settings.fetchBackfills ?? '?') + ' history downloads running · ' +
      (s.settings.fetchConcurrency ?? '?') + ' messages at once per mailbox · AI ' + (s.settings.mailAiWorkers ?? '?') + ' workers, ' +
      (s.settings.mailAiDailyLimit ? number.format(s.settings.mailAiDailyLimit) + ' per user per day, ' : 'no daily limit, ') + (s.settings.aiGlobalRpm ?? '?') + ' requests/min. Checked ' + localTime.format(new Date(report.asOf)) + '.';
    // Problems first, then downloads, then the rest.
    const order = ['reconnect', 'error', 'stalled', 'behind', 'downloading', 'waiting', 'not_started', 'up_to_date', 'off'];
    const boxes = [...report.mailboxes].sort((a, b) => order.indexOf(a.verdict.state) - order.indexOf(b.verdict.state));
    const open = new Set([...syncList.querySelectorAll('details[open]')].map((d) => d.closest('article')?.dataset.id));
    syncList.replaceChildren(...boxes.map((box) => {
      const card = renderSyncMailbox(box);
      card.dataset.id = box.accountId;
      if (open.has(box.accountId)) card.querySelector('details').open = true;
      return card;
    }));
    if (!boxes.length) syncList.append(element('p', 'sync-server', 'No Gmail mailboxes connected.'));
    syncEvents.replaceChildren(...eventList(report.recentEvents).children);
    select('sync-event-count').textContent = '(' + report.recentEvents.length + ')';
  } catch (error) {
    if (token !== accessToken) return;
    if ([401, 403].includes(error.status)) showSignIn(error.message);
    else message(syncError, 'Could not load sync status: ' + error.message);
  } finally {
    syncLoading = false;
    syncRefresh.disabled = false;
  }
}

function usd(value) {
  const abs = Math.abs(value);
  const digits = abs === 0 ? 2 : abs < 0.01 ? 4 : abs < 1 ? 3 : 2;
  return '$' + new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

const KIND_LABELS = {
  mail_classify: 'Mail: summarize and classify',
  mail_extract: 'Mail: read the payment',
  sms: 'SMS reading',
  email: 'Finance email reading',
  capture_text: 'Shared text',
  capture_image: 'Shared image / receipt',
  categorize: 'Categorizing',
  itr_extract: 'ITR: read a bill',
  itr_statement: 'ITR: read a statement',
  itr_tiebreak: 'ITR: match a bill',
};

function rowsInto(id, items, render) {
  const body = select(id);
  body.replaceChildren();
  if (!items.length) {
    const row = body.insertRow();
    const empty = cell(row, 'No AI calls in this period.');
    empty.colSpan = 5;
    return;
  }
  for (const item of items) render(body.insertRow(), item);
}

let costLoading = false;
async function loadCost() {
  if (costLoading || !token) return;
  const accessToken = token;
  costLoading = true;
  costRefresh.disabled = costDays.disabled = true;
  try {
    const report = await api('/admin/ai-cost?days=' + encodeURIComponent(costDays.value), { accessToken });
    if (token !== accessToken) return;
    message(costError, '');
    const t = report.totals;
    select('cost-totals').replaceChildren(...[
      ['Today', t.today], ['Last 7 days', t.last7Days], ['This month', t.thisMonth], ['Last 30 days', t.last30Days],
    ].map(([label, value]) => {
      const box = document.createElement('div');
      box.append(element('dt', '', label), element('dd', '', usd(value.costUsd)), element('dd', 'metric-note', number.format(value.calls) + ' calls'));
      return box;
    }), (() => {
      const box = document.createElement('div');
      box.append(element('dt', '', 'Month at this rate'), element('dd', '', usd(t.projectedMonthUsd)), element('dd', 'metric-note', 'last 7 days × days in month'));
      return box;
    })());

    const p = report.period;
    const notes = [
      'Selected period: ' + usd(p.costUsd) + ' for ' + number.format(p.calls) + ' calls (' + number.format(p.errors) + ' failed), ' +
        number.format(p.inputTokens) + ' tokens in, ' + number.format(p.outputTokens) + ' out.',
    ];
    if (report.mail.classifyCostPer1000MailsUsd !== null) {
      notes.push('Mail summarizing costs about ' + usd(report.mail.classifyCostPer1000MailsUsd) + ' per 1,000 mails (' + usd(report.mail.classifyCostPerCallUsd) + ' per call of up to 15 mails; smaller batches cost more per mail).');
    }
    if (p.unpriced) notes.push(number.format(p.unpriced) + ' successful calls had no price from the provider and count as $0.');
    notes.push('Checked ' + localTime.format(new Date(report.asOf)) + '.');
    select('cost-note').textContent = notes.join(' ');

    const chart = select('cost-days-chart');
    const max = Math.max(...report.dailyCost.map((d) => d.costUsd), 0);
    chart.setAttribute('aria-label', 'AI cost per day, ' + report.dailyCost[0]?.date + ' to ' + report.dailyCost.at(-1)?.date);
    chart.replaceChildren(...report.dailyCost.map((d) => {
      const bar = document.createElement('div');
      bar.style.height = (max > 0 ? Math.max(1, (d.costUsd / max) * 100) : 1) + '%';
      if (!d.costUsd) bar.className = 'zero';
      bar.title = d.date + ': ' + usd(d.costUsd) + ', ' + number.format(d.calls) + ' calls';
      return bar;
    }));
    let labels = chart.nextElementSibling;
    if (!labels?.classList.contains('cost-chart-labels')) {
      labels = element('div', 'cost-chart-labels');
      chart.after(labels);
    }
    labels.replaceChildren(element('span', '', report.dailyCost[0]?.date ?? ''), element('span', '', 'highest day ' + usd(max)), element('span', '', report.dailyCost.at(-1)?.date ?? ''));

    rowsInto('cost-users', report.byUser, (row, u) => {
      const who = cell(row, '', 'identity');
      who.append(element('strong', '', u.name || u.email || u.userId));
      if (u.name && u.email) who.append(element('small', '', u.email));
      cell(row, number.format(u.calls), 'number');
      cell(row, usd(u.costUsd), 'number');
      cell(row, usd(u.todayCostUsd), 'number');
    });
    rowsInto('cost-kinds', report.byKind, (row, k) => {
      cell(row, KIND_LABELS[k.kind] || k.kind);
      cell(row, number.format(k.calls), 'number');
      cell(row, number.format(k.errors), 'number');
      cell(row, usd(k.costUsd), 'number');
      cell(row, usd(k.avgCostUsd), 'number');
    });
    rowsInto('cost-models', report.byModel, (row, m) => {
      cell(row, (m.model || 'unknown') + (m.provider ? ' · ' + m.provider : ''));
      cell(row, number.format(m.calls), 'number');
      cell(row, number.format(m.inputTokens) + ' / ' + number.format(m.outputTokens), 'number');
      cell(row, usd(m.costUsd), 'number');
    });
  } catch (error) {
    if (token !== accessToken) return;
    if ([401, 403].includes(error.status)) showSignIn(error.message);
    else message(costError, 'Could not load AI cost: ' + error.message);
  } finally {
    costLoading = false;
    costRefresh.disabled = costDays.disabled = false;
  }
}

costRefresh.addEventListener('click', () => loadCost());
costDays.addEventListener('change', () => loadCost());

syncRefresh.addEventListener('click', () => loadSync());
syncAuto.addEventListener('change', () => { if (syncAuto.checked) void loadSync(); });

refresh.addEventListener('click', () => loadPage(cursorTrail));
previous.addEventListener('click', () => loadPage(cursorTrail.slice(0, -1)));
next.addEventListener('click', () => loadPage([...cursorTrail, nextCursor]));

let savedSession;
try { savedSession = sessionStorage.getItem(SESSION_KEY); } catch { /* Storage may be blocked. */ }
if (savedSession) void showDashboard(savedSession);
