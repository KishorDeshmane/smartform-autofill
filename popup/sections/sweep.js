// Setup → Viewport → Responsive sweep: full-page screenshots of the current page at several screen
// sizes in one go (Chrome/Edge, uses the same capture as "Preview at this size"), with a sideways-
// scroll check per size and a self-contained HTML report that is downloaded only on click.

const SWEEP_PRESETS = ['small-phone-320', 'galaxy-s8', 'iphone-14', 'ipad-mini', 'laptop-1366', 'desktop-1920'];
const SWEEP_DEFAULT = ['small-phone-320', 'iphone-14', 'ipad-mini', 'laptop-1366', 'desktop-1920'];
let sweepResults = null;
let sweepStopRequested = false;

/** Builds the size checkboxes (choice remembered in this browser). */
function initResponsiveSweep() {
  const box = document.getElementById('sweepPresets');
  const P = window.SFFAViewportPresets;
  if (!box || !P || box.dataset.ready === 'true') return;
  box.dataset.ready = 'true';
  let chosen = SWEEP_DEFAULT;
  try { const saved = JSON.parse(localStorage.getItem('sffaSweepPresets') || 'null'); if (Array.isArray(saved)) chosen = saved; } catch (_) { /* default sizes */ }
  const { h } = window.SFFADom;
  for (const id of SWEEP_PRESETS) {
    const preset = P.find(id);
    if (!preset) continue;
    const input = h('input', { type: 'checkbox', value: id, checked: chosen.includes(id) });
    input.addEventListener('change', () => {
      try { localStorage.setItem('sffaSweepPresets', JSON.stringify(Array.from(box.querySelectorAll('input:checked')).map(el => el.value))); } catch (_) { /* optional */ }
    });
    box.appendChild(h('label', { class: 'checkbox-row sweep-size' }, [input, ` ${preset.width} px — ${preset.name.replace(/\s*\(.*\)$/, '')}`]));
  }
  document.getElementById('sweepRunBtn')?.addEventListener('click', onResponsiveSweepClick);
  document.getElementById('sweepStopBtn')?.addEventListener('click', () => { sweepStopRequested = true; });
  document.getElementById('sweepReportBtn')?.addEventListener('click', downloadSweepReport);
}

/** Screenshots the page at every chosen size, one after the other. */
async function onResponsiveSweepClick() {
  const P = window.SFFAViewportPresets;
  const ids = Array.from(document.querySelectorAll('#sweepPresets input:checked')).map(el => el.value);
  const status = document.getElementById('sweepStatus');
  if (!ids.length) { status.textContent = 'Tick at least one screen size.'; return; }
  if (!(await ensureCapturePermissions())) { status.textContent = 'This tool needs Chrome or Edge.'; return; }
  const tab = await getActiveTab().catch(() => null);
  if (!tab?.id || !tab.url || isRestrictedPageUrl(tab.url)) { status.textContent = 'Open a website tab first.'; return; }
  const runButton = document.getElementById('sweepRunBtn');
  const stopButton = document.getElementById('sweepStopBtn');
  const reportButton = document.getElementById('sweepReportBtn');
  runButton.disabled = true;
  stopButton.hidden = false;
  reportButton.hidden = true;
  sweepStopRequested = false;
  const results = [];
  sweepResults = null;
  renderSweepResults([]);
  try {
    for (const [index, id] of ids.entries()) {
      if (sweepStopRequested) break;
      const preset = P.find(id);
      status.textContent = `${index + 1} / ${ids.length}: ${preset.width} × ${preset.height} (${preset.name})…`;
      const device = P.deviceOptions(preset);
      const response = await sendRuntimeMessage({ type: 'SFFA_VIEWPORT_PREVIEW', tabId: tab.id, width: device.width, height: device.height, device });
      if (!response?.ok || !response.preview?.imageData) {
        results.push({ preset, error: response?.error || 'No screenshot returned' });
      } else {
        const p = response.preview;
        results.push({ preset, image: `data:image/png;base64,${p.imageData}`, actual: { ...p.actual, width: p.layoutWidth || p.actual.width }, page: p.document, overflow: p.horizontalOverflow, truncated: p.truncated, restored: response.restoredViewport });
      }
      renderSweepResults(results);
    }
    const overflow = results.filter(r => r.overflow).length, failed = results.filter(r => r.error).length;
    status.textContent = `${sweepStopRequested ? 'Stopped. ' : ''}${results.length} size(s) captured · ${overflow ? `${overflow} with sideways scrolling` : 'no sideways scrolling'}${failed ? ` · ${failed} failed` : ''}.`;
    if (results.some(r => r.restored === false)) status.textContent += ' The page size could not be put back: reload the tab.';
    sweepResults = { url: window.SFFAQAReport.sanitizeUrl(tab.url), title: tab.title || '', at: new Date(), results };
    reportButton.hidden = !results.some(r => r.image);
    if (overflow) updateQaDashboard({ issues: (summary.issues ?? 0) + overflow }, 'responsive sweep', { overflow });
    await window.SFFALogger?.log(`Responsive sweep: ${results.length} size(s), ${overflow} with sideways scrolling`, overflow ? 'warn' : 'info');
  } catch (error) {
    status.textContent = `Sweep stopped: ${error.message}`;
  } finally {
    runButton.disabled = false;
    stopButton.hidden = true;
  }
}

