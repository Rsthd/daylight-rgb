// Library screen: an explorer for the scene files and the projects.
import { fileName, libraryItems, percentText, sizeText } from './library.js';
import { withProgress } from './progress-ui.js';
import * as api from './api.js';

const $ = (s) => document.querySelector(s);
const KINDS = { all: 'Alle', text: 'Texte', animation: 'Animationen' };
let items = [];
let projects = [];
let view = { kind: 'all' };          // or { project: name }
let selected = [];                   // names, in the order they were clicked
let dragged = null;                 // {names, from: project or ''} while dragging
let clipboard = null;               // {names, cut, from}
let anchor = 0, cursor = 0;         // card positions for Shift selection and the arrow keys
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Strg+';

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function button(text, className, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data;
}

const item = (name) => items.find((s) => s.name === name);
const project = () => projects.find((p) => p.name === view.project);

function say(text, error = false) {
  $('#exResult').textContent = text;
  $('#exResult').classList.toggle('err', error);
}

/** Runs an action and reports what went wrong. */
async function attempt(action) {
  say('');
  try { await action(); } catch (e) { say(e.message, true); }
}

async function reload() {
  items = await libraryItems();
  const res = await (await fetch('/api/projects')).json();
  projects = res.projects ?? [];
  if (view.project && !project()) view = { kind: 'all' };
  selected = selected.filter(item);
  draw();
}

const changed = () => { document.dispatchEvent(new Event('library-changed')); return reload(); };

async function saveProject(name, scenes) {
  ({ projects } = await post('/api/projects', { name, scenes }));
}

async function addTo(name, names) {
  const p = projects.find((x) => x.name === name);
  const scenes = [...p.scenes, ...names.filter((n) => !p.scenes.includes(n))];
  await saveProject(name, scenes);
  say(`${scenes.length - p.scenes.length} hinzugefügt zu „${name}“.`);
  draw();
}

async function newProject(scenes = []) {
  const name = window.prompt('Name des neuen Projekts:')?.trim();
  if (!name) return;
  if (projects.some((p) => p.name === name)) { say(`Das Projekt „${name}“ gibt es schon.`, true); return; }
  await saveProject(name, scenes);
  view = { project: name };
  selected = [];
  draw();
}

/** Content numbers for an ordered list; a file with several scenes takes several numbers. */
function numbering(names) {
  const numbers = [];
  let next = 1;
  for (const name of names) {
    const n = item(name)?.scenes ?? 1;
    numbers.push(n > 1 ? `${next}–${next + n - 1}` : String(next));
    next += n;
  }
  return { numbers, count: next - 1 };
}

const estimate = (names) => post('/api/estimate', { names });

// setting "Vor dem Laden berechnen" (settings screen), on unless switched off
const SIZE_CHECK = 'daylight.checkSize';
const sizeCheck = () => localStorage.getItem(SIZE_CHECK) !== 'false';
$('#checkSize').checked = sizeCheck();
$('#checkSize').addEventListener('change', (e) => localStorage.setItem(SIZE_CHECK, String(e.target.checked)));

const fitText = (e) => `${e.contents} ${e.contents === 1 ? 'Inhalt' : 'Inhalte'} · ${sizeText(e.bytes)} (${percentText(e.bytes, e.capacity)} vom Speicher) · ${
  e.fits ? 'passt' : `passt nicht: ${e.problems.join(', ')}`}${e.notes.length ? ` · ${e.notes.join(', ')}` : ''}`;

/** Fills the size line of the toolbar; an answer for an older selection is dropped. */
let sizeRequest = 0;
async function showSize(names) {
  const request = ++sizeRequest;
  const out = $('#exSize');
  if (!out || !names.length) return;
  out.textContent = 'wird berechnet …';
  await new Promise((r) => setTimeout(r, 350));          // wait until the selection settles (rectangle, arrow keys)
  if (request !== sizeRequest) return;
  try {
    const e = await estimate(names);
    if (request !== sizeRequest || !out.isConnected) return;
    out.textContent = fitText(e);
    out.title = out.textContent;
    out.classList.toggle('err', !e.fits);
  } catch (err) {
    if (request === sizeRequest) out.textContent = `Größe unbekannt: ${err.message}`;
  }
}

