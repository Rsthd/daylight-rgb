// Live screen (what the sign shows, switch it) and the Art-Net settings.
import { percentText, sizeText } from './library.js';
const $ = (s) => document.querySelector(s);
const FIELDS = { net: '#anNet', subnet: '#anSubnet', universe: '#anUniverse', address: '#anAddress', source: '#anSource' };
let filled = false;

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

function portHint() {
  const n = (id) => Number($(id).value) || 0;
  $('#anPort').textContent = `Art-Net-Portadresse ${n('#anNet') * 256 + n('#anSubnet') * 16 + n('#anUniverse')} (0 ist das erste Universum)`;
}

function showArtnet(a) {
  if (!filled) {
    $('#anOn').checked = a.settings.enabled;
    for (const [key, id] of Object.entries(FIELDS)) $(id).value = a.settings[key];
    filled = true;
    portHint();
  }
  const fresh = a.age != null && a.age < 3;
  $('#anState').textContent = !a.running ? 'Art-Net ist aus (Einstellungen)' : fresh ? `empfängt von ${a.sender}` : a.packets ? 'seit einiger Zeit nichts empfangen' : 'wartet auf Daten';
  $('#anState').dataset.state = fresh ? 'ok' : '';
  const v = a.values;
  $('#anValues').textContent = v ? `Content ${v[0]} · Mode ${v[1]} (${v[1] >= 128 ? 'halten' : 'abspielen'}) · Frame ${v[2] * 256 + v[3]}` : '–';
  $('#anMessage').textContent = a.message || '–';
}

async function showStored() {
  const { items, at, current, capacity } = await call('/api/stored');
  const known = items.length > 0 && items.every((i) => i.bytes != null);
  const used = known ? items.reduce((s, i) => s + i.bytes, 0) : 0;
  $('#anStorage').hidden = !items.length;
  $('#anStorageText').textContent = known
    ? `${sizeText(used)} von ${sizeText(capacity)} belegt (${percentText(used, capacity)}) · ${sizeText(capacity - used)} frei · ${items.reduce((s, i) => s + i.frames, 0).toLocaleString('de-DE')} Bilder`
    : 'Speicherbedarf erst nach dem nächsten Laden bekannt.';
  $('#anStorageFill').style.width = known ? `${Math.max(0.5, (100 * used) / capacity)}%` : '0';
  const key = JSON.stringify([at, items.length]);
  if ($('#anStored').dataset.key !== key) {
    $('#anStored').dataset.key = key;
    $('#anStored').replaceChildren(...items.map((item, i) => {
      const li = el('li');
      const b = el('button');
      b.type = 'button';
      b.title = `„${item.title}“ jetzt zeigen`;
      const img = el('img');
      img.alt = '';
      if (item.png) img.src = item.png;
      b.append(el('b', 'an-number', i + 1), img, el('span', 'an-title', item.title), el('small', null, `${item.frames} Bilder${item.bytes != null ? ` · ${sizeText(item.bytes)}` : ''}`));
      b.addEventListener('click', () => showContent(i + 1));
      li.append(b);
      return li;
    }));
    $('#anStoredHint').textContent = items.length
      ? 'Anklicken zeigt den Inhalt sofort. Die Zahl ist der Content-Wert am Pult.'
      : 'Noch nichts bekannt. Das Display lässt sich nicht auslesen; die Liste füllt sich, wenn du etwas sendest oder ein Projekt lädst.';
  }
  document.querySelectorAll('#anStored button').forEach((b, i) => b.setAttribute('aria-current', String(current?.content === i + 1)));

  if (!current) return;
  const item = items[current.content - 1];
  $('#anNowTitle').textContent = `${current.content} · ${item?.title ?? 'unbekannter Inhalt'}${current.hold ? ` · steht auf Bild ${current.frame + 1}` : ''}`;
  $('#anNowSource').textContent = `${current.source === 'Upload' ? 'nach dem Laden' : `von ${current.source}`}, ${new Date(current.at * 1000).toLocaleTimeString('de-DE')}`;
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

$('#anForm').addEventListener('input', portHint);
$('#anForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { enabled: $('#anOn').checked };
  for (const [key, id] of Object.entries(FIELDS)) body[key] = $(id).value;
  const out = $('#anResult');
  out.classList.remove('err');
  try {
    filled = false;
    showArtnet(await call('/api/artnet', body));
    out.textContent = 'Übernommen.';
  } catch (err) {
    out.textContent = `Nicht übernommen: ${err.message}`;
    out.classList.add('err');
  }
});
$('#anOn').addEventListener('change', () => $('#anForm').requestSubmit());

async function loop() {
  const screen = document.body.dataset.screen;
  if (!document.hidden && (screen === 'live' || (screen === 'settings' && !filled))) {
    try {
      showArtnet(await call('/api/artnet'));
      if (screen === 'live') await showStored();
    } catch { $('#anState').textContent = 'Server nicht erreichbar'; }
  }
  setTimeout(loop, 700);
}
document.addEventListener('screen', () => { if (document.body.dataset.screen === 'settings') filled = false; });
loop();
