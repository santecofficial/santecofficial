'use strict';

(() => {
  const STAGES = [
    'Open',
    'Assigned',
    'In progress',
    'Waiting for response',
    'In review',
    'Correction required',
    'Closed',
  ];
  const MAIN_PIPELINE = ['Open', 'Assigned', 'In progress', 'In review', 'Closed'];
  const PERMISSIONS = {
    ticket: 'Raise and assign tickets',
    status: 'Update ticket status, details & subtasks',
    upload: 'Upload documents & attachments',
    download: 'Download documents',
    review: 'Approve or return documents',
    delete: 'Delete documents permanently',
  };

  let state = null;
  let page = 'Overview';
  let companyFilter = 'All companies';
  let myWorkTab = 'assigned';
  let ticketSearch = '';
  let ticketStatusFilter = 'All';
  let ticketPriorityFilter = 'All';
  let activeTicketId = null;
  let activeDocId = null;
  let editingUserIndex = null;
  let editingCompanyIndex = null;
  let editingExtraId = null;
  let lastCreatedCreds = null;
  let drawerOpen = false;
  let syncStatus = 'connecting'; // connecting | live | reconnecting
  let lastSyncAt = null;
  let eventSource = null;
  let pollTimer = null;
  let installPromptEvent = null;
  let lastStateSig = '';
  let pendingSyncRender = false;
  let loadedVersion = null;
  let redirectingToAuth = false;

  const $ = (id) => document.getElementById(id);
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const isClosed = (status) => status === 'Closed' || status === 'Resolved';
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const isOverdue = (t) => !isClosed(t.status) && t.due && t.due < todayStr();
  const isSuperAdmin = () => Boolean(state && (state.isSuperAdmin || state.role === 'Super Admin' || state.role === 'Administrator'));
  const isAdmin = () => Boolean(state && (isSuperAdmin() || state.role === 'Admin'));
  const isUserAdminRole = (u) => Boolean(u && (u.role === 'Super Admin' || u.role === 'Administrator' || u.role === 'Admin'));
  const isUserSuperRole = (u) => Boolean(u && (u.role === 'Super Admin' || u.role === 'Administrator'));
  const roleDisplay = (u) => (isUserSuperRole(u) ? 'Super Admin' : u && u.role === 'Admin' ? 'Admin' : 'User');
  const can = (perm) => state && (isAdmin() || state.me.permissions.includes(perm));
  const canCloseTickets = () => isAdmin() || can('review');
  const isTicketAssignee = (t) => Boolean(state && t && t.assignee === state.me.user);
  const canUpdateTicketStatus = (t) => isAdmin() || can('status') || isTicketAssignee(t);
  const allowedStatusesFor = (t) => {
    if (isAdmin()) return [...STAGES, ...(t.status === 'Resolved' ? ['Resolved'] : [])];
    const base = ['In progress', 'Waiting for response', 'In review'];
    if (canCloseTickets()) base.push('Correction required', 'Closed');
    if (!base.includes(t.status)) base.unshift(t.status);
    return base;
  };
  const hasDocAccess = () => can('upload') || can('download') || can('review') || can('delete');
  const isPageAllowed = (p) => {
    if (p === 'Storage') return isSuperAdmin();
    if (['Companies', 'Contacts', 'Expiries', 'Reports', 'Users', 'Audit'].includes(p)) return isAdmin();
    if (p === 'Reviews') return can('review');
    if (p === 'Documents') return hasDocAccess();
    return true;
  };

  // Minimal monochrome outline SVG icons (enterprise UI, no emoji symbols)
  const SVG_PATHS = {
    brand: '<path d="M12 3l8 9-8 9-8-9 8-9z" fill="currentColor" stroke="none"/>',
    overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    mywork: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.3 2.3 4.7-5"/>',
    tickets: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3a2 2 0 0 0 0 6v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-6V6z"/><path d="M13 4v16"/>',
    board: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="11" rx="1"/><rect x="17" y="4" width="4" height="7" rx="1"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    companies: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 8h1M14 8h1M9 12h1M14 12h1M9 16h6v5H9z"/>',
    docs: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    reviews: '<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
    contacts: '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    expiries: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    reports: '<path d="M4 19h16M7 16v-5M12 16V7M17 16v-8"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 11a3 3 0 1 0 0-6M18 20a5 5 0 0 0-3-4.6"/>',
    audit: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    storage: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/>',
    account: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  };
  const icon = (name, cls = 'ico-svg') =>
    `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SVG_PATHS[name] || ''}</svg></span>`;
  const pillClass = (status) => 'pill pill-' + String(status || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const fmtDateTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  };
  const nextStage = (current) => {
    if (current === 'Resolved') return 'Closed';
    if (current === 'Waiting for response' || current === 'Correction required') return 'In progress';
    const idx = MAIN_PIPELINE.indexOf(current);
    if (idx >= 0 && idx < MAIN_PIPELINE.length - 1) return MAIN_PIPELINE[idx + 1];
    return null;
  };

  function toast(message, isError = false) {
    const root = $('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => el.remove(), isError ? 5000 : 3200);
  }

  function closeModal() {
    const root = $('modal-root');
    if (root) root.innerHTML = '';
    if (pendingSyncRender && state && !isUserEditing()) {
      pendingSyncRender = false;
      renderWorkspace();
    }
  }

  function openModal(title, bodyHtml) {
    const root = $('modal-root');
    root.innerHTML = `
      <div class="modal-backdrop" data-action="modal-backdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="modal-head">
            <h2>${esc(title)}</h2>
            <button type="button" class="btn btn-ghost btn-sm" data-action="close-modal">Close</button>
          </div>
          ${bodyHtml}
        </div>
      </div>`;
  }

  function confirmDialog({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', danger = true, altText = '', altAction = null }) {
    return new Promise((resolve) => {
      const root = $('modal-root');
      const warnSvg = '<path d="M12 9v4M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>';
      const infoSvg = '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>';
      root.innerHTML = `
        <div class="modal-backdrop" id="confirm-backdrop">
          <div class="modal confirm-modal" role="alertdialog" aria-modal="true" aria-label="${esc(title)}">
            <div class="confirm-header">
              <div class="confirm-icon ${danger ? '' : 'neutral'}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${danger ? warnSvg : infoSvg}</svg>
              </div>
              <div>
                <h2 style="font-size:18px;margin:2px 0 4px">${esc(title)}</h2>
                <p class="confirm-msg" style="margin:0">${message}</p>
              </div>
            </div>
            <div class="confirm-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="confirm-cancel">${esc(cancelText)}</button>
              ${altText ? `<button type="button" class="btn btn-secondary btn-sm" id="confirm-alt">${esc(altText)}</button>` : ''}
              ${confirmText ? `<button type="button" class="btn ${danger ? 'btn-danger' : ''} btn-sm" id="confirm-ok">${esc(confirmText)}</button>` : ''}
            </div>
          </div>
        </div>`;

      const finish = (val) => {
        document.removeEventListener('keydown', onKey);
        closeModal();
        resolve(val);
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') finish(false);
      };
      document.addEventListener('keydown', onKey);
      $('confirm-backdrop').addEventListener('click', (ev) => {
        if (ev.target === $('confirm-backdrop')) finish(false);
      });
      $('confirm-cancel').addEventListener('click', () => finish(false));
      if ($('confirm-alt')) $('confirm-alt').addEventListener('click', () => finish(altAction || 'alt'));
      if ($('confirm-ok')) {
        $('confirm-ok').addEventListener('click', () => finish(true));
        $('confirm-ok').focus();
      } else {
        $('confirm-cancel').focus();
      }
    });
  }

  async function handleSessionExpired(message = 'Session expired. Please sign in again.') {
    if (redirectingToAuth) return;
    redirectingToAuth = true;
    resetClientState();
    await renderAuthScreen(message);
    redirectingToAuth = false;
  }

  async function api(path, body) {
    const opts = { credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch('/api' + path, opts);
    const raw = await res.text();
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      const err = new Error(
        res.status === 401 || res.status === 403
          ? `Access rejected (HTTP ${res.status}). Sign in again or verify private site access.`
          : `Unexpected server response (HTTP ${res.status}).`
      );
      err.status = res.status;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(json.error || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      const isPublic = path === '/login' || path === '/setup' || path === '/setup-status' || path === '/logout';
      if (res.status === 401 && !isPublic && state) {
        handleSessionExpired('Your session expired or the app updated. Please sign in again.');
      }
      throw err;
    }
    return json;
  }

  function resetClientState() {
    stopSync();
    closeModal();
    state = null;
    page = 'Overview';
    companyFilter = 'All companies';
    myWorkTab = 'assigned';
    ticketSearch = '';
    ticketStatusFilter = 'All';
    ticketPriorityFilter = 'All';
    activeTicketId = null;
    activeDocId = null;
    editingUserIndex = null;
    editingCompanyIndex = null;
    editingExtraId = null;
    lastCreatedCreds = null;
    drawerOpen = false;
    lastStateSig = '';
    pendingSyncRender = false;
  }

  function stopSync() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function stateSignature(s) {
    if (!s) return '';
    return JSON.stringify([
      s.companies,
      s.companyInfo,
      s.tickets,
      s.docs,
      s.contacts,
      s.expiries,
      s.users,
      s.audit ? s.audit.length : 0,
      s.audit && s.audit[0] ? s.audit[0].date : '',
      s.activeUsers,
      s.liveClients,
    ]);
  }

  function isUserEditing() {
    if (editingUserIndex !== null || editingCompanyIndex !== null || editingExtraId !== null || activeDocId !== null) return true;
    const modalRoot = $('modal-root');
    if (modalRoot && modalRoot.children.length > 0) return true;
    const active = document.activeElement;
    if (active && active.closest && active.closest('#app')) {
      const tag = active.tagName;
      const isFilter =
        active.id === 'global-company-filter' ||
        active.id === 'ticket-status-filter' ||
        active.id === 'ticket-priority-filter' ||
        active.id === 'ticket-search';
      if (!isFilter && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return true;
    }
    const draftIds = ['comment-text', 'subtask-text', 'ex-name', 'ex-notes', 'pw-old', 'pw-new'];
    for (const id of draftIds) {
      const el = $(id);
      if (el && el.value && el.value.trim()) return true;
    }
    return false;
  }

  function updateSyncBadge() {
    const badge = document.querySelector('.sync-pill');
    if (!badge) return;
    badge.className = 'sync-pill ' + syncStatus;
    const text =
      syncStatus === 'live'
        ? pendingSyncRender
          ? 'Live synced · Update queued'
          : `Live synced${lastSyncAt ? ' · ' + new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`
        : syncStatus === 'reconnecting'
        ? 'Reconnecting…'
        : 'Connecting…';
    badge.innerHTML = `<span class="sync-dot"></span>${esc(text)}`;
  }

  function startSync() {
    stopSync();
    syncStatus = 'connecting';
    try {
      eventSource = new EventSource('/api/events', { withCredentials: true });
      eventSource.addEventListener('connected', () => {
        syncStatus = 'live';
        lastSyncAt = Date.now();
        updateSyncBadge();
      });
      eventSource.addEventListener('sync', async (ev) => {
        lastSyncAt = Date.now();
        syncStatus = 'live';
        let info = {};
        try {
          info = JSON.parse(ev.data || '{}');
        } catch {}
        await refreshStateSilently({ background: true });
        if (info.summary && info.by && info.by !== (state && state.me && state.me.name)) {
          toast(`${info.by}: ${info.summary}`);
        }
      });
      eventSource.addEventListener('logout', () => {
        resetClientState();
        renderAuthScreen();
        toast('Your session was signed out.', true);
      });
      eventSource.onerror = () => {
        syncStatus = 'reconnecting';
        updateSyncBadge();
      };
    } catch {
      syncStatus = 'reconnecting';
      updateSyncBadge();
    }

    // Fallback refresh every 20 seconds in case a proxy buffers SSE
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && state) {
        refreshStateSilently({ background: true });
      }
    }, 20000);
  }

  async function refreshStateSilently(opts = {}) {
    const isBg = Boolean(opts.background);
    try {
      const fresh = await api('/state');
      if (loadedVersion !== null && fresh.version && fresh.version !== loadedVersion) {
        window.location.reload();
        return;
      }
      if (fresh.version) loadedVersion = fresh.version;
      const nextSig = stateSignature(fresh);
      const changed = nextSig !== lastStateSig;
      state = fresh;
      lastStateSig = nextSig;
      lastSyncAt = Date.now();
      if (companyFilter !== 'All companies' && !state.companies.includes(companyFilter)) {
        companyFilter = 'All companies';
      }
      if (isBg) {
        if (!changed) {
          updateSyncBadge();
          return;
        }
        if (isUserEditing()) {
          pendingSyncRender = true;
          updateSyncBadge();
          return;
        }
      }
      pendingSyncRender = false;
      renderWorkspace();
    } catch (err) {
      if (err && err.status === 401 && state) {
        await handleSessionExpired('Your session expired or the app updated. Please sign in again.');
      }
    }
  }

  async function loadApp(connectStream = true) {
    try {
      state = await api('/state');
      if (state.version) loadedVersion = state.version;
      lastStateSig = stateSignature(state);
      pendingSyncRender = false;
      lastSyncAt = Date.now();
      if (connectStream && !eventSource) startSync();
      renderWorkspace();
    } catch {
      stopSync();
      state = null;
      await renderAuthScreen();
    }
  }

  async function renderAuthScreen(errorMsg = '') {
    let needed = false;
    try {
      const s = await api('/setup-status');
      needed = Boolean(s.needed);
    } catch (err) {
      errorMsg = err.message;
    }
    $('app').className = '';
    $('app').innerHTML = `
      <div class="auth-shell">
        <form class="auth-card" id="auth-form" data-setup="${needed ? '1' : '0'}" novalidate>
          <div class="auth-brand">
            <div class="logo-icon">${icon('brand', 'inline-ico')}</div>
            <div>
              <strong>Santec</strong>
              <span>Private Operations Workspace</span>
            </div>
          </div>
          <h1>${needed ? 'Create administrator' : 'Sign in'}</h1>
          <p class="auth-sub">
            ${
              needed
                ? 'First-time local setup. This account manages companies, employees, tickets, and documents.'
                : 'Private company workspace. Authorized employee login required.'
            }
          </p>
          ${errorMsg ? `<div class="auth-error" id="auth-error">${esc(errorMsg)}</div>` : '<div id="auth-error"></div>'}
          ${
            needed
              ? `<div class="field">
                   <label for="auth-fullname">Full name</label>
                   <input id="auth-fullname" type="text" placeholder="Enter full name" autocomplete="name" required>
                 </div>`
              : ''
          }
          <div class="field">
            <label for="auth-user">Username</label>
            <input id="auth-user" type="text" placeholder="Enter username" autocomplete="username" autocapitalize="none" required>
            ${needed ? '<span class="field-hint">3–40 characters: letters, numbers, dots, underscores, or hyphens.</span>' : ''}
          </div>
          <div class="field">
            <label for="auth-pass">Password</label>
            <div class="pwd-wrap">
              <input id="auth-pass" type="password" placeholder="${needed ? 'Minimum 12 characters' : 'Enter your password'}" autocomplete="${needed ? 'new-password' : 'current-password'}" required>
              <button type="button" class="pwd-toggle" data-action="toggle-auth-pwd">Show</button>
            </div>
          </div>
          <button type="submit" class="btn btn-block" id="auth-submit">${needed ? 'Create account & sign in' : 'Sign in'}</button>
          <div class="auth-badge">${icon('lock', 'inline-ico')} Private internal workspace · Real-time sync</div>
        </form>
      </div>`;
  }

  function filteredTickets() {
    return state.tickets.filter((t) => companyFilter === 'All companies' || t.company === companyFilter);
  }
  function filteredDocs() {
    return state.docs.filter((d) => companyFilter === 'All companies' || d.company === companyFilter);
  }
  function ticketRecentTime(t) {
    return Date.parse(t.statusUpdatedAt || t.lastCommentAt || t.assignedAt || t.createdAt || '') || Number(t.id) || 0;
  }

  function getUnreadReply(t) {
    const comments = t.comments || [];
    if (!comments.length) return null;
    const last = comments[comments.length - 1];
    const isMine = last.mine !== undefined ? last.mine : last.user === state.me.user;
    if (isMine) return null;
    const seenIso = (state.seen && state.seen[t.id]) || '';
    if (seenIso && last.date && Date.parse(last.date) <= Date.parse(seenIso)) return null;
    return last;
  }

  function getNotifications() {
    const ts = filteredTickets();
    const ds = filteredDocs();
    const items = [];
    const limit = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);

    for (const t of ts) {
      const reply = getUnreadReply(t);
      if (reply) {
        items.push({
          kind: 'reply',
          label: 'New reply',
          pill: 'pill-assigned',
          ticket: t,
          reason: `${reply.userName || 'Team'}: "${String(reply.text || '').slice(0, 90)}"`,
        });
        continue;
      }
      if (isAdmin()) {
        if (t.status === 'In review') {
          items.push({
            kind: 'review',
            label: 'Needs review',
            pill: 'pill-in-review',
            ticket: t,
            reason: `Submitted by ${t.assigneeName || 'employee'} — ready to approve or return.`,
          });
        } else if (t.status === 'Waiting for response') {
          items.push({
            kind: 'waiting',
            label: 'Waiting for response',
            pill: 'pill-waiting-for-response',
            ticket: t,
            reason: 'Paused — check ticket for question or clarification.',
          });
        } else if (isOverdue(t)) {
          items.push({
            kind: 'overdue',
            label: 'Overdue',
            pill: 'pill-overdue',
            ticket: t,
            reason: `Past due date (${t.due}).`,
          });
        }
      } else {
        if (t.status === 'Correction required') {
          items.push({
            kind: 'correction',
            label: 'Correction required',
            pill: 'pill-correction-required',
            ticket: t,
            reason: t.reviewNote ? `Reviewer note: ${t.reviewNote}` : 'Changes requested — update and resubmit.',
          });
        } else if (t.status === 'Assigned' && isTicketAssignee(t)) {
          items.push({
            kind: 'assigned',
            label: 'New assignment',
            pill: 'pill-assigned',
            ticket: t,
            reason: 'Assigned to you — click Open to start work.',
          });
        } else if (isOverdue(t)) {
          items.push({
            kind: 'overdue',
            label: 'Overdue',
            pill: 'pill-overdue',
            ticket: t,
            reason: `Past due date (${t.due}).`,
          });
        }
      }
    }

    const expiringDocs = ds.filter((d) => d.expiry && d.expiry <= limit);
    const expiringRegs = isAdmin() ? (state.expiries || []).filter((e) => (companyFilter === 'All companies' || e.company === companyFilter) && e.date && e.date <= limit) : [];
    return { items, expiringDocs, expiringRegs };
  }

  function attentionCount() {
    const n = getNotifications();
    return n.items.length + n.expiringDocs.length + n.expiringRegs.length;
  }

  function enabledCompanyOptions(selected = '') {
    return state.companies
      .filter((c) => state.companyInfo[c]?.active !== false)
      .map((c) => `<option value="${esc(c)}" ${c === selected ? 'selected' : ''}>${esc(c)}</option>`)
      .join('');
  }

  function assigneeOptionsFor(company, selected = '') {
    const users = state.directory.filter((u) => u.companies.includes(company));
    return (
      '<option value="">Unassigned</option>' +
      users
        .map(
          (u) =>
            `<option value="${esc(u.user)}" ${u.user === selected ? 'selected' : ''}>${esc(u.name)}${
              u.job ? ' · ' + esc(u.job) : ''
            }</option>`
        )
        .join('')
    );
  }

  function assigneeHintHtml(company) {
    if (!isAdmin()) {
      return `Only employees with access to ${esc(company)} appear here.`;
    }
    const missing = (state.users || [])
      .filter((u) => u.active && !isUserAdminRole(u) && !(u.companies || []).includes(company))
      .map((u) => u.name || u.user);
    if (missing.length) {
      return `No access to ${esc(company)}: <strong>${esc(missing.join(', '))}</strong>. <button type="button" class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:11.5px;color:var(--teal)" data-action="go" data-page="Users">Manage access →</button>`;
    }
    return `All active employees have access to ${esc(company)}.`;
  }

  function openNewTicketModal() {
    if (!state.companies.some((c) => state.companyInfo[c]?.active !== false)) {
      toast('Add an active company first in the Companies tab.', true);
      return;
    }
    const defaultCompany =
      companyFilter !== 'All companies' && state.companyInfo[companyFilter]?.active !== false
        ? companyFilter
        : state.companies.find((c) => state.companyInfo[c]?.active !== false) || '';
    openModal(
      'Raise new ticket',
      `<form id="new-ticket-form">
        <div class="form-grid">
          <div class="field span-2">
            <label for="nt-title">Subject / issue *</label>
            <input id="nt-title" type="text" placeholder="Brief summary of the issue" required>
          </div>
          <div class="field span-2">
            <label for="nt-desc">Details</label>
            <textarea id="nt-desc" placeholder="Describe what needs to be checked or updated…"></textarea>
          </div>
          <div class="field">
            <label for="nt-company">Company *</label>
            <select id="nt-company">${enabledCompanyOptions(defaultCompany)}</select>
          </div>
          <div class="field">
            <label for="nt-assignee">Assign to</label>
            <select id="nt-assignee">${assigneeOptionsFor(defaultCompany)}</select>
            <span class="field-hint" id="nt-assignee-hint">${assigneeHintHtml(defaultCompany)}</span>
          </div>
          <div class="field">
            <label for="nt-category">Category</label>
            <input id="nt-category" type="text" placeholder="General (or type category)" value="General" autocomplete="off">
          </div>
          <div class="field">
            <label for="nt-priority">Priority</label>
            <select id="nt-priority">
              <option value="Normal">Normal</option>
              <option value="High">High</option>
            </select>
          </div>
          <div class="field">
            <label for="nt-due">Due date</label>
            <input id="nt-due" type="date">
          </div>
          <div class="field">
            <label for="nt-followup">Follow-up date</label>
            <input id="nt-followup" type="date">
          </div>
          ${
            can('upload')
              ? `<div class="field span-2">
                   <label for="nt-file">Attachment (optional, max 10 MB)</label>
                   <input id="nt-file" type="file">
                 </div>`
              : ''
          }
        </div>
        <div class="form-actions">
          <button type="submit" class="btn">Create ticket</button>
          <button type="button" class="btn btn-secondary" data-action="close-modal">Cancel</button>
          <span class="small muted">Immediately visible to all authorized team members</span>
        </div>
      </form>`
    );
  }

  function renderTicketTable(tickets) {
    if (!tickets.length) {
      return `<div class="empty"><strong>No tickets found</strong><span>Raise a new ticket or adjust your filters.</span></div>`;
    }
    return `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Ticket</th>
              <th>Company</th>
              <th>Raised by</th>
              <th>Assigned to</th>
              <th>Priority</th>
              <th>Due</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${tickets
              .map(
                (t) => `
              <tr>
                <td>
                  <button type="button" class="ticket-title-btn" data-action="open-ticket" data-id="${t.id}">${esc(t.title)}</button>
                  <div class="small muted">TK-${t.id} · ${esc(t.category || 'General')}${t.attachment ? ' · Attachment' : ''}${(t.comments || []).length ? ` · ${t.comments.length} comment${t.comments.length === 1 ? '' : 's'}` : ''}</div>
                </td>
                <td>${esc(t.company)}</td>
                <td>${esc(t.ownerName || t.owner)}</td>
                <td>${t.assignee ? `<strong>${esc(t.assigneeName || t.assignee)}</strong>` : '<span class="muted">Unassigned</span>'}</td>
                <td><span class="${pillClass(t.priority)}">${esc(t.priority)}</span></td>
                <td>${t.due ? `<span class="${isOverdue(t) ? 'pill pill-overdue' : 'small'}">${esc(t.due)}${isOverdue(t) ? ' · Overdue' : ''}</span>` : '<span class="muted">—</span>'}</td>
                <td>
                  ${
                    canUpdateTicketStatus(t)
                      ? `<select data-action="change-status" data-id="${t.id}" aria-label="Status for TK-${t.id}">
                           ${allowedStatusesFor(t)
                             .map((s) => `<option value="${esc(s)}" ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`)
                             .join('')}
                         </select>`
                      : `<span class="${pillClass(t.status)}">${esc(t.status)}</span>`
                  }
                </td>
                <td><button type="button" class="btn btn-secondary btn-sm" data-action="open-ticket" data-id="${t.id}">Open</button></td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderTicketCards(tickets) {
    if (!tickets.length) {
      return `<div class="empty"><strong>No tickets</strong><span>Nothing matches this view right now.</span></div>`;
    }
    return `<div class="cards-grid">
      ${tickets
        .map(
          (t) => `
        <div class="ticket-card">
          <h4>${esc(t.title)}</h4>
          <div class="ticket-card-meta">
            TK-${t.id} · ${esc(t.company)}<br>
            ${esc(t.assigneeName || 'Unassigned')} · ${t.due ? esc(t.due) : 'No due date'}
          </div>
          <div class="ticket-card-actions">
            <span class="${pillClass(t.status)}">${esc(t.status)}</span>
            <span class="${pillClass(t.priority)}">${esc(t.priority)}</span>
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-ticket" data-id="${t.id}">Details</button>
          </div>
        </div>`
        )
        .join('')}
    </div>`;
  }

  function renderOverview() {
    const ts = filteredTickets();
    const ds = filteredDocs();
    const active = ts.filter((t) => !isClosed(t.status)).length;
    const inReview = ts.filter((t) => t.status === 'In review').length + ds.filter((d) => d.status === 'Pending review').length;
    const overdueCount = ts.filter(isOverdue).length;
    const closedCount = ts.filter((t) => isClosed(t.status)).length;
    const maxCount = Math.max(1, ...state.companies.map((c) => state.tickets.filter((t) => t.company === c).length));
    const recent = [...ts].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 5);
    const recentAudit = isAdmin() ? (state.audit || []).slice(0, 4) : [];

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Active Tickets</div>
          <div class="kpi-value">${active}</div>
          <div class="kpi-meta">Open, assigned & in progress</div>
        </div>
        <div class="kpi-card amber">
          <div class="kpi-label">Awaiting Review</div>
          <div class="kpi-value">${inReview}</div>
          <div class="kpi-meta">Tickets & documents in review</div>
        </div>
        <div class="kpi-card red">
          <div class="kpi-label">Overdue</div>
          <div class="kpi-value">${overdueCount}</div>
          <div class="kpi-meta">Past due date</div>
        </div>
        <div class="kpi-card green">
          <div class="kpi-label">Closed</div>
          <div class="kpi-value">${closedCount}</div>
          <div class="kpi-meta">Completed requests</div>
        </div>
        ${
          hasDocAccess()
            ? `<div class="kpi-card blue">
                 <div class="kpi-label">Documents</div>
                 <div class="kpi-value">${ds.length}</div>
                 <div class="kpi-meta">Shared company files</div>
               </div>`
            : ''
        }
      </div>

      ${
        isAdmin()
          ? `<div class="split-grid">
               <div class="panel">
                 <div class="panel-head">
                   <div>
                     <h2>Company workload</h2>
                     <p>Click a company to filter the workspace.</p>
                   </div>
                   <button type="button" class="btn btn-secondary btn-sm" data-action="go" data-page="Companies">Manage companies</button>
                 </div>
                 ${
                   state.companies.length
                     ? state.companies
                         .map((c) => {
                           const count = state.tickets.filter((t) => t.company === c).length;
                           const openC = state.tickets.filter((t) => t.company === c && !isClosed(t.status)).length;
                           return `
                             <div class="bar-row" data-action="filter-company" data-company="${esc(c)}">
                               <div class="bar-top">
                                 <strong>${esc(c)}</strong>
                                 <span class="muted">${openC} active / ${count} total</span>
                               </div>
                               <div class="bar-track"><div class="bar-fill" style="width:${Math.round((count / maxCount) * 100)}%"></div></div>
                             </div>`;
                         })
                         .join('')
                     : `<div class="empty"><strong>No companies yet</strong><span>Add a company to start managing tickets and documents.</span></div>`
                 }
               </div>

               <div class="panel">
                 <div class="panel-head">
                   <div>
                     <h2>Recent activity</h2>
                     <p>Latest updates across the workspace.</p>
                   </div>
                   ${(state.audit || []).length > 4 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="go" data-page="Audit">View all (${state.audit.length})</button>` : ''}
                 </div>
                 ${
                   recentAudit.length
                     ? `<ul class="timeline">
                          ${recentAudit
                            .map(
                              (a) => `
                            <li>
                              <div>${esc(a.action)}</div>
                              <div class="timeline-meta">${esc(a.userName || a.user)} · ${fmtDateTime(a.date)}</div>
                            </li>`
                            )
                            .join('')}
                        </ul>`
                     : `<p class="muted">No activity recorded yet.</p>`
                 }
               </div>
             </div>`
          : `<div class="panel">
               <div class="panel-head">
                 <div>
                   <h2>Quick actions</h2>
                   <p>Jump straight into your assigned workspace.</p>
                 </div>
               </div>
               <div class="form-actions">
                 ${can('ticket') ? `<button type="button" class="btn" data-action="open-new-ticket">+ New ticket</button>` : ''}
                 <button type="button" class="btn btn-secondary" data-action="go" data-page="My Work">My Work</button>
                 <button type="button" class="btn btn-secondary" data-action="go" data-page="Task Board">Task Board</button>
                 ${hasDocAccess() ? `<button type="button" class="btn btn-secondary" data-action="go" data-page="Documents">Documents</button>` : ''}
               </div>
             </div>`
      }

      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>${isAdmin() ? 'Recent tickets' : 'Your recent tickets'}</h2>
            <p>${isAdmin() ? 'All tickets across companies sync live.' : 'Tickets assigned to you or raised by you.'}</p>
          </div>
          <div class="form-actions" style="margin:0">
            ${can('ticket') ? `<button type="button" class="btn btn-sm" data-action="open-new-ticket">+ New ticket</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="go" data-page="Tickets">View all</button>
          </div>
        </div>
        ${renderTicketTable(recent)}
      </div>`;
  }

  function renderTicketsPage() {
    let ts = filteredTickets();
    if (ticketStatusFilter !== 'All') {
      ts = ts.filter((t) =>
        ticketStatusFilter === 'Closed' ? isClosed(t.status) : t.status === ticketStatusFilter
      );
    }
    if (ticketPriorityFilter !== 'All') {
      ts = ts.filter((t) => t.priority === ticketPriorityFilter);
    }
    const q = ticketSearch.trim().toLowerCase();
    if (q) {
      ts = ts.filter((t) =>
        [t.id, t.title, t.description, t.company, t.category, t.ownerName, t.assigneeName]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    ts = [...ts].sort((a, b) => Number(b.id) - Number(a.id));

    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Ticket register</h2>
            <p>${ts.length} matching ticket${ts.length === 1 ? '' : 's'} · ${isAdmin() ? 'All workspace tickets' : 'Assigned to you or raised by you'}</p>
          </div>
          ${can('ticket') ? `<button type="button" class="btn" data-action="open-new-ticket">+ New ticket</button>` : ''}
        </div>
        <div class="filter-bar">
          <input type="search" id="ticket-search" placeholder="Search subject, ID, company, assignee…" value="${esc(ticketSearch)}">
          <select id="ticket-status-filter">
            <option value="All">All statuses</option>
            ${STAGES.map((s) => `<option value="${esc(s)}" ${s === ticketStatusFilter ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
          <select id="ticket-priority-filter">
            <option value="All">All priorities</option>
            <option value="High" ${ticketPriorityFilter === 'High' ? 'selected' : ''}>High</option>
            <option value="Normal" ${ticketPriorityFilter === 'Normal' ? 'selected' : ''}>Normal</option>
          </select>
        </div>
        ${renderTicketTable(ts)}
      </div>`;
  }

  function renderStatusBanner(t) {
    const canAct = canUpdateTicketStatus(t);
    const reviewer = canCloseTickets();
    const s = t.status === 'Resolved' ? 'Closed' : t.status;
    let cls = '';
    let heading = '';
    let desc = '';
    let actions = '';

    if (s === 'Open') {
      heading = 'Status: Open';
      desc = t.assignee
        ? 'Ready to be moved to Assigned.'
        : 'Unassigned — choose an employee to assign this ticket.';
      if (!t.assignee && isAdmin()) {
        actions = `<button type="button" class="btn btn-sm" data-action="open-assign-modal" data-id="${t.id}">Assign ticket</button>`;
      }
    } else if (s === 'Assigned') {
      cls = 'assigned';
      heading = 'Status: Assigned';
      desc = isTicketAssignee(t)
        ? 'This task is assigned to you. Start work when you begin.'
        : 'Assigned and waiting for work to begin.';
      if (canAct) {
        actions = `<button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="In progress">Start work</button>`;
      }
    } else if (s === 'In progress') {
      cls = 'in-progress';
      heading = 'Status: In progress';
      desc = 'Work is currently underway. Submit for review once finished.';
      if (canAct) {
        actions = `
          <button type="button" class="btn btn-secondary btn-sm" data-action="quick-status" data-id="${t.id}" data-status="Waiting for response">Waiting for response</button>
          <button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="In review">Submit for review</button>`;
      }
    } else if (s === 'Waiting for response') {
      cls = 'waiting';
      heading = 'Status: Waiting for response';
      desc = 'Task is paused awaiting information or clarification.';
      if (canAct) {
        actions = `<button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="In progress">Resume work</button>`;
      }
    } else if (s === 'In review') {
      cls = 'in-review';
      heading = 'Status: In review';
      desc = reviewer
        ? 'Work has been submitted. Review and approve to close, or return for correction.'
        : 'Your work is submitted and awaiting administrator review. You will see it move to Closed or Correction required here.';
      if (reviewer) {
        actions = `
          <button type="button" class="btn btn-secondary btn-sm" data-action="quick-status" data-id="${t.id}" data-status="Correction required">Return for correction</button>
          <button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="Closed">Approve & close</button>`;
      }
    } else if (s === 'Correction required') {
      cls = 'correction';
      heading = 'Status: Correction required';
      desc = t.reviewNote
        ? `Reviewer note: ${t.reviewNote}`
        : 'Changes were requested. Review the discussion notes, update your work, and resubmit for review.';
      if (canAct) {
        actions = `<button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="In progress">Resume work</button>`;
      }
    } else if (s === 'Closed') {
      cls = 'closed';
      heading = 'Status: Closed';
      desc = t.closedAt
        ? `Completed and closed on ${fmtDateTime(t.closedAt)}.`
        : 'This task has been completed and closed.';
      if (isAdmin()) {
        actions = `<button type="button" class="btn btn-secondary btn-sm" data-action="quick-status" data-id="${t.id}" data-status="In progress">Reopen</button>`;
      }
    }

    return `
      <div class="status-banner ${cls}">
        <div>
          <strong>${esc(heading)}</strong>
          <span>${esc(desc)}</span>
        </div>
        ${actions ? `<div class="form-actions" style="margin:0">${actions}</div>` : ''}
      </div>`;
  }

  function renderTicketDetail() {
    const t = state.tickets.find((x) => Number(x.id) === Number(activeTicketId));
    if (!t) {
      activeTicketId = null;
      return renderTicketsPage();
    }
    const normalizedStatus = t.status === 'Resolved' ? 'Closed' : t.status;
    let currentIdx = MAIN_PIPELINE.indexOf(normalizedStatus);
    if (currentIdx === -1) currentIdx = 2; // side states sit near In progress
    const linkedDocs = state.docs.filter((d) => Number(d.ticketId) === Number(t.id) || d.id === t.attachment);
    const canActOnTicket = canUpdateTicketStatus(t);
    const canComment = isAdmin() || can('status') || isTicketAssignee(t) || t.owner === state.me.user;
    const next = nextStage(t.status);
    const needsAssigneeFirst = next && !t.assignee && ['Assigned', 'In progress', 'Waiting for response', 'In review'].includes(next);
    const allowQuickNext = next && (needsAssigneeFirst ? isAdmin() : (canCloseTickets() || (canActOnTicket && next !== 'Closed')));

    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <button type="button" class="btn btn-secondary btn-sm no-print" data-action="close-ticket">← Back to tickets</button>
            <h2 style="margin-top:12px;font-size:22px">${esc(t.title)}</h2>
            <p>
              <strong>TK-${t.id}</strong> · ${esc(t.company)} · Raised by ${esc(t.ownerName || t.owner)}
              · ${fmtDateTime(t.createdAt)}
            </p>
          </div>
          <div class="form-actions" style="margin:0">
            <span class="${pillClass(t.status)}">${esc(t.status)}</span>
            <span class="${pillClass(t.priority)}">${esc(t.priority)}</span>
            ${
              allowQuickNext
                ? needsAssigneeFirst
                  ? `<button type="button" class="btn btn-sm" data-action="open-assign-modal" data-id="${t.id}">Assign ticket</button>`
                  : `<button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="${esc(next)}">${next === 'In review' ? 'Submit for review' : next === 'Closed' ? 'Approve & close' : 'Move to ' + esc(next)} →</button>`
                : ''
            }
            <button type="button" class="btn btn-secondary btn-sm no-print" data-action="print">Print</button>
          </div>
        </div>

        <div class="stepper" aria-label="Ticket progress">
          ${MAIN_PIPELINE.map((stage, i) => {
            const cls = i < currentIdx || normalizedStatus === 'Closed' ? 'done' : i === currentIdx ? 'current' : '';
            return `<div class="step ${cls}">
              <div class="step-dot">${cls === 'done' ? '✓' : i + 1}</div>
              <div class="step-label">${esc(stage)}</div>
            </div>`;
          }).join('')}
        </div>

        ${renderStatusBanner(t)}

        ${t.description ? `<p style="white-space:pre-wrap;background:#f6f9fc;border:1px solid #e5edf4;border-radius:10px;padding:13px 15px">${esc(t.description)}</p>` : ''}
      </div>

      <div class="detail-grid">
        <div>
          <div class="panel">
            <div class="panel-head"><h2>Subtasks checklist</h2></div>
            ${
              (t.subtasks || []).length
                ? (t.subtasks || [])
                    .map(
                      (s, i) => `
                  <div class="subtask-row ${s.done ? 'done' : ''}">
                    <label>
                      <input type="checkbox" ${s.done ? 'checked' : ''} ${canActOnTicket ? '' : 'disabled'} data-action="toggle-subtask" data-id="${t.id}" data-index="${i}">
                      <span>${esc(s.text)}</span>
                    </label>
                    ${isAdmin() || t.owner === state.me.user ? `<button type="button" class="btn btn-ghost btn-sm" data-action="remove-subtask" data-id="${t.id}" data-index="${i}">Remove</button>` : ''}
                  </div>`
                    )
                    .join('')
                : `<p class="muted small">No checklist items yet.</p>`
            }
            ${
              canActOnTicket
                ? `<form id="subtask-form" data-id="${t.id}" class="form-actions">
                     <input id="subtask-text" type="text" placeholder="Add a checklist step…" style="flex:1;min-width:180px">
                     <button type="submit" class="btn btn-sm">Add step</button>
                   </form>`
                : ''
            }
          </div>

          <div class="panel">
            <div class="panel-head">
              <div>
                <h2>Discussion</h2>
                <p>${isAdmin() ? 'Visible to you and the assigned employee.' : 'Visible to you and your administrator.'}</p>
              </div>
              ${(t.comments || []).length > 3 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="view-comments" data-id="${t.id}">View all (${t.comments.length})</button>` : ''}
            </div>
            ${
              (t.comments || []).length
                ? (t.comments || [])
                    .slice(-3)
                    .map(
                      (c) => `
                  <div class="comment-card">
                    <div class="comment-meta">
                      <strong>${esc(c.userName || c.user)}</strong>
                      <span class="muted">${fmtDateTime(c.date)}</span>
                    </div>
                    <div class="comment-body">${esc(c.text)}</div>
                  </div>`
                    )
                    .join('')
                : `<p class="muted small">No comments yet.</p>`
            }
            ${
              canComment
                ? `<form id="comment-form" data-id="${t.id}">
                     <textarea id="comment-text" placeholder="Write an update or question…" style="min-height:68px"></textarea>
                     <div class="form-actions" style="margin-top:8px">
                       <button type="submit" class="btn btn-sm">Post comment</button>
                     </div>
                   </form>`
                : ''
            }
          </div>

          <div class="panel">
            <div class="panel-head"><h2>Attachments</h2></div>
            ${
              linkedDocs.length
                ? linkedDocs
                    .map(
                      (d) => `
                  <div class="subtask-row">
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis">${esc(d.name)}<br><small class="muted">${esc(d.status)}</small></span>
                    ${can('download') ? `<a class="btn btn-secondary btn-sm" href="/api/download?id=${encodeURIComponent(d.id)}">Download</a>` : ''}
                  </div>`
                    )
                    .join('')
                : `<p class="muted small">No files attached yet.</p>`
            }
            ${
              can('upload')
                ? `<form id="ticket-attach-form" data-id="${t.id}" class="form-actions" style="margin-top:10px">
                     <input id="ticket-attach-file" type="file" style="flex:1;min-width:160px">
                     <button type="submit" class="btn btn-secondary btn-sm">Attach</button>
                   </form>`
                : ''
            }
          </div>
        </div>

        <div>
          <div class="panel">
            <div class="panel-head"><h2>${isAdmin() ? 'Assignment & details' : 'Ticket details'}</h2></div>
            ${
              isAdmin()
                ? `<form id="ticket-details-form" data-id="${t.id}">
                     <div class="form-grid" style="grid-template-columns:1fr 1fr">
                       <div class="field span-2">
                         <label for="td-status">Status</label>
                         <select id="td-status">
                           ${[...STAGES, ...(t.status === 'Resolved' ? ['Resolved'] : [])]
                             .map((s) => `<option value="${esc(s)}" ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`)
                             .join('')}
                         </select>
                       </div>
                       <div class="field span-2">
                         <label for="td-assignee">Assigned to</label>
                         <select id="td-assignee">
                           ${assigneeOptionsFor(t.company, t.assignee)}
                         </select>
                         <span class="field-hint">${assigneeHintHtml(t.company)}</span>
                       </div>
                       <div class="field">
                         <label for="td-priority">Priority</label>
                         <select id="td-priority">
                           <option value="Normal" ${t.priority === 'Normal' ? 'selected' : ''}>Normal</option>
                           <option value="High" ${t.priority === 'High' ? 'selected' : ''}>High</option>
                         </select>
                       </div>
                       <div class="field">
                         <label for="td-category">Category</label>
                         <input id="td-category" type="text" value="${esc(t.category || '')}">
                       </div>
                       <div class="field">
                         <label for="td-due">Due date</label>
                         <input id="td-due" type="date" value="${esc(t.due || '')}">
                       </div>
                       <div class="field">
                         <label for="td-followup">Follow-up</label>
                         <input id="td-followup" type="date" value="${esc(t.followup || '')}">
                       </div>
                       <div class="field">
                         <label for="td-estimate">Estimate (hrs)</label>
                         <input id="td-estimate" type="text" value="${esc(t.estimate || '')}">
                       </div>
                       <div class="field">
                         <label for="td-actual">Actual (hrs)</label>
                         <input id="td-actual" type="text" value="${esc(t.actual || '')}">
                       </div>
                       <div class="field span-2">
                         <label for="td-recurrence">Recurrence note</label>
                         <input id="td-recurrence" type="text" placeholder="Optional schedule note" value="${esc(t.recurrence || '')}">
                       </div>
                     </div>
                     <button type="submit" class="btn btn-sm">Save changes</button>
                   </form>`
                : `<div class="info-list">
                     <div><strong>Assigned to:</strong> ${esc(t.assigneeName || 'Unassigned')}</div>
                     <div><strong>Priority:</strong> <span class="${pillClass(t.priority)}">${esc(t.priority)}</span></div>
                     <div><strong>Category:</strong> ${esc(t.category || 'General')}</div>
                     <div><strong>Due date:</strong> ${esc(t.due || '—')}</div>
                     <div><strong>Follow-up:</strong> ${esc(t.followup || '—')}</div>
                   </div>
                   ${
                     canUpdateTicketStatus(t)
                       ? `<form id="ticket-details-form" data-id="${t.id}" style="margin-top:14px">
                            <div class="field">
                              <label for="td-status">Update status</label>
                              <select id="td-status">
                                ${allowedStatusesFor(t)
                                  .map((s) => `<option value="${esc(s)}" ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`)
                                  .join('')}
                              </select>
                            </div>
                            <button type="submit" class="btn btn-sm" style="margin-top:10px">Update status</button>
                          </form>`
                       : ''
                   }`
            }
          </div>
        </div>
      </div>

      ${
        isAdmin()
          ? (() => {
              const allHist = [...(t.history || [])].reverse();
              const topHist = allHist.slice(0, 3);
              return `<div class="panel">
                <div class="panel-head">
                  <div>
                    <h2>Activity history</h2>
                    <p>${allHist.length ? `Showing latest ${topHist.length} of ${allHist.length} updates` : 'No updates recorded yet.'}</p>
                  </div>
                  ${allHist.length > 3 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="view-history" data-id="${t.id}">View all (${allHist.length})</button>` : ''}
                </div>
                ${
                  topHist.length
                    ? `<div class="history-compact">
                         ${topHist
                           .map(
                             (h) => `
                           <div class="history-chip">
                             <div>${esc(h.text)}</div>
                             <div class="timeline-meta">${esc(h.userName || h.user)} · ${fmtDateTime(h.at)}</div>
                           </div>`
                           )
                           .join('')}
                       </div>`
                    : ''
                }
              </div>`;
            })()
          : ''
      }`;
  }

  function renderMyWork() {
    const ts = filteredTickets();
    const assigned = ts.filter((t) => t.status === 'Assigned');
    const inProg = ts.filter((t) => t.status === 'In progress' || t.status === 'Waiting for response' || t.status === 'Correction required');
    const inRev = ts.filter((t) => t.status === 'In review');
    const closed = ts.filter((t) => isClosed(t.status));
    const raised = ts.filter((t) => t.owner === state.me.user);

    let list = assigned;
    if (myWorkTab === 'active') list = ts.filter((t) => isTicketAssignee(t) && !isClosed(t.status));
    else if (myWorkTab === 'inprogress') list = inProg;
    else if (myWorkTab === 'review') list = inRev;
    else if (myWorkTab === 'closed') list = closed;
    else if (myWorkTab === 'raised') list = raised;
    else list = assigned;

    const myActiveCount = ts.filter((t) => isTicketAssignee(t) && !isClosed(t.status)).length;

    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>My work</h2>
            <p>See clearly which tasks are Assigned, In progress, In review, or Closed.</p>
          </div>
          ${can('ticket') ? `<button type="button" class="btn btn-sm" data-action="open-new-ticket">+ New ticket</button>` : ''}
        </div>
        <div class="tabs">
          <button type="button" class="tab-btn ${myWorkTab === 'assigned' ? 'active' : ''}" data-action="mywork-tab" data-tab="assigned">Assigned (${assigned.length})</button>
          <button type="button" class="tab-btn ${myWorkTab === 'inprogress' ? 'active' : ''}" data-action="mywork-tab" data-tab="inprogress">In progress (${inProg.length})</button>
          <button type="button" class="tab-btn ${myWorkTab === 'review' ? 'active' : ''}" data-action="mywork-tab" data-tab="review">In review (${inRev.length})</button>
          <button type="button" class="tab-btn ${myWorkTab === 'closed' ? 'active' : ''}" data-action="mywork-tab" data-tab="closed">Closed (${closed.length})</button>
          ${isAdmin() || can('ticket') ? `<button type="button" class="tab-btn ${myWorkTab === 'raised' ? 'active' : ''}" data-action="mywork-tab" data-tab="raised">Raised by me (${raised.length})</button>` : ''}
        </div>
        ${renderTicketCards(list)}
      </div>`;
  }

  function renderBoardCard(t) {
    const next = nextStage(t.status);
    const needsAssignee = next && !t.assignee && ['Assigned', 'In progress', 'Waiting for response', 'In review'].includes(next);
    const showMove = next && !needsAssignee && (canCloseTickets() || (canUpdateTicketStatus(t) && next !== 'Closed'));
    const showAssign = needsAssignee && isAdmin();
    const hasUnread = Boolean(getUnreadReply(t));
    return `
      <div class="ticket-card">
        <h4>${esc(t.title)}</h4>
        <div class="ticket-card-meta">
          ${esc(t.company)}<br>
          ${esc(t.assigneeName || 'Unassigned')}${t.due ? ' · Due ' + esc(t.due) : ''}
          ${hasUnread ? '<br><span class="pill pill-assigned" style="margin-top:4px">New reply</span>' : ''}
        </div>
        <div class="ticket-card-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-ticket" data-id="${t.id}">Open</button>
          ${
            showAssign
              ? `<button type="button" class="btn btn-sm" data-action="open-assign-modal" data-id="${t.id}">Assign</button>`
              : showMove
              ? `<button type="button" class="btn btn-sm" data-action="quick-status" data-id="${t.id}" data-status="${esc(next)}">${next === 'In review' ? 'Submit review' : next === 'Closed' ? 'Close' : esc(next) + ' →'}</button>`
              : ''
          }
        </div>
      </div>`;
  }

  function renderBoard() {
    const ts = filteredTickets();
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Task board</h2>
            <p>Showing the most recent ticket per stage. Use View all to browse every item in a stage.</p>
          </div>
          ${can('ticket') ? `<button type="button" class="btn btn-sm" data-action="open-new-ticket">+ New ticket</button>` : ''}
        </div>
        <div class="board">
          ${STAGES.map((stage) => {
            const items = ts
              .filter((t) => (stage === 'Closed' ? isClosed(t.status) : t.status === stage))
              .sort((a, b) => ticketRecentTime(b) - ticketRecentTime(a));
            const latest = items[0];
            return `
              <section class="board-col">
                <div class="board-col-head">
                  <span>${esc(stage)}</span>
                  <span class="board-count">${items.length}</span>
                </div>
                ${
                  latest
                    ? `${renderBoardCard(latest)}
                       ${items.length > 1 ? `<button type="button" class="btn btn-secondary btn-sm btn-block" data-action="view-stage" data-stage="${esc(stage)}">View all (${items.length})</button>` : ''}`
                    : `<p class="muted small" style="text-align:center;padding:12px 0">No tickets</p>`
                }
              </section>`;
          }).join('')}
        </div>
      </div>`;
  }

  function renderCalendar() {
    const ts = filteredTickets()
      .filter((t) => t.due || t.followup)
      .sort((a, b) => (a.due || a.followup).localeCompare(b.due || b.followup));
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Deadlines & follow-ups</h2>
            <p>Sorted chronologically across your authorized companies.</p>
          </div>
        </div>
        ${renderTicketCards(ts)}
      </div>`;
  }

  function renderCompanies() {
    if (!isAdmin()) return '';
    const editing = editingCompanyIndex !== null ? state.companies[editingCompanyIndex] : null;
    const info = editing ? state.companyInfo[editing] || {} : {};
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Company directory</h2>
            <p>Only assigned employees can view each company's confidential tickets and files.</p>
          </div>
          ${isAdmin() ? `<button type="button" class="btn btn-sm" data-action="edit-company" data-index="-1">+ Add company</button>` : ''}
        </div>
        ${
          editingCompanyIndex !== null && isAdmin()
            ? `<form id="company-form" class="item-card" style="margin-bottom:18px;background:#f8fbfd">
                 <h3>${editingCompanyIndex < 0 ? 'Add company' : 'Edit company'}</h3>
                 <div class="form-grid">
                   <div class="field span-2">
                     <label for="co-name">Company name *</label>
                     <input id="co-name" type="text" value="${esc(editing || '')}" required>
                   </div>
                   ${Object.entries({
                     contact: 'Contact person',
                     email: 'Email',
                     phone: 'Phone',
                     tax: 'Tax / VAT / GST number',
                     registration: 'Registration number',
                     address: 'Full address',
                   })
                     .map(
                       ([k, label]) => `
                     <div class="field ${k === 'address' ? 'span-2' : ''}">
                       <label for="co-${k}">${label}</label>
                       <input id="co-${k}" type="text" value="${esc(info[k] || '')}">
                     </div>`
                     )
                     .join('')}
                 </div>
                 <div class="form-actions">
                   <button type="submit" class="btn btn-sm">Save company</button>
                   <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-company">Cancel</button>
                 </div>
               </form>`
            : ''
        }
        ${
          state.companies.length
            ? `<div class="cards-grid">
                 ${state.companies
                   .map((c, i) => {
                     const ci = state.companyInfo[c] || {};
                     const active = ci.active !== false;
                     const docCount = state.docs.filter((d) => d.company === c).length;
                     const ticketCount = state.tickets.filter((t) => t.company === c).length;
                     return `
                       <div class="item-card">
                         <h3><span>${esc(c)}</span> <span class="${pillClass(active ? 'Active' : 'Disabled')}">${active ? 'Active' : 'Disabled'}</span></h3>
                         <div class="info-list">
                           <div><strong>Contact:</strong> ${esc(ci.contact || '—')}</div>
                           <div><strong>Email:</strong> ${esc(ci.email || '—')}</div>
                           <div><strong>Phone:</strong> ${esc(ci.phone || '—')}</div>
                           <div><strong>Tax/Reg:</strong> ${esc(ci.tax || '—')} ${ci.registration ? '· ' + esc(ci.registration) : ''}</div>
                           <div><strong>Address:</strong> ${esc(ci.address || '—')}</div>
                           <div class="small muted" style="margin-top:6px">${ticketCount} tickets · ${docCount} documents</div>
                           ${
                             isAdmin()
                               ? `<div class="small muted">Team: ${
                                   state.users
                                     .filter((u) => u.companies.includes(c))
                                     .map((u) => esc(u.name))
                                     .join(', ') || 'Admins only'
                                 }</div>`
                               : ''
                           }
                         </div>
                         ${
                           isAdmin()
                             ? `<div class="form-actions">
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="edit-company" data-index="${i}">Edit</button>
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="company-toggle" data-company="${esc(c)}">${active ? 'Disable' : 'Enable'}</button>
                                  <button type="button" class="btn btn-danger-soft btn-sm" data-action="company-remove" data-company="${esc(c)}">Remove</button>
                                </div>`
                             : ''
                         }
                       </div>`;
                   })
                   .join('')}
               </div>`
            : `<div class="empty"><strong>No companies yet</strong><span>Add a company to start raising tickets and uploading documents.</span></div>`
        }
      </div>`;
  }

  function renderDocuments(reviewOnly = false) {
    const ds = filteredDocs().filter((d) => !reviewOnly || d.status !== 'Approved');
    const reviewTickets = reviewOnly ? filteredTickets().filter((t) => t.status === 'In review') : [];
    const editingDoc = activeDocId ? state.docs.find((d) => d.id === activeDocId) : null;

    if (editingDoc) {
      return `
        <div class="panel">
          <div class="panel-head">
            <div>
              <button type="button" class="btn btn-secondary btn-sm" data-action="close-doc">← Back</button>
              <h2 style="margin-top:10px">${esc(editingDoc.name)}</h2>
              <p>${esc(editingDoc.company)} · Uploaded by ${esc(editingDoc.uploadedByName || editingDoc.uploadedBy)}</p>
            </div>
          </div>
          <form id="doc-detail-form" data-id="${esc(editingDoc.id)}">
            <div class="form-grid">
              <div class="field"><label for="dd-folder">Folder</label><input id="dd-folder" type="text" value="${esc(editingDoc.folder || '')}"></div>
              <div class="field"><label for="dd-category">Category</label><input id="dd-category" type="text" value="${esc(editingDoc.category || '')}"></div>
              <div class="field"><label for="dd-expiry">Expiry date</label><input id="dd-expiry" type="date" value="${esc(editingDoc.expiry || '')}"></div>
              <div class="field span-2"><label for="dd-notes">Notes</label><textarea id="dd-notes">${esc(editingDoc.notes || '')}</textarea></div>
            </div>
            <button type="submit" class="btn btn-sm">Save metadata</button>
          </form>
        </div>`;
    }

    return `
      ${
        reviewOnly && reviewTickets.length
          ? `<div class="panel">
               <div class="panel-head"><h2>Tickets awaiting review (${reviewTickets.length})</h2></div>
               ${renderTicketTable(reviewTickets)}
             </div>`
          : ''
      }
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>${reviewOnly ? 'Documents awaiting review' : 'Document library'}</h2>
            <p>All files are protected behind login and synced across authorized users.</p>
          </div>
        </div>
        ${
          !reviewOnly && can('upload')
            ? `<form id="upload-form" class="form-grid" style="align-items:end;margin-bottom:18px;background:#f6f9fc;padding:14px;border-radius:10px;border:1px solid #e5edf4">
                 <div class="field">
                   <label for="up-company">Company</label>
                   <select id="up-company">${enabledCompanyOptions()}</select>
                 </div>
                 <div class="field">
                   <label for="up-files">Files (max 10 MB each)</label>
                   <input id="up-files" type="file" multiple required>
                 </div>
                 <div><button type="submit" class="btn">Upload files</button></div>
               </form>`
            : ''
        }
        ${
          ds.length
            ? `<div class="table-wrap">
                 <table>
                   <thead>
                     <tr>
                       <th>Document</th>
                       <th>Company</th>
                       <th>Uploaded by</th>
                       <th>Date</th>
                       <th>Status</th>
                       <th>Reviewed by</th>
                       <th>Actions</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${ds
                       .map(
                         (d) => `
                       <tr>
                         <td>
                           ${can('download') ? `<a href="/api/download?id=${encodeURIComponent(d.id)}"><strong>${esc(d.name)}</strong></a>` : `<strong>${esc(d.name)}</strong>`}
                           <div class="small muted">${esc(d.folder || '—')} / ${esc(d.category || '—')}${d.expiry ? ' · Exp: ' + esc(d.expiry) : ''}</div>
                         </td>
                         <td>${esc(d.company)}</td>
                         <td>${esc(d.uploadedByName || d.uploadedBy || '—')}</td>
                         <td class="small">${fmtDateTime(d.date)}</td>
                         <td><span class="${pillClass(d.status)}">${esc(d.status)}</span></td>
                         <td>${esc(d.reviewedByName || '—')}</td>
                         <td>
                           <div class="form-actions" style="margin:0;gap:5px">
                             ${can('upload') ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-doc" data-id="${esc(d.id)}">Details</button>` : ''}
                             ${can('review') ? `<button type="button" class="btn btn-sm" data-action="review-doc" data-id="${esc(d.id)}" data-status="Approved">Approve</button>` : ''}
                             ${can('review') ? `<button type="button" class="btn btn-secondary btn-sm" data-action="review-doc" data-id="${esc(d.id)}" data-status="Correction required">Return</button>` : ''}
                             ${can('delete') ? `<button type="button" class="btn btn-danger-soft btn-sm" data-action="delete-doc" data-id="${esc(d.id)}">Delete</button>` : ''}
                           </div>
                         </td>
                       </tr>`
                       )
                       .join('')}
                   </tbody>
                 </table>
               </div>`
            : `<div class="empty"><strong>No documents</strong><span>${reviewOnly ? 'All documents have been reviewed.' : 'Upload invoices, certificates, or supporting proofs here.'}</span></div>`
        }
      </div>`;
  }

  function renderExtras(kind) {
    if (!isAdmin()) return '';
    const isContact = kind === 'contact';
    const rawList = isContact ? state.contacts : state.expiries;
    const list = rawList.filter(
      (x) => companyFilter === 'All companies' || x.company === companyFilter
    );
    const editing = editingExtraId ? rawList.find((x) => x.id === editingExtraId) : null;
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>${isContact ? 'Contacts' : 'Expiry register'}</h2>
            <p>${isContact ? 'Client and vendor contact directory.' : 'Track licenses, contracts, and renewal dates. Edit an existing item to renew it without duplicates.'}</p>
          </div>
        </div>
        ${
          isAdmin()
            ? `<form id="extra-form" data-kind="${kind}" data-id="${editing ? esc(editing.id) : ''}" class="form-grid" style="align-items:end;background:#f6f9fc;padding:14px;border-radius:10px;border:1px solid #e5edf4;margin-bottom:18px">
                 <div class="field"><label for="ex-company">Company</label><select id="ex-company">${enabledCompanyOptions(editing ? editing.company : '')}</select></div>
                 <div class="field"><label for="ex-name">Name *</label><input id="ex-name" type="text" value="${editing ? esc(editing.name || '') : ''}" required></div>
                 <div class="field"><label for="ex-type">Type</label><input id="ex-type" type="text" value="${editing ? esc(editing.type || '') : ''}" placeholder="${isContact ? 'Contact role / type' : 'Record type'}"></div>
                 ${
                   isContact
                     ? `<div class="field"><label for="ex-email">Email</label><input id="ex-email" type="email" value="${editing ? esc(editing.email || '') : ''}"></div>
                        <div class="field"><label for="ex-phone">Phone</label><input id="ex-phone" type="tel" value="${editing ? esc(editing.phone || '') : ''}"></div>`
                     : `<div class="field"><label for="ex-date">Expiry date</label><input id="ex-date" type="date" value="${editing ? esc(editing.date || '') : ''}"></div>`
                 }
                 <div class="field span-2"><label for="ex-notes">Notes</label><input id="ex-notes" type="text" value="${editing ? esc(editing.notes || '') : ''}"></div>
                 <div class="form-actions" style="margin:0">
                   <button type="submit" class="btn btn-sm">${editing ? 'Save changes' : 'Add ' + (isContact ? 'contact' : 'expiry')}</button>
                   ${editing ? `<button type="button" class="btn btn-secondary btn-sm" data-action="cancel-extra">Cancel</button>` : ''}
                 </div>
               </form>`
            : ''
        }
        ${
          list.length
            ? `<div class="cards-grid">
                 ${list
                   .map(
                     (x) => `
                   <div class="item-card">
                     <h3>${esc(x.name)}</h3>
                     <div class="info-list">
                       <div><strong>Company:</strong> ${esc(x.company)}</div>
                       <div><strong>Type:</strong> ${esc(x.type || '—')}</div>
                       ${
                         isContact
                           ? `<div><strong>Email:</strong> ${esc(x.email || '—')}</div><div><strong>Phone:</strong> ${esc(x.phone || '—')}</div>`
                           : `<div><strong>Expiry date:</strong> ${esc(x.date || '—')}</div>`
                       }
                       ${x.notes ? `<div class="small muted">${esc(x.notes)}</div>` : ''}
                     </div>
                     <div class="form-actions" style="margin:0">
                       <button type="button" class="btn btn-secondary btn-sm" data-action="edit-extra" data-id="${esc(x.id)}">${isContact ? 'Edit' : 'Renew / Edit'}</button>
                       <button type="button" class="btn btn-danger-soft btn-sm" data-action="remove-extra" data-kind="${kind}" data-id="${esc(x.id)}">Remove</button>
                     </div>
                   </div>`
                   )
                   .join('')}
               </div>`
            : `<div class="empty"><strong>No records yet</strong><span>Added items will appear here.</span></div>`
        }
      </div>`;
  }

  function renderReports() {
    if (!isAdmin()) return '';
    const ts = filteredTickets();
    const overdue = ts.filter(isOverdue).length;
    const closed = ts.filter((t) => isClosed(t.status)).length;
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Ticket report</h2>
            <p>${ts.length} total · ${overdue} overdue · ${closed} closed</p>
          </div>
          <div class="form-actions" style="margin:0">
            <button type="button" class="btn btn-sm" data-action="export-csv">Export CSV (Excel)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="print">Print / Save PDF</button>
          </div>
        </div>
        <h3 style="margin:14px 0 10px">Employee workload</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Employee</th><th>Role</th><th>Open assigned</th><th>In review</th><th>Closed</th></tr></thead>
            <tbody>
              ${state.directory
                .map((u) => {
                  const mine = ts.filter((t) => t.assignee === u.user);
                  return `<tr>
                    <td><strong>${esc(u.name)}</strong></td>
                    <td>${esc(u.job || u.role)}</td>
                    <td>${mine.filter((t) => !isClosed(t.status)).length}</td>
                    <td>${mine.filter((t) => t.status === 'In review').length}</td>
                    <td>${mine.filter((t) => isClosed(t.status)).length}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderNotifications() {
    const { items, expiringDocs, expiringRegs } = getNotifications();
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Action required</h2>
            <p>${isAdmin() ? 'New replies, tickets awaiting review, stalled requests, and overdue items.' : 'New assignments, replies from your administrator, corrections, and overdue tasks.'}</p>
          </div>
        </div>
        ${
          items.length
            ? `<div class="cards-grid">
                 ${items
                   .map(
                     (n) => `
                   <div class="ticket-card">
                     <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">
                       <span class="pill ${n.pill}">${esc(n.label)}</span>
                       <span class="small muted">TK-${n.ticket.id}</span>
                     </div>
                     <h4>${esc(n.ticket.title)}</h4>
                     <div class="ticket-card-meta">
                       ${esc(n.ticket.company)} · ${esc(n.ticket.assigneeName || 'Unassigned')}<br>
                       ${esc(n.reason)}
                     </div>
                     <div class="ticket-card-actions">
                       <button type="button" class="btn btn-sm" data-action="open-ticket" data-id="${n.ticket.id}">Open ticket</button>
                     </div>
                   </div>`
                   )
                   .join('')}
               </div>`
            : `<div class="empty"><strong>All caught up</strong><span>No pending notifications right now.</span></div>`
        }
      </div>
      ${
        expiringDocs.length || expiringRegs.length
          ? `<div class="panel">
               <div class="panel-head"><h2>Expiring within 30 days</h2></div>
               ${expiringDocs.map((d) => `<div class="subtask-row"><span style="flex:1"><strong>${esc(d.name)}</strong> · ${esc(d.company)} · Document expires ${esc(d.expiry)}</span>${can('upload') ? `<button type="button" class="btn btn-secondary btn-sm" data-action="edit-expiry-doc" data-id="${esc(d.id)}">Update date</button>` : ''}</div>`).join('')}
               ${expiringRegs.map((e) => `<div class="subtask-row"><span style="flex:1"><strong>${esc(e.name)}</strong> · ${esc(e.company)} · ${esc(e.type || 'Record')} expires ${esc(e.date)}</span><button type="button" class="btn btn-secondary btn-sm" data-action="edit-expiry-from-notif" data-id="${esc(e.id)}">Renew / Edit</button><button type="button" class="btn btn-danger-soft btn-sm" data-action="remove-extra" data-kind="expiry" data-id="${esc(e.id)}">Remove</button></div>`).join('')}
             </div>`
          : ''
      }`;
  }

  function renderUsers() {
    if (!isAdmin()) return '';
    const editing =
      editingUserIndex !== null
        ? state.users[editingUserIndex] || {
            name: '',
            user: '',
            role: 'Employee',
            job: 'User',
            active: true,
            companies: [],
            permissions: ['ticket', 'status', 'upload', 'download'],
          }
        : null;
    const editingRole = editing ? (editing.role === 'Admin' ? 'Admin' : 'User') : 'User';
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>User management</h2>
            <p>${isSuperAdmin() ? 'Create and manage Admin or User accounts and control workspace access.' : 'Create and manage User accounts and configure company access.'}</p>
          </div>
          <button type="button" class="btn btn-sm" data-action="edit-user" data-index="-1">+ Create account</button>
        </div>
        ${
          lastCreatedCreds
            ? `<div class="callout warn">
                 <div style="flex:1">
                   <strong>New account credentials — copy now</strong>
                   <span>Passwords cannot be retrieved later. Share the password securely separately from the email.</span>
                   <textarea id="creds-box" readonly style="margin-top:8px;min-height:84px">${esc(lastCreatedCreds.text)}</textarea>
                 </div>
                 <div class="form-actions" style="margin:0;flex-direction:column;align-items:stretch">
                   <button type="button" class="btn btn-sm" data-action="copy-creds">Copy credentials</button>
                   <a class="btn btn-secondary btn-sm" href="${esc(lastCreatedCreds.mailto)}">Email username only</a>
                   <button type="button" class="btn btn-ghost btn-sm" data-action="dismiss-creds">Dismiss</button>
                 </div>
               </div>`
            : ''
        }
        ${
          editing
            ? `<form id="user-form" class="item-card" style="background:#f8fbfd;margin-bottom:18px">
                 <h3>${editingUserIndex < 0 ? 'Create account' : 'Edit account'}</h3>
                 <div class="form-grid">
                   <div class="field"><label for="u-name">Full name *</label><input id="u-name" type="text" value="${esc(editing.name || '')}" placeholder="Enter full name" autocomplete="off" required></div>
                   <div class="field"><label for="u-id">Username *</label><input id="u-id" type="text" value="${esc(editing.user || '')}" placeholder="Username (no @ or spaces)" autocomplete="off" autocapitalize="none" ${editingUserIndex >= 0 ? 'disabled' : 'required'}></div>
                   <div class="field">
                     <label for="u-role">Role *</label>
                     <select id="u-role" ${isSuperAdmin() ? '' : 'disabled'}>
                       <option value="User" ${editingRole === 'User' ? 'selected' : ''}>User</option>
                       ${isSuperAdmin() ? `<option value="Admin" ${editingRole === 'Admin' ? 'selected' : ''}>Admin</option>` : ''}
                     </select>
                   </div>
                   <div class="field"><label for="u-email">Email</label><input id="u-email" type="email" value="${esc(editing.email || '')}" autocomplete="off"></div>
                   <div class="field"><label for="u-phone">Phone</label><input id="u-phone" type="tel" value="${esc(editing.phone || '')}" autocomplete="off"></div>
                   <div class="field">
                     <label for="u-pass">${editingUserIndex < 0 ? 'Password (12+ chars) *' : 'New password (optional)'}</label>
                     <div class="pwd-wrap">
                       <input id="u-pass" type="password" autocomplete="new-password" ${editingUserIndex < 0 ? 'required' : ''}>
                       <button type="button" class="pwd-toggle" data-action="toggle-user-pwd">Show</button>
                     </div>
                   </div>
                 </div>
                 <label style="display:inline-flex;align-items:center;gap:8px;font-weight:600;margin:6px 0 14px">
                   <input type="checkbox" id="u-active" ${editing.active !== false ? 'checked' : ''}> Active account
                 </label>
                 <div id="u-admin-note" class="callout" style="display:${editingRole === 'Admin' ? 'flex' : 'none'};margin-bottom:14px">
                   <div>
                     <strong>Admin access selected</strong>
                     <span>Admins can manage all companies, tickets, documents, reports, audit logs, and User accounts. Server backups and Admin role management remain Super Admin only.</span>
                   </div>
                 </div>
                 <div id="u-access-wrap" style="display:${editingRole === 'Admin' ? 'none' : 'block'}">
                   <div class="panel-head" style="margin:10px 0 6px">
                     <h4>Company access</h4>
                     <div class="form-actions" style="margin:0">
                       <button type="button" class="btn btn-secondary btn-sm" data-action="select-all-co" data-val="1">Select all</button>
                       <button type="button" class="btn btn-secondary btn-sm" data-action="select-all-co" data-val="0">Clear</button>
                     </div>
                   </div>
                   <div class="access-grid">
                     ${
                       state.companies.length
                         ? state.companies
                             .map(
                               (c, j) => `<label class="access-item"><input type="checkbox" class="co-check" value="${j}" ${(editing.companies || []).includes(c) ? 'checked' : ''}> ${esc(c)}</label>`
                             )
                             .join('')
                         : `<p class="muted small">Add companies first to grant access.</p>`
                     }
                   </div>
                   <h4>Permissions</h4>
                   <div class="access-grid">
                     ${Object.entries(PERMISSIONS)
                       .map(
                         ([k, label]) => `<label class="access-item"><input type="checkbox" class="perm-check" value="${k}" ${(editing.permissions || []).includes(k) ? 'checked' : ''}> ${esc(label)}</label>`
                       )
                       .join('')}
                   </div>
                 </div>
                 <div class="form-actions">
                   <button type="submit" class="btn btn-sm">Save account</button>
                   <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-user">Cancel</button>
                 </div>
               </form>`
            : ''
        }
        <div class="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Company access</th><th>Status</th><th>Manage</th></tr></thead>
            <tbody>
              ${state.users
                .map((u, i) => {
                  const rLabel = roleDisplay(u);
                  const canManage = !isUserSuperRole(u) && (isSuperAdmin() || u.role !== 'Admin');
                  return `
                <tr>
                  <td><strong>${esc(u.name)}</strong><div class="small muted">${esc(u.email || '')}</div></td>
                  <td>${esc(u.user)}</td>
                  <td><span class="pill ${rLabel === 'Super Admin' ? 'pill-assigned' : rLabel === 'Admin' ? 'pill-in-review' : 'pill-normal'}">${esc(rLabel)}</span></td>
                  <td>${isUserAdminRole(u) ? 'All companies' : esc((u.companies || []).join(', ') || 'None')}</td>
                  <td><span class="${pillClass(u.active ? 'Active' : 'Inactive')}">${u.active ? 'Active' : 'Inactive'}</span></td>
                  <td>
                    ${
                      isUserSuperRole(u)
                        ? `<span class="small muted">Super Admin</span>`
                        : !canManage
                        ? `<span class="small muted">Managed by Super Admin</span>`
                        : `<div class="form-actions" style="margin:0">
                             <button type="button" class="btn btn-secondary btn-sm" data-action="edit-user" data-index="${i}">Edit</button>
                             <button type="button" class="btn ${u.active ? 'btn-danger-soft' : 'btn-secondary'} btn-sm" data-action="toggle-user" data-id="${esc(u.id)}">${u.active ? 'Deactivate' : 'Activate'}</button>
                           </div>`
                    }
                  </td>
                </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderAudit() {
    if (!isAdmin()) return '';
    const rows = state.audit.slice(0, 15);
    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Audit log</h2>
            <p>Showing latest ${rows.length} of ${state.audit.length} entries.</p>
          </div>
          ${state.audit.length > 15 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="view-all-audit">View all (${state.audit.length})</button>` : ''}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>User</th><th>Action</th></tr></thead>
            <tbody>
              ${rows.map((a) => `<tr><td class="small">${fmtDateTime(a.date)}</td><td>${esc(a.userName || a.user)}</td><td>${esc(a.action)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderStorage() {
    if (!isSuperAdmin()) return '';
    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Access Mode</div>
          <div class="kpi-value" style="font-size:24px">Private</div>
          <div class="kpi-meta">Login required · No indexing</div>
        </div>
        <div class="kpi-card green">
          <div class="kpi-label">Live Devices</div>
          <div class="kpi-value">${state.liveClients ?? 1}</div>
          <div class="kpi-meta">Real-time SSE connected</div>
        </div>
        <div class="kpi-card blue">
          <div class="kpi-label">Active Sessions</div>
          <div class="kpi-value">${state.activeUsers ?? 1}</div>
          <div class="kpi-meta">Signed-in users</div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Central storage & backups</h2></div>
        <p><strong>Server storage folder:</strong> <code>${esc(state.storage || '')}</code></p>
        <p class="muted">All tickets, documents, and status updates are stored centrally on the server — never trapped on one user's phone or browser. Automatic backups run every 24 hours while the server is running.</p>
        <div class="form-actions">
          <button type="button" class="btn" data-action="backup-now">Create backup now</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Deployment & security</h2></div>
        <div class="guide-grid">
          <div class="guide-card">
            <h4>Remote HTTPS access</h4>
            <p class="small muted">Serve over HTTPS behind a reverse proxy or Cloudflare Tunnel restricted to approved employee emails. Use <code>START-REMOTE.bat</code> with <code>SANTEC_PUBLIC_URL</code> set.</p>
          </div>
          <div class="guide-card">
            <h4>Private mobile app</h4>
            <p class="small muted">Employees install directly from the HTTPS site in Chrome or Safari (no public Play Store listing). Optional sideloaded APK packaging can wrap the same HTTPS origin.</p>
          </div>
        </div>
      </div>`;
  }

  function renderAccount() {
    return `
      <div class="panel">
        <div class="panel-head"><h2>Your profile</h2></div>
        <p><strong>${esc(state.me.name)}</strong> · ${esc(state.role)}</p>
        <p class="muted">Username: <code>${esc(state.me.user)}</code> · Companies: ${isAdmin() ? 'All companies' : esc(state.companies.join(', ') || 'None')}</p>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Change password</h2></div>
        <form id="password-form" class="form-grid" style="max-width:520px">
          <div class="field"><label for="pw-old">Current password</label><input id="pw-old" type="password" required></div>
          <div class="field"><label for="pw-new">New password (12+ chars)</label><input id="pw-new" type="password" required></div>
          <div class="span-2"><button type="submit" class="btn btn-sm">Update password</button></div>
        </form>
      </div>
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Install on device</h2>
            <p>Add Santec to your home screen for quick full-screen access.</p>
          </div>
          <div class="form-actions" style="margin:0">
            <a class="btn btn-secondary btn-sm" href="/Santec.apk" download="Santec.apk">Download Android (.apk)</a>
            ${installPromptEvent ? `<button type="button" class="btn btn-sm" data-action="install-app">Install app</button>` : ''}
          </div>
        </div>
        <p class="small muted"><strong>Android:</strong> download &amp; install <strong>Santec.apk</strong> directly (no Play Store) or use Chrome menu <strong>⋮</strong> → <strong>Install app</strong>.<br><strong>iPhone:</strong> Safari → <strong>Share</strong> → <strong>Add to Home Screen</strong>.<br><strong>Laptop (Windows / Mac):</strong> open in Chrome or Edge → click the <strong>Install</strong> icon in the address bar (or menu <strong>⋮</strong> → <strong>Cast, save, and share</strong> → <strong>Install Santec</strong>).</p>
      </div>`;
  }

  function navItems() {
    const badge = attentionCount();
    const recordItems = [
      ...(isAdmin() ? [{ id: 'Companies', label: 'Companies', icon: 'companies' }] : []),
      ...(hasDocAccess() ? [{ id: 'Documents', label: 'Documents', icon: 'docs' }] : []),
      ...(can('review') ? [{ id: 'Reviews', label: 'Reviews', icon: 'reviews' }] : []),
      ...(isAdmin()
        ? [
            { id: 'Contacts', label: 'Contacts', icon: 'contacts' },
            { id: 'Expiries', label: 'Expiries', icon: 'expiries' },
            { id: 'Reports', label: 'Reports', icon: 'reports' },
          ]
        : []),
    ];
    return [
      { section: 'Workspace', items: [
        { id: 'Overview', label: 'Overview', icon: 'overview' },
        { id: 'My Work', label: 'My Work', icon: 'mywork' },
        { id: 'Tickets', label: 'Tickets', icon: 'tickets' },
        { id: 'Task Board', label: 'Task Board', icon: 'board' },
        { id: 'Calendar', label: 'Calendar', icon: 'calendar' },
        { id: 'Notifications', label: 'Notifications', icon: 'bell', badge },
      ]},
      ...(recordItems.length ? [{ section: 'Records', items: recordItems }] : []),
      { section: isAdmin() ? 'Administration' : 'Account', items: [
        ...(isAdmin()
          ? [
              { id: 'Users', label: 'Users', icon: 'users' },
              { id: 'Audit', label: 'Audit Log', icon: 'audit' },
              ...(isSuperAdmin() ? [{ id: 'Storage', label: 'Storage & Security', icon: 'storage' }] : []),
            ]
          : []),
        { id: 'Account', label: 'Account', icon: 'account' },
      ]},
    ];
  }

  function renderWorkspace() {
    if (!isPageAllowed(page)) {
      page = 'Overview';
      activeTicketId = null;
      activeDocId = null;
      editingExtraId = null;
    }
    const titles = {
      Overview: ['Operations overview', 'Track tickets, assignments, and updates in real time.'],
      'My Work': ['My work', 'Tasks assigned to you, raised by you, or waiting for review.'],
      Tickets: ['Tickets', 'Raise issues, assign owners, and follow status from Open to Closed.'],
      'Task Board': ['Task board', 'Visual workflow across every stage.'],
      Calendar: ['Calendar', 'Upcoming deadlines and follow-ups.'],
      Documents: ['Documents', 'Centralized confidential document storage.'],
      Reviews: ['Reviews', 'Approve or return submitted documents and review-stage tickets.'],
      Companies: ['Companies', 'Manage authorized client companies.'],
      Contacts: ['Contacts', 'Client and operations contacts.'],
      Expiries: ['Expiries', 'Upcoming license and contract renewals.'],
      Reports: ['Reports', 'Workload overview, CSV export, and printable summaries.'],
      Notifications: ['Notifications', 'Items needing attention across your companies.'],
      Users: ['Users', 'Manage employee logins and company access.'],
      Audit: ['Audit log', 'Full history of workspace changes.'],
      Storage: ['Storage & security', 'Central server storage, live sync, backups, and deployment.'],
      Account: ['Account', 'Manage your profile, password, and device install.'],
    };
    const [heading, subtitle] = titles[page] || [page, ''];

    let body = '';
    if (activeTicketId !== null && (page === 'Tickets' || page === 'Overview' || page === 'My Work' || page === 'Task Board' || page === 'Calendar' || page === 'Notifications' || page === 'Reviews')) {
      body = renderTicketDetail();
    } else if (page === 'Overview') body = renderOverview();
    else if (page === 'My Work') body = renderMyWork();
    else if (page === 'Tickets') body = renderTicketsPage();
    else if (page === 'Task Board') body = renderBoard();
    else if (page === 'Calendar') body = renderCalendar();
    else if (page === 'Companies') body = renderCompanies();
    else if (page === 'Documents') body = renderDocuments(false);
    else if (page === 'Reviews') body = renderDocuments(true);
    else if (page === 'Contacts') body = renderExtras('contact');
    else if (page === 'Expiries') body = renderExtras('expiry');
    else if (page === 'Reports') body = renderReports();
    else if (page === 'Notifications') body = renderNotifications();
    else if (page === 'Users') body = renderUsers();
    else if (page === 'Audit') body = renderAudit();
    else if (page === 'Storage') body = renderStorage();
    else if (page === 'Account') body = renderAccount();

    const groups = navItems();
    const mobileTabs = [
      { id: 'Overview', label: 'Home', ico: 'overview' },
      { id: 'Tickets', label: 'Tickets', ico: 'tickets' },
      { id: 'Task Board', label: 'Board', ico: 'board' },
      ...(hasDocAccess() ? [{ id: 'Documents', label: 'Docs', ico: 'docs' }] : []),
      { id: 'My Work', label: 'My Work', ico: 'mywork' },
    ];

    $('app').className = '';
    $('app').innerHTML = `
      <div class="mobile-bar">
        <button type="button" data-action="toggle-drawer">${icon('menu', 'inline-ico')} Menu</button>
        <strong style="display:inline-flex;align-items:center;gap:7px"><span class="brand-svg">${icon('brand', 'inline-ico')}</span> Santec</strong>
        ${can('ticket') ? `<button type="button" data-action="open-new-ticket">+ New</button>` : '<span></span>'}
      </div>
      <div class="drawer-backdrop ${drawerOpen ? 'open' : ''}" data-action="toggle-drawer"></div>
      <div class="workspace">
        <aside class="sidebar ${drawerOpen ? 'open' : ''}">
          <div class="sidebar-head">
            <div class="brand"><span class="brand-svg">${icon('brand', 'inline-ico')}</span> Santec</div>
          </div>
          <div class="brand-sub">Operations Workspace</div>
          ${groups
            .map(
              (g) => `
            <div class="nav-section">${esc(g.section)}</div>
            ${g.items
              .map(
                (item) => `
              <button type="button" class="nav-btn ${page === item.id ? 'active' : ''}" data-action="go" data-page="${esc(item.id)}">
                ${icon(item.icon)}
                <span>${esc(item.label)}</span>
                ${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
              </button>`
              )
              .join('')}`
            )
            .join('')}
          <div class="sidebar-foot">
            <div class="user-chip">
              <strong>${esc(state.me.name)}</strong>
              <span>${esc(state.role)}</span>
            </div>
            <button type="button" class="nav-btn" data-action="logout">${icon('logout')}<span>Sign out</span></button>
          </div>
        </aside>

        <main class="main">
          <div class="topbar">
            <div>
              <div class="crumbs">Workspace / ${esc(page)}</div>
              <h1>${esc(heading)}</h1>
              <div class="subtitle">${esc(subtitle)}</div>
            </div>
            <div class="topbar-right">
              <span class="private-pill">${icon('lock', 'inline-ico')} Private</span>
              <span class="sync-pill ${syncStatus}"><span class="sync-dot"></span>${syncStatus === 'live' ? 'Live synced' : syncStatus === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}</span>
              <select id="global-company-filter" aria-label="Filter by company">
                <option value="All companies" ${companyFilter === 'All companies' ? 'selected' : ''}>All companies</option>
                ${state.companies.map((c) => `<option value="${esc(c)}" ${c === companyFilter ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              </select>
            </div>
          </div>

          ${body}

          <div class="footer-note">Santec · Private Operations Workspace</div>
        </main>
      </div>
      <nav class="mobile-bottom-nav" aria-label="Quick navigation">
        ${mobileTabs
          .map(
            (t) => `<button type="button" class="${page === t.id ? 'active' : ''}" data-action="go" data-page="${esc(t.id)}">
              <span class="ico">${icon(t.ico, 'inline-ico')}</span><span>${esc(t.label)}</span>
            </button>`
          )
          .join('')}
      </nav>`;

    updateSyncBadge();
  }

  async function readFileAsAttachment(file) {
    if (!file) return null;
    if (file.size > 10e6) throw new Error('Maximum file size is 10 MB.');
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
    return { name: file.name, data };
  }

  function exportCSV() {
    const cell = (v) => '"' + String(v ?? '').replace(/^[=+@\-\t\r]/, "'$&").replaceAll('"', '""') + '"';
    const rows = [
      ['ID', 'Company', 'Subject', 'Category', 'Priority', 'Status', 'Raised by', 'Assigned to', 'Due', 'Follow-up'],
      ...filteredTickets().map((t) => [
        'TK-' + t.id,
        t.company,
        t.title,
        t.category || '',
        t.priority,
        t.status,
        t.ownerName || t.owner,
        t.assigneeName || t.assignee || '',
        t.due || '',
        t.followup || '',
      ]),
    ];
    const blob = new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Santec-tickets-${todayStr()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('CSV report downloaded.');
  }

  // Delegated click handler (strict CSP-safe)
  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'modal-backdrop' && ev.target !== el) return;
    if (action === 'modal-backdrop' || action === 'close-modal') {
      closeModal();
      return;
    }
    if (action === 'toggle-auth-pwd') {
      const input = $('auth-pass');
      input.type = input.type === 'password' ? 'text' : 'password';
      el.textContent = input.type === 'password' ? 'Show' : 'Hide';
      return;
    }
    if (action === 'toggle-user-pwd') {
      const input = $('u-pass');
      input.type = input.type === 'password' ? 'text' : 'password';
      el.textContent = input.type === 'password' ? 'Show' : 'Hide';
      return;
    }
    if (action === 'toggle-drawer') {
      drawerOpen = !drawerOpen;
      renderWorkspace();
      return;
    }
    if (action === 'go') {
      const target = el.dataset.page;
      if (!isPageAllowed(target)) {
        toast('Access restricted.', true);
        return;
      }
      closeModal();
      page = target;
      activeTicketId = null;
      activeDocId = null;
      editingExtraId = null;
      drawerOpen = false;
      renderWorkspace();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (action === 'filter-company') {
      companyFilter = el.dataset.company;
      renderWorkspace();
      return;
    }
    if (action === 'mywork-tab') {
      myWorkTab = el.dataset.tab;
      renderWorkspace();
      return;
    }
    if (action === 'open-new-ticket') {
      openNewTicketModal();
      return;
    }
    if (action === 'view-history') {
      const t = state.tickets.find((x) => Number(x.id) === Number(el.dataset.id));
      if (!t || !isAdmin()) return;
      const allHist = [...(t.history || [])].reverse();
      openModal(
        `Activity history · TK-${t.id} (${allHist.length})`,
        `<ul class="timeline">${allHist
          .map(
            (h) => `<li><div>${esc(h.text)}</div><div class="timeline-meta">${esc(h.userName || h.user)} · ${fmtDateTime(h.at)}</div></li>`
          )
          .join('')}</ul>`
      );
      return;
    }
    if (action === 'view-comments') {
      const t = state.tickets.find((x) => Number(x.id) === Number(el.dataset.id));
      if (!t) return;
      openModal(
        `Discussion · TK-${t.id} (${(t.comments || []).length})`,
        (t.comments || [])
          .map(
            (c) => `<div class="comment-card"><div class="comment-meta"><strong>${esc(c.userName || c.user)}</strong><span class="muted">${fmtDateTime(c.date)}</span></div><div class="comment-body">${esc(c.text)}</div></div>`
          )
          .join('')
      );
      return;
    }
    if (action === 'view-all-audit') {
      if (!isAdmin()) return;
      openModal(
        `Audit log (${state.audit.length})`,
        `<div class="table-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Action</th></tr></thead><tbody>${state.audit
          .map((a) => `<tr><td class="small">${fmtDateTime(a.date)}</td><td>${esc(a.userName || a.user)}</td><td>${esc(a.action)}</td></tr>`)
          .join('')}</tbody></table></div>`
      );
      return;
    }
    if (action === 'open-assign-modal') {
      const t = state.tickets.find((x) => Number(x.id) === Number(el.dataset.id));
      if (!t || !isAdmin()) return;
      openModal(
        `Assign ticket · TK-${t.id}`,
        `<form id="quick-assign-form" data-id="${t.id}">
          <p class="small muted" style="margin-bottom:12px"><strong>${esc(t.title)}</strong> · ${esc(t.company)}</p>
          <div class="field">
            <label for="qa-assignee">Select employee *</label>
            <select id="qa-assignee" required>
              ${assigneeOptionsFor(t.company, t.assignee)}
            </select>
            <span class="field-hint">${assigneeHintHtml(t.company)}</span>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-sm">Assign & move to Assigned</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="close-modal">Cancel</button>
          </div>
        </form>`
      );
      return;
    }
    if (action === 'view-stage') {
      const stage = el.dataset.stage;
      const items = filteredTickets()
        .filter((t) => (stage === 'Closed' ? isClosed(t.status) : t.status === stage))
        .sort((a, b) => ticketRecentTime(b) - ticketRecentTime(a));
      openModal(
        `${stage} (${items.length})`,
        `<div class="cards-grid">${items.map(renderBoardCard).join('')}</div>`
      );
      return;
    }
    if (action === 'open-ticket') {
      closeModal();
      activeTicketId = Number(el.dataset.id);
      const opened = state.tickets.find((t) => Number(t.id) === activeTicketId);
      if (opened && getUnreadReply(opened)) {
        state.seen = state.seen || {};
        state.seen[opened.id] = new Date().toISOString();
        api('/ticket-seen', { id: opened.id }).catch(() => {});
      }
      renderWorkspace();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (action === 'close-ticket') {
      activeTicketId = null;
      renderWorkspace();
      return;
    }
    if (action === 'open-doc') {
      activeDocId = el.dataset.id;
      renderWorkspace();
      return;
    }
    if (action === 'close-doc') {
      activeDocId = null;
      renderWorkspace();
      return;
    }
    if (action === 'print') {
      window.print();
      return;
    }
    if (action === 'export-csv') {
      exportCSV();
      return;
    }
    if (action === 'install-app' && installPromptEvent) {
      await installPromptEvent.prompt();
      installPromptEvent = null;
      renderWorkspace();
      return;
    }
    if (action === 'edit-company') {
      editingCompanyIndex = Number(el.dataset.index);
      renderWorkspace();
      return;
    }
    if (action === 'cancel-company') {
      editingCompanyIndex = null;
      renderWorkspace();
      return;
    }
    if (action === 'edit-user') {
      editingUserIndex = Number(el.dataset.index);
      renderWorkspace();
      return;
    }
    if (action === 'edit-extra') {
      editingExtraId = el.dataset.id;
      renderWorkspace();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (action === 'cancel-extra') {
      editingExtraId = null;
      renderWorkspace();
      return;
    }
    if (action === 'edit-expiry-from-notif') {
      page = 'Expiries';
      editingExtraId = el.dataset.id;
      renderWorkspace();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (action === 'edit-expiry-doc') {
      page = 'Documents';
      activeDocId = el.dataset.id;
      renderWorkspace();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (action === 'cancel-user') {
      editingUserIndex = null;
      renderWorkspace();
      return;
    }
    if (action === 'select-all-co') {
      const checked = el.dataset.val === '1';
      document.querySelectorAll('.co-check').forEach((cb) => {
        cb.checked = checked;
      });
      return;
    }
    if (action === 'copy-creds') {
      const box = $('creds-box');
      if (box) {
        try {
          await navigator.clipboard.writeText(box.value);
          toast('Credentials copied to clipboard.');
        } catch {
          box.select();
          document.execCommand('copy');
          toast('Credentials copied.');
        }
      }
      return;
    }
    if (action === 'dismiss-creds') {
      lastCreatedCreds = null;
      renderWorkspace();
      return;
    }

    // API actions
    try {
      if (action === 'logout') {
        try {
          await api('/logout', {});
        } catch {
          // Even if the session already expired or the device is offline, return to Sign in cleanly.
        }
        resetClientState();
        await renderAuthScreen();
      } else if (action === 'quick-status') {
        await api('/status', { id: Number(el.dataset.id), status: el.dataset.status });
        closeModal();
        toast(`Status updated to ${el.dataset.status}`);
        await refreshStateSilently();
      } else if (action === 'remove-subtask') {
        await api('/subtask', { id: Number(el.dataset.id), index: Number(el.dataset.index), remove: true });
        await refreshStateSilently();
      } else if (action === 'company-toggle') {
        await api('/company-toggle', { old: el.dataset.company });
        toast('Company status updated.');
        await refreshStateSilently();
      } else if (action === 'company-remove') {
        const name = el.dataset.company;
        const tkN = state.tickets.filter((d) => d.company === name).length;
        const docN = state.docs.filter((d) => d.company === name).length;
        const coN = (state.contacts || []).filter((d) => d.company === name).length;
        const exN = (state.expiries || []).filter((d) => d.company === name).length;
        const total = tkN + docN + coN + exN;
        if (total > 0) {
          const parts = [
            tkN ? `${tkN} ticket${tkN === 1 ? '' : 's'}` : '',
            docN ? `${docN} document${docN === 1 ? '' : 's'}` : '',
            coN ? `${coN} contact${coN === 1 ? '' : 's'}` : '',
            exN ? `${exN} expir${exN === 1 ? 'y' : 'ies'}` : '',
          ].filter(Boolean).join(', ');
          const active = state.companyInfo[name]?.active !== false;
          const choice = await confirmDialog({
            title: `Remove "${name}"?`,
            message: `This company has linked records (<strong>${esc(parts)}</strong>). Disable it to keep records safe${isSuperAdmin() ? ', or delete everything permanently.' : '.'}`,
            cancelText: 'Cancel',
            altText: active ? 'Disable company' : '',
            altAction: 'disable',
            confirmText: isSuperAdmin() ? 'Delete permanently' : '',
            danger: true,
          });
          if (choice === 'disable') {
            await api('/company-toggle', { old: name });
            toast(`"${name}" disabled.`);
            await refreshStateSilently();
          } else if (choice === true && isSuperAdmin()) {
            await api('/company-remove', { old: name, force: true });
            toast(`"${name}" and its linked records were deleted.`);
            await refreshStateSilently();
          }
        } else {
          const ok = await confirmDialog({
            title: `Remove "${name}"?`,
            message: 'This company has no linked records and will be removed from the directory.',
            confirmText: 'Remove company',
            danger: true,
          });
          if (!ok) return;
          await api('/company-remove', { old: name });
          toast('Company removed.');
          await refreshStateSilently();
        }
      } else if (action === 'review-doc') {
        await api('/review', { id: el.dataset.id, status: el.dataset.status });
        toast(`Document marked ${el.dataset.status}.`);
        await refreshStateSilently();
      } else if (action === 'delete-doc') {
        const ok = await confirmDialog({
          title: 'Delete document?',
          message: 'This file will be permanently removed from storage. This action cannot be undone.',
          confirmText: 'Delete permanently',
          danger: true,
        });
        if (!ok) return;
        await api('/delete', { id: el.dataset.id });
        toast('Document deleted.');
        await refreshStateSilently();
      } else if (action === 'remove-extra') {
        const ok = await confirmDialog({
          title: 'Remove record?',
          message: 'This entry will be removed from the register.',
          confirmText: 'Remove',
          danger: true,
        });
        if (!ok) return;
        await api('/' + el.dataset.kind + '-remove', { id: el.dataset.id });
        toast('Record removed.');
        await refreshStateSilently();
      } else if (action === 'toggle-user') {
        const target = (state.users || []).find((m) => m.id === el.dataset.id);
        const deactivating = target ? target.active : true;
        const ok = await confirmDialog({
          title: deactivating ? `Deactivate ${target ? target.name : 'account'}?` : `Activate ${target ? target.name : 'account'}?`,
          message: deactivating
            ? 'They will be signed out immediately and cannot log in until reactivated.'
            : 'They will be able to sign in again using their existing credentials.',
          confirmText: deactivating ? 'Deactivate' : 'Activate',
          danger: deactivating,
        });
        if (!ok) return;
        await api('/user-toggle', { id: el.dataset.id });
        toast('Account status updated.');
        await refreshStateSilently();
      } else if (action === 'backup-now') {
        const res = await api('/backup', {});
        toast('Backup saved: ' + res.location);
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Delegated change handler
  document.addEventListener('change', async (ev) => {
    const el = ev.target;
    if (el.id === 'global-company-filter') {
      companyFilter = el.value;
      renderWorkspace();
      return;
    }
    if (el.id === 'ticket-status-filter') {
      ticketStatusFilter = el.value;
      renderWorkspace();
      return;
    }
    if (el.id === 'ticket-priority-filter') {
      ticketPriorityFilter = el.value;
      renderWorkspace();
      return;
    }
    if (el.id === 'u-role') {
      const isAdm = el.value === 'Admin';
      const wrap = $('u-access-wrap');
      const note = $('u-admin-note');
      if (wrap) wrap.style.display = isAdm ? 'none' : 'block';
      if (note) note.style.display = isAdm ? 'flex' : 'none';
      return;
    }
    if (el.id === 'nt-company') {
      const sel = $('nt-assignee');
      if (sel) sel.innerHTML = assigneeOptionsFor(el.value);
      const hint = $('nt-assignee-hint');
      if (hint) hint.innerHTML = assigneeHintHtml(el.value);
      return;
    }
    try {
      if (el.dataset.action === 'change-status') {
        await api('/status', { id: Number(el.dataset.id), status: el.value });
        toast(`TK-${el.dataset.id} → ${el.value}`);
        await refreshStateSilently();
      } else if (el.dataset.action === 'toggle-subtask') {
        await api('/subtask', { id: Number(el.dataset.id), index: Number(el.dataset.index) });
        await refreshStateSilently();
      }
    } catch (err) {
      toast(err.message, true);
      await refreshStateSilently();
    }
  });

  // Live search input
  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'ticket-search') {
      const pos = ev.target.selectionStart;
      ticketSearch = ev.target.value;
      renderWorkspace();
      const input = $('ticket-search');
      if (input) {
        input.focus();
        try {
          input.setSelectionRange(pos, pos);
        } catch {}
      }
    }
  });

  // Delegated submit handler
  document.addEventListener('submit', async (ev) => {
    const form = ev.target;
    ev.preventDefault();
    try {
      if (form.id === 'auth-form') {
        const isSetup = form.dataset.setup === '1';
        const btn = $('auth-submit');
        btn.disabled = true;
        const payload = {
          user: $('auth-user').value.trim(),
          password: $('auth-pass').value,
          name: $('auth-fullname') ? $('auth-fullname').value.trim() : undefined,
        };
        try {
          if (isSetup) await api('/setup', payload);
          await api('/login', payload);
          page = 'Overview';
          companyFilter = 'All companies';
          activeTicketId = null;
          await loadApp(true);
        } catch (err) {
          btn.disabled = false;
          const errBox = $('auth-error');
          if (errBox) {
            errBox.className = 'auth-error';
            errBox.textContent = err.message;
          }
        }
        return;
      }

      if (form.id === 'new-ticket-form') {
        const fileEl = $('nt-file');
        const attachment = fileEl && fileEl.files[0] ? await readFileAsAttachment(fileEl.files[0]) : null;
        const res = await api('/ticket', {
          title: $('nt-title').value,
          description: $('nt-desc').value,
          company: $('nt-company').value,
          assignee: $('nt-assignee').value,
          category: $('nt-category').value,
          priority: $('nt-priority').value,
          due: $('nt-due').value,
          followup: $('nt-followup').value,
          attachment,
        });
        closeModal();
        toast(`Ticket TK-${res.id} created.`);
        await refreshStateSilently();
        return;
      }

      if (form.id === 'quick-assign-form') {
        const id = Number(form.dataset.id);
        const assignee = $('qa-assignee').value;
        if (!assignee) {
          toast('Select an employee to assign this ticket.', true);
          return;
        }
        await api('/ticket-details', { id, assignee });
        closeModal();
        toast('Ticket assigned.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'ticket-details-form') {
        const id = Number(form.dataset.id);
        const ticket = state.tickets.find((x) => Number(x.id) === id);
        const newStatus = $('td-status').value;
        if (isAdmin()) {
          const newAssignee = $('td-assignee').value;
          if (!newAssignee && ['Assigned', 'In progress', 'Waiting for response', 'In review'].includes(newStatus)) {
            toast(`Select an employee before setting status to ${newStatus}.`, true);
            return;
          }
          await api('/ticket-details', {
            id,
            assignee: newAssignee,
            priority: $('td-priority').value,
            category: $('td-category').value,
            due: $('td-due').value,
            followup: $('td-followup').value,
            estimate: $('td-estimate').value,
            actual: $('td-actual').value,
            recurrence: $('td-recurrence').value,
          });
          if (newAssignee && ticket && !ticket.assignee && ticket.status === 'Open' && newStatus === 'Open') {
            toast('Ticket assigned and moved to Assigned.');
            await refreshStateSilently();
            return;
          }
          if (!newAssignee && ticket && ticket.assignee && !isClosed(ticket.status) && newStatus === ticket.status) {
            toast('Ticket unassigned and moved back to Open.');
            await refreshStateSilently();
            return;
          }
        }
        if (ticket && newStatus !== ticket.status) {
          await api('/status', { id, status: newStatus });
        }
        toast(isAdmin() ? 'Ticket updated.' : `Status updated to ${newStatus}.`);
        await refreshStateSilently();
        return;
      }

      if (form.id === 'subtask-form') {
        const id = Number(form.dataset.id);
        const text = $('subtask-text').value.trim();
        if (!text) return;
        await api('/subtask', { id, text });
        await refreshStateSilently();
        return;
      }

      if (form.id === 'comment-form') {
        const id = Number(form.dataset.id);
        const text = $('comment-text').value.trim();
        if (!text) return;
        await api('/comment', { id, text });
        toast('Comment posted.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'ticket-attach-form') {
        const id = Number(form.dataset.id);
        const f = $('ticket-attach-file').files[0];
        if (!f) return toast('Choose a file first.', true);
        const attachment = await readFileAsAttachment(f);
        await api('/ticket-attach', { id, attachment });
        toast('Attachment uploaded.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'upload-form') {
        const company = $('up-company').value;
        const files = Array.from($('up-files').files || []);
        if (!files.length) return;
        for (const f of files) {
          const att = await readFileAsAttachment(f);
          await api('/upload', { company, name: att.name, data: att.data });
        }
        toast(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'}.`);
        await refreshStateSilently();
        return;
      }

      if (form.id === 'doc-detail-form') {
        await api('/doc-details', {
          id: form.dataset.id,
          folder: $('dd-folder').value,
          category: $('dd-category').value,
          expiry: $('dd-expiry').value,
          notes: $('dd-notes').value,
        });
        activeDocId = null;
        toast('Document metadata saved.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'company-form') {
        const payload = {
          old: editingCompanyIndex >= 0 ? state.companies[editingCompanyIndex] : undefined,
          name: $('co-name').value,
          contact: $('co-contact').value,
          email: $('co-email').value,
          phone: $('co-phone').value,
          tax: $('co-tax').value,
          registration: $('co-registration').value,
          address: $('co-address').value,
        };
        await api(editingCompanyIndex < 0 ? '/company' : '/company-edit', payload);
        editingCompanyIndex = null;
        toast('Company saved.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'user-form') {
        const isCreate = editingUserIndex < 0;
        const selectedRole = $('u-role') ? $('u-role').value : 'User';
        const payload = {
          id: isCreate ? undefined : state.users[editingUserIndex].id,
          user: $('u-id').value.trim(),
          name: $('u-name').value.trim(),
          role: selectedRole,
          job: selectedRole,
          email: $('u-email').value.trim(),
          phone: $('u-phone').value.trim(),
          password: $('u-pass').value,
          active: $('u-active').checked,
          companies:
            selectedRole === 'Admin'
              ? []
              : [...document.querySelectorAll('.co-check:checked')].map((cb) => state.companies[Number(cb.value)]),
          permissions:
            selectedRole === 'Admin'
              ? []
              : [...document.querySelectorAll('.perm-check:checked')].map((cb) => cb.value),
        };
        await api(isCreate ? '/user-create' : '/user-edit', payload);
        if (payload.password) {
          const uname = payload.user.toLowerCase();
          lastCreatedCreds = {
            text: `Santec Private Workspace\nRole: ${selectedRole}\nUsername: ${uname}\nTemporary password: ${payload.password}\nPlease change your password after signing in.`,
            mailto: `mailto:${encodeURIComponent(payload.email)}?subject=${encodeURIComponent('Santec workspace login')}&body=${encodeURIComponent('Your Santec username: ' + uname + '\nYour temporary password will be shared separately.')}`,
          };
        }
        editingUserIndex = null;
        if (selectedRole !== 'Admin' && payload.companies.length === 0) {
          toast('User saved, but no Company access is selected — assign a company so they appear in Assigned to.', true);
        } else {
          toast(isCreate ? `${selectedRole} account created.` : `${selectedRole} account updated.`);
        }
        await refreshStateSilently();
        return;
      }

      if (form.id === 'extra-form') {
        const kind = form.dataset.kind;
        const id = form.dataset.id;
        await api('/' + kind + (id ? '-edit' : '-add'), {
          id: id || undefined,
          company: $('ex-company').value,
          name: $('ex-name').value,
          type: $('ex-type').value,
          email: $('ex-email') ? $('ex-email').value : '',
          phone: $('ex-phone') ? $('ex-phone').value : '',
          date: $('ex-date') ? $('ex-date').value : '',
          notes: $('ex-notes').value,
        });
        editingExtraId = null;
        toast(id ? 'Record updated.' : 'Record added.');
        await refreshStateSilently();
        return;
      }

      if (form.id === 'password-form') {
        await api('/password', { old: $('pw-old').value, password: $('pw-new').value });
        resetClientState();
        await renderAuthScreen();
        toast('Password updated. Please sign in with your new password.');
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    installPromptEvent = ev;
    if (state) renderWorkspace();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state) {
      refreshStateSilently({ background: true });
    }
  });

  window.addEventListener('online', () => {
    if (state) refreshStateSilently({ background: true });
  });

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  loadApp(true);
})();
