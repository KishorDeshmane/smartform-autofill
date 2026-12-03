// Output tab → Run history: every Full QA run is kept per page (address without query/hash, last 10
// runs, at most 40 pages), so a new build can be compared with the previous run of the same page.
// Stored locally only; "Clear all data" removes it.

const RUN_HISTORY_KEY = 'sffaRunHistory';
const RUN_HISTORY_PER_PAGE = 10;
const RUN_HISTORY_PAGES = 40;

/** "https://site/path" for a tab address (no query or hash, which often hold tokens); '' when not a website. */
function runHistoryPageKey(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.origin}${u.pathname}` : '';
  } catch (_) { return ''; }
}

async function loadRunHistory() {
  const data = await window.SFFAExt.store.get(RUN_HISTORY_KEY, null);
  return data && typeof data === 'object' && data.pages && typeof data.pages === 'object' ? data : { pages: {} };
}

/** Field results keyed by label (and occurrence, for two fields with the same label). */
function runHistoryFields(details) {
  const seen = new Map();
  return (Array.isArray(details) ? details : []).slice(0, 400).map(detail => {
    const label = String(detail?.label || 'Field').slice(0, 120);
    const n = (seen.get(label) || 0) + 1;
    seen.set(label, n);
    return { key: n > 1 ? `${label} #${n}` : label, status: ['pass', 'warn', 'fail'].includes(detail?.status) ? detail.status : 'warn' };
  });
}

/** Saves one finished Full QA run for its page. */
async function recordRunHistory(tab, report) {
  const key = runHistoryPageKey(tab?.url);
  if (!key || !report) return;
  const data = await loadRunHistory();
  const page = data.pages[key] || { runs: [] };
  page.title = String(tab.title || '').slice(0, 120);
  page.updatedAt = Date.now();
  page.runs = [...(Array.isArray(page.runs) ? page.runs : []), {
    at: Date.now(),
    seed: report.dataSeed || '',
    outcome: report.outcome || '',
    counts: {
      detected: report.fieldsDetected || 0, filled: report.fieldsFilled || 0, failed: report.fieldsFailed || 0,
      unconfirmed: report.fieldsUnconfirmed || 0, validation: report.validationErrors || 0,
      accessibility: report.accessibilityIssues ?? null, console: report.consoleErrors ?? null, network: report.networkErrors ?? null
    },
    fields: runHistoryFields(report.verificationDetail)
  }].slice(-RUN_HISTORY_PER_PAGE);
  data.pages[key] = page;
  // Keep the most recently used pages only.
  const keys = Object.keys(data.pages).sort((a, b) => (data.pages[b].updatedAt || 0) - (data.pages[a].updatedAt || 0));
  for (const old of keys.slice(RUN_HISTORY_PAGES)) delete data.pages[old];
  await window.SFFAExt.store.set(RUN_HISTORY_KEY, data);
}

/** What changed between two runs of the same page. */
function compareRuns(previous, latest) {
  const before = new Map(previous.fields.map(f => [f.key, f.status]));
  const after = new Map(latest.fields.map(f => [f.key, f.status]));
  const out = { newlyFailing: [], fixed: [], added: [], removed: [], counts: [] };
  for (const [key, status] of after) {
    if (!before.has(key)) out.added.push(key);
    else if (status === 'fail' && before.get(key) !== 'fail') out.newlyFailing.push(key);
    else if (status !== 'fail' && before.get(key) === 'fail') out.fixed.push(key);
  }
  for (const key of before.keys()) if (!after.has(key)) out.removed.push(key);
  const names = { detected: 'Fields found', failed: 'Failed fields', unconfirmed: 'Not confirmed', validation: 'Validation messages', accessibility: 'Accessibility issues', console: 'Console errors', network: 'Failed requests' };
  for (const [key, name] of Object.entries(names)) {
    const a = previous.counts?.[key], b = latest.counts?.[key];
    if (a != null && b != null && a !== b) out.counts.push({ name, before: a, after: b });
  }
  return out;
}

