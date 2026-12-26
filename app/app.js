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
const idOf = r => (r.name || '') + '|' + r.pts[r.loop ? r.pts.length >> 1 : 0].slice(0, 2).map(x => x.toFixed(3)) + '|' + Math.round(r.len / 1000);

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
    if (tiles.size > 160) tiles.delete(tiles.keys().next().value);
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

const busy = on => document.querySelectorAll('.actions button:not([data-a]), #from').forEach(b => b.disabled = on);
async function fetchArea(s, w, n, e, kinds) {
  const box = [s, w, n, e].map(x => x.toFixed(4)).join(',');
  return (await overpass(`[out:json][timeout:60][bbox:${box}];
way["highway"~"^(${kinds})$"]["surface"!~"unpaved|gravel|dirt|ground|earth|sand|mud|grass|compacted|cobblestone|sett|paving_stones"]["access"!~"private|no"];out tags geom qt;
node["tourism"="viewpoint"];out;
node["place"~"^(city|town|village|hamlet)$"];out;
way["highway"~"^(residential|living_street)$"];out ids center qt;
(way["waterway"="river"];way["natural"="coastline"];);out tags geom qt;`)).elements;
}
const ROADS = 'primary|secondary|tertiary|unclassified';
const around = (p, r) => { const dy = r / 111.2, dx = dy / Math.cos(p[0] * Math.PI / 180); return [p[0] - dy, p[1] - dx, p[0] + dy, p[1] + dx]; };
const search = box => run('Procurando estradas…', 'Nenhuma estrada com curvas suficientes aqui. Leve o mapa até uma zona de serra e toque em Buscar no mapa.', async () => {
  const elements = await fetchArea(...box, ROADS);
  say('Avaliando curvas e relevo…');
  await new Promise(r => setTimeout(r, 30));
  return Core.buildRoads(elements);
});
const circle = (start, hours) => run('Procurando estradas para a rota…', 'Não achei uma rota circular com curvas saindo daí. Tente mais tempo ou saia de mais perto da serra.', async () => {
  const elements = await fetchArea(...around(start, [0, 15, 24, 30][hours]), 'trunk|' + ROADS);
  say('Montando rotas circulares. Pode levar alguns segundos…');
  await new Promise(r => setTimeout(r, 30));
  const taken = new Set();   // cada circuito leva o nome da estrada que o distingue dos outros
  return Loop.plan(elements, start, hours * 60).map((r, i) => {
    const main = r.refs.find(x => !taken.has(x));
    taken.add(main);
    return { ...r, name: main ? `Circuito ${main}` : `Circuito ${i + 1}`, asked: hours };
  });
});
async function run(first, nothing, work) {
  busy(true); say(first);
  try {
    const found = await work();
    await relief(found);
    roads = found; open = null;
    // guarda só as melhores de cada perfil, para abrir sem internet
    const best = new Set(Object.keys(Core.PROFILES).flatMap(p => ranked(p)));
    store.set('last', [...best]);
    if (tab === 'salvas') setTab('equilibrio'); else render();
    $('panel').scrollTop = 0;
    if (roads.length) fit(ranked(tab));
    else say(nothing);
  } catch (err) { say(err.message); }
  busy(false);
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
  else if (list[0]?.loop) say(`${list.length > 1 ? list.length + ' rotas' : 'Uma rota'} para cerca de ${list[0].asked} h, saindo e voltando ao mesmo ponto. O tempo é estimado, sem trânsito.`);
  else if (list.length) say(`As ${list.length} melhores desta busca. Nota de 0 a 100.`);
  else say('Nenhuma estrada carregada. Busque perto de você ou leve o mapa até uma zona de serra.');
  let chosen = null;
  list.forEach(r => {
    const on = open === r, li = document.createElement('li'); li.className = 'road';
    const line = L.polyline(latlng(r), on ? { color: '#c2185b', weight: 7 } : { color: '#d9480f', weight: 4, opacity: !open ? .85 : r.loop ? .2 : .45 }).addTo(layers);
    if (on) chosen = line;
    line.on('click', () => pick(r));
    const facts = [r.loop && duration(r.minutes), `${km(r.len)} km`, r.profile && `${r.up + r.down} m de desnível`, r.water >= .2 && 'junto à água',
      r.views && `${r.views} mirante${r.views > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
    const where = r.loop ? 'Por ' + (r.refs.join(', ') || 'estradas locais') : r.from && r.to && r.from !== r.to ? `${r.from} a ${r.to}` : r.from || r.to ? `Perto de ${r.from || r.to}` : '';
    li.innerHTML = `<button class="head" aria-expanded="${on}"><span class="name">${esc(r.name || 'Estrada sem nome')}</span>
      <span class="score" aria-label="nota">${Core.score(r, profile)}</span><span class="where">${esc(where)}</span><span class="facts">${facts}</span></button>`;
    li.firstChild.onclick = () => pick(r);
    if (on) li.append(details(r));
    $('list').append(li);
    if (on) li.scrollIntoView({ block: 'nearest' });
  });
  chosen?.bringToFront();
}
function pick(r) {
  open = open === r ? null : r;
  render();
  if (open) fit([r]);
}
function details(r) {
  const d = document.createElement('div'); d.className = 'more';
  const notes = [`${Math.round(r.ratio * 100)} de sinuosidade`];
  if (r.loop) notes.push(`sentido ${r.clockwise ? 'horário' : 'anti-horário'}`);
  else if (r.oneway) notes.push('tem trecho de mão única');
  if (r.narrow > .5) notes.push(r.loop ? 'boa parte em estradas locais, que podem ser estreitas' : 'estrada local, pode ser estreita');
  if (r.repeated > .05) notes.push(r.repeated > .45 ? 'ida e volta pela mesma estrada' : `${Math.round(r.repeated * 100)}% do caminho se repete`);
  if (r.known < .5) notes.push('piso não confirmado no mapa');
  if (r.urban > .1) notes.push(`${Math.round(r.urban * 100)}% em povoação`);
  const isSaved = saved.some(x => idOf(x) === idOf(r));
  d.innerHTML = `${chart(r)}<p>${notes.join(' · ')}</p><div class="actions">
    ${mapsUrls(r).map((u, i, all) => `<a class="btn primary" target="_blank" rel="noopener" href="${u}">${!r.loop ? 'Ir até lá com o Google Maps'
      : all.length > 1 ? `Google Maps, parte ${i + 1} de ${all.length}` : 'Dirigir com o Google Maps'}</a>`).join('')}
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
const duration = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
// Sem origem, o Maps parte de onde a pessoa está. O app aceita 9 paradas; o Maps no navegador do celular, só 3.
const coord = p => p.slice(0, 2).map(x => x.toFixed(6)).join(',');
const mapsLink = (stops, end) => 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + coord(end) +
  (stops.length ? '&waypoints=' + encodeURIComponent(stops.map(coord).join('|')) : '');
function mapsUrls(r) {
  if (r.loop) {
    const all = [...r.nav.stops, r.nav.end], out = [];
    for (let i = 0; i < all.length; i += 10) { const part = all.slice(i, i + 10); out.push(mapsLink(part.slice(0, -1), part[part.length - 1])); }
    return out;
  }
  let p = r.pts;
  if (me && !r.oneway && Core.dist(me, p[p.length - 1]) < Core.dist(me, p[0])) p = p.slice().reverse();
  const line = Core.resample(p, 100), at = f => line[Math.round(f * (line.length - 1))];
  return [mapsLink([at(0), at(1 / 3), at(2 / 3)], at(1))];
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

function locate(then) {
  if (!isSecureContext || !navigator.geolocation) return geoError();
  say('Procurando sua posição…'); busy(true);
  navigator.geolocation.getCurrentPosition(p => {
    busy(false); showMe(p); then(me);
  }, e => { busy(false); geoError(e); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}
$('me').onclick = () => locate(p => search(around(p, 15)));
document.querySelectorAll('[data-h]').forEach(b => b.onclick = () => {
  const go = p => circle(p, +b.dataset.h), c = map.getCenter();
  $('from').value === 'map' ? go([c.lat, c.lng]) : locate(go);
});
$('go').onclick = () => {
  const b = map.getBounds(), c = b.getCenter();
  if (Core.dist([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]) > 75000) return say('O mapa mostra uma área grande demais. Aproxime um pouco e busque de novo.');
  // pelo menos 20 km de lado, para não cortar as estradas na borda da tela
  const dy = Math.max(10 / 111.2, (b.getNorth() - b.getSouth()) / 2);
  const dx = Math.max(10 / 111.2 / Math.cos(c.lat * Math.PI / 180), (b.getEast() - b.getWest()) / 2);
  search([c.lat - dy, c.lng - dx, c.lat + dy, c.lng + dx]);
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
