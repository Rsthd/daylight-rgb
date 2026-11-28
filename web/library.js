// Shared helpers for the scene library: thumbnails and turning a text draft into a scene file.
import { Renderer } from './scene.js';
import { UNIT_MS } from './render.js';
import * as api from './api.js';

export function thumbURL(doc, W, H, panels) {
  const rgb = new Renderer(doc, W, H, panels).render(doc.scenes[0], Math.floor(Number(doc.scenes[0].frames) / 3));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  for (let i = 0; i < W * H; i++) img.data.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
  g.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

export function sizeText(bytes) {
  const [value, unit] = bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e3, 'KB'];
  return `${value.toLocaleString('de-DE', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

export function percentText(bytes, capacity) {
  const p = (100 * bytes) / capacity;
  return p > 0 && p < 0.1 ? 'unter 0,1 %' : `${p.toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`;
}

export const fileName = (title) => title.trim()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
  .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).toLowerCase() || 'text';

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** The frames of a text draft as a ko5g-scene document: one sprite, one picture per distinct frame. */
export function sequenceToScene(title, seq, W, H) {
  const chars = new Map();                       // "#rrggbb" -> one character
  const pictures = new Map();                    // picture as text -> index
  const rowsList = [];
  const charFor = (hex) => {
    if (!chars.has(hex)) chars.set(hex, String.fromCharCode(0x100 + chars.size));
    return chars.get(hex);
  };
  const unit = seq.frames.reduce((g, f) => gcd(g, Math.max(1, f.units)), 0) || 1;
  const timeline = [];
  for (const f of seq.frames) {
    const rows = [];
    for (let y = 0; y < H; y++) {
      let row = '';
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        const v = (f.rgb[i] << 16) | (f.rgb[i + 1] << 8) | f.rgb[i + 2];
        row += v ? charFor('#' + v.toString(16).padStart(6, '0')) : '.';
      }
      rows.push(row);
    }
    const key = rows.join('\n');
    if (!pictures.has(key)) { pictures.set(key, rowsList.length); rowsList.push(rows); }
    for (let n = 0; n < Math.max(1, Math.round(f.units / unit)); n++) timeline.push(pictures.get(key));
  }
  const keys = [];
  timeline.forEach((p, t) => { if (!t || p !== timeline[t - 1]) keys.push([t, p]); });
  return {
    format: 'ko5g-scene', version: 1, kind: 'text', title, fps: 100 / (unit * (UNIT_MS / 10)),
    sprites: { text: { frames: rowsList, colors: Object.fromEntries([...chars].map(([hex, ch]) => [ch, hex])) } },
    scenes: [{ name: title.slice(0, 30), frames: timeline.length,
      layers: [{ type: 'sprite', sprite: 'text', x: 0, y: 0, frame: keys.length > 1 ? { keys, ease: 'step' } : 0 }] }],
  };
}

export async function libraryItems(W = api.FALLBACK_CONFIG.width, H = api.FALLBACK_CONFIG.height, panels = api.FALLBACK_CONFIG.panels) {
  const { scenes } = await api.listScenes();
  return Promise.all(scenes.filter((s) => !s.error).map(async (s) => {
    try {
      const { scene } = await api.getScene(s.name);
      return { ...s, thumb: thumbURL(scene, W, H, panels) };
    } catch {
      return { ...s, thumb: null };
    }
  }));
}
