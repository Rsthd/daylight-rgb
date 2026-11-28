// Status screen and the connection line in the header (GET /api/network).
import { MOCK } from './api.js';

const $ = (s) => document.querySelector(s);
let wasReachable = false;

async function getJson(path) {
  const res = await fetch(path, { signal: AbortSignal.timeout(8000) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data;
}

function describe(n) {
  const w = n.wifi;
  const where = n.local_ip ? `eigene Adresse ${n.local_ip}` : 'kein Netzwerk';
  if (n.busy) return { state: 'wait', short: 'Überträgt gerade …', sign: 'wird gerade beschrieben', net: where, hint: '' };
  if (n.reachable) {
    return { state: 'ok', short: 'Verbunden mit dem Display', sign: 'erreichbar', net: `im Netz des Displays (${where})`,
      hint: 'Senden geht direkt.' };
  }
  const net = n.same_subnet ? `im Adressbereich des Displays (${where})` : `anderes Netz (${where})`;
  if (w.enabled) {
    return { state: 'wait', short: `Bereit, wechselt beim Senden ins WLAN „${w.ssid}“`, sign: 'gerade nicht verbunden', net,
      hint: `Beim Senden verbindet sich der Computer mit „${w.ssid}“ und wechselt danach zurück.` };
  }
  return { state: 'down', short: n.same_subnet ? 'Display antwortet nicht' : 'Computer ist nicht im Display-Netz',
    sign: 'nicht erreichbar', net,
    hint: n.same_subnet ? 'Prüfe, ob das Display Strom hat.'
      : 'Verbinde den Computer mit dem WLAN des Displays, oder schalte hier den automatischen WLAN-Wechsel ein. Sonst schlägt das Senden fehl.' };
}

async function showContent() {
  try {
    const s = await getJson('/api/status');
    const c = s.composition;
    if (!c) return;
    const frames = (c.frames_per_spot ?? []).reduce((a, b) => a + b, 0);
    $('#stContent').textContent = `${c.spot_count} Spot(s), ${frames} Bilder`;
  } catch { /* the next change of state asks again */ }
}

async function poll() {
  try {
    const n = await getJson('/api/network');
    const d = describe(n);
    $('#conn').dataset.state = d.state;
    $('#connText').textContent = d.short;
    $('#stSign').textContent = d.sign;
    $('#stSign').dataset.state = d.state;
    $('#stHost').textContent = n.host;
    $('#stNet').textContent = d.net;
    $('#stSwitch').textContent = n.wifi.enabled ? `ein („${n.wifi.ssid}“)` : 'aus';
    $('#stHint').textContent = d.hint;
    const c = n.last_check;
    const at = c && new Date(c.at * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    $('#stCheck').textContent = !c ? 'noch nicht geprüft' : c.ok ? `hat funktioniert (${at})` : `fehlgeschlagen (${at}): ${c.error}`;
    $('#stCheck').dataset.state = !c ? '' : c.ok ? 'ok' : 'down';
    if (n.reachable && !wasReachable) showContent();
    if (!n.busy) wasReachable = n.reachable;
  } catch {
    $('#conn').dataset.state = 'down';
    $('#connText').textContent = 'Server nicht erreichbar';
    $('#stHint').textContent = 'ko5g.server antwortet nicht. Läuft er noch?';
  }
}

if (!MOCK) {
  const loop = async () => {
    if (!document.hidden) await poll();
    setTimeout(loop, 6000);
  };
  loop();
  document.addEventListener('wifi-saved', poll);
}