async function loadOnSign(names, label) {
  let size = '';
  if (sizeCheck()) {
    say('Größe wird berechnet …');
    const e = await estimate(names);
    say('');
    if (!e.fits) throw new Error(fitText(e));
    size = `${fitText(e)}\n`;
  }
  if (!window.confirm(`${label} auf das Display laden?\n${size}Das ersetzt alles, was dort gespeichert ist.`)) return;
  await withProgress(() => post('/api/artnet/load', { names }));
  say(`${label} ist auf dem Display. Unter „Live“ kannst du umschalten.`);
}

// ---------- actions on single files ----------
async function freeName(base) {
  const { scenes } = await api.listScenes();
  const taken = new Set(scenes.map((s) => s.name));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, 60)}-${i}`;
  return name;
}

async function rename(name) {
  const title = window.prompt('Neuer Name:', item(name).title)?.trim();
  if (!title) return;
  const { scene } = await api.getScene(name);
  if (scene.scenes.length === 1) scene.scenes[0].name = title.slice(0, 30);
  await api.saveScene(name, { ...scene, title });       // the file keeps its name, so projects stay intact
  await changed();
}

async function duplicate(names) {
  const copies = [];
  for (const name of names) {
    const { scene } = await api.getScene(name);
    const copy = await freeName(`${name.slice(0, 55)}-kopie`);
    await api.saveScene(copy, { ...scene, title: `${scene.title ?? name} (Kopie)` });
    copies.push(copy);
  }
  await changed();
  return copies;
}

// ---------- clipboard, like in a file manager ----------
const cards = () => [...document.querySelectorAll('#exGrid .filecard')];
const groupAtCursor = () => view.project ?? cards()[cursor]?.dataset.group ?? '';

async function removeFrom(name, names) {
  const p = projects.find((x) => x.name === name);
  if (p) await saveProject(p.name, p.scenes.filter((n) => !names.includes(n)));
}

function copy(cut) {
  if (!selected.length) return;
  clipboard = { names: [...selected], cut, from: groupAtCursor() };
  say(`${selected.length} ${cut ? 'ausgeschnitten' : 'kopiert'}. ${MOD}V fügt ein.`);
  markSelected();
}

/** Into a project: add there (cut: move). Elsewhere, or if already there: copy makes duplicate files. */
async function paste(target = groupAtCursor()) {
  if (!clipboard) return;
  const { names, cut, from } = clipboard;
  const files = names.filter(item);
  const p = projects.find((x) => x.name === target);
  if (cut) {
    if (p && p.name !== from) await addTo(p.name, files);
    if (from && from !== target) await removeFrom(from, files);
    clipboard = null;
    draw();
    return;
  }
  if (p && !files.every((n) => p.scenes.includes(n))) { await addTo(p.name, files); return; }
  const copies = await duplicate(files);
  if (p) await addTo(p.name, copies);
  selected = copies;
  say(`${copies.length} ${copies.length === 1 ? 'Kopie' : 'Kopien'} angelegt.`);
  draw();
}

function selectAll() {
  selected = [...new Set(cards().map((c) => c.dataset.name).filter(item))];
  markSelected();
}

/** Selection by mouse or keyboard: plain = only this one, ⌘/Ctrl = toggle, Shift = from the anchor to here. */
function select(index, { toggle = false, range = false } = {}) {
  const all = cards();
  const name = all[index]?.dataset.name;
  if (!name || !item(name)) return;
  if (range) {
    const part = all.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).map((c) => c.dataset.name).filter(item);
    selected = [...new Set([...(toggle ? selected : []), ...part])];
  } else {
    selected = !toggle ? [name] : selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name];
    anchor = index;
  }
  cursor = index;
  markSelected();
}

/** Arrow keys: left/right by one, up/down to the nearest card in the next row. */
function neighbour(key) {
  const all = cards();
  if (key === 'ArrowLeft') return Math.max(0, cursor - 1);
  if (key === 'ArrowRight') return Math.min(all.length - 1, cursor + 1);
  const here = all[cursor]?.getBoundingClientRect();
  if (!here) return 0;
  const down = key === 'ArrowDown';
  const rows = all.map((c, i) => ({ i, r: c.getBoundingClientRect() })).filter(({ r }) => (down ? r.top > here.top + 5 : r.top < here.top - 5));
  if (!rows.length) return cursor;
  const top = down ? Math.min(...rows.map(({ r }) => r.top)) : Math.max(...rows.map(({ r }) => r.top));
  return rows.filter(({ r }) => Math.abs(r.top - top) < 5).sort((a, b) => Math.abs(a.r.left - here.left) - Math.abs(b.r.left - here.left))[0].i;
}

/** Drop onto a project: adds the dragged files; with Shift they are moved out of where they came from. */
async function dropOn(target, move) {
  if (!dragged) return;
  const { names, from } = dragged;
  await addTo(target, names.filter(item));
  if (move && from && from !== target) await removeFrom(from, names);
  draw();
}

function dropZone(element, onDrop, accepts = () => true) {
  element.addEventListener('dragover', (e) => {
    if (!dragged || !accepts()) return;
    e.preventDefault();
    e.stopPropagation();
    element.classList.add('over');
  });
  element.addEventListener('dragleave', () => element.classList.remove('over'));
  element.addEventListener('drop', (e) => {
    if (!dragged || !accepts()) return;
    e.preventDefault();
    e.stopPropagation();
    element.classList.remove('over');
    attempt(() => onDrop(e));
  });
}

async function remove(names) {
  const used = projects.filter((p) => p.scenes.some((s) => names.includes(s))).map((p) => `„${p.name}“`);
  const what = names.length === 1 ? `„${item(names[0]).title}“` : `${names.length} Dateien`;
  if (!window.confirm(`${what} endgültig aus der Bibliothek löschen?${used.length ? ` Wird auch aus ${used.join(', ')} entfernt.` : ''}`)) return;
  for (const name of names) await api.deleteScene(name);
  for (const p of projects) {
    if (p.scenes.some((s) => names.includes(s))) await post('/api/projects', { name: p.name, scenes: p.scenes.filter((s) => !names.includes(s)) });
  }
  selected = [];
  await changed();
}

async function exportFiles(names) {
  for (const name of names) {
    const { scene } = await api.getScene(name);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(scene, null, 2) + '\n'], { type: 'application/json' }));
    a.download = `${name}.scene.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

