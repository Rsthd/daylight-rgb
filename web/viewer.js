// Full screen view of one library file: the preview, as large as the window allows, plus playback and send.
//
// The sign is 18:1, so on its own it is only a thin strip in any window. The strip stays on top as the
// true picture of the sign; below it the panels are repeated much larger, all stacked or one alone.
import { LedPreview } from './preview.js';
import { renderDoc } from './scene.js';
import { UNIT_MS } from './render.js';
import * as api from './api.js';

const PAD = 3;                 // slab padding of LedPreview, in LED pitches
const ROW_GAP = 8;             // px between stacked panels, as in styles.css
const { width: W, height: H, panels } = api.FALLBACK_CONFIG;

let box, el, strip, zooms;
let names = [];                // the files one can move through, in library order
let name, doc, rendered;       // doc is null while loading and after an error
let part = null;               // scene shown on its own, null = the whole run
let solo = null;               // panel shown on its own, null = all stacked
let loading = 0;               // only the latest load may draw
let sending = false;

function make(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function button(text, onClick, label, className = '') {
  const b = make('button', `viewer-btn ${className}`.trim(), text);
  b.type = 'button';
  if (label) {
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  b.addEventListener('click', onClick);
  return b;
}

function group(className, label, ...children) {
  const e = make('div', className);
  e.setAttribute('role', 'group');
  e.setAttribute('aria-label', label);
  e.append(...children);
  return e;
}

/** A slab with its own canvas, drawing only the given panels of each frame. */
function slab(shown, onPanelClick) {
  const root = make('div', 'slab');
  const canvas = make('canvas');
  canvas.setAttribute('role', 'img');
  root.append(canvas);
  const preview = new LedPreview(canvas);
  preview.setPanels(shown, W, H);
  preview.onPanelClick = onPanelClick;
  return { root, canvas, preview };
}

function build() {
  box = make('dialog', 'viewer');
  box.setAttribute('aria-labelledby', 'viewerTitle');
  el = {
    title: make('h2'), meta: make('p'), position: make('span', 'viewer-info'), info: make('span', 'viewer-info viewer-frame'),
    scenes: group('viewer-seg', 'Szene'), views: group('viewer-seg', 'Ansicht'), error: make('p', 'viewer-error'),
    area: make('div', 'viewer-area'),
  };
  el.title.id = 'viewerTitle';
  el.error.setAttribute('role', 'alert');

  const titles = make('div', 'viewer-titles');
  titles.append(el.title, el.meta);
  el.prev = button('‹', () => move(-1), 'Vorherige Datei (Pfeil hoch)', 'round');
  el.next = button('›', () => move(1), 'Nächste Datei (Pfeil runter)', 'round');
  el.files = group('viewer-files', 'Datei', el.prev, el.position, el.next);
  el.full = button('Vollbild', fullscreen, null, 'viewer-full');
  const head = make('header');
  head.append(titles, el.files, el.full, button('✕', () => box.close(), 'Schließen (Esc)', 'round viewer-close'));

  // the whole sign as it is; a click on a panel enlarges it
  strip = slab(panels, (i) => setSolo(solo === i ? null : i));
  strip.root.classList.add('viewer-strip');
  strip.canvas.setAttribute('aria-label', 'Vorschau des ganzen Schilds');
  zooms = panels.map((p, i) => {
    const z = slab([p], () => setSolo(solo === i ? null : i));
    z.canvas.setAttribute('aria-label', `Vorschau Panel ${i + 1}, vergrößert`);
    return z;
  });
  el.area.append(...zooms.map((z) => z.root));
  const stage = make('div', 'viewer-stage');
  stage.append(strip.root, el.area, el.error);

  el.views.append(...[['Alle Panels', null], ...panels.map((p, i) => [`Panel ${i + 1}`, i])]
    .map(([label, i]) => button(label, () => setSolo(i))));
  const choices = make('div', 'viewer-choices');
  choices.append(el.views, el.scenes);

  el.play = button('Pause', () => setPlaying(!strip.preview.playing), null, 'viewer-play');
  el.back = button('‹', () => step(-1), 'Ein Bild zurück (Pfeil links)', 'round');
  el.forward = button('›', () => step(1), 'Ein Bild weiter (Pfeil rechts)', 'round');
  el.edit = button('Bearbeiten', () => {
    box.close();
    document.dispatchEvent(new CustomEvent('open-scene', { detail: name }));
  });
  el.send = button('Auf Display senden', send, null, 'strong');
  const foot = make('footer');
  foot.append(group('viewer-controls', 'Wiedergabe', el.back, el.play, el.forward, el.info),
    make('p', 'viewer-keys', 'Leertaste Pause · ← → Bild · ↑ ↓ Datei · 1–3 Panel, 0 alle · F Vollbild'),
    group('viewer-controls', 'Aktionen', el.edit, el.send));

  // the body, not the dialog, goes full screen (a dialog may not), and it hosts the upload progress bar
  el.body = make('div', 'viewer-body');
  el.body.dataset.progressHost = '';
  el.body.append(head, stage, choices, foot);
  el.full.hidden = !el.body.requestFullscreen;             // e.g. iPhone
  box.append(el.body);
  document.body.append(box);

  // the strip keeps the time, the enlarged panels follow it frame by frame
  strip.preview.onFrame = (i, n) => {
    el.info.textContent = n > 1 ? `Bild ${i + 1} von ${n}` : 'Standbild';
    for (const { preview } of zooms) {
      preview.index = i;
      preview.draw();
    }
  };
  for (const z of zooms) z.preview.setPlaying(false);
  new ResizeObserver(fit).observe(el.area);

  box.addEventListener('close', () => {
    if (box.open) return;                         // the event can arrive after the view was reopened
    loading++;
    for (const { preview } of [strip, ...zooms]) preview.seq = null;    // stop drawing
    if (document.fullscreenElement) document.exitFullscreen();
  });
  box.addEventListener('click', (e) => e.stopPropagation());            // keeps the library's selection
}

/** Size the enlarged panels so that they fill the free area without being cut off. */
function fit() {
  const shown = solo == null ? panels.map((_, i) => i) : [solo];
  const cols = Math.max(...shown.map((i) => panels[i].width)) + 2 * PAD;
  const free = el.area.clientHeight - ROW_GAP * (shown.length - 1) - shown.length;   // 1 px per row for rounding
  const pitch = Math.max(0, Math.min(el.area.clientWidth / cols, free / (shown.length * (H + 2 * PAD))));
  // in a very low window the stack would be no larger than the strip: leave it out then
  el.area.classList.toggle('pointless', solo == null && pitch <= strip.root.clientWidth / (W + 2 * PAD));
  zooms.forEach((z, i) => {
    z.root.hidden = !shown.includes(i);
    z.root.style.width = `${Math.floor((panels[i].width + 2 * PAD) * pitch)}px`;
  });
}

function setSolo(i) {
  solo = i;
  [...el.views.children].forEach((b, k) => b.setAttribute('aria-pressed', String(k === (i == null ? 0 : i + 1))));
  strip.preview.setSelected(i);
  fit();
}

function setPlaying(on) {
  strip.preview.setPlaying(on);
  el.play.textContent = on ? 'Pause' : 'Abspielen';
}

function step(d) {
  if (!doc) return;
  setPlaying(false);
  strip.preview.step(d);
}

function fullscreen() {
  // the browser may refuse; the view already fills the window then
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else el.body.requestFullscreen?.().catch(() => {});
}

/** Hand the frames of the chosen part to all previews. */
function show() {
  // an "auto" file runs its scenes one after the other; otherwise each scene is a content of its own
  const all = rendered.mode === 'auto' && part == null;
  const chosen = all ? rendered.scenes : [rendered.scenes[part ?? 0]];
  const frames = [];
  for (const s of chosen) {
    for (let k = 0; k < (all ? s.repeat : 1); k++) for (const rgb of s.frames) frames.push({ rgb, units: s.units });
  }
  const totalMs = frames.reduce((sum, f) => sum + f.units * UNIT_MS, 0);
  const seq = { W, H, frames, totalMs, warnings: [], tooLong: false };
  strip.preview.seq = null;                       // start at the first frame
  for (const { preview } of zooms) {
    preview.seq = null;
    preview.setSequence(seq);
  }
  strip.preview.setSequence(seq);

  const kind = doc.kind === 'text' ? 'Text' : 'Animation';
  const length = frames.length > 1
    ? `${(totalMs / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s pro Durchlauf` : 'Standbild';
  el.meta.textContent = `${kind} · ${length}`;
  el.back.disabled = el.play.disabled = el.forward.disabled = frames.length < 2;
  [...el.scenes.children].forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.part === String(part))));
}

