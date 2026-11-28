// Progress bar for uploads: polls GET /api/progress while a request is running.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let box, label, percent, fill, hideTimer;

function build() {
  const div = (className) => Object.assign(document.createElement('div'), { className });
  box = div('progress');
  box.setAttribute('role', 'status');
  const head = div('progress-head');
  label = document.createElement('span');
  percent = document.createElement('b');
  head.append(label, percent);
  const track = div('progress-track');
  fill = div('progress-fill');
  track.append(fill);
  box.append(head, track);
  document.body.append(box);
}

async function read() {
  try { return await (await fetch('/api/progress')).json(); } catch { return null; }
}

function show(text, value, state = '') {
  if (!box) build();
  // a modal dialog covers the page, so the bar moves into it while it is open
  const host = document.querySelector('dialog[open] [data-progress-host]') ?? document.body;
  if (box.parentElement !== host) host.append(box);
  box.hidden = false;
  box.dataset.state = state;
  box.toggleAttribute('data-busy', value == null);    // unknown duration: moving bar
  label.textContent = text;
  percent.textContent = value == null || state === 'error' ? '' : `${Math.round(value * 100)} %`;
  fill.style.width = value == null ? '' : `${state === 'error' ? 100 : value * 100}%`;
}

function describe(p) {
  const secs = ` (${Math.round(p.seconds)} s)`;
  if (p.frames) {
    const spot = p.spot > 0 ? `Inhalt ${p.spot + 1}, ` : '';
    return [`${p.text}: ${spot}Bild ${p.frame} von ${p.frames}${secs}`, p.frame / p.frames];
  }
  return [`${p.text}${secs}`, null];
}

/** Runs an upload request and shows what the server is doing meanwhile. */
export async function withProgress(request, done = 'Fertig, auf dem Display gespeichert.') {
  clearTimeout(hideTimer);
  const before = (await read())?.id ?? 0;
  let running = true;
  show('Wird an den Server geschickt …');
  (async () => {
    while (running) {
      const p = await read();
      if (running && p && p.id > before && p.active) show(...describe(p));
      await wait(500);
    }
  })();
  try {
    let result;
    try {
      result = await request();
    } catch (e) {
      // a browser may drop the request when the computer changes networks: ask how it really ended
      let p = await read();
      if (e.message !== 'Server nicht erreichbar' || !p || p.id <= before) throw e;
      while (p?.active) { await wait(700); p = (await read()) ?? p; }
      if (p.error) throw new Error(p.error);
      result = { ok: true };
    }
    running = false;
    show(done, 1, 'done');
    return result;
  } catch (e) {
    running = false;
    show(`Fehlgeschlagen: ${e.message}`, 0, 'error');
    throw e;
  } finally {
    running = false;
    hideTimer = setTimeout(() => { box.hidden = true; }, 6000);
  }
}
