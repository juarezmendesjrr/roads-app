const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('curvas.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('curvas.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const km = m => (m / 1000).toFixed(1).replace('.', ',');
const say = t => $('status').textContent = t;

const view = store.get('view', { c: [41.05, -8.05], z: 11 });
const map = L.map('map', { zoomControl: false }).setView(view.c, view.z);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · relevo: Terrain Tiles',
}).addTo(map);
map.on('moveend', () => { const c = map.getCenter(); store.set('view', { c: [c.lat, c.lng], z: map.getZoom() }); });

const layers = L.layerGroup().addTo(map);
let roads = store.get('last', []), saved = store.get('saved', []);
let tab = store.get('tab', 'equilibrio'), open = null, me = null, dot = null;
if (tab === 'salvas') tab = 'equilibrio';
const latlng = r => r.pts.map(p => [p[0], p[1]]);
const idOf = r => r.name + '|' + r.pts[0].slice(0, 2).map(x => x.toFixed(3)) + '|' + Math.round(r.len / 1000);

// ---------- dados ----------
async function overpass(q) {
  let busy = false;
  for (const url of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: AbortSignal.timeout(70000) });
      if (r.ok) { const j = await r.json(); if (!j.remark) return j; }
      busy = true;
    } catch { /* tenta o próximo servidor */ }
  }
  throw new Error(busy ? 'O servidor de mapas está ocupado. Tente de novo em um minuto.'
    : 'Sem resposta do servidor de mapas. Verifique a internet e tente de novo.');
}