/** Plain text of a comparison, for a bug report or chat. */
function comparisonText(page, url, previous, latest, diff) {
  const when = at => new Date(at).toLocaleString();
  const list = (title, items) => items.length ? [`${title} (${items.length}):`, ...items.map(item => `  - ${item}`)] : [];
  return [
    `QA Kit — run comparison for ${url}${page.title ? ` (${page.title})` : ''}`,
    `Previous run: ${when(previous.at)} · Latest run: ${when(latest.at)}`,
    '',
    ...list('Newly failing', diff.newlyFailing),
    ...list('Fixed', diff.fixed),
    ...list('New fields', diff.added),
    ...list('Fields no longer found', diff.removed),
    ...(diff.counts.length ? ['Counts:', ...diff.counts.map(c => `  - ${c.name}: ${c.before} → ${c.after}`)] : []),
    ...(diff.newlyFailing.length + diff.fixed.length + diff.added.length + diff.removed.length + diff.counts.length ? [] : ['No differences.'])
  ].join('\n');
}

/** Shows the history and the latest comparison for the page in the target tab. */
async function renderRunHistory(tab) {
  const body = document.getElementById('runHistoryBody');
  if (!body) return;
  const { h } = window.SFFADom;
  const key = runHistoryPageKey(tab?.url);
  const page = key ? (await loadRunHistory()).pages[key] : null;
  const runs = Array.isArray(page?.runs) ? page.runs : [];
  const countEl = document.getElementById('runHistoryCount');
  if (countEl) countEl.textContent = runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}` : 'This page';
  if (!runs.length) {
    body.replaceChildren(h('p', { class: 'file-hint', text: 'Run Full QA on this page. Each run is kept here (last 10), so after a new build you can see what changed.' }));
    return;
  }
  const latest = runs[runs.length - 1], previous = runs[runs.length - 2];
  const parts = [];
  if (previous) {
    const diff = compareRuns(previous, latest);
    const findings = [
      ...diff.newlyFailing.map(k => [`Newly failing: ${k}`, true]),
      ...diff.fixed.map(k => [`Fixed: ${k}`, false]),
      ...diff.added.map(k => [`New field: ${k}`, false]),
      ...diff.removed.map(k => [`No longer found: ${k}`, true]),
      ...diff.counts.map(c => [`${c.name}: ${c.before} → ${c.after}`, c.after > c.before])
    ];
    parts.push(h('p', { class: 'tool-summary', text: diff.newlyFailing.length ? `${diff.newlyFailing.length} field(s) fail now that passed in the previous run` : 'Compared with the previous run: nothing new is failing' }));
    parts.push(toolFindings(findings.length ? findings.slice(0, 30) : [['No differences between the last two runs.', false]]));
    parts.push(h('div', { class: 'export-row' }, [
      h('button', { class: 'btn btn-small', type: 'button', 'data-icon': 'copy', id: 'copyRunCompareBtn', text: 'Copy comparison',
        onclick: async () => showToast(await copyTextToClipboard(comparisonText(page, key, previous, latest, diff)) ? 'Comparison copied' : 'Could not copy') })
    ]));
  } else {
    parts.push(h('p', { class: 'file-hint', text: 'Run Full QA again (for example after the next build) to compare.' }));
  }
  parts.push(h('ul', { class: 'tool-list', 'aria-label': 'Runs of this page' }, [...runs].reverse().map((run, i) => h('li', {}, [
    h('div', { class: 'tool-row-head' }, [h('b', { text: new Date(run.at).toLocaleString() }), i === 0 ? h('span', { class: 'tool-chip', text: 'latest' }) : null]),
    h('span', { class: run.counts.failed ? 'tool-note' : 'file-hint', text: `${run.counts.detected} fields · ${run.counts.failed} failed · ${run.counts.unconfirmed} not confirmed · ${run.counts.validation} validation message(s)${run.seed && !/^none/.test(run.seed) ? ` · seed ${run.seed}` : ''}` })
  ]))));
  parts.push(h('button', { class: 'btn btn-small btn-warn-outline', type: 'button', 'data-icon': 'trash', id: 'clearRunHistoryBtn', text: 'Clear this page’s history',
    onclick: async () => {
      if (!await confirmDialog(`All ${runs.length} saved run(s) of this page will be removed.`, { title: 'Clear run history?', confirmLabel: 'Clear history' })) return;
      const data = await loadRunHistory();
      delete data.pages[key];
      await window.SFFAExt.store.set(RUN_HISTORY_KEY, data);
      await renderRunHistory(tab);
    } }));
  body.replaceChildren(...parts.filter(Boolean));
}
