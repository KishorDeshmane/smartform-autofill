// Test tab → More checks: field rules, keyboard order, text stress and fresh session.
// The page side is content/page-tools.js (message SFFA_PAGE_TOOL); fresh session also uses the
// background (SFFA_FRESH_SESSION) to clear cookies the page cannot reach.

/** Sends one page-tool request to the current tab and returns its result (throws a readable error). */
async function runPageTool(tool, action) {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error('No active tab found');
  if (tab.url && isRestrictedPageUrl(tab.url)) throw new Error('This browser page cannot be checked. Open a website tab.');
  if (!await ensureContentScriptInjected(tab.id)) throw new Error('Could not read this page. Reload the tab and try again.');
  const response = await sendTabMessage(tab.id, { type: 'SFFA_PAGE_TOOL', tool, action }, { timeoutMs: 30000 });
  if (!response?.ok) throw new Error(response?.error || 'The check did not finish');
  return { tab, result: response };
}

/** Disables a button while its work runs, with a short busy label. */
async function withBusyButton(button, busyLabel, work) {
  const label = Array.from(button.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim();
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  setActionButtonLabel(button, busyLabel);
  try { return await work(); }
  finally {
    setActionButtonLabel(button, label);
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}

/** Shows content in a result box (or hides it when nothing is given). */
function showToolResult(id, children) {
  const box = document.getElementById(id);
  if (!box) return;
  box.replaceChildren(...(children || []).filter(Boolean));
  box.classList.toggle('hidden', !children?.length);
}

/** A short "what was found" list; items that are problems are highlighted. */
function toolFindings(items) {
  const { h } = window.SFFADom;
  const rows = items.filter(Boolean);
  return rows.length ? h('ul', { class: 'tool-findings' }, rows.map(([text, problem]) => h('li', { class: problem ? 'is-problem' : '', text }))) : null;
}

// ---------------- 1. Field rules ----------------
let lastFieldRules = null;

/** "required · max 50 · pattern [0-9]{6}" as separate chips. */
function fieldRuleChips(row) {
  const r = row.rules, chips = [];
  if (r.required) chips.push(['required', true]);
  if (r.minLength != null) chips.push([`min length ${r.minLength}`]);
  if (r.maxLength != null) chips.push([`max length ${r.maxLength}`]);
  if (r.pattern) chips.push([`pattern ${r.pattern}`]);
  if (r.min) chips.push([`min ${r.min}`]);
  if (r.max) chips.push([`max ${r.max}`]);
  if (r.step) chips.push([`step ${r.step}`]);
  if (r.accept) chips.push([`accept ${r.accept}`]);
  if (r.multiple) chips.push(['multiple']);
  if (r.options != null) chips.push([`${r.options} options`]);
  if (r.autocomplete) chips.push([`autocomplete ${r.autocomplete}`]);
  if (r.inputmode) chips.push([`inputmode ${r.inputmode}`]);
  if (r.readOnly) chips.push(['read-only']);
  if (r.disabled) chips.push(['disabled']);
  return chips;
}

const FIELD_RULE_COLUMNS = [
  ['#', row => row.n], ['Field', row => row.label], ['Type', row => row.type], ['Name', row => row.name], ['Id', row => row.id],
  ['Required', row => row.rules.required ? 'yes' : ''], ['Min length', row => row.rules.minLength ?? ''], ['Max length', row => row.rules.maxLength ?? ''],
  ['Pattern', row => row.rules.pattern], ['Min', row => row.rules.min], ['Max', row => row.rules.max], ['Step', row => row.rules.step],
  ['Accept', row => row.rules.accept], ['Multiple', row => row.rules.multiple ? 'yes' : ''], ['Options', row => row.rules.options ?? ''],
  ['Autocomplete', row => row.rules.autocomplete], ['Placeholder', row => row.placeholder], ['Notes', row => row.notes.join('; ')]
];

/** CSV with every rule column (quoted, Excel-safe). */
function fieldRulesToCsv(rows) {
  const cell = value => {
    let text = String(value ?? '');
    if (/^[=+\-@]/.test(text)) text = `'${text}`; // a spreadsheet must not run it as a formula
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [FIELD_RULE_COLUMNS.map(([name]) => name).join(','), ...rows.map(row => FIELD_RULE_COLUMNS.map(([, get]) => cell(get(row))).join(','))].join('\r\n');
}

/** Markdown table (Jira/Confluence/GitHub) with the main columns. */
function fieldRulesToMarkdown(rows, url) {
  const esc = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const columns = FIELD_RULE_COLUMNS.filter(([name]) => !['Name', 'Id', 'Step', 'Placeholder'].includes(name));
  return [`Field rules — ${url}`, '', `| ${columns.map(([name]) => name).join(' | ')} |`, `|${columns.map(() => '---').join('|')}|`,
    ...rows.map(row => `| ${columns.map(([, get]) => esc(get(row))).join(' | ')} |`)].join('\n');
}

/** Reads the page's field rules and lists them, with copy/download buttons. */
async function onFieldRulesClick() {
  const button = document.getElementById('fieldRulesBtn');
  await withBusyButton(button, 'Reading fields...', async () => {
    try {
      const { tab, result } = await runPageTool('fieldRules');
      const { h } = window.SFFADom;
      const url = window.SFFAQAReport.sanitizeUrl(tab.url || '');
      lastFieldRules = { rows: result.rows, url };
      if (!result.rows.length) { showToolResult('fieldRulesResult', [h('p', { class: 'tool-summary', text: 'No form fields found on this page.' })]); return; }
      const noted = result.rows.filter(row => row.notes.length).length;
      const items = result.rows.map(row => h('li', {}, [
        h('div', { class: 'tool-row-head' }, [h('span', { class: 'tool-num', text: `${row.n}.` }), h('b', { text: row.label }), h('span', { class: 'tool-chip', text: row.type })]),
        h('div', { class: 'tool-chips' }, fieldRuleChips(row).map(([text, strong]) => h('span', { class: `tool-chip${strong ? ' is-required' : ''}`, text }))),
        ...row.notes.map(note => h('span', { class: 'tool-note', text: note }))
      ]));
      showToolResult('fieldRulesResult', [
        h('p', { class: 'tool-summary', text: `${result.total} field(s)${result.truncated ? ` (first ${result.rows.length} shown)` : ''} · ${result.rows.filter(r => r.rules.required).length} required · ${noted} to check` }),
        h('ul', { class: 'tool-list', 'aria-label': 'Field rules' }, items),
        h('div', { class: 'export-row' }, [
          h('button', { class: 'btn btn-small', type: 'button', 'data-icon': 'copy', id: 'copyFieldRulesMdBtn', text: 'Copy as table', onclick: async () => showToast(await copyTextToClipboard(fieldRulesToMarkdown(lastFieldRules.rows, lastFieldRules.url)) ? 'Field rules copied (Markdown table)' : 'Could not copy') }),
          h('button', { class: 'btn btn-small', type: 'button', 'data-icon': 'download', id: 'downloadFieldRulesCsvBtn', text: 'Download CSV', onclick: () => downloadTextFile('qa-kit-field-rules.csv', 'text/csv', fieldRulesToCsv(lastFieldRules.rows)) })
        ])
      ]);
    } catch (error) { showToast(error.message); }
  });
}

// ---------------- 2. Keyboard order ----------------
/** Numbers the Tab stops on the page and lists keyboard problems. */
async function onTabOrderClick() {
  const button = document.getElementById('tabOrderBtn');
  await withBusyButton(button, 'Checking...', async () => {
    try {
      const { result } = await runPageTool('tabOrder', 'show');
      const { h } = window.SFFADom;
      const named = (group, text) => group.count ? [`${text}: ${group.count}${group.items.length ? ` — ${group.items.slice(0, 5).join(', ')}${group.count > 5 ? '…' : ''}` : ''}`, true] : null;
      const problems = result.positiveTabindex.count + result.removedFromTab.count + result.notKeyboardReachable.count + result.hiddenFocusable.count + result.jumps.length;
      showToolResult('tabOrderResult', [
        h('p', { class: 'tool-summary', text: `${result.count} Tab stop(s) numbered on the page · ${problems ? `${problems} thing(s) to check` : 'no problems found'}` }),
        toolFindings([
          named(result.removedFromTab, 'Fields the Tab key skips (tabindex="-1", dashed box)'),
          named(result.notKeyboardReachable, 'Clickable but not reachable by keyboard (dashed box)'),
          named(result.hiddenFocusable, 'Reachable by Tab but invisible (orange number)'),
          named(result.positiveTabindex, 'Positive tabindex changes the natural order (orange number)'),
          result.jumps.length ? [`Focus jumps back up the page ${result.jumps.length} time(s) — e.g. "${result.jumps[0].from}" → "${result.jumps[0].to}" (stop ${result.jumps[0].at})`, true] : null,
          problems ? null : ['Every field and button can be reached with Tab, top to bottom.', false]
        ]),
        h('p', { class: 'file-hint', text: 'Press Tab on the page and follow the numbers. Numbers stay until you click Hide numbers or reload.' })
      ]);
      document.getElementById('tabOrderHideBtn').hidden = false;
    } catch (error) { showToast(error.message); }
  });
}

/** Removes the numbers from the page. */
async function onTabOrderHideClick() {
  try { await runPageTool('tabOrder', 'hide'); } catch (error) { showToast(error.message); }
  document.getElementById('tabOrderHideBtn').hidden = true;
  showToolResult('tabOrderResult', null);
}

// ---------------- 3. Text stress ----------------
const overflowLine = r => r.overflowAfter > r.overflowBefore
  ? [`The page now scrolls sideways (${r.overflowAfter}px wider than the window)`, true]
  : ['No sideways scrolling', false];

/** Runs one text-stress action and shows what it found. */
async function onTextStressClick(action) {
  const ids = { fill: 'stressFillBtn', pseudo: 'stressPseudoBtn', rtl: 'stressRtlBtn', restore: 'stressRestoreBtn' };
  const button = document.getElementById(ids[action]);
  await withBusyButton(button, 'Working...', async () => {
    try {
      const { result } = await runPageTool('textStress', action);
      const { h } = window.SFFADom;
      if (action === 'fill') {
        if (!result.fields.length) { showToolResult('textStressResult', [h('p', { class: 'tool-summary', text: result.note })]); return; }
        const changed = result.fields.filter(f => f.result === 'changed');
        showToolResult('textStressResult', [
          h('p', { class: 'tool-summary', text: `${result.fields.length} text box(es) filled with Hindi, accents, CJK, emoji, symbols, right-to-left and long text` }),
          h('ul', { class: 'tool-list', 'aria-label': 'Text stress results' }, result.fields.map(f => h('li', {}, [
            h('div', { class: 'tool-row-head' }, [h('b', { text: f.label }), h('span', { class: 'tool-chip', text: f.kind })]),
            h('span', { class: f.result === 'kept' ? 'file-hint' : 'tool-note', text: f.result === 'kept'
              ? `Kept all ${f.kept} characters${f.limited ? ` (limited to max length ${f.maxLength}, as when typing)` : ''}`
              : `The page changed the text: ${f.sent} characters went in, ${f.kept} are shown — check nothing was lost or garbled` })
          ]))),
          toolFindings([
            changed.length ? [`${changed.length} field(s) changed the text`, true] : null,
            overflowLine(result)
          ]),
          h('p', { class: 'file-hint', text: 'Look at the page: text should not overlap or spill out of boxes. Click Restore page to put the old values back.' })
        ]);
      } else if (action === 'pseudo') {
        showToolResult('textStressResult', [
          h('p', { class: 'tool-summary', text: `${result.texts} text(s) made about 40% longer, like after translation` }),
          toolFindings([
            result.clipped.count ? [`${result.clipped.count} element(s) now cut their text (dashed box) — e.g. ${result.clipped.items.slice(0, 3).map(t => `"${t}"`).join(', ')}`, true] : ['No text is cut off', false],
            overflowLine(result)
          ]),
          h('p', { class: 'file-hint', text: 'Click Restore page when done.' })
        ]);
      } else if (action === 'rtl') {
        document.getElementById('stressRtlBtn').dataset.on = result.rtl ? '1' : '';
        showToolResult('textStressResult', [
          h('p', { class: 'tool-summary', text: result.rtl ? 'The page is now right-to-left (as for Arabic or Hebrew users)' : 'The page is left-to-right again' }),
          result.rtl ? toolFindings([overflowLine(result), ['Check that labels, icons and arrows sit on the correct side', false]]) : null
        ]);
      } else {
        document.getElementById('stressRtlBtn').dataset.on = '';
        const parts = [result.values ? `${result.values} field value(s)` : '', result.texts ? `${result.texts} text(s)` : '', result.rtl ? 'left-to-right layout' : ''].filter(Boolean);
        showToolResult('textStressResult', [h('p', { class: 'tool-summary', text: parts.length ? `Put back: ${parts.join(', ')}.` : 'Nothing to put back on this page.' }),
          result.skipped ? h('p', { class: 'tool-note', text: `${result.skipped} field(s) were re-drawn by the page and could not be put back. Reload the page if needed.` }) : null]);
      }
    } catch (error) { showToast(error.message); }
  });
  const rtlButton = document.getElementById('stressRtlBtn');
  setActionButtonLabel(rtlButton, rtlButton.dataset.on ? 'Back to left-to-right' : 'Flip to right-to-left');
}

// ---------------- 4. Fresh session ----------------
/** Clears this site's cookies and stored data after a confirmation, then reloads the tab. */
async function onFreshSessionClick() {
  const tab = await getActiveTab().catch(() => null);
  let site = '';
  try { site = new URL(tab?.url || '').hostname; } catch (_) { /* no site */ }
  if (!site) { showToast('Open a website tab first'); return; }
  const confirmed = await confirmDialog(`Cookies, local storage, session storage, IndexedDB and cached files of ${site} will be deleted and the page reloads. You will be logged out of ${site}. Other sites are not touched.`, { title: 'Clear this site’s data?', confirmLabel: 'Clear & reload' });
  if (!confirmed) return;
  const button = document.getElementById('freshSessionBtn');
  await withBusyButton(button, 'Clearing...', async () => {
    const { h } = window.SFFADom;
    try {
      // The page clears what it can reach (session storage only exists in the page).
      const { result: page } = await runPageTool('clearPageData');
      const response = await sendRuntimeMessage({ type: 'SFFA_FRESH_SESSION', tabId: tab.id, url: tab.url });
      if (!response?.ok) throw new Error(response?.error || 'Could not clear the site data');
      const lines = [
        [`Cleared on ${site}: ${page.localStorage} local and ${page.sessionStorage} session storage item(s), ${page.indexedDB} database(s), ${page.caches} cache(s).`, false],
        response.browserCleared
          ? [`All cookies of this site were deleted by the browser${response.cookies ? ` (${response.cookies})` : ''}, including login cookies.`, false]
          : [`${page.cookies} cookie(s) deleted. Login cookies marked HttpOnly cannot be deleted here${response.reason ? ` (${response.reason})` : ''}: log out, or clear them in the browser settings.`, true],
        page.errors.length ? [`Not cleared: ${page.errors.join('; ')}`, true] : null,
        ['The page was reloaded.', false]
      ];
      showToolResult('freshSessionResult', [toolFindings(lines)]);
      await window.SFFALogger?.log(`Fresh session: site data of ${site} cleared and page reloaded`, 'info');
    } catch (error) {
      showToolResult('freshSessionResult', [h('p', { class: 'tool-note', text: error.message })]);
      showToast(error.message);
    }
  });
}

/** Connects the More checks buttons (called once from main.js). */
function initMoreChecks() {
  document.getElementById('fieldRulesBtn')?.addEventListener('click', onFieldRulesClick);
  document.getElementById('tabOrderBtn')?.addEventListener('click', onTabOrderClick);
  document.getElementById('tabOrderHideBtn')?.addEventListener('click', onTabOrderHideClick);
  document.getElementById('stressFillBtn')?.addEventListener('click', () => onTextStressClick('fill'));
  document.getElementById('stressPseudoBtn')?.addEventListener('click', () => onTextStressClick('pseudo'));
  document.getElementById('stressRtlBtn')?.addEventListener('click', () => onTextStressClick('rtl'));
  document.getElementById('stressRestoreBtn')?.addEventListener('click', () => onTextStressClick('restore'));
  document.getElementById('freshSessionBtn')?.addEventListener('click', onFreshSessionClick);
}