async function importFiles(files) {
  for (const file of files) {
    let doc;
    try { doc = JSON.parse(await file.text()); } catch { throw new Error(`„${file.name}“ ist keine gültige Datei.`); }
    await api.saveScene(await freeName(fileName(file.name.replace(/(\.scene)?\.json$/i, ''))), doc);
  }
  await changed();
}

// ---------- drawing ----------
function drawFolders() {
  $('#exFolders').replaceChildren(...Object.entries(KINDS).map(([kind, label]) => {
    const li = el('li');
    const b = button(null, 'folder', () => { view = { kind }; selected = []; say(''); draw(); });
    b.setAttribute('aria-current', String(view.kind === kind));
    b.append(el('span', null, label), el('small', null, items.filter((s) => kind === 'all' || s.kind === kind).length));
    li.append(b);
    return li;
  }));
  $('#exProjects').replaceChildren(...projects.map((p) => {
    const li = el('li');
    const b = button(null, 'folder', () => { view = { project: p.name }; selected = []; say(''); draw(); });
    b.setAttribute('aria-current', String(view.project === p.name));
    b.append(el('span', null, p.name), el('small', null, p.scenes.length));
    dropZone(b, (e) => dropOn(p.name, e.shiftKey));
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMenu(e.clientX, e.clientY, [p.name, ['Auf Display laden', () => loadProject(p)], ['Umbenennen', () => renameProject(p)],
        '-', ['Projekt löschen', () => deleteProject(p), 'danger']]);
    });
    li.append(b);
    return li;
  }));
}

// ---------- context menu (floats above the page, so nothing moves) ----------
let menu = null;
function closeMenu() {
  menu?.remove();
  menu = null;
}

/** entries: [label, action, className] | '-' (line) | string (heading) */
function openMenu(x, y, entries) {
  closeMenu();
  menu = el('div', 'ctxmenu');
  menu.setAttribute('role', 'menu');
  for (const entry of entries) {
    if (entry === '-') menu.append(el('hr'));
    else if (typeof entry === 'string') menu.append(el('p', null, entry));
    else {
      const [label, action, className] = entry;
      const [text, shortcut] = label.split('\t');
      const b = button(text, className, () => { closeMenu(); attempt(action); });
      if (shortcut) b.append(el('kbd', null, shortcut));
      b.setAttribute('role', 'menuitem');
      menu.append(b);
    }
  }
  document.body.append(menu);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
  menu.querySelector('button')?.focus({ preventScroll: true });
}