// Relevo: tiles Terrarium, em que a cor de cada pixel codifica a altitude
const Z = 12, tiles = new Map();
const tileXY = (lat, lon) => {
  const n = 256 * 2 ** Z, s = Math.sin(lat * Math.PI / 180);
  return [Math.floor((lon + 180) / 360 * n), Math.floor((.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
};
async function loadTile(x, y) {
  const k = x + '/' + y;
  if (tiles.has(k)) return;
  try {
    const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${k}.png`);
    if (!r.ok) return;
    const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, 256, 256).data, h = new Int16Array(65536);
    for (let i = 0; i < 65536; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
    if (tiles.size > 80) tiles.delete(tiles.keys().next().value);
    tiles.set(k, h);
  } catch { /* sem relevo a estrada continua valendo, só sem esses pontos */ }
}
function elevAt(lat, lon) {
  const [x, y] = tileXY(lat, lon), t = tiles.get((x >> 8) + '/' + (y >> 8));
  return t ? t[(y & 255) * 256 + (x & 255)] : null;
}
async function relief(list) {
  const need = new Set();
  for (const r of list) for (const p of Core.resample(r.pts, 500)) for (const a of [-.02, 0, .02]) for (const b of [-.02, 0, .02]) {
    const [x, y] = tileXY(p[0] + a, p[1] + b); need.add((x >> 8) + '/' + (y >> 8));
  }
  await Promise.all([...need].map(k => loadTile(...k.split('/'))));
  list.forEach(r => Core.addRelief(r, elevAt));
}

async function search(s, w, n, e) {
  $('go').disabled = $('me').disabled = true;
  say('Procurando estradas…');
  const box = [s, w, n, e].map(x => x.toFixed(4)).join(',');
  try {
    const j = await overpass(`[out:json][timeout:60][bbox:${box}];
way["highway"~"^(primary|secondary|tertiary|unclassified)$"]["surface"!~"unpaved|gravel|dirt|ground|earth|sand|mud|grass|compacted|cobblestone|sett|paving_stones"]["access"!~"private|no"];out tags geom qt;
node["tourism"="viewpoint"];out;
node["place"~"^(city|town|village|hamlet)$"];out;
way["highway"~"^(residential|living_street)$"];out ids center qt;
(way["waterway"="river"];way["natural"="coastline"];);out tags geom qt;`);
    say('Avaliando curvas e relevo…');
    await new Promise(r => setTimeout(r, 30));
    const found = Core.buildRoads(j.elements);
    await relief(found);
    roads = found; open = null;
    // guarda só as melhores de cada perfil, para abrir sem internet
    const best = new Set(Object.keys(Core.PROFILES).flatMap(p => ranked(p)));
    store.set('last', [...best]);
    if (tab === 'salvas') setTab('equilibrio'); else render();
    $('panel').scrollTop = 0;
    if (roads.length) fit(ranked(tab));
    else say('Nenhuma estrada com curvas suficientes aqui. Leve o mapa até uma zona de serra e toque em Buscar no mapa.');
  } catch (err) { say(err.message); }
  $('go').disabled = $('me').disabled = false;
}

// ---------- lista ----------
const ranked = p => roads.map(r => [Core.score(r, p), r]).sort((a, b) => b[0] - a[0]).slice(0, 10).map(x => x[1]);
const fit = list => map.fitBounds(L.latLngBounds(list.flatMap(latlng)), { padding: [24, 24], animate: false });

function setTab(t) {
  tab = t; open = null; store.set('tab', t);
  render();
}
function render() {
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.p === tab));
  const list = tab === 'salvas' ? saved : ranked(tab), profile = tab === 'salvas' ? 'equilibrio' : tab;
  layers.clearLayers(); $('list').innerHTML = '';
  if (tab === 'salvas') say(list.length ? 'Suas estradas salvas neste aparelho.' : 'Toque em Salvar numa estrada para guardá-la aqui.');
  else if (list.length) say(`As ${list.length} melhores desta busca. Nota de 0 a 100.`);
  else say('Nenhuma estrada carregada. Busque perto de você ou leve o mapa até uma zona de serra.');
  list.forEach(r => {
    const on = open === r, li = document.createElement('li'); li.className = 'road';
    const line = L.polyline(latlng(r), on ? { color: '#c2185b', weight: 7 } : { color: '#d9480f', weight: 4, opacity: open ? .45 : .85 }).addTo(layers);
    if (on) line.bringToFront();
    line.on('click', () => pick(r));
    const facts = [`${km(r.len)} km`, r.profile && `${r.up + r.down} m de desnível`, r.water >= .2 && 'junto à água',
      r.views && `${r.views} mirante${r.views > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
    const where = r.from && r.to && r.from !== r.to ? `${r.from} a ${r.to}` : r.from || r.to ? `Perto de ${r.from || r.to}` : '';
    li.innerHTML = `<button class="head" aria-expanded="${on}"><span class="name">${esc(r.name || 'Estrada sem nome')}</span>
      <span class="score" aria-label="nota">${Core.score(r, profile)}</span><span class="where">${esc(where)}</span><span class="facts">${facts}</span></button>`;
    li.firstChild.onclick = () => pick(r);
    if (on) li.append(details(r));
    $('list').append(li);
    if (on) li.scrollIntoView({ block: 'nearest' });
  });
}
function pick(r) {
  open = open === r ? null : r;
  render();
  if (open) fit([r]);
}
function details(r) {
  const d = document.createElement('div'); d.className = 'more';
  const notes = [`${Math.round(r.ratio * 100)} de sinuosidade`];
  if (r.oneway) notes.push('tem trecho de mão única');
  if (r.narrow > .5) notes.push('estrada local, pode ser estreita');
  if (r.known < .5) notes.push('piso não confirmado no mapa');
  if (r.urban > .1) notes.push(`${Math.round(r.urban * 100)}% em povoação`);
  const isSaved = saved.some(x => idOf(x) === idOf(r));
  d.innerHTML = `${chart(r)}<p>${notes.join(' · ')}</p><div class="actions">
    <a class="btn primary" target="_blank" rel="noopener" href="${mapsUrl(r)}">Ir até lá com o Google Maps</a>
    <button data-a="save">${isSaved ? 'Remover' : 'Salvar'}</button><button data-a="gpx">Exportar GPX</button></div>`;
  d.querySelector('[data-a=save]').onclick = () => {
    const next = isSaved ? saved.filter(x => idOf(x) !== idOf(r)) : [r, ...saved];
    if (!store.set('saved', next)) return say('Não há espaço para salvar neste aparelho.');
    saved = next;
    if (tab === 'salvas') open = null;
    render();
  };
  d.querySelector('[data-a=gpx]').onclick = () => gpx(r);
  return d;
}
function chart(r) {
  const h = r.profile;
  if (!h || h.length < 2) return '';
  const lo = Math.min(...h), hi = Math.max(...h), span = Math.max(hi - lo, 40);
  const pts = h.map((v, i) => `${(i / (h.length - 1) * 300).toFixed(1)},${(58 - (v - lo) / span * 52).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label="Altitude de ${lo} a ${hi} metros">
    <polygon points="0,64 ${pts} 300,64" fill="#f4b94233"/><polyline points="${pts}" fill="none" stroke="#f4b942" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <p>Altitude de ${lo} a ${hi} m</p>`;
}
// Sem origem, o Maps parte de onde a pessoa está. No celular aceita no máximo 3 paradas.
function mapsUrl(r) {
  let p = r.pts;
  if (me && !r.oneway && Core.dist(me, p[p.length - 1]) < Core.dist(me, p[0])) p = p.slice().reverse();
  const line = Core.resample(p, 100), at = f => line[Math.round(f * (line.length - 1))].slice(0, 2).map(x => x.toFixed(6)).join(',');
  return 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + at(1) +
    '&waypoints=' + encodeURIComponent([at(0), at(1 / 3), at(2 / 3)].join('|'));
}
async function gpx(r) {
  const name = r.name || 'Estrada', file = name.replace(/[^\p{L}\p{N}]+/gu, '-') + '.gpx';
  const xml = `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Curvas" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(name)}</name><trkseg>${r.pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"/>`).join('')}</trkseg></trk></gpx>`;
  const f = new File([xml], file, { type: 'application/gpx+xml' });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [f] })) {
    try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = file; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------- posição ----------
function showMe(p) {
  me = [p.coords.latitude, p.coords.longitude];
  if (!dot) dot = L.circleMarker(me, { radius: 9, color: '#fff', weight: 3, fillColor: '#1c6dd0', fillOpacity: 1 }).addTo(map);
  dot.setLatLng(me); $('follow').hidden = false;
}
const geoError = e => say(!isSecureContext ? 'O navegador só libera o GPS em páginas https. Leve o mapa até a zona e toque em Buscar no mapa.'
  : e?.code === 1 ? 'O acesso à localização está bloqueado. Libere nos ajustes do navegador ou use Buscar no mapa.'
  : 'Não consegui achar sua posição. Tente de novo ou use Buscar no mapa.');

$('me').onclick = () => {
  if (!isSecureContext || !navigator.geolocation) return geoError();
  say('Procurando sua posição…'); $('me').disabled = true;
  navigator.geolocation.getCurrentPosition(p => {
    showMe(p);
    const dy = 15 / 111.2, dx = dy / Math.cos(me[0] * Math.PI / 180);
    search(me[0] - dy, me[1] - dx, me[0] + dy, me[1] + dx);
  }, e => { $('me').disabled = false; geoError(e); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
};
$('go').onclick = () => {
  const b = map.getBounds(), c = b.getCenter();
  if (Core.dist([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]) > 75000) return say('O mapa mostra uma área grande demais. Aproxime um pouco e busque de novo.');
  // pelo menos 20 km de lado, para não cortar as estradas na borda da tela
  const dy = Math.max(10 / 111.2, (b.getNorth() - b.getSouth()) / 2);
  const dx = Math.max(10 / 111.2 / Math.cos(c.lat * Math.PI / 180), (b.getEast() - b.getWest()) / 2);
  search(c.lat - dy, c.lng - dx, c.lat + dy, c.lng + dx);
};
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.p));

// Modo de acompanhamento: mapa inteiro, centrado na posição, com a tela acesa
let watch = null, lock = null;
const keepAwake = async () => { try { lock = await navigator.wakeLock?.request('screen'); if (watch === null) lock?.release(); } catch { /* sem suporte */ } };
$('follow').onclick = () => {
  const on = watch === null;
  $('follow').setAttribute('aria-pressed', on); $('follow').textContent = on ? 'Parar de seguir' : 'Seguir minha posição';
  document.body.classList.toggle('driving', on); map.invalidateSize();
  if (on) {
    map.setView(me, 15, { animate: false });
    watch = navigator.geolocation.watchPosition(p => { showMe(p); map.panTo(me); }, () => {}, { enableHighAccuracy: true });
    keepAwake();
  } else { navigator.geolocation.clearWatch(watch); watch = null; lock?.release(); lock = null; }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && watch !== null) keepAwake(); });
addEventListener('resize', () => map.invalidateSize());

render();
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
