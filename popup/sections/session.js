// Output tab → Test session: an exploratory testing session with a charter (what to explore), a
// timer that can be paused, and typed notes (Note / Bug / Question / Idea) that remember the time and
// the page. Kept in extension storage, so it keeps running while the popup is closed.

const TEST_SESSION_KEY = 'sffaTestSession';
const SESSION_NOTE_TYPES = ['Note', 'Bug', 'Question', 'Idea'];
let testSession = null;
let sessionTimer = null;

async function loadTestSession() {
  const saved = await window.SFFAExt.store.get(TEST_SESSION_KEY, null);
  return saved && typeof saved === 'object' && saved.startedAt ? saved : null;
}
async function saveTestSession() {
  if (testSession) await window.SFFAExt.store.set(TEST_SESSION_KEY, testSession);
  else await window.SFFAExt.store.remove?.(TEST_SESSION_KEY);
}

/** Time spent testing so far (paused time not counted). */
function sessionElapsed(session, now = Date.now()) {
  return (session.elapsedMs || 0) + (session.runningSince ? now - session.runningSince : 0);
}
function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`;
}

/** Updates the clock in the card header. */
function tickSessionTimer() {
  const el = document.getElementById('sessionTimer');
  if (!el) return;
  if (!testSession) { el.textContent = 'Not started'; return; }
  el.textContent = `${formatDuration(sessionElapsed(testSession, testSession.endedAt || Date.now()))}${testSession.endedAt ? ' · ended' : testSession.runningSince ? '' : ' · paused'}`;
}

/** The page the tester is on, for a note ("" when none). */
async function currentPageForNote() {
  try {
    const tab = await getActiveTab();
    return { url: tab?.url ? window.SFFAQAReport.sanitizeUrl(tab.url) : '', title: String(tab?.title || '').slice(0, 120) };
  } catch (_) { return { url: '', title: '' }; }
}

const sessionCounts = session => SESSION_NOTE_TYPES.map(type => [type, session.notes.filter(n => n.type === type).length]).filter(([, n]) => n);

/** Plain-text / Markdown report of the session. */
function sessionToMarkdown(session) {
  const lines = [
    `# Test session — ${session.charter || 'Exploratory testing'}`,
    '',
    `- Started: ${new Date(session.startedAt).toLocaleString()}`,
    `- Time spent: ${formatDuration(sessionElapsed(session, session.endedAt || Date.now()))}${session.endedAt ? '' : ' (still running)'}`,
    `- Notes: ${session.notes.length}${sessionCounts(session).length ? ` (${sessionCounts(session).map(([t, n]) => `${n} ${t}`).join(', ')})` : ''}`,
    '',
    '## Notes',
    ''
  ];
  if (!session.notes.length) lines.push('No notes.');
  for (const note of session.notes) {
    lines.push(`- [+${formatDuration(note.offsetMs)}] **${note.type}** — ${note.text.replace(/\n+/g, ' ')}${note.url ? ` _(page: ${note.url})_` : ''}`);
  }
  return lines.join('\n');
}