/** Full screen view; the arrows there move through the files in the order the grid shows them. */
function openViewer(name) {
  const names = [...new Set(cards().map((c) => c.dataset.name).filter(item))];
  document.dispatchEvent(new CustomEvent('view-scene', { detail: { name, names } }));
}

function fileEntries() {
  const p = project();
  const names = [...selected];
  const one = names.length === 1 ? names[0] : null;
  const others = projects.filter((x) => x.name !== view.project);
  return [
    one ? item(one)?.title ?? one : `${names.length} ausgewählt`,
    ['Auf Display laden', () => loadOnSign(names, one ? `„${item(one).title}“` : 'Die Auswahl')],
    ...(one ? [['Öffnen', () => openViewer(one)],
      ['Bearbeiten', () => document.dispatchEvent(new CustomEvent('open-scene', { detail: one }))], ['Umbenennen', () => rename(one)]] : []),
    [`Kopieren\t${MOD}C`, () => copy(false)],
    [`Ausschneiden\t${MOD}X`, () => copy(true)],
    ...(clipboard ? [[`Einfügen\t${MOD}V`, () => paste()]] : []),
    ['Duplizieren', () => duplicate(names)],
    ['Exportieren', () => exportFiles(names)],
    '-', 'Zu Projekt hinzufügen',
    ...others.map((x) => [x.name, () => addTo(x.name, names)]),
    ['+ Neues Projekt', () => newProject(names)],
    '-',
    ...(groupAtCursor() ? [[`Aus „${groupAtCursor()}“ entfernen`, async () => {
      await removeFrom(groupAtCursor(), names);
      selected = [];
      draw();
    }]] : []),
    ['Aus Bibliothek löschen', () => remove(names), 'danger'],
  ];
}

/** Right click or the ⋯ button: an unselected file becomes the selection. */
function showFileMenu(name, x, y) {
  if (!item(name)) {                       // a project entry whose file is gone
    const p = project();
    openMenu(x, y, [['Aus Projekt entfernen', async () => { await saveProject(p.name, p.scenes.filter((s) => s !== name)); draw(); }]]);
    return;
  }
  if (!selected.includes(name)) selected = [name];
  const at = cards().findIndex((c) => c.dataset.name === name);
  if (at >= 0) anchor = cursor = at;
  markSelected();
  openMenu(x, y, fileEntries());
}

async function renameProject(p) {
  const name = window.prompt('Neuer Name des Projekts:', p.name)?.trim();
  if (!name || name === p.name) return;
  if (projects.some((x) => x.name === name)) throw new Error(`Das Projekt „${name}“ gibt es schon.`);
  await saveProject(name, p.scenes);
  ({ projects } = await post('/api/projects/delete', { name: p.name }));
  if (view.project === p.name) view = { project: name };
  draw();
}

async function deleteProject(p) {
  if (!window.confirm(`Projekt „${p.name}“ löschen? Die Dateien bleiben in der Bibliothek.`)) return;
  ({ projects } = await post('/api/projects/delete', { name: p.name }));
  if (view.project === p.name) view = { kind: 'all' };
  draw();
}

const loadProject = (p) => loadOnSign(p.scenes, `Das Projekt „${p.name}“`);

/** One line of constant height; it never depends on how many buttons a selection would need. */
function drawToolbar() {
  const p = project();
  const parts = [];
  if (p) {
    const { count } = numbering(p.scenes);
    const load = button('Projekt auf Display laden', 'quiet strong', () => attempt(() => loadProject(p)));
    load.disabled = !count || p.scenes.some((s) => !item(s));
    parts.push(el('b', null, `${count} Inhalte`), load);
  }
  const sized = !sizeCheck() ? [] : selected.length ? selected : p ? p.scenes : [];
  if (sized.length) {
    const size = el('span', 'size');
    size.id = 'exSize';
    parts.push(size);
  }
  parts.push(el('span', 'hint', selected.length
    ? `${selected.length} ausgewählt · ${MOD}C ${MOD}X ${MOD}V · Entf · Rechtsklick`
    : `Rechteck ziehen, ${MOD}Klick, Shift-Klick · ${MOD}A alles · Doppelklick öffnet · Ziehen auf ein Projekt`));
  $('#exToolbar').replaceChildren(...parts);
  showSize(sized);
}

