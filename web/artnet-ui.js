// Art-Net screen: settings, live values, what is stored on the sign and picking from the library.
import { withProgress } from './progress-ui.js';
import { libraryItems } from './library.js';

const $ = (s) => document.querySelector(s);
const FIELDS = { net: '#anNet', subnet: '#anSubnet', universe: '#anUniverse', address: '#anAddress', source: '#anSource' };
let filled = false;
let library = [];
let picked = [];                                 // names in the order they get content numbers
let projects = [];

async function call(path, body) {
  const res = await fetch(path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function picture(src) {
  if (!src) return el('span', 'lib-broken');
  const img = el('img');
  img.src = src;
  img.alt = '';
  return img;
}

function portHint() {
  const n = (id) => Number($(id).value) || 0;
  $('#anPort').textContent = `Art-Net-Portadresse ${n('#anNet') * 256 + n('#anSubnet') * 16 + n('#anUniverse')} (0 ist das erste Universum)`;
}

function show(a) {
  if (!filled) {
    $('#anOn').checked = a.settings.enabled;
    for (const [key, id] of Object.entries(FIELDS)) $(id).value = a.settings[key];
    filled = true;
    portHint();
  }
  const fresh = a.age != null && a.age < 3;
  $('#anState').textContent = !a.running ? 'aus' : fresh ? `empfängt von ${a.sender}` : a.packets ? 'seit einiger Zeit nichts empfangen' : 'wartet auf Daten';
  $('#anState').dataset.state = fresh ? 'ok' : '';
  const v = a.values;
  $('#anValues').textContent = v ? `Content ${v[0]} · Mode ${v[1]} (${v[1] >= 128 ? 'halten' : 'abspielen'}) · Frame ${v[2] * 256 + v[3]}` : '–';
  $('#anMessage').textContent = a.message || '–';
}

async function showStored() {
  const { items, at, current } = await call('/api/stored');
  const key = JSON.stringify([at, items.length]);
  if ($('#anStored').dataset.key !== key) {
    $('#anStored').dataset.key = key;
    $('#anStored').replaceChildren(...items.map((item, i) => {
      const li = el('li');
      const b = el('button');
      b.type = 'button';
      b.title = `„${item.title}“ jetzt zeigen`;
      b.append(el('b', 'an-number', i + 1), picture(item.png), el('span', 'an-title', item.title), el('small', null, `${item.frames} Bilder`));
      b.addEventListener('click', () => showContent(i + 1));
      li.append(b);
      return li;
    }));
    $('#anStoredHint').textContent = items.length
      ? 'Anklicken zeigt den Inhalt sofort. Die Zahl ist der Content-Wert am Pult.'
      : 'Noch nichts bekannt. Das Display lässt sich nicht auslesen; die Liste füllt sich beim nächsten Speichern.';
  }
  document.querySelectorAll('#anStored button').forEach((b, i) => b.setAttribute('aria-current', String(current?.content === i + 1)));

  const item = current && items[current.content - 1];
  $('#anNow').hidden = !current;
  if (!current) return;
  const time = new Date(current.at * 1000).toLocaleTimeString('de-DE');
  $('#anNowTitle').textContent = `${current.content} · ${item?.title ?? 'unbekannter Inhalt'}${current.hold ? ` · steht auf Bild ${current.frame + 1}` : ''}`;
  $('#anNowSource').textContent = `${current.source === 'Upload' ? 'nach dem Laden' : `von ${current.source}`} um ${time}`;
  if (item?.png && $('#anNowImage').getAttribute('src') !== item.png) $('#anNowImage').src = item.png;
  $('#anNowImage').hidden = !item?.png;
}

async function showContent(content) {
  const out = $('#anShowResult');
  out.textContent = '';
  try {
    await call('/api/show', { content });
    await showStored();
  } catch (err) {
    out.textContent = `Nicht umgeschaltet: ${err.message}`;
  }
}

const scene = (name) => library.find((s) => s.name === name);

/** Content numbers per name; a file with several scenes takes several numbers. */
function numbering(names) {
  const numbers = [];
  let next = 1;
  for (const name of names) {
    const n = scene(name)?.scenes ?? 1;
    numbers.push(n > 1 ? `${next}–${next + n - 1}` : String(next));
    next += n;
  }
  return { numbers, count: next - 1 };
}

function button(text, className, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function showLibrary() {
  const { numbers, count } = numbering(picked);
  $('#anScenes').replaceChildren(...library.map((s) => {
    const at = picked.indexOf(s.name);
    const card = button(null, 'an-card', () => {
      picked = at >= 0 ? picked.filter((n) => n !== s.name) : [...picked, s.name];
      showLibrary();
    });
    card.setAttribute('aria-pressed', String(at >= 0));
    card.append(picture(s.thumb), el('span', 'an-title', s.title),
      el('small', null, `${s.scenes > 1 ? `${s.scenes} Inhalte, ` : ''}${s.frames} Bilder`));
    if (at >= 0) card.append(el('b', 'an-number', numbers[at]));
    return card;
  }));
  $('#anPicked').replaceChildren(...picked.map((name, i) => {
    const li = el('li');
    const earlier = button('◀', null, () => { [picked[i - 1], picked[i]] = [picked[i], picked[i - 1]]; showLibrary(); });
    earlier.disabled = i === 0;
    earlier.setAttribute('aria-label', `${scene(name)?.title} nach vorn`);
    const remove = button('✕', null, () => { picked.splice(i, 1); showLibrary(); });
    remove.setAttribute('aria-label', `${scene(name)?.title} entfernen`);
    li.append(el('b', null, numbers[i]), el('span', null, scene(name)?.title ?? name), earlier, remove);
    return li;
  }));
  $('#anSaveProject').disabled = !count;
  $('#anLoad').disabled = !count;
}

function showProjects() {
  $('#anNoProjects').hidden = projects.length > 0;
  $('#anProjects').replaceChildren(...projects.map((p) => {
    const li = el('li');
    const missing = p.scenes.filter((n) => !scene(n));
    const { numbers, count } = numbering(p.scenes);
    const head = el('div', 'an-project-head');
    const load = button('Auf Display laden', 'quiet strong', () => loadOnSign(p.scenes, p.name));
    load.disabled = missing.length > 0;
    head.append(el('span', 'an-title', p.name), el('small', null, `${count} Inhalte`), load,
      button('Bearbeiten', 'quiet', () => {
        picked = p.scenes.filter(scene);
        $('#anProjectName').value = p.name;
        showLibrary();
        $('#anScenes').scrollIntoView({ behavior: 'smooth' });
      }),
      button('Löschen', 'quiet danger', async () => {
        if (!window.confirm(`Projekt „${p.name}“ löschen? Die Animationen bleiben in der Bibliothek.`)) return;
        ({ projects } = await call('/api/projects/delete', { name: p.name }));
        showProjects();
      }));
    const strip = el('ol', 'an-strip');
    p.scenes.forEach((name, i) => {
      const item = el('li');
      item.append(picture(scene(name)?.thumb), el('small', null, `${numbers[i]} · ${scene(name)?.title ?? `fehlt: ${name}`}`));
      strip.append(item);
    });
    li.append(head, strip);
    return li;
  }));
}

async function loadLibrary() {
  library = await libraryItems();
  picked = picked.filter(scene);
  ({ projects } = await call('/api/projects'));
  showLibrary();
  showProjects();
}

async function loadOnSign(names, label) {
  const out = $('#anLoadResult');
  out.classList.remove('err');
  if (!window.confirm(`„${label}“ laden? Das ersetzt alles, was auf dem Display gespeichert ist.`)) return;
  document.querySelectorAll('#artnetPanel button').forEach((b) => { b.disabled = true; });
  try {
    await withProgress(() => call('/api/artnet/load', { names }));
    out.textContent = `„${label}“ ist auf dem Display.`;
  } catch (err) {
    out.textContent = `Nicht geladen: ${err.message}`;
    out.classList.add('err');
  }
  document.querySelectorAll('#artnetPanel button').forEach((b) => { b.disabled = false; });
  showLibrary();
  showProjects();
  showStored();
}

$('#anSaveProject').addEventListener('click', async () => {
  const out = $('#anProjectResult');
  const name = $('#anProjectName').value.trim();
  out.classList.remove('err');
  try {
    if (projects.some((p) => p.name === name) && !window.confirm(`„${name}“ gibt es schon. Überschreiben?`)) return;
    ({ projects } = await call('/api/projects', { name, scenes: picked }));
    out.textContent = `Projekt „${name}“ gespeichert.`;
    showProjects();
  } catch (err) {
    out.textContent = `Nicht gespeichert: ${err.message}`;
    out.classList.add('err');
  }
});
$('#anLoad').addEventListener('click', () => loadOnSign(picked, $('#anProjectName').value.trim() || 'Auswahl'));

$('#anForm').addEventListener('input', portHint);
$('#anForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { enabled: $('#anOn').checked };
  for (const [key, id] of Object.entries(FIELDS)) body[key] = $(id).value;
  const out = $('#anResult');
  out.classList.remove('err');
  try {
    filled = false;
    show(await call('/api/artnet', body));
    out.textContent = 'Übernommen.';
  } catch (err) {
    out.textContent = `Nicht übernommen: ${err.message}`;
    out.classList.add('err');
  }
});
$('#anOn').addEventListener('change', () => $('#anForm').requestSubmit());

let visible = false;
async function loop() {
  if (document.body.dataset.screen === 'artnet' && !document.hidden) {
    try {
      show(await call('/api/artnet'));
      await showStored();
      if (!visible) { visible = true; await loadLibrary(); }
    } catch { $('#anState').textContent = 'Server nicht erreichbar'; }
  } else visible = false;
  setTimeout(loop, 700);
}
loop();