/** Self-contained HTML report of the session. */
function sessionToHtml(session) {
  const esc = text => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const rows = session.notes.map(note => `<tr><td>+${esc(formatDuration(note.offsetMs))}</td><td class="t-${esc(note.type.toLowerCase())}">${esc(note.type)}</td><td>${esc(note.text).replace(/\n/g, '<br>')}</td><td>${esc(note.url)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Test session — QA Kit</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:24px;color:#1f2430;background:#fff}h1{font-size:20px;margin:0 0 6px}.meta{color:#5b6475}
table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border:1px solid #d9dde5;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f3f5f9}
td:first-child{white-space:nowrap;font-variant-numeric:tabular-nums}.t-bug{color:#b4231b;font-weight:600}.t-question{color:#8a5a00}.t-idea{color:#17733d}</style></head>
<body><h1>Test session — ${esc(session.charter || 'Exploratory testing')}</h1>
<p class="meta">Started ${esc(new Date(session.startedAt).toLocaleString())} · time spent ${esc(formatDuration(sessionElapsed(session, session.endedAt || Date.now())))}${session.endedAt ? '' : ' (still running)'} · ${session.notes.length} note(s)${sessionCounts(session).length ? ` (${esc(sessionCounts(session).map(([t, n]) => `${n} ${t}`).join(', '))})` : ''}</p>
${session.notes.length ? `<table><thead><tr><th>Time</th><th>Type</th><th>Note</th><th>Page</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No notes.</p>'}
<p class="meta">Made with QA Kit.</p></body></html>`;
}

/** Draws the card for the current state: not started, running/paused, or ended. */
function renderTestSession() {
  const body = document.getElementById('sessionBody');
  if (!body) return;
  const { h } = window.SFFADom;
  tickSessionTimer();
  if (!testSession) {
    const charter = h('textarea', { id: 'sessionCharter', rows: '2', maxlength: '300', placeholder: 'What will you explore? e.g. Registration with wrong PAN numbers on a slow network' });
    body.replaceChildren(
      h('p', { class: 'file-hint', text: 'Exploratory testing: write what you will explore, start the timer, and add notes and bugs as you go. Export the session when done.' }),
      h('label', { class: 'field' }, [h('span', { text: 'Charter' }), charter]),
      h('button', { id: 'sessionStartBtn', class: 'btn btn-primary btn-small', type: 'button', 'data-icon': 'play', text: 'Start session', onclick: async () => {
        testSession = { charter: charter.value.trim().slice(0, 300), startedAt: Date.now(), elapsedMs: 0, runningSince: Date.now(), endedAt: null, notes: [] };
        await saveTestSession();
        renderTestSession();
        document.getElementById('sessionNoteText')?.focus();
      } })
    );
    return;
  }
  const ended = !!testSession.endedAt;
  const parts = [h('p', { class: 'tool-summary', text: testSession.charter || 'Exploratory testing' })];
  if (!ended) {
    const type = h('select', { id: 'sessionNoteType', 'aria-label': 'Note type' }, SESSION_NOTE_TYPES.map(t => h('option', { value: t, text: t })));
    const text = h('textarea', { id: 'sessionNoteText', rows: '2', maxlength: '2000', 'aria-label': 'Note', placeholder: 'What did you see? (Ctrl+Enter adds the note)' });
    const add = async () => {
      const value = text.value.trim();
      if (!value) { text.focus(); return; }
      const page = await currentPageForNote();
      testSession.notes.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now(), offsetMs: sessionElapsed(testSession), type: type.value, text: value.slice(0, 2000), ...page });
      if (testSession.notes.length > 500) testSession.notes.shift();
      await saveTestSession();
      renderTestSession();
      document.getElementById('sessionNoteText')?.focus();
    };
    text.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); add(); } });
    parts.push(
      h('div', { class: 'session-note-form' }, [type, text, h('button', { id: 'sessionAddNoteBtn', class: 'btn btn-small btn-primary', type: 'button', 'data-icon': 'plus', text: 'Add note', onclick: add })]),
      h('div', { class: 'export-row' }, [
        h('button', { id: 'sessionPauseBtn', class: 'btn btn-small', type: 'button', 'data-icon': testSession.runningSince ? 'stop' : 'play', text: testSession.runningSince ? 'Pause' : 'Resume', onclick: async () => {
          if (testSession.runningSince) { testSession.elapsedMs = sessionElapsed(testSession); testSession.runningSince = null; }
          else testSession.runningSince = Date.now();
          await saveTestSession();
          renderTestSession();
        } }),
        h('button', { id: 'sessionEndBtn', class: 'btn btn-small btn-warn-outline', type: 'button', 'data-icon': 'check', text: 'End session', onclick: async () => {
          testSession.elapsedMs = sessionElapsed(testSession);
          testSession.runningSince = null;
          testSession.endedAt = Date.now();
          await saveTestSession();
          renderTestSession();
        } })
      ])
    );
  } else {
    parts.push(h('p', { class: 'file-hint', text: `Ended · ${formatDuration(testSession.elapsedMs)} spent · ${testSession.notes.length} note(s)${sessionCounts(testSession).length ? ` (${sessionCounts(testSession).map(([t, n]) => `${n} ${t}`).join(', ')})` : ''}` }));
  }
  if (testSession.notes.length) {
    parts.push(h('ul', { class: 'tool-list', 'aria-label': 'Session notes' }, [...testSession.notes].reverse().map(note => h('li', { 'data-type': note.type }, [
      h('div', { class: 'tool-row-head' }, [
        h('span', { class: 'tool-num', text: `+${formatDuration(note.offsetMs)}` }),
        h('span', { class: `tool-chip session-type-${note.type.toLowerCase()}`, text: note.type }),
        h('b', { text: note.text }),
        ended ? null : h('button', { class: 'remove-btn session-note-remove', type: 'button', 'data-icon': 'x', 'aria-label': `Remove note: ${note.text.slice(0, 40)}`, title: 'Remove note', onclick: async () => {
          testSession.notes = testSession.notes.filter(n => n.id !== note.id);
          await saveTestSession();
          renderTestSession();
        } })
      ]),
      note.url ? h('span', { class: 'file-hint session-note-page', text: note.url }) : null
    ]))));
  }
  parts.push(h('div', { class: 'export-row' }, [
    h('button', { id: 'sessionCopyBtn', class: 'btn btn-small', type: 'button', 'data-icon': 'copy', text: 'Copy as text', onclick: async () => showToast(await copyTextToClipboard(sessionToMarkdown(testSession)) ? 'Session copied' : 'Could not copy') }),
    h('button', { id: 'sessionDownloadBtn', class: 'btn btn-small', type: 'button', 'data-icon': 'download', text: 'Download report (HTML)', onclick: () => downloadTextFile(`qa-kit-test-session-${new Date(testSession.startedAt).toISOString().slice(0, 10)}.html`, 'text/html', sessionToHtml(testSession)) }),
    ended ? h('button', { id: 'sessionNewBtn', class: 'btn btn-small', type: 'button', 'data-icon': 'plus', text: 'New session', onclick: async () => {
      if (testSession.notes.length && !await confirmDialog('The ended session and its notes will be removed. Export it first if you still need it.', { title: 'Start a new session?', confirmLabel: 'Remove and start new' })) return;
      testSession = null;
      await saveTestSession();
      renderTestSession();
    } }) : null
  ].filter(Boolean)));
  body.replaceChildren(...parts);
}

/** Loads the saved session and starts the header clock (called once from main.js). */
async function initTestSession() {
  try { testSession = await loadTestSession(); } catch (_) { testSession = null; }
  renderTestSession();
  if (!sessionTimer) sessionTimer = setInterval(tickSessionTimer, 1000);
}