/** Update the selection without redrawing the grid. */
function markSelected() {
  cards().forEach((c) => {
    c.setAttribute('aria-pressed', String(selected.includes(c.dataset.name)));
    c.toggleAttribute('data-cut', !!clipboard?.cut && clipboard.from === c.dataset.group && clipboard.names.includes(c.dataset.name));
  });
  drawToolbar();
}

function move(from, to) {
  const p = project();
  const scenes = [...p.scenes];
  scenes.splice(to, 0, ...scenes.splice(from, 1));
  attempt(async () => { await saveProject(p.name, scenes); draw(); });
}

/** What the grid shows, in order: [{heading, group}] and [{name, group}]. */
function entries() {
  const p = project();
  const query = $('#exSearch').value.trim().toLowerCase();
  const matches = (n) => !query || (item(n)?.title ?? n).toLowerCase().includes(query);
  if (p) return p.scenes.filter(matches).map((name) => ({ name, group: p.name }));
  const names = items.filter((s) => view.kind === 'all' || s.kind === view.kind).map((s) => s.name).filter(matches);
  if (view.kind !== 'all' || !projects.length) return names.map((name) => ({ name, group: '' }));
  const out = [];
  for (const x of projects) {
    const own = x.scenes.filter((n) => item(n) && matches(n));
    if (own.length || !query) out.push({ heading: x.name, group: x.name, count: own.length }, ...own.map((name) => ({ name, group: x.name })));
  }
  const loose = names.filter((n) => !projects.some((x) => x.scenes.includes(n)));
  if (loose.length) out.push({ heading: 'Ohne Projekt', group: '', count: loose.length }, ...loose.map((name) => ({ name, group: '' })));
  return out;
}

function groupHeading({ heading, group, count }) {
  const li = el('li', 'group');
  const title = el(group ? 'button' : 'span', 'group-title', heading);
  if (group) {
    title.type = 'button';
    title.title = 'Projekt öffnen';
    title.addEventListener('click', () => { view = { project: group }; selected = []; draw(); });
    dropZone(li, (e) => dropOn(group, e.shiftKey));
  }
  li.append(title, el('small', null, count ? `${count}` : 'leer – Dateien hierher ziehen'));
  return li;
}

/** Ghost under the pointer while several files are dragged. */
function dragImage(e, names) {
  if (names.length < 2) return;
  const ghost = el('div', 'dragghost', `${names.length} Dateien`);
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, 12, 12);
  setTimeout(() => ghost.remove());
}

function fileCard({ name, group }, index) {
  const p = project();
  const s = item(name);
  const at = p ? p.scenes.indexOf(name) : -1;
  const li = el('li');
  // a div, not a button: Safari and Firefox cannot drag buttons
  const tile = el('div', 'filecard');
  tile.setAttribute('role', 'button');
  tile.tabIndex = 0;
  tile.dataset.name = name;
  tile.dataset.group = group;
  tile.setAttribute('aria-pressed', String(selected.includes(name)));
  tile.addEventListener('click', (e) => select(index(), { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey }));
  tile.addEventListener('dblclick', () => s && openViewer(name));
  tile.addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); });    // no text selection
  tile.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const box = tile.getBoundingClientRect();     // keyboard menu key: no pointer position
    cursor = index();
    showFileMenu(name, e.clientX || box.left + 20, e.clientY || box.top + 20);
  });
  if (s?.thumb) {
    const img = el('img');
    img.src = s.thumb;
    img.alt = '';
    img.draggable = false;
    tile.append(img);
  } else tile.append(el('span', 'lib-broken'));
  tile.append(el('span', 'an-title', s?.title ?? `fehlt: ${name}`),
    el('small', null, s ? `${s.kind === 'text' ? 'Text' : 'Animation'} · ${s.scenes > 1 ? `${s.scenes} Inhalte · ` : ''}${s.frames} Bilder` : 'nicht mehr in der Bibliothek'));
  if (p) tile.append(el('b', 'an-number', numbering(p.scenes).numbers[at]));

  tile.draggable = true;
  tile.addEventListener('dragstart', (e) => {
    if (!selected.includes(name)) select(index());
    dragged = { names: selected.includes(name) ? [...selected] : [name], from: group };
    e.dataTransfer.setData('text/plain', dragged.names.join('\n'));
    e.dataTransfer.effectAllowed = 'copyMove';
    dragImage(e, dragged.names);
  });
  tile.addEventListener('dragend', () => { dragged = null; });
  if (p) {
    // inside a project: drop onto a card sorts the dragged files in front of it
    dropZone(tile, async () => {
      const moving = dragged.names.filter((n) => n !== name);
      const rest = p.scenes.filter((n) => !moving.includes(n));
      const before = p.scenes.indexOf(dragged.names[0]) < at ? rest.indexOf(name) + 1 : rest.indexOf(name);
      rest.splice(before, 0, ...moving);
      await saveProject(p.name, rest);
      draw();
    }, () => dragged.from === p.name && !dragged.names.includes(name));
  } else if (group) dropZone(tile, (e) => dropOn(group, e.shiftKey));

  li.append(tile);
  const more = button('⋯', 'more', (e) => {
    e.stopPropagation();
    cursor = index();
    const box = more.getBoundingClientRect();
    showFileMenu(name, box.left, box.bottom + 4);
  });
  more.setAttribute('aria-label', `Aktionen für ${s?.title ?? name}`);
  li.append(more);
  if (p) {
    const order = el('div', 'order');
    const earlier = button('◀', null, () => move(at, at - 1));
    const later = button('▶', null, () => move(at, at + 1));
    earlier.disabled = at === 0;
    later.disabled = at === p.scenes.length - 1;
    earlier.setAttribute('aria-label', 'nach vorn');
    later.setAttribute('aria-label', 'nach hinten');
    order.append(earlier, later);
    li.append(order);
  }
  return li;
}