/** One row per size: name, size, sideways-scroll result and the screenshot (shown on demand). */
function renderSweepResults(results) {
  const list = document.getElementById('sweepResults');
  if (!list) return;
  const { h } = window.SFFADom;
  list.replaceChildren(...results.map(r => {
    const head = h('div', { class: 'tool-row-head' }, [h('b', { text: `${r.preset.width} × ${r.preset.height}` }), h('span', { class: 'file-hint', text: r.preset.name })]);
    if (r.error) return h('li', {}, [head, h('span', { class: 'tool-note', text: `Not captured: ${r.error}` })]);
    const shot = h('details', { class: 'sweep-shot' }, [h('summary', { text: 'View screenshot' })]);
    shot.addEventListener('toggle', () => {
      if (shot.open && !shot.querySelector('img')) shot.appendChild(h('div', { class: 'sweep-shot-scroll' }, [h('img', { src: r.image, alt: `Page at ${r.preset.width} × ${r.preset.height}` })]));
    }, { once: false });
    return h('li', {}, [head,
      h('span', { class: r.overflow ? 'tool-note' : 'file-hint', text: r.overflow ? `Sideways scrolling: page is ${r.page.width}px wide in a ${r.actual.width}px screen` : `Fits the width · page ${r.page.height}px tall${r.truncated ? ' (screenshot shortened)' : ''}` }),
      shot]);
  }));
  list.classList.toggle('hidden', !results.length);
}

/** Downloads one HTML file with every screenshot and its result. */
function downloadSweepReport() {
  if (!sweepResults) return;
  const esc = text => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const rows = sweepResults.results.map(r => `
    <section>
      <h2>${esc(r.preset.width)} × ${esc(r.preset.height)} — ${esc(r.preset.name)}</h2>
      ${r.error ? `<p class="bad">Not captured: ${esc(r.error)}</p>` : `
      <p class="${r.overflow ? 'bad' : 'ok'}">${r.overflow ? `Sideways scrolling: page is ${esc(r.page.width)}px wide in a ${esc(r.actual.width)}px screen` : 'Fits the screen width'} · page height ${esc(r.page.height)}px${r.truncated ? ' (screenshot shortened)' : ''}</p>
      <img src="${r.image}" alt="Page at ${esc(r.preset.width)} × ${esc(r.preset.height)}">`}
    </section>`).join('');
  const overflow = sweepResults.results.filter(r => r.overflow).length;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Responsive sweep — QA Kit</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:24px;color:#1f2430;background:#fff}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:0 0 4px}
.meta{color:#5b6475;margin:0 0 20px}section{margin:0 0 28px;padding:16px;border:1px solid #d9dde5;border-radius:8px}
.ok{color:#17733d;margin:0 0 10px}.bad{color:#b4231b;font-weight:600;margin:0 0 10px}img{max-width:100%;border:1px solid #d9dde5;display:block}</style></head>
<body><h1>Responsive sweep</h1><p class="meta">${esc(sweepResults.title)} — ${esc(sweepResults.url)}<br>${esc(sweepResults.at.toLocaleString())} · ${sweepResults.results.length} size(s) · ${overflow ? `${overflow} with sideways scrolling` : 'no sideways scrolling'}</p>${rows}
<p class="meta">Made with QA Kit. Screenshots are taken with Chrome's device emulation; check important layouts on a real device too.</p></body></html>`;
  let host = 'page';
  try { host = new URL(sweepResults.url).hostname || host; } catch (_) { /* keep default */ }
  downloadTextFile(`qa-kit-responsive-${host}-${sweepResults.at.toISOString().slice(0, 10)}.html`, 'text/html', html);
}
