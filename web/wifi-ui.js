import { withProgress } from './progress-ui.js';

// Settings for "join the sign's Wi-Fi only while uploading" (server side: ko5g/wifi.py).
const $ = (s) => document.querySelector(s);

async function wifi(body) {
  const res = await fetch('/api/wifi', body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data;
}

function show(s) {
  $('#wifiOn').checked = s.enabled;
  $('#wifiSsid').value = s.ssid;
  $('#wifiBack').value = s.return_ssid;
  $('#wifiPass').value = '';
  $('#wifiBackPass').value = '';
  $('#wifiPass').placeholder = s.has_password ? 'gespeichert' : '';
  $('#wifiBackPass').placeholder = s.has_return_password ? 'gespeichert' : '';
}

wifi().then(show).catch(() => { $('#wifiField').hidden = true; });

$('#wifiTest').addEventListener('click', async () => {
  const button = $('#wifiTest');
  button.disabled = true;
  try {
    await withProgress(async () => {
      const res = await fetch('/api/wifi/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
    }, 'Schild-WLAN funktioniert, das Display antwortet.');
  } catch { /* the progress bar and the status list show the reason */ }
  button.disabled = false;
  document.dispatchEvent(new Event('wifi-saved'));
});

// ticking the box without saving did nothing and was easy to miss
$('#wifiOn').addEventListener('change', () => $('#wifiSave').click());

$('#wifiSave').addEventListener('click', async () => {
  const out = $('#wifiResult');
  out.classList.remove('err');
  try {
    show(await wifi({
      enabled: $('#wifiOn').checked,
      ssid: $('#wifiSsid').value,
      password: $('#wifiPass').value,
      return_ssid: $('#wifiBack').value,
      return_password: $('#wifiBackPass').value,
    }));
    out.textContent = $('#wifiOn').checked ? 'Gespeichert, Wechsel ist eingeschaltet.' : 'Gespeichert, Wechsel ist aus.';
    document.dispatchEvent(new Event('wifi-saved'));
  } catch (e) {
    out.textContent = `Nicht gespeichert: ${e.message}`;
    out.classList.add('err');
  }
});