function drawGrid() {
  const p = project();
  const list = entries();
  let n = 0;
  $('#exGrid').replaceChildren(...list.map((entry) => {
    if (entry.heading) return groupHeading(entry);
    const position = n++;
    return fileCard(entry, () => position);
  }));
  markSelected();
  const query = $('#exSearch').value.trim();
  $('#exEmpty').hidden = list.length > 0;
  $('#exEmpty').textContent = query ? 'Nichts gefunden.' : p ? 'Das Projekt ist leer. Zieh Dateien aus „Alle“ links auf das Projekt, oder kopiere sie und füge sie hier ein.' : 'Hier ist noch nichts. Unter „Erstellen“ kannst du Texte und Animationen anlegen.';
}

function draw() {
  closeMenu();
  const p = project();
  $('#exTitle').textContent = view.project ?? KINDS[view.kind];
  if (p) {
    const more = button('⋯', 'more titlemore', (e) => {
      e.stopPropagation();
      const box = more.getBoundingClientRect();
      openMenu(box.left, box.bottom + 4, [['Umbenennen', () => renameProject(p)], ['Projekt löschen', () => deleteProject(p), 'danger']]);
    });
    more.setAttribute('aria-label', 'Aktionen für das Projekt');
    $('#exTitle').append(' ', more);
  }
  drawFolders();
  drawToolbar();
  drawGrid();
}

document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => {
  if (!menu) return;
  if (e.key === 'Escape') { e.stopImmediatePropagation(); closeMenu(); return; }   // first Escape: only the menu
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const all = [...menu.querySelectorAll('button')];
  all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
});
window.addEventListener('scroll', (e) => { if (menu && e.target !== menu) closeMenu(); }, true);
window.addEventListener('resize', closeMenu);
document.addEventListener('screen', closeMenu);
// a click into empty space (or Escape) drops the selection, like in a file manager
function clearSelection() {
  if (!selected.length || document.body.dataset.screen !== 'library') return;
  selected = [];
  markSelected();
}
// ---------- selection rectangle: drag with the mouse from an empty spot ----------
let band = null, banded = false;