function drawSceneChoices() {
  const several = rendered.scenes.length > 1;
  const choices = rendered.scenes.map((s, i) => [s.name, i]);
  if (rendered.mode === 'auto') choices.unshift(['Alle Szenen', null]);
  el.scenes.replaceChildren(...(several ? choices.map(([label, i]) => {
    const b = button(label, () => { part = i; show(); });
    b.dataset.part = String(i);
    return b;
  }) : []));
}

async function load(next) {
  const ticket = ++loading;
  name = next;
  doc = null;
  el.title.textContent = name;                     // until the file has told its title
  const at = names.indexOf(name);
  el.files.hidden = names.length < 2;
  el.position.textContent = `${at + 1} / ${names.length}`;
  el.prev.disabled = at <= 0;
  el.next.disabled = at >= names.length - 1;
  el.edit.disabled = el.send.disabled = true;
  el.error.textContent = '';
  try {
    const { scene } = await api.getScene(name);
    if (ticket !== loading) return;
    el.title.textContent = scene.title ?? name;
    el.edit.disabled = false;                      // a file that does not render can still be repaired
    rendered = renderDoc(scene, W, H, panels);
    doc = scene;
    part = rendered.mode === 'auto' ? null : 0;
    el.body.classList.remove('failed');
    el.send.disabled = sending;
    drawSceneChoices();
    show();
  } catch (e) {
    if (ticket !== loading) return;
    el.meta.textContent = '';
    el.info.textContent = '';
    el.scenes.replaceChildren();
    el.body.classList.add('failed');
    el.back.disabled = el.play.disabled = el.forward.disabled = true;
    for (const { preview } of [strip, ...zooms]) preview.seq = null;
    el.error.textContent = `Lässt sich nicht anzeigen: ${e.message}`;
  }
}

