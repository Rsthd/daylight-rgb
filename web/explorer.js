// Library screen: an explorer for the scene files and the projects.
import { fileName, libraryItems } from './library.js';
import { withProgress } from './progress-ui.js';
import * as api from './api.js';

const $ = (s) => document.querySelector(s);
const KINDS = { all: 'Alle', text: 'Texte', animation: 'Animationen' };
let items = [];
let projects = [];
let view = { kind: 'all' };          // or { project: name }
let selected = [];                   // names, in the order they were clicked
let dragged = null;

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

async function loadOnSign(names, label) {
  if (!window.confirm(`${label} auf das Display laden? Das ersetzt alles, was dort gespeichert ist.`)) return;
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
  for (const name of names) {
    const { scene } = await api.getScene(name);
    await api.saveScene(await freeName(`${name.slice(0, 55)}-kopie`), { ...scene, title: `${scene.title ?? name} (Kopie)` });
  }
  await changed();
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
    b.addEventListener('dragover', (e) => { if (dragged) { e.preventDefault(); b.classList.add('over'); } });
    b.addEventListener('dragleave', () => b.classList.remove('over'));
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMenu(e.clientX, e.clientY, [p.name, ['Auf Display laden', () => loadProject(p)], ['Umbenennen', () => renameProject(p)],
        '-', ['Projekt löschen', () => deleteProject(p), 'danger']]);
    });
    b.addEventListener('drop', (e) => {
      e.preventDefault();
      b.classList.remove('over');
      const names = selected.includes(dragged) ? selected : [dragged];
      attempt(() => addTo(p.name, names));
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
      const b = button(label, className, () => { closeMenu(); attempt(action); });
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

function fileEntries() {
  const p = project();
  const names = [...selected];
  const one = names.length === 1 ? names[0] : null;
  const others = projects.filter((x) => x.name !== view.project);
  return [
    one ? item(one)?.title ?? one : `${names.length} ausgewählt`,
    ['Auf Display laden', () => loadOnSign(names, one ? `„${item(one).title}“` : 'Die Auswahl')],
    ...(one ? [['Öffnen', () => document.dispatchEvent(new CustomEvent('open-scene', { detail: one }))], ['Umbenennen', () => rename(one)]] : []),
    ['Duplizieren', () => duplicate(names)],
    ['Exportieren', () => exportFiles(names)],
    '-', 'Zu Projekt hinzufügen',
    ...others.map((x) => [x.name, () => addTo(x.name, names)]),
    ['+ Neues Projekt', () => newProject(names)],
    '-',
    ...(p ? [['Aus Projekt entfernen', async () => {
      await saveProject(p.name, p.scenes.filter((s) => !names.includes(s)));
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
  parts.push(el('span', 'hint', selected.length
    ? `${selected.length} ausgewählt · Rechtsklick für Aktionen`
    : 'Klick wählt aus · Rechtsklick für Aktionen · Doppelklick öffnet'));
  $('#exToolbar').replaceChildren(...parts);
}

/** Update the selection without redrawing the grid. */
function markSelected() {
  document.querySelectorAll('#exGrid .filecard').forEach((c) => c.setAttribute('aria-pressed', String(selected.includes(c.dataset.name))));
  drawToolbar();
}

function move(from, to) {
  const p = project();
  const scenes = [...p.scenes];
  scenes.splice(to, 0, ...scenes.splice(from, 1));
  attempt(async () => { await saveProject(p.name, scenes); draw(); });
}

function drawGrid() {
  const p = project();
  const query = $('#exSearch').value.trim().toLowerCase();
  const names = (p ? p.scenes : items.filter((s) => view.kind === 'all' || s.kind === view.kind).map((s) => s.name))
    .filter((n) => !query || (item(n)?.title ?? n).toLowerCase().includes(query));
  const { numbers } = p ? numbering(p.scenes) : { numbers: [] };

  $('#exGrid').replaceChildren(...names.map((name) => {
    const s = item(name);
    const at = p ? p.scenes.indexOf(name) : -1;
    const li = el('li');
    const tile = button(null, 'filecard', () => {
      if (!s) return;
      selected = selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name];
      markSelected();
    });
    tile.dataset.name = name;
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const box = tile.getBoundingClientRect();     // keyboard menu key: no pointer position
      showFileMenu(name, e.clientX || box.left + 20, e.clientY || box.top + 20);
    });
    tile.setAttribute('aria-pressed', String(selected.includes(name)));
    tile.addEventListener('dblclick', () => s && document.dispatchEvent(new CustomEvent('open-scene', { detail: name })));
    if (s?.thumb) {
      const img = el('img');
      img.src = s.thumb;
      img.alt = '';
      img.draggable = false;
      tile.append(img);
    } else tile.append(el('span', 'lib-broken'));
    tile.append(el('span', 'an-title', s?.title ?? `fehlt: ${name}`),
      el('small', null, s ? `${s.kind === 'text' ? 'Text' : 'Animation'} · ${s.scenes > 1 ? `${s.scenes} Inhalte · ` : ''}${s.frames} Bilder` : 'nicht mehr in der Bibliothek'));
    if (p) tile.append(el('b', 'an-number', numbers[at]));
    tile.draggable = true;
    tile.addEventListener('dragstart', (e) => { dragged = name; e.dataTransfer.setData('text/plain', name); });
    tile.addEventListener('dragend', () => { dragged = null; });
    if (p) {
      tile.addEventListener('dragover', (e) => { if (dragged && dragged !== name) { e.preventDefault(); tile.classList.add('over'); } });
      tile.addEventListener('dragleave', () => tile.classList.remove('over'));
      tile.addEventListener('drop', (e) => { e.preventDefault(); move(p.scenes.indexOf(dragged), at); });
    }
    li.append(tile);
    const more = button('⋯', 'more', (e) => {
      e.stopPropagation();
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
  }));
  $('#exEmpty').hidden = names.length > 0;
  $('#exEmpty').textContent = query ? 'Nichts gefunden.' : p ? 'Das Projekt ist leer. Wähle unter „Alle“ Dateien aus und füge sie über „Zu Projekt …“ hinzu oder ziehe sie links auf das Projekt.' : 'Hier ist noch nichts. Unter „Erstellen“ kannst du Texte und Animationen anlegen.';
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
document.addEventListener('click', (e) => {
  if (!e.target.closest('.filecard, .ctxmenu, button, select, input, label, a, .progress')) clearSelection();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu) clearSelection(); });
$('#exSearch').addEventListener('input', drawGrid);
$('#exNewProject').addEventListener('click', () => attempt(() => newProject(selected)));
$('#exImport').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  attempt(() => importFiles(files));
});
document.addEventListener('screen', (e) => { if (e.detail === 'library') attempt(reload); });
if (document.body.dataset.screen === 'library') attempt(reload);