function moveBand() {
  const x = band.x + scrollX, y = band.y + scrollY;            // pointer in page coordinates
  const left = Math.min(x, band.startX), top = Math.min(y, band.startY);
  const width = Math.abs(x - band.startX), height = Math.abs(y - band.startY);
  if (!band.box) {
    if (width < 5 && height < 5) return;                        // still a click
    band.box = el('div', 'band');
    document.body.append(band.box);
  }
  Object.assign(band.box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  const inside = cards().filter((c) => {
    const r = c.getBoundingClientRect();
    return r.left + scrollX < left + width && r.right + scrollX > left && r.top + scrollY < top + height && r.bottom + scrollY > top;
  }).map((c) => c.dataset.name).filter(item);
  const next = [...new Set([...band.keep, ...inside])];
  if (next.join() !== selected.join()) {
    selected = next;
    markSelected();
  }
}

/** Scrolls on while the pointer rests near the top or bottom edge. */
function scrollBand() {
  if (!band) return;
  const speed = band.y > innerHeight - 40 ? 14 : band.y < 40 ? -14 : 0;
  if (speed && band.box) {
    window.scrollBy(0, speed);
    moveBand();
  }
  requestAnimationFrame(scrollBand);
}

document.addEventListener('pointerdown', (e) => {
  banded = false;
  if (e.button !== 0 || e.pointerType === 'touch' || document.body.dataset.screen !== 'library' || document.querySelector('dialog[open]')) return;
  if (e.target.closest('.filecard, .folders, .ctxmenu, .top, .progress, button, input, select, label, a')) return;
  band = { startX: e.pageX, startY: e.pageY, x: e.clientX, y: e.clientY, box: null,
    keep: e.metaKey || e.ctrlKey || e.shiftKey ? [...selected] : [] };
  e.preventDefault();                                           // no text selection while dragging
  scrollBand();
});
document.addEventListener('pointermove', (e) => {
  if (!band) return;
  band.x = e.clientX;
  band.y = e.clientY;
  moveBand();
});
function endBand() {
  if (!band) return;
  banded = !!band.box;                                          // the click that follows must not clear
  band.box?.remove();
  band = null;
}
document.addEventListener('pointerup', endBand);
document.addEventListener('pointercancel', endBand);

document.addEventListener('click', (e) => {
  if (banded) { banded = false; return; }
  if (!e.target.closest('.filecard, .ctxmenu, button, select, input, label, a, .progress')) clearSelection();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu) clearSelection(); });
// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (document.body.dataset.screen !== 'library' || menu || document.querySelector('dialog[open]')) return;
  if (e.target.closest('input, select, textarea')) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const onCard = e.target === document.body || e.target.closest('.filecard');
  let action = null;
  if (mod && key === 'a') action = selectAll;
  else if (mod && key === 'c') action = () => copy(false);
  else if (mod && key === 'x') action = () => copy(true);
  else if (mod && key === 'v') action = () => paste();
  else if (mod && key === 'd' && selected.length) action = () => duplicate([...selected]);
  else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && selected.length) {
    action = async () => {
      if (!view.project) return remove([...selected]);        // asks first
      await removeFrom(view.project, selected);               // in a project: only take it out
      selected = [];
      draw();
    };
  } else if (e.key === 'F2' && selected.length === 1) action = () => rename(selected[0]);
  else if (e.key === 'Enter' && onCard && selected.length) action = () => openViewer(cards()[cursor]?.dataset.name ?? selected[0]);
  else if (e.key === ' ' && e.target.closest('.filecard')) action = () => select(cursor, { toggle: true });
  else if (e.key.startsWith('Arrow') && onCard && !mod) {
    action = () => {
      const to = selected.length ? neighbour(e.key) : 0;
      select(to, { range: e.shiftKey });
      cards()[to]?.focus({ preventScroll: true });
      cards()[to]?.scrollIntoView({ block: 'nearest' });
    };
  }
  if (!action) return;
  e.preventDefault();
  attempt(async () => action());
});
// right click into empty space of the file area
document.querySelector('#libraryPanel .files').addEventListener('contextmenu', (e) => {
  if (e.target.closest('.filecard, input, button')) return;
  e.preventDefault();
  openMenu(e.clientX, e.clientY, [...(clipboard ? [[`Einfügen\t${MOD}V`, () => paste(view.project ?? '')]] : []), [`Alle auswählen\t${MOD}A`, selectAll]]);
});
dropZone($('#exNewProject'), () => newProject(dragged.names.filter(item)));
$('#exSearch').addEventListener('input', drawGrid);
$('#exNewProject').addEventListener('click', () => attempt(() => newProject(selected)));
$('#exImport').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  attempt(() => importFiles(files));
});
document.addEventListener('screen', (e) => { if (e.detail === 'library') attempt(reload); });
if (document.body.dataset.screen === 'library') attempt(reload);