function move(d) {
  const next = names[names.indexOf(name) + d];
  if (next !== undefined) load(next);
}

async function send() {
  if (!doc || sending) return;
  const sent = doc;
  if (!window.confirm(`„${sent.title ?? name}“ senden? Das ersetzt alles, was auf dem Display gespeichert ist.`)) return;
  sending = true;
  el.send.disabled = true;
  try {
    await api.playScene(sent, rendered.scenes.reduce((sum, s) => sum + s.frames.length, 0));
  } catch { /* the progress bar shows the reason */ }
  sending = false;
  el.send.disabled = !doc;
}

/** Opens the view on one file; `list` are the files the arrows move through. */
export function view(first, list = [first]) {
  if (!box) build();
  names = list.includes(first) ? list : [first];
  el.meta.textContent = el.info.textContent = '';
  el.scenes.replaceChildren();
  box.showModal();                               // visible first: the previews size themselves to their boxes
  setSolo(null);
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  load(first);
  el.play.focus();
}

// while the view is open it owns the keyboard: the page's own shortcuts stay quiet
window.addEventListener('keydown', (e) => {
  if (!box?.open) return;
  e.stopPropagation();                            // Escape still closes the dialog
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  // Space presses a button reached with the keyboard; otherwise it pauses, wherever a click left the focus
  if (e.key === ' ' && e.target.matches?.('button:focus-visible')) return;
  const actions = {
    ' ': () => doc && !el.play.disabled && setPlaying(!strip.preview.playing),
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    ArrowUp: () => move(-1),
    ArrowDown: () => move(1),
    f: fullscreen,
    0: () => setSolo(null),
  };
  panels.forEach((_, i) => { actions[i + 1] = () => setSolo(i); });
  const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  action();
}, true);

document.addEventListener('view-scene', (e) => view(e.detail.name, e.detail.names));
