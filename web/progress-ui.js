// Progress bar for uploads: polls GET /api/progress while a request is running.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let box, label, bar, hideTimer;

function build() {
  box = document.createElement('div');
  box.className = 'progress';
  box.setAttribute('role', 'status');
  label = document.createElement('span');
  bar = document.createElement('progress');
  bar.max = 1;
  box.append(label, bar);
  document.body.append(box);
}

async function read() {
  try { return await (await fetch('/api/progress')).json(); } catch { return null; }
}

function show(text, value) {
  if (!box) build();
  box.hidden = false;
  label.textContent = text;
  if (value == null) bar.removeAttribute('value');   // unknown duration: moving bar
  else bar.value = value;
}

function describe(p) {
  const secs = ` (${Math.round(p.seconds)} s)`;
  if (p.frames) {
    const part = p.frame / p.frames;
    const spot = p.spot > 0 ? `Szene ${p.spot + 1}, ` : '';
    return [`${p.text}: ${spot}Bild ${p.frame} von ${p.frames}, ${Math.round(part * 100)} %${secs}`, part];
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
    show(done, 1);
    return result;
  } catch (e) {
    running = false;
    show(`Fehlgeschlagen: ${e.message}`, 0);
    throw e;
  } finally {
    running = false;
    hideTimer = setTimeout(() => { box.hidden = true; }, 6000);
  }
}
