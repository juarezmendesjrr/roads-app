const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('curvas.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('curvas.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const km = m => (m / 1000).toFixed(1).replace('.', ',');
const tell = t => $('status').textContent = t;
const say = t => { if (!open) tell(t); if (open || docked()) toast(t, /…$|segundos/.test(t) ? 60000 : 5000); };   // com a lista recolhida ou uma rota aberta, o recado flutua, sem empurrar o conteúdo

const firstTime = !store.get('view', null), view = store.get('view', { c: [39.7, -8.1], z: 7 });
const map = L.map('map', { zoomControl: false, minZoom: 4 }).setView(view.c, view.z);
map.attributionControl.setPrefix(false);
map.createPane('base').style.zIndex = 200; map.createPane('shade').style.zIndex = 210; map.createPane('names').style.zIndex = 220;
map.on('moveend', () => { const c = map.getCenter(); store.set('view', { c: [c.lat, c.lng], z: map.getZoom() }); });

const layers = L.layerGroup().addTo(map), groups = L.layerGroup().addTo(map);
let roads = store.get('last', []), saved = store.get('saved', []).filter(r => r.pts);   // as roadtrips salvas guardam só o id e voltam quando o arquivo carrega
let profile = store.get('tab', 'equilibrio'), showSaved = false, me = null, dot = null;
let watch = null, lock = null, active = null, open = null;   // active: destacada no mapa; open: com o detalhe na tela
if (!Core.PROFILES[profile]) profile = 'equilibrio';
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
async function heights(z, x, y) {
  const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
  if (!r.ok) throw new Error('sem relevo');
  const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return h;
}
async function loadTile(x, y) {
  const k = x + '/' + y;
  if (tiles.has(k)) return;
  try {
    const h = Int16Array.from(await heights(Z, x, y));
    if (tiles.size > 160) tiles.delete(tiles.keys().next().value);
    tiles.set(k, h);
  } catch { /* sem relevo a estrada continua valendo, só sem esses pontos */ }
}
// Serra sombreada, com luz do noroeste, feita com as mesmas altitudes
const Shade = L.GridLayer.extend({
  createTile({ x, y, z }, done) {
    const c = document.createElement('canvas'), n = 2 ** z; c.width = c.height = 256;
    heights(z, (x % n + n) % n, y).then(h => {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + .5) / n))), cell = 2 * 156543 * Math.cos(lat) / n;
      const k = 1.4 * Math.max(1, 1 + (12 - z) * .35), img = new ImageData(256, 256), d = img.data, at = (i, j) => Math.max(0, h[j * 256 + i]);
      for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
        const i0 = Math.max(1, Math.min(254, i)), j0 = Math.max(1, Math.min(254, j));
        const a = (at(i0 + 1, j) - at(i0 - 1, j)) / cell * k, b = (at(i, j0 + 1) - at(i, j0 - 1)) / cell * k;
        const v = (a + b) / Math.sqrt(1 + a * a + b * b), o = (j * 256 + i) * 4;
        if (v > 0) d[o] = d[o + 1] = d[o + 2] = 255;
        d[o + 3] = Math.min(190, Math.abs(v) * (v > 0 ? 130 : 200));
      }
      c.getContext('2d').putImageData(img, 0, 0); done(null, c);
    }).catch(() => done(null, c));
    return c;
  },
});

// ---------- tipo de mapa ----------
const credit = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const vector = (() => { try { return !!L.maplibreGL && !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
function drawn(labels) {   // mapa desenhado no aparelho; sem WebGL, volta às imagens prontas do OpenStreetMap
  const dark = document.documentElement.dataset.theme === 'dark';
  if (!vector) return labels ? null : L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { pane: 'base', className: 'plain', maxZoom: 19, attribution: credit });
  const l = L.maplibreGL({ pane: labels ? 'names' : 'base', style: mapStyle(dark, labels), attributionControl: false });
  l.getAttribution = () => `<a href="https://openfreemap.org">OpenFreeMap</a> ${credit}`;
  l.on('add', () => l.getMaplibreMap().on('styleimagemissing', e => { const g = l.getMaplibreMap(); if (e.id.startsWith('plate-') && !g.hasImage(e.id)) g.addImage(e.id, ...mapPlate(e.id)); }));
  return l;
}
const shade = strength => new Shade({ pane: 'shade', minZoom: 7, maxNativeZoom: 12, maxZoom: 19, opacity: strength, attribution: 'relevo: Terrain Tiles' });
const DGT = 'https://cartografia.dgterritorio.gov.pt/wms/ortos2018', AERIAL = '<a href="https://www.dgterritorio.gov.pt">DGT 2018</a>', SENTINEL = '<a href="https://s2maps.eu">Sentinel-2 cloudless, EOX</a> (Copernicus 2016)';
const LAYERS = {
  mapa: () => [drawn(), shade(.22)],
  relevo: () => [drawn(), shade(.75)],
  satelite: () => [L.tileLayer('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg', { pane: 'base', maxNativeZoom: 14, maxZoom: 19, attribution: SENTINEL }),
    L.tileLayer.wms(DGT, { pane: 'base', layers: 'Ortos2018-RGB', format: 'image/png', transparent: true, version: '1.3.0', minZoom: 15, maxZoom: 19, bounds: [[36.9, -9.6], [42.2, -6.15]], attribution: AERIAL }), drawn(true)],
  topo: () => [L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { pane: 'base', maxNativeZoom: 17, maxZoom: 19, attribution: `${credit} · <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)` })],
};
let layer = store.get('layer', 'mapa'), background = [];
if (!LAYERS[layer]) layer = 'mapa';
function drawMap() {
  background.forEach(l => l.remove());
  background = LAYERS[layer]().filter(Boolean).map(l => l.addTo(map));
  document.body.dataset.layer = layer;
}
drawMap();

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

const busy = on => {
  document.body.classList.toggle('busy', on);
  document.querySelectorAll('#me, #here, [data-pick]').forEach(b => b.disabled = on);
  if (!on && /…$|segundos/.test($('toast').textContent)) $('toast').hidden = true;
};
async function fetchArea(s, w, n, e, kinds) {
  const box = [s, w, n, e].map(x => x.toFixed(4)).join(',');
  return (await overpass(`[out:json][timeout:60][bbox:${box}];
way["highway"~"^(${kinds})$"]["surface"!~"unpaved|gravel|dirt|ground|earth|sand|mud|grass|compacted|cobblestone|sett|paving_stones"]["access"!~"private|no"];out tags geom qt;
node["tourism"="viewpoint"];out;
node["place"~"^(city|town|village|hamlet)$"];out;
way["highway"~"^(residential|living_street)$"];out ids center qt;
(way["waterway"="river"];way["natural"="coastline"];);out tags geom qt;`)).elements;
}
// Portugal já vem analisado; fora dele, ou se o arquivo não carregar, a análise é feita na hora
const catalog = fetch('portugal.json').then(r => r.ok ? r.json() : Promise.reject()).then(Catalog.load).catch(() => {});
// Roadtrips e, para as estradas famosas, fotos com licença livre e vídeos. Sem eles o resto funciona
const load = f => fetch(f).then(r => r.ok ? r.json() : Promise.reject()).catch(() => null);
const journeys = load('roadtrips.json').then(d => {
  trips = (d?.trips || []).map(({ line, ...r }) => ({ ...r, pts: Catalog.decode(line) }));
  const kept = store.get('saved', []); if (kept.some(x => x.trip && !x.pts)) saved = kept.map(x => x.trip ? trips.find(t => t.trip === x.trip) : x).filter(Boolean);
});
let media = {};
const spice = load('media.json').then(d => { media = d || {}; });
const keyOf = r => r.trip || `${r.pts[0][0].toFixed(4)},${r.pts[0][1].toFixed(4)},${Math.round(r.len)}`, extra = r => !r.loop && media[keyOf(r)] || {};
const ROADS = 'primary|secondary|tertiary|unclassified';
const around = (p, r) => { const dy = r / 111.2, dx = dy / Math.cos(p[0] * Math.PI / 180); return [p[0] - dy, p[1] - dx, p[0] + dy, p[1] + dx]; };
const NONE = 'Nenhuma estrada boa nessa área. Aumente a distância ou leve o mapa até uma zona de serra.';
async function searchNear(p) {
  await catalog;
  const km = radius;
  if (Catalog.covers(p)) {
    if (km) return run('Procurando estradas…', NONE, async () => Catalog.near(p, km).filter(r => Catalog.roadKm(toStart(r, p)) <= km));
    if (level === 'bar') sheet('half');
    center(p, 10); return roam();
  }
  await search(around(p, Math.min(km || 20, 20)));   // na hora, mais que isso é pesado demais
  if ((km > 20 || !km) && roads.length && !roads[0].loop && !open && !showSaved && /^\d.*estradas?$/.test($('status').textContent)) say(`${ranked(profile).length} estradas até 20 km, o limite da busca aqui`);
}
const search = box => run('Procurando estradas…', 'Nenhuma estrada com curvas suficientes aqui. Leve o mapa até uma zona de serra e toque em Buscar nesta área.', async () => {
  const elements = await fetchArea(...box, ROADS);
  say('Avaliando curvas e relevo…');
  await new Promise(r => setTimeout(r, 30));
  return Core.buildRoads(elements);
});
const circle = (start, hours) => run('Procurando estradas para a rota…', 'Não achei um circuito com curvas nesse tempo. Tente mais horas ou saia de mais perto da serra.', async () => {
  await catalog;
  const home = Catalog.covers(start), hub = home ? Catalog.hub(start, hours * 60) : { at: start, travel: 0, left: hours * 60 };
  const elements = await fetchArea(...around(hub.at, hub.left <= 60 ? 15 : hub.left <= 100 ? 19 : hub.left <= 130 ? 24 : 30), 'trunk|' + ROADS);
  say('Montando rotas circulares. Pode levar alguns segundos…');
  await new Promise(r => setTimeout(r, 30));
  const taken = new Set();   // cada circuito leva o nome da estrada que o distingue dos outros
  return Loop.plan(elements, hub.at, hub.left).map((r, i) => {
    const main = r.refs.find(x => !taken.has(x));
    taken.add(main);
    const far = hub.travel ? { travel: Math.round(hub.travel), place: hub.place, nav: { stops: [hub.at, ...r.nav.stops, hub.at], end: start } } : {};
    return { ...r, ...far, name: main ? `Circuito ${main}` : `Circuito ${i + 1}`, asked: hours };
  });
});
async function run(first, nothing, work) {
  busy(true); say(first);
  try {
    const found = await work();
    await relief(found.filter(r => !r.profile));
    roads = found; active = open = pinned = null; showSaved = false; limit = PAGE; $('here').hidden = true;
    // guarda só as melhores de cada perfil, para abrir sem internet
    const best = new Set(Object.keys(Core.PROFILES).flatMap(p => ranked(p, 'nota').slice(0, 10)));
    store.set('last', [...best]);
    render(); $('body').scrollTop = 0;
    if (roads.length) { sheet('half'); if (shown().length) fit(shown()); }
    else say(nothing);
  } catch (err) { say(err.message); }
  busy(false);
}

// ---------- tipos de rota: filtros e etiquetas da foto ----------
const KINDS = {
  longa: ['Longa', '20 km ou mais', r => !r.loop && r.len >= 20000],
  intensa: ['Curta e intensa', 'menos de 8 km, quase só curvas', r => !r.loop && r.len < 8000 && Core.parts(r).curve >= .85],
  serra: ['Serra', 'montanha ao redor', r => r.around >= 400],
  mar: ['Beira-mar', 'a maior parte perto do mar', r => r.coast >= .6 || r.mar],
  agua: ['Rio ou mar', 'boa parte junto à água', r => r.water >= .25 || r.coast >= .6],
  sinuosa: ['Muitas curvas', 'das mais sinuosas', r => Core.parts(r).curve >= .8],
  ritmo: ['Bom ritmo', 'curvas em sequência', r => r.flow >= .6],
  mirante: ['Mirantes', 'pelo menos um no caminho', r => r.views >= 1],
  larga: ['Larga', 'provavelmente com duas faixas', r => !r.loop && (r.wide ?? 0) >= .8],
};
const FIRST = { curvas: ['sinuosa', 'ritmo', 'intensa'], vista: ['mar', 'serra', 'agua', 'mirante'], equilibrio: [] };
let kinds = store.get('kinds', []).filter(k => KINDS[k]);
// As que a pessoa filtrou vêm primeiro, depois as do foco escolhido
const tagsOf = r => [...new Set([...kinds, ...FIRST[profile], ...Object.keys(KINDS)])].filter(k => KINDS[k][2](r) && !(k === 'agua' && KINDS.mar[2](r))).slice(0, 3).map(k => KINDS[k][0]);
const daysOf = r => `${r.days.length} ${r.days.length > 1 ? 'dias' : 'dia'}`;
const tags = r => `<span class="tags">${(r.trip ? ['Roadtrip', r.ring && 'Volta ao início'].filter(Boolean) : [...r.loop ? ['Circuito'] : [], ...tagsOf(r)]).slice(0, 3).map(t => `<span>${t}</span>`).join('')}</span>`;

// ---------- lista ----------
const PAGE = 20, count = n => n === 1 ? '1 estrada' : `${n.toLocaleString('pt-BR')} estradas`;
let limit = PAGE, sorted = {}, stars = store.get('stars', {});   // stars: avaliações da própria pessoa, neste aparelho
const solo = r => r.loop || r.trip, grade = (r, p = profile) => r.trip ? 100 - r.rank : Core.score(r, p);   // roadtrip não tem nota: vale a ordem da lista
const mine = r => r.loop ? 0 : stars[idOf(r)]?.n || 0;
// Estrelas dos sites: quantos recomendam a estrada. Um vale 3, dois valem 4, três ou mais valem 5; sem citação, sem estrelas
const fromSites = r => r.cites ? Math.min(5, 2 + r.cites.length) : 0;
const minutesOf = r => solo(r) ? r.minutes : Math.max(1, Math.round(r.len / 750 * (1 + .5 * r.urban)));   // 45 km/h, ou 30 dentro de povoação
const base = () => origin?.at || me;   // de onde se conta a distância
// Ponta por onde se começa: a mais perto, como no link do Google Maps, ou a única possível em mão única
const toStart = (r, p) => r.loop || r.oneway ? Core.dist(p, r.pts[0]) : Math.min(Core.dist(p, r.pts[0]), Core.dist(p, r.pts[r.pts.length - 1]));
const byRoad = (m, a, b) => m < 6e5 && (mainland(a) && mainland(b) || m < 65000);   // entre ilhas e o continente não há estrada
const about5 = n => n < 30 ? Math.max(1, Math.round(n)) : Math.round(n / 5) * 5;
const SORTS = {   // [nome, valor, 1 = do menor para o maior]
  nota: ['Mais pontos', r => grade(r)],
  perto: ['Mais perto de mim', r => r.loop || !base() ? 0 : toStart(r, base()), 1],
  estrelas: ['Mais estrelas', r => mine(r) || fromSites(r)],
  longo: ['Percurso mais longo', r => r.len],
  curto: ['Percurso mais curto', r => r.len, 1],
  demorado: ['Maior duração', minutesOf],
  rapido: ['Menor duração', minutesOf, 1],
  curvas: ['Mais curvas', r => Core.parts(r).curve + Core.parts(r).flow / 100],
  desnivel: ['Maior desnível', r => (r.up || 0) + (r.down || 0)],
};
let sort = SORTS[store.get('sort')] ? store.get('sort') : 'nota';
function order(list, p, by = sort) {   // empates vão pela nota
  const [, value, up] = SORTS[by];
  return list.map(r => [by === 'nota' ? 0 : value(r), grade(r, p), r]).sort((a, b) => (up ? a[0] - b[0] : b[0] - a[0]) || b[1] - a[1]).map(x => x[2]);
}
function ranked(p, by = sort) {   // da melhor para a pior; guardada, porque a lista do país tem quase 2 mil estradas
  const key = [p, kinds, by, base(), JSON.stringify(stars)].join('|');
  if (sorted.roads !== roads || sorted.key !== key) sorted = { roads, key, list: order(roads.filter(r => solo(r) || kinds.every(k => KINDS[k][2](r))), p, by) };
  return sorted.list;
}
// O mapa ocupa a tela toda: a parte livre é a que não está atrás do painel nem dos filtros
const wide = matchMedia('(min-width:800px),(orientation:landscape) and (min-width:600px)');
const free = () => wide.matches ? level === 'bar' ? { l: 24, t: 170, r: 76, b: 24 } : { l: $('panel').offsetWidth + 32, t: 140, r: 76, b: 24 } : { l: 24, t: safeTop() + (open ? 18 : 28), r: 72, b: open ? Math.min(sizeOf('half'), tall() - safeTop() - 100) + 28 : Math.min(sheetHeight(), tall() * .62) + 32 };
// Câmera: o mapa voa até o destino. Enquanto voa, `aim` guarda para onde vai, e as contas usam o destino, não o caminho
const reduced = matchMedia('(prefers-reduced-motion:reduce)'), still = () => reduced.matches || document.hidden;
let moving = false, aim = null;   // moving: o próprio app moveu o mapa
function fly(c, z, { jump, loud } = {}) {   // jump: sem animação; loud: conta como movimento da pessoa e atualiza a lista
  c = L.latLng(c); moving = !loud;
  const off = map.project(c, z).distanceTo(map.project(map.getCenter(), z)), dz = Math.abs(z - map.getZoom());
  if (jump || still() || off < 2 && !dz) { land(); map.setView(c, z, { animate: false }); moving = false; return; }
  const near = off / 2 ** Math.max(0, z - map.getZoom()) / Math.max(innerWidth, 500);
  if (dz >= 1) document.body.classList.add('flying');   // as linhas engrossariam junto com o zoom: somem e voltam na chegada
  aim = { c, z }; map.flyTo(c, z, { duration: Math.min(1.25, .5 + near * .35 + dz * .09) });
}
let arrive = null;   // o que fazer quando o mapa chegar
function land() { aim = null; document.body.classList.remove('flying'); const then = arrive; arrive = null; then?.(); }
function grabMap() {   // a pessoa pegou o mapa no meio do voo: ele para onde está
  framed = false;
  if (!aim) return;
  land(); moving = false; map._moveEnd(true); map.stop();
}
for (const e of ['pointerdown', 'wheel', 'keydown']) map.getContainer().addEventListener(e, grabMap, { capture: true, passive: true });
// Zoom com um dedo, como no Google Maps: dois toques aproximam; no segundo, sem soltar, deslizar para baixo aproxima e para cima afasta
{
  const box = map.getContainer(); let tap = null, hold = null, frame = 0;
  const spot = e => { const b = box.getBoundingClientRect(); return L.point(e.clientX - b.left, e.clientY - b.top); };
  const around = z => map.unproject(map.project(hold.ll, z).subtract(hold.at.subtract(map.getSize().divideBy(2))), z);   // o ponto tocado fica parado
  const paintZoom = () => { frame = 0; if (hold?.on) map._move(around(hold.z), hold.z, { pinch: true, round: false }, undefined); };
  box.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') { map.doubleClickZoom.enable(); return; }
    map.doubleClickZoom.disable();   // no toque, quem cuida é este bloco
    if (!e.isPrimary) { drop(); return; }   // segundo dedo: é pinça
    const p = spot(e), twice = tap && tap.up && e.timeStamp - tap.up < 320 && tap.p.distanceTo(p) < 44;
    if (!twice || watch !== null) { tap = { p, t: e.timeStamp, free: !e.target.closest('.leaflet-marker-icon,a') }; return; }
    tap = null; moving = false; map.stop(); map.dragging.disable();
    hold = { id: e.pointerId, at: p, ll: map.containerPointToLatLng(p), y: e.clientY, z0: map.getZoom(), z: map.getZoom(), on: false };
  }, true);
  addEventListener('pointermove', e => {
    if (tap && !tap.up && e.isPrimary && spot(e).distanceTo(tap.p) > 12) tap = null;   // arrastou: não era um toque
    if (hold?.id !== e.pointerId) return;
    const dy = e.clientY - hold.y; if (!hold.on && Math.abs(dy) < 6) return;
    if (!hold.on) { hold.on = true; map._moveStart(true, false); }
    hold.z = Math.max(map.getMinZoom(), Math.min(18, hold.z0 + dy / 90)); frame ||= requestAnimationFrame(paintZoom);
  });
  function drop() {   // assenta no nível inteiro mais próximo
    if (!hold) return;
    cancelAnimationFrame(frame); frame = 0; const h = hold, z = map._limitZoom(h.z), c = around(z); hold = null; map.dragging.enable();
    if (h.on) { if (map.options.zoomAnimation && !still()) map._animateZoom(c, z, true, map.options.zoomSnap); else map._resetView(c, z); }
    return h;
  }
  addEventListener('pointerup', e => {
    if (tap && !tap.up && e.isPrimary) { if (tap.free && e.timeStamp - tap.t < 260) tap.up = e.timeStamp; else tap = null; }
    if (hold?.id === e.pointerId) { const { on, ll } = drop(); if (!on) map.setZoomAround(ll, Math.min(18, Math.round(map.getZoom()) + 1)); }
  });
  addEventListener('pointercancel', e => { tap = null; if (hold?.id === e.pointerId) drop(); });
}
function frameTo(bounds, maxZoom, jump) {
  const f = free(), snap = map.options.zoomSnap; if (open || touring) map.options.zoomSnap = .05;   // uma estrada aberta preenche o espaço livre: o zoom para entre dois níveis
  const v = map._getBoundsCenterZoom(L.latLngBounds(bounds), { paddingTopLeft: L.point(f.l, f.t), paddingBottomRight: L.point(f.r, f.b), maxZoom });
  fly(v.center, v.zoom, { jump }); map.options.zoomSnap = snap;
}
const fit = (list, jump) => frameTo(list.flatMap(latlng), 15, jump);
function visible() {
  const f = free(), s = map.getSize(), ll = (x, y) => aim ? map.unproject(map.project(aim.c, aim.z).subtract(s.divideBy(2)).add([x, y]), aim.z) : map.containerPointToLatLng([x, y]);
  const a = ll(f.l, f.t), b = ll(s.x - f.r, s.y - f.b), c = ll((f.l + s.x - f.r) / 2, (f.t + s.y - f.b) / 2);
  return { box: [b.lat, a.lng, a.lat, b.lng], c: [c.lat, c.lng] };
}

// ---------- folha: recolhida (painel flutuante), parte da tela ou lista inteira ----------
let level = wide.matches ? 'half' : 'bar';
const docked = () => !wide.matches && level === 'bar';
const safeTop = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe')) || 0;
// App instalado: em alguns iPhones o sistema informa a altura sem a faixa do relógio, e sobrava uma barra vazia embaixo. `lost` é o que falta até a borda real da tela
let lost = 0;
const tall = () => lost ? Math.min(innerHeight + lost, screen.height) : innerHeight;   // o sistema pode corrigir a altura sem avisar: nunca somar além da tela
function heal() {
  const gap = screen.height - innerHeight, on = (navigator.standalone || matchMedia('(display-mode:standalone)').matches) && matchMedia('(pointer:coarse) and (orientation:portrait)').matches && Math.abs(screen.width - innerWidth) < 2 && gap > 0 && gap <= safeTop() + 1;
  const was = lost; lost = on ? gap : 0;
  if (was !== lost) { const at = document.documentElement.style; at.setProperty('--lost', lost + 'px'); at.setProperty('--most', lost ? screen.height + 'px' : '9999px'); }
  return was !== lost;
}
// recolhida cabem só alça (22), busca (56), filtros (46) e seções (74); com uma estrada aberta, alça, botões (52) e ação (76)
const dock = () => 22 + (open ? 52 + 76 : 56 + (showSaved ? 0 : 46) + 74);
const paged = () => !wide.matches;   // no celular, a folha inteira (lista ou rota) vira página: vai até o topo e perde os cantos
const sizeOf = l => l === 'bar' ? dock() : l === 'full' ? tall() : open && peek ? peek : Math.round(tall() * .62);
// Com uma estrada aberta, a folha sobe até as métricas aparecerem inteiras acima do botão. A altura é medida em cada rota:
// título de uma ou três linhas, letra maior no aparelho, tela pequena. Se não sobrar mapa, as fotos cedem espaço
let peek = 0, framed = false;   // framed: o mapa ainda está como o app enquadrou; se a folha mudar de altura, enquadra de novo
function gauge() {
  const d = $('detail'), four = d.querySelector('.four'), was = peek;
  if (!open || !four || wide.matches) { peek = 0; d.style.removeProperty('--trim'); return was !== 0; }
  const px = n => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n)) || 0;
  d.style.width = innerWidth + 'px'; d.style.setProperty('--trim', '0px');   // como se a folha já estivesse aberta, na largura toda
  const need = 76 + four.offsetTop + four.offsetHeight - (four.offsetParent === d ? 0 : d.offsetTop) + 18 + Math.max(...[...$('cta').children].map(b => b.offsetHeight)) + 24 + Math.min(9, px('--sb') * .27);
  const room = tall() - px('--safe') - 170, trim = Math.max(0, Math.min(d.firstChild.offsetHeight - 56, need - room));
  d.style.width = ''; d.style.setProperty('--trim', trim + 'px');
  peek = Math.round(Math.min(need - trim, tall() - px('--safe') - 24));
  return Math.abs(peek - was) > 1;
}
new ResizeObserver(() => { if (open && !drag && !touch?.mine && gauge() && level === 'half') { sheet(); if (framed) fit([open]); } }).observe($('detail'));   // a letra carregou, o texto mudou
const sheetHeight = () => wide.matches ? 0 : sizeOf(level);
function shape(h) {   // a forma acompanha a altura: solta e de vidro embaixo, encostada e opaca ao abrir
  const at = document.documentElement.style;
  at.setProperty('--rise', paged() ? Math.max(0, Math.min(1, (h - sizeOf('half')) / (sizeOf('full') - sizeOf('half')))).toFixed(3) : 0);
  at.setProperty('--sheet', h + 'px'); at.setProperty('--open', wide.matches ? 1 : Math.max(0, Math.min(1, (h - dock()) / (sizeOf('half') - dock()))).toFixed(3));
}
function sheet(l = level) {
  level = l;
  const shut = l === 'bar';
  $('toggle').setAttribute('aria-expanded', !shut); $('toggle').title = shut ? 'Abrir lista' : 'Fechar lista'; $('toggle').setAttribute('aria-label', $('toggle').title);
  $('handle').setAttribute('aria-label', shut ? 'Abrir a lista' : 'Recolher a lista'); $('handle').setAttribute('aria-expanded', !shut);
  document.body.dataset.sheet = l;
  if (watch === null) shape(sheetHeight());
  invite();
}
let inviting = 0;
function invite(stay = true) {   // com a lista inteira parada, o botão de mapa entra ao lado da busca; em qualquer outro caso, sai
  const b = document.body.classList;
  if (!stay || wide.matches || level !== 'full' || open || seek) { clearTimeout(inviting); inviting = 0; b.remove('mapped'); return; }
  if (!inviting && !b.contains('mapped')) inviting = setTimeout(() => { inviting = 0; b.add('mapped'); }, 780);   // a folha leva uns 0,3 s para assentar, mais meio segundo
}
const LEVELS = ['bar', 'half', 'full'];
$('toggle').onclick = () => sheet(level === 'bar' ? 'half' : 'bar');
$('handle').onclick = () => sheet(level === 'bar' ? 'half' : 'bar');
$('tomap').onclick = () => { sheet('bar'); $('handle').focus({ preventScroll: true, focusVisible: false }); };
let drag = null;
const dragStart = y => { drag = { from: $('panel').offsetHeight, y0: y, last: y, speed: 0, h: 0, on: false }; };
function dragMove(y) {
  drag.speed = drag.speed * .4 + (y - drag.last) * .6; drag.last = y;
  if (!drag.on) { drag.on = true; document.documentElement.classList.add('dragging'); if (document.activeElement === q) q.blur(); }
  const max = sizeOf('full'), h = drag.from + drag.y0 - y;
  drag.h = h > max ? max + (h - max) * .15 : h < dock() ? dock() - (dock() - h) * .25 : h;   // resiste nas pontas
  shape(drag.h); if (drag.h < max - 24) invite(false);
}
function dragEnd() {
  const d = drag; drag = null;
  if (!d?.on) return;
  document.documentElement.classList.remove('dragging');
  const sizes = LEVELS.map(sizeOf);
  let i = sizes.map(s => Math.abs(s - d.h)).reduce((b, x, k, a) => x < a[b] ? k : b, 0);
  if (Math.abs(d.speed) > 4) { i = d.speed < 0 ? sizes.findIndex(s => s > d.h) : sizes.findLastIndex(s => s < d.h); if (i < 0) i = d.speed < 0 ? 2 : 0; }
  sheet(LEVELS[i]);
}
// Dá para puxar por qualquer ponto do topo, inclusive busca e filtros: só vira arrasto depois de alguns pixels
$('grip').onpointerdown = e => {
  if (wide.matches || e.button || !e.isPrimary) return;
  pulled = { x: e.clientX, id: e.pointerId }; dragStart(e.clientY);
};
let pulled = null;
addEventListener('pointermove', m => {   // na janela: num gesto rápido o primeiro movimento já cai fora da folha
  if (!pulled || !drag || m.pointerId !== pulled.id) return;
  const dy = Math.abs(m.clientY - drag.y0);
  if (!drag.on) {
    if (dy < 7 || dy < Math.abs(m.clientX - pulled.x)) return;
    $('grip').setPointerCapture(m.pointerId); $('grip').addEventListener('click', swallow, true);
  }
  dragMove(m.clientY);
});
const swallow = e => { e.stopPropagation(); e.preventDefault(); };   // soltar o dedo não aciona o botão que estava embaixo
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => {
  if (!pulled) return;
  pulled = null; dragEnd(); setTimeout(() => $('grip').removeEventListener('click', swallow, true), 60);
});
// No começo da lista, puxar para baixo recolhe
let touch = null;
$('body').addEventListener('touchstart', e => { touch = !wide.matches && e.touches.length === 1 && !e.target.closest('.chart,.deck') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, mine: null } : null; }, { passive: true });
$('body').addEventListener('touchmove', e => {
  if (!touch) return;
  const dx = e.touches[0].clientX - touch.x, dy = e.touches[0].clientY - touch.y;
  if (touch.mine === null) {   // a meia altura, rolar sobe a folha inteira antes de mexer no conteúdo
    touch.top = $('body').scrollTop; touch.mine = Math.abs(dy) > Math.abs(dx) && (dy > 0 ? touch.top <= 0 : level === 'half');
    if (touch.mine) dragStart(touch.y);
  }
  if (!touch.mine) return;
  e.preventDefault();
  const over = dy < 0 ? drag.from - dy - sizeOf('full') : 0;   // chegou ao topo com o dedo ainda subindo: segue rolando
  dragMove(e.touches[0].clientY + Math.max(0, over));
  if (dy < 0) $('body').scrollTop = touch.top + Math.max(0, over);
}, { passive: false });
for (const e of ['touchend', 'touchcancel']) $('body').addEventListener(e, () => { if (touch?.mine) dragEnd(); touch = null; });

$('body').addEventListener('wheel', e => { if (!wide.matches && level === 'half' && e.deltaY > 0) { e.preventDefault(); sheet('full'); } }, { passive: false });

let pinned = null;   // estrada escolhida na busca: aparece mesmo fora das 10 melhores
const shown = () => showSaved ? order(saved, profile) : pinned ? [pinned, ...ranked(profile).filter(r => idOf(r) !== idOf(pinned)).slice(0, limit)] : ranked(profile).slice(0, limit);
const place = r => solo(r) ? r.name : r.nick || stretch(r);
const stretch = r => r.from && r.to && r.from !== r.to ? `${r.from} a ${r.to}` : r.from || r.to ? `Perto de ${r.from || r.to}` : r.name || 'Estrada sem nome';
const plate = r => r.trip ? (r.ref ? `<span class="plate">${esc(r.ref)}</span>` : '') : !r.loop && r.name && place(r) !== r.name ? `<span class="plate">${esc(r.name)}</span>` : '';
const about = r => r.nick || r.fame ? `<span class="fame">${esc([!r.trip && r.nick && stretch(r), r.fame].filter(Boolean).join('. '))}</span>` : '';
const row = n => `<span class="row" aria-hidden="true">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;
function rating(r) {
  const n = fromSites(r), m = mine(r);
  return n || m ? `<span class="stars">${[n && `<span aria-label="${n} de 5 estrelas, pelos sites">${row(n)} ${r.cites.length === 1 ? '1 site' : r.cites.length + ' sites'}</span>`, m && `<span aria-label="Sua avaliação: ${m} de 5">${row(m)} você</span>`].filter(Boolean).join('')}</span>` : '';
}
const through = r => 'Por ' + (r.refs.join(', ') || 'estradas locais');
const outlines = new WeakMap();
function outline(r, f) {   // a silhueta da estrada; f marca um ponto dela, de 0 a 1
  if (f === undefined && outlines.has(r)) return outlines.get(r);
  const k = Math.cos(r.pts[0][0] * Math.PI / 180), p = Core.resample(r.pts, Math.max(30, r.len / 280)).map(q => [q[1] * k, -q[0]]);
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]), x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y, z = 80 / Math.max(w, h);
  const d = 'M' + p.map(q => ((q[0] - x - w / 2) * z + 50).toFixed(1) + ' ' + ((q[1] - y - h / 2) * z + 50).toFixed(1)).join('L');
  const q = f === undefined ? null : p[Math.round(f * (p.length - 1))], spot = q ? `<circle cx="${((q[0] - x - w / 2) * z + 50).toFixed(1)}" cy="${((q[1] - y - h / 2) * z + 50).toFixed(1)}" r="8"/>` : '';
  const svg = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${d}" stroke-width="2.2"/>${spot}</svg>`;
  if (q) return svg;
  outlines.set(r, svg); return svg;
}

function report() {
  const list = shown();
  if (open) tell('');
  else if (showSaved) tell(list.length ? `${list.length} ${list.length > 1 ? 'rotas salvas' : 'rota salva'}` : 'Abra uma rota e toque no coração para guardá-la aqui.');
  else if (touring && list.length) tell(`${list.length} roadtrips`);
  else if (list[0]?.loop) tell(`${list.length > 1 ? list.length + ' circuitos' : 'Um circuito'} para cerca de ${list[0].asked} h, ${list[0].travel ? 'já contando a ida e a volta' : 'saindo e voltando ao mesmo ponto'}. Tempo estimado, sem trânsito.`);
  else if (!list.length && roads.length) tell('Nenhuma rota com esses tipos aqui. Tire um tipo ou afaste o mapa.');
  else if (roaming && list.length && !pinned) { const n = ranked(profile).length; tell(count(n)); }
  else if (roaming && !list.length) tell('Nenhuma estrada boa nesta parte do mapa. Afaste ou leve o mapa para outra zona.');
  else if (list.length) tell(pinned && list.length > 1 ? `${place(pinned)} e outras ao redor` : count(ranked(profile).length));
  else tell('Busque um lugar, comece pela sua posição ou leve o mapa até uma zona de serra.');
  $('near').hidden = list.length > 0 || roads.length > 0 || showSaved || !!open;
  $('all').hidden = !(roaming && Catalog.size && !list.length && !showSaved && !open);
  if (!$('all').hidden) $('near').hidden = true;
  $('order').hidden = !!open || list.length < 2;
  const text = nameOf(sort);
  $('order').querySelector('span').textContent = text;
  const rest = showSaved ? 0 : ranked(profile).length - limit;
  $('more').hidden = !!open || rest <= 0; $('more').textContent = `Mostrar mais ${Math.min(rest, PAGE)}`;
}
const thou = n => n.toLocaleString('pt-BR').replace(/^(\d)(\d{3})$/, '$1.$2');
const badge = r => r.trip ? r.short : Core.score(r, profile);
// O número com o rótulo da mesma largura: cada letra é uma peça, espalhada pelo CSS; o leitor de tela lê o rótulo inteiro
function medal(r, tap) {
  const [n, word] = r.trip ? [r.days.length, r.days.length > 1 ? 'dias' : 'dia'] : [Core.score(r, profile), 'pontos'], face = `${n}<small aria-hidden="true">${[...word].map(c => `<i>${c}</i>`).join('')}</small>`;
  return tap && !r.trip ? `<button class="score" aria-label="${n} pontos. Entender os pontos">${face}</button>` : `<span class="score" role="img" aria-label="${n} ${word}">${face}</span>`;
}
// Imagem aérea do trecho mais sinuoso, com a silhueta no canto. Fotos de rua quase não existem nestas estradas.
const bends = new WeakMap(), seconds = new WeakMap();   // seconds: o segundo trecho mais sinuoso, longe do primeiro
function bend(r) {
  if (bends.has(r)) return bends.get(r);
  const p = Core.resample(r.pts, 50), k = Math.cos(p[0][0] * Math.PI / 180), dir = p.slice(1).map((q, i) => Math.atan2(q[0] - p[i][0], (q[1] - p[i][1]) * k));
  const turn = dir.slice(1).map((a, i) => Math.abs(Math.atan2(Math.sin(a - dir[i]), Math.cos(a - dir[i]))));
  const pick = ok => { let best = 0, at = -1; for (let i = 0; i + 9 < turn.length; i++) { if (!ok(i + 5)) continue; const t = turn.slice(i, i + 9).reduce((a, b) => a + b, 0); if (t > best) { best = t; at = i + 5; } } return at; };
  const middle = at => { const w = p.slice(Math.max(0, at - 4), at + 5), mid = n => (Math.min(...w.map(q => q[n])) + Math.max(...w.map(q => q[n]))) / 2; return [mid(0), mid(1)]; };
  const first = pick(() => true), at = first < 0 ? p.length >> 1 : first, other = pick(i => Math.abs(i - at) > p.length * .15);
  if (other >= 0) seconds.set(r, middle(other));
  const c = r.look || middle(at);   // à beira-mar, o ponto mais perto da água
  bends.set(r, c); return c;
}
// Pontos da estrada que valem uma foto: o melhor trecho, o mais alto, outro trecho de curvas, o início e o fim
const albums = new WeakMap();
function shots(r) {
  if (albums.has(r)) return albums.get(r);
  const p = Core.resample(r.pts, 50), last = p.length - 1, near = c => p.reduce((b, q, i) => Core.dist(q, c) < Core.dist(p[b], c) ? i : b, 0), list = [];
  const wide = c => mainland(c) ? 560 : 3600;
  const add = (i, text, c = p[i]) => {
    c = [c[0], c[1]]; if (list.some(v => !v.real && Core.dist(v.c, c) < (mainland(c) ? 340 : 1000))) return;   // nada de fotos repetidas
    const w = wide(c), url = (a, b, m, sharp = mainland(c)) => sharp ? wms(c, a, b, m) : eox(c, a, b, m);
    list.push({ c, text, map: outline(r, i / last), credit: mainland(c) ? `Foto aérea: ${AERIAL}` : `Imagem de satélite: ${SENTINEL}`,
      thumb: list.some(v => !v.real) ? url(480, 360, w) : mainland(c) ? fine(r) : coarse(r), backup: eox(c, 800, 800, 3600),
      big: (vw, vh) => { const k = Math.min(devicePixelRatio * 1.5, 2600 / Math.max(vw, vh)), m = w * .9 * Math.max(1, vw / vh); return url(Math.round(vw * k), Math.round(vh * k), m); } });
  };
  for (const v of extra(r).photos || []) list.push({ real: true, c: v.at || bend(r), text: esc(v.text), map: outline(r, near(v.at || bend(r)) / last), thumb: v.thumb, backup: v.thumb, big: () => v.big,
    credit: `Foto: <a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.by)}</a>, ${v.lic}` });
  if (r.trip && list.length > 2) { albums.set(r, list); return list; }
  const c = bend(r); add(near(c), r.look ? 'Junto ao mar' : 'Trecho mais sinuoso', c);
  const h = r.profile, hi = h && Math.max(...h);
  if (h && hi - Math.min(...h) >= 60) add(Math.round(h.indexOf(hi) / (h.length - 1) * last), `Ponto mais alto, a ${hi} m`);
  const more = seconds.get(r); if (more) add(near(more), 'Outro trecho de curvas', more);
  add(0, r.loop ? 'Início e fim' : r.from ? `Início, perto de ${esc(r.from)}` : 'Início'); if (!r.loop) add(last, r.to ? `Fim, perto de ${esc(r.to)}` : 'Fim');
  if (list.length < 3) add(last >> 1, 'Meio do caminho');
  albums.set(r, list); return list;
}
function bento(r, list) {
  const extra = list.length - 3, small = list.slice(1, 3);
  return `<div class="bento" data-n="${1 + small.length}"><button class="photo" aria-label="Ampliar foto: ${list[0].text}"><img crossorigin="anonymous" alt="" width="800" height="360" src="${esc(list[0].thumb)}"></button>${small.map((v, i) => `<button class="photo" aria-label="Ampliar foto: ${v.text}${i && extra > 0 ? `. Mais ${extra}` : ''}"><img crossorigin="anonymous" alt="" width="480" height="360" src="${esc(v.thumb)}">${i && extra > 0 ? `<span class="rest">+${extra}</span>` : ''}</button>`).join('')}</div>`;
}
const frameOf = ([lat, lon], wide, tall) => { const x = lon * 111319.49, y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137, k = 2 * Math.cos(lat * Math.PI / 180); return [x - wide / k, y - tall / k, x + wide / k, y + tall / k].map(v => v.toFixed(1)).join(','); };
const WMS = `${DGT}?service=WMS&version=1.3.0&request=GetMap&layers=Ortos2018-RGB&styles=&crs=EPSG:3857`;
const wms = (c, w, h, m) => `${WMS}&bbox=${frameOf(c, m, m * h / w)}&width=${w}&height=${h}&format=image/jpeg`;
const eox = (c, w, h, m) => `https://tiles.maps.eox.at/wms?service=WMS&version=1.1.1&request=GetMap&layers=s2cloudless_3857&styles=&srs=EPSG:3857&bbox=${frameOf(c, m, m * h / w)}&width=${w}&height=${h}&format=image/jpeg`;
function aerial(r, wide) {
  const [lat, lon] = bend(r), x = lon * 111319.49, y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137, w = wide / 2 / Math.cos(lat * Math.PI / 180), h = w * .45;
  return [x - w, y - h, x + w, y + h].map(v => v.toFixed(1)).join(',');
}
const mainland = ([a, b]) => a > 36.9 && a < 42.2 && b > -9.6 && b < -6.15;
const fine = r => `${DGT}?service=WMS&version=1.3.0&request=GetMap&layers=Ortos2018-RGB&styles=&crs=EPSG:3857&bbox=${aerial(r, 560)}&width=800&height=360&format=image/jpeg`;
const coarse = r => `https://tiles.maps.eox.at/wms?service=WMS&version=1.1.1&request=GetMap&layers=s2cloudless_3857&styles=&srs=EPSG:3857&bbox=${aerial(r, 3600)}&width=800&height=360&format=image/jpeg`;
const cover = r => extra(r).photos?.[0].thumb || (mainland(bend(r)) ? fine(r) : coarse(r));
const photo = r => `<span class="photo"><img crossorigin="anonymous" loading="lazy" alt="" width="800" height="360" src="${esc(cover(r))}"><span class="mini">${outline(r)}</span>${tags(r)}</span>`;
const ready = new Set();   // fotos já carregadas: voltam sem piscar
const watchPhoto = (el, r) => watchShot(el.querySelector('.photo img'), coarse(r));
function watchShot(img, spare) {
  if (ready.has(img.src)) { img.loading = 'eager'; img.style.transition = 'none'; img.classList.add('in'); return; }
  const swap = () => { if (img.src !== spare) img.src = spare; else img.remove(); };
  img.onerror = swap;
  img.onload = () => {   // fora da cobertura vem uma imagem lisa, de uma cor só
    img.classList.add('in');
    if (img.src === spare) return ready.add(img.src);
    const c = document.createElement('canvas'); c.width = c.height = 8;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 8, 8);
    const d = g.getImageData(0, 0, 8, 8).data; let lo = 255, hi = 0;
    for (let i = 0; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
    if (hi - lo < 4) swap(); else ready.add(img.src);
  };
}
const mouse = matchMedia('(hover:hover)').matches;
let items = [];   // o que está na tela: estrada, linhas, etiqueta e botão da lista
function render() {
  const old = glance(), list = shown();
  $('saved').setAttribute('aria-pressed', showSaved); $('explore').setAttribute('aria-pressed', !showSaved); document.body.classList.toggle('saved', showSaved);
  if (active && !list.includes(active)) active = open = null;
  report();
  layers.clearLayers(); $('list').innerHTML = '';
  items = list.map(r => {
    const pts = latlng(r), li = document.createElement('li');
    const back = L.polyline(pts, { className: 'case', interactive: mouse, smoothFactor: .4 }).addTo(layers), line = L.polyline(pts, { className: 'line', smoothFactor: .4 }).addTo(layers);
    const pill = L.marker(pts[pts.length >> 1], { keyboard: false, icon: L.divIcon({ className: 'pill', html: `<b>${badge(r)}</b>` }) }).addTo(layers);
    const facts = [r.loop && duration(r.minutes) + (r.travel ? ' de circuito' : ''), r.trip ? `${Math.round(r.len / 1000)} km` : `${km(r.len)} km`, !r.loop && (r.trip ? `~${Math.round(minutesOf(r) / 60)} h ao volante` : '~' + duration(minutesOf(r))), r.away >= 1000 && base() && (m => byRoad(m, base(), r.pts[0]) ? `a ~${Math.round(Catalog.roadKm(m))} km` : `a ${Math.round(m / 1000)} km em linha reta`)(toStart(r, base())), r.profile && r.trip ? `sobe ${thou(r.up)} m` : `${r.up + r.down} m de desnível`].filter(Boolean).join('<i> · </i>');
    li.innerHTML = `<button class="road">${photo(r)}<span>${plate(r)}<span class="title">${esc(place(r))}</span>${about(r)}${rating(r)}<span class="facts">${facts}</span></span>
      ${medal(r)}</button>`;
    watchPhoto(li, r);
    const it = { r, back, line, pill, li, row: li.firstChild };
    for (const l of [back, line, pill]) l.on('click', () => pick(r));
    hover(it);
    it.row.onclick = () => pick(r);
    if (mouse) { it.row.onmouseenter = () => mark(r); it.row.onmouseleave = () => mark(null); }
    $('list').append(li);
    return it;
  });
  $('list').hidden = !!open || !list.length; $('detail').hidden = !open;
  landing(); plot?.end(); $('detail').replaceChildren(...open ? details(open) : []); frame(); gauge();
  sheet(); group(); mark(active); spread(); bloom();
  queueMicrotask(() => settle(old));   // depois que quem chamou acertou a rolagem
}
// ---------- movimento ----------
const SPRING = CSS.supports('transition-timing-function', 'linear(0,1)') ? getComputedStyle(document.documentElement).getPropertyValue('--ease').trim() : 'cubic-bezier(.2,.9,.25,1)';
const move = (el, from, ms = 480, delay = 0) => el.animate([from, {}], { duration: ms, delay, easing: SPRING, fill: 'backwards' });
let stage = null;   // a estrada que estava aberta no último desenho
function glance() {   // onde as coisas estavam antes de redesenhar
  const was = { open: stage, rows: new Map() }; stage = open;
  if (still() || docked()) return null;
  if (was.open) was.photo = $('detail').querySelector('.photo')?.getBoundingClientRect();
  else { const b = $('body').getBoundingClientRect(); for (const it of items) { const r = it.li.getBoundingClientRect(); if (r.bottom > b.top && r.top < b.bottom) was.rows.set(it.r.pts, { top: r.top, photo: it.li.querySelector('.photo').getBoundingClientRect() }); } }
  return was;
}
function glide(el, from) {   // a foto sai de onde estava e encaixa no lugar novo
  const to = el.getBoundingClientRect(); if (!from || !to.width) return;
  el.classList.add('lift');
  const k = Math.max(from.width / to.width, from.height / to.height), ix = (to.width - from.width / k) / 2, iy = (to.height - from.height / k) / 2;   // recorta em vez de esticar
  el.animate([{ transform: `translate(${from.left + from.width / 2 - to.left - to.width / 2}px,${from.top + from.height / 2 - to.top - to.height / 2}px) scale(${k})`, clipPath: `inset(${iy}px ${ix}px round ${14 / k}px)` }, { transform: 'none', clipPath: 'inset(0px 0px round 14px)' }], { duration: 520, easing: SPRING, fill: 'backwards' }).onfinish = () => el.classList.remove('lift');
}
function settle(old) {
  if (open && old?.open !== open) {
    const r = open, draw = () => { if (open === r) trace(items.find(i => i.r === r)?.line._path); };
    if (aim) arrive = draw; else draw();
  }
  if (!old || docked()) return;
  if (open) {   // abriu: a foto do cartão vira a do detalhe e o resto entra em seguida
    if (old.open === open) return;
    const [grid, ...rest] = $('detail').children, [photo, ...small] = grid.children;
    small.forEach((el, i) => move(el, { opacity: 0, transform: 'scale(.86)' }, 460, 120 + i * 60));
    glide(photo, old.rows.get(open.pts)?.photo);
    rest.forEach((el, i) => move(el, { opacity: 0, transform: 'translateY(18px)' }, 460, 50 + i * 35));
    return;
  }
  const b = $('body').getBoundingClientRect(); let fresh = 0;
  for (const it of items) {
    const r = it.li.getBoundingClientRect();
    if (r.top > b.bottom) break;
    if (r.bottom < b.top) continue;
    const was = old.rows.get(it.r.pts);
    if (old.open?.pts === it.r.pts) { glide(it.li.querySelector('.photo'), old.photo); move(it.row.children[1], { opacity: 0 }, 300, 120); }   // fechou: o caminho de volta
    else if (old.open) move(it.li, { opacity: 0 }, 300, 60);
    else if (was) { if (Math.abs(was.top - r.top) > 1) move(it.li, { transform: `translateY(${was.top - r.top}px)` }); }   // reordenou
    else move(it.li, { opacity: 0, transform: 'translateY(16px)' }, 420, 40 * fresh++);
  }
}
function trace(path) {   // a estrada escolhida se desenha no mapa
  if (!path || still()) return;
  path.setAttribute('pathLength', 1); path.classList.add('draw');
  path.addEventListener('animationend', () => { path.classList.remove('draw'); path.removeAttribute('pathLength'); }, { once: true });
}
// Grupos que se dividem: cada um sai do grupo onde estava. Os que se juntam crescem no lugar
let places0 = new Map(), born = new Map();   // estrada → { at, n } no desenho anterior; estrada → { from, t }
function bloom() {
  const now = performance.now(), next = new Map();
  for (const c of bubbles.all || []) for (const r of c.roads) next.set(r.pts, { at: c.at, n: c.roads.length, z: map.getZoom() });
  const enter = (el, pts, at) => {
    const was = places0.get(pts), is = next.get(pts); let b = born.get(pts);
    if (!el || !is) return;
    if (!b || now - b.t > 450) {
      if (!was || was.n === is.n && was.z === is.z || was.n === 1 && is.n === 1) return;
      b = { t: now, from: was.n > is.n ? was.at : null }; born.set(pts, b);
    }
    const p = b.from && map.latLngToLayerPoint(b.from).subtract(map.latLngToLayerPoint(at));   // refeito no meio do caminho, continua de onde ia
    el.animate([p ? { translate: `${p.x}px ${p.y}px`, scale: .5, opacity: 0 } : { scale: .55, opacity: 0 }, {}], { duration: 450, easing: SPRING }).currentTime = now - b.t;
  };
  if (!still() && !aim && !open && places0.size) {
    for (const c of bubbles) enter(c.el.firstChild, c.roads[0].pts, c.at);
    for (const it of [...items, ...extras]) if (!it.grouped) enter(it.pill._icon?.firstChild, it.r.pts, it.pill.getLatLng());
  }
  if (!open && !aim) places0 = next;
}
// Longe, as estradas próximas viram um grupo com a quantidade. Tocar aproxima até ele se dividir.
let extras = [], bubbles = [], clusters = {};   // extras: estradas sozinhas no mapa que não estão na parte carregada da lista
function pool() {   // no modo livre conta o país todo, para os números não mudarem ao arrastar o mapa
  const key = roaming && !showSaved ? 'livre|' + kinds : null;
  if (key ? clusters.key !== key || clusters.size !== Catalog.size : clusters.roads !== roads || clusters.saved !== (showSaved && saved) || clusters.kinds !== kinds) {
    const list = key ? Catalog.all().filter(r => kinds.every(k => KINDS[k][2](r))) : showSaved ? saved : ranked(profile);
    clusters = { key, size: Catalog.size, roads, kinds, saved: showSaved && saved, at: Cluster.build(list.filter(r => !solo(r))) };
  }
  return clusters.at(aim ? aim.z : Math.round(map.getZoom()));
}
function group() {
  groups.clearLayers(); extras = []; bubbles = [];
  const listed = new Map(items.map(it => [it.r.pts, it])), alone = new Set(), area = map.getBounds().pad(.3);
  if (!open) for (const c of bubbles.all = pool()) {
    if (c.roads.length === 1) {
      const r = c.roads[0], pts = latlng(r);
      if (listed.has(r.pts)) { alone.add(r.pts); continue; }
      if (!area.contains(c.at)) continue;
      const choose = () => { const own = ranked(profile).find(x => x.pts === r.pts) || r; pinned = own; pick(own); };
      const back = L.polyline(pts, { className: 'case', interactive: mouse, smoothFactor: .4 }).addTo(groups), line = L.polyline(pts, { className: 'line', smoothFactor: .4 }).on('click', choose).addTo(groups);
      const pill = L.marker(pts[pts.length >> 1], { keyboard: false, icon: L.divIcon({ className: 'pill', html: `<b>${badge(r)}</b>` }) }).on('click', choose).addTo(groups);
      const it = { r, back, line, pill }; back.on('click', choose); hover(it); extras.push(it);
    } else if (area.contains(c.at)) {
      const n = c.roads.length, size = n < 10 ? 36 : n < 50 ? 42 : n < 200 ? 48 : 54, text = `${n} rotas. Aproximar`;
      const el = L.marker(c.at, { title: text, alt: text, icon: L.divIcon({ className: 'group', html: `<b>${n}</b>`, iconSize: [size, size] }) }).on('click', () => enter(c)).addTo(groups)._icon; el.setAttribute('aria-label', text);
      bubbles.push({ at: c.at, size, el, roads: c.roads });
    }
  }
  for (const it of items) it.grouped = !open && !solo(it.r) && !alone.has(it.r.pts);
}
function enter(c) {
  const f = free(), pad = { paddingTopLeft: [f.l + 20, f.t + 20], paddingBottomRight: [f.r + 20, f.b + 20] }, b = L.latLngBounds(c.roads.map(r => r.pts[r.pts.length >> 1].slice(0, 2)));
  const z = Math.min(13, Math.max(map.getZoom() + 1, map.getBoundsZoom(b, false, L.point(f.l + f.r + 40, f.t + f.b + 40))));
  const mid = map.project(b.getCenter(), z).add([(f.r - f.l) / 2, (f.b - f.t) / 2]);   // o centro da parte livre, não o da tela
  fly(map.unproject(mid, z), z, { loud: true });
}
// Com o mouse sobre a linha ou a nota, a estrada acende no mapa como a escolhida, e o cartão dela na lista também
let lit = null, dark = 0;
function hover(it) {
  if (!mouse) return;
  for (const l of [it.back, it.line, it.pill]) {
    l.on('mouseover', () => { clearTimeout(dark); if (lit === it) return; const was = lit; lit = it; if (was) shine(was, false); shine(it, true); });
    l.on('mouseout', () => { clearTimeout(dark); dark = setTimeout(() => { const was = lit; lit = null; if (was) shine(was, false); }, 60); });   // a folga evita piscar ao passar da linha para a nota
  }
}
function shine(it, over) {
  const on = over || it.r === active, icon = it.pill._icon;
  for (const l of [it.back, it.line]) { l._path?.classList.toggle('on', on); l._path?.classList.toggle('dim', !!open && !on); if (over) l.bringToFront(); }
  icon?.classList.toggle('on', on); it.pill.setZIndexOffset(on ? 1000 : icon?.classList.contains('dot') ? -500 : 0); it.pill.setOpacity(open && !on ? .5 : 1);
  it.row?.classList.toggle('on', on);
  ends();
}
const tips = L.layerGroup().addTo(map);
function ends() {   // início e fim da estrada em destaque; circuito tem um ponto só, e de longe, quando se encostariam, nenhum
  tips.clearLayers();
  for (const r of new Set([active, lit?.r])) {
    if (!r) continue;
    const pts = latlng(r), a = pts[0], b = pts[pts.length - 1];
    if (!r.loop && map.latLngToLayerPoint(a).distanceTo(map.latLngToLayerPoint(b)) < 22) continue;
    for (const at of r.loop ? [a] : [a, b]) L.circleMarker(at, { radius: 5, className: 'tip', interactive: false }).addTo(tips);
  }
}
map.on('zoomend', ends);   // vindo de longe, as pontas só se separam quando o mapa chega
// Só troca o destaque: refazer a lista perderia a rolagem
function mark(r) {
  if (!open) active = r;
  lit = null;
  for (const it of items) {
    const on = it.r === active, away = !!(it.grouped || open?.trip) && !on;   // dentro de um grupo, só a escolhida aparece
    for (const l of [it.back, it.line]) l._path?.classList.toggle('away', away);
    it.pill._icon?.classList.toggle('away', away || it.r === open);   // aberta, a nota já está no painel e a etiqueta cobriria curvas
    for (const l of [it.back, it.line]) { l._path?.classList.toggle('on', on); l._path?.classList.toggle('dim', !!open && !on); if (on) l.bringToFront(); }
    it.pill._icon?.classList.toggle('on', on); it.pill.setZIndexOffset(on ? 1000 : 0); it.pill.setOpacity(open && !on ? .5 : 1);
    it.row.classList.toggle('on', on);
  }
  ends();
}
// Cada etiqueta anda pela própria estrada até não cobrir outra
function spread() {
  const used = bubbles.map(b => map.latLngToLayerPoint(b.at));
  for (const it of [...items, ...extras]) {
    if (it.grouped && it.r !== active) continue;
    const p = it.r.pts, at = f => map.latLngToLayerPoint(p[Math.round(f * (p.length - 1))].slice(0, 2)), clear = q => used.every(u => Math.abs(u.x - q.x) > 38 || Math.abs(u.y - q.y) > 28);
    const f = [.5, .35, .65, .2, .8, .05, .95].find(f => clear(at(f)));
    it.pill._icon?.classList.toggle('dot', f === undefined); if (it.r !== active) it.pill.setZIndexOffset(f === undefined ? -500 : 0);   // sem espaço, vira um ponto até aproximar o mapa
    if (f === undefined) { it.pill.setLatLng(p[p.length >> 1].slice(0, 2)); continue; }
    used.push(at(f)); it.pill.setLatLng(p[Math.round(f * (p.length - 1))].slice(0, 2));
  }
}
map.on('moveend', () => { if (aim && map.getZoom() === aim.z && map.project(aim.c).distanceTo(map.project(map.getCenter())) < 2) land();
  if (!open) { group(); mark(active); } spread(); if (!open) bloom(); });   // vale também para o zoom

let before = null;   // onde o mapa estava antes de abrir uma estrada
let prior = null;   // altura da folha antes de abrir, para voltar a ela
function pick(r) {
  if (!open) prior = level;
  if (!open) before = roaming ? aim ? [aim.c, aim.z] : [map.getCenter(), map.getZoom()] : null;
  active = open = r; ghost?.remove(); render();
  $('body').scrollTop = 0;
  if (level !== 'half') sheet('half');
  fit([r]); framed = true;
  $('back').focus({ preventScroll: true, focusVisible: false });
}
function closeDetail() {
  const it = items.find(i => i.r === open); open = null; ghost?.remove(); if (!wide.matches && prior && (level === 'full' || level === 'half' && prior === 'full')) level = prior; render();
  const row = items.find(i => i.r === it?.r)?.row;
  if (row) { const b = $('body'), at = row.getBoundingClientRect(), box = b.getBoundingClientRect(); b.scrollTop = items[0].row === row ? 0 : b.scrollTop + at.top - box.top - Math.max(0, (sizeOf(level) - at.height) / 2); }   // só a lista rola: scrollIntoView empurraria também a folha, com busca e menu
  row?.focus({ preventScroll: true, focusVisible: false });
  if (before && roaming) fly(...before);
  else if (shown().length) fit(shown());
  const was = it?.r; clearTimeout(fade); fade = setTimeout(() => { if (!open && active === was) mark(null); }, 1600);   // mostra onde a pessoa estava e apaga
}
let fade;
const curviness = x => x >= .8 ? 'Curvas quase sem parar' : x >= .5 ? 'Muitas curvas' : x >= .3 ? 'Curvas alternadas com retas' : 'Poucas curvas fechadas';
let ghost = null;   // ponto do mapa que acompanha o gráfico de altitude
function details(r) {
  // etiquetas: primeiro o que a estrada tem de bom, depois o que pede atenção
  const good = r.trip ? [] : [r.loop && 'Circuito', ...Object.keys(KINDS).filter(k => KINDS[k][2](r) && !(k === 'agua' && KINDS.mar[2](r))).map(k => k === 'larga' ? 'Estrada larga' : KINDS[k][0])].filter(Boolean), care = [];
  if (!r.trip && !KINDS.sinuosa[2](r) && !KINDS.intensa[2](r)) good.push(curviness(r.ratio));
  if (r.loop) good.push(`Sentido ${r.clockwise ? 'horário' : 'anti-horário'}`);
  const wide = r.wide ?? 1 - .8 * (r.narrow || 0);
  if (!r.trip && wide < .4) care.push('Pode ser estreita');
  if (!r.loop && r.oneway) care.push('Tem mão única');
  if (r.repeated > .05) care.push(r.repeated > .45 ? 'Ida e volta pela mesma estrada' : `Repete ${Math.round(r.repeated * 100)}% do caminho`);
  if (r.trip) { good.push('Roadtrip', ...r.ring ? ['Volta ao início'] : []); if (r.motorway > .05) care.push(`${Math.round(r.motorway * 100)}% em via rápida`); }
  if (r.known < .5) care.push('Piso não confirmado');
  if (r.urban > .1) care.push(`${Math.round(r.urban * 100)}% em povoação`);
  const d = document.createElement('div');
  const four = r.trip ? [['~' + Math.round(minutesOf(r) / 60) + ' h', 'Ao volante'], [Math.round(r.len / 1000) + ' km', 'Extensão'], [thou(r.up) + ' m', 'Subida'], [thou(r.top) + ' m', 'Ponto alto']] : [[r.loop ? duration(r.minutes) : '~' + duration(minutesOf(r)), 'Tempo'], [km(r.len) + ' km', 'Extensão'], r.profile && [r.up + r.down + ' m', 'Desnível'], [r.views || 0, r.views === 1 ? 'Mirante' : 'Mirantes']].filter(Boolean);
  // o que os sites dizem abre o parágrafo, e a descrição medida continua dali
  const told = r.say || (r.fame ? r.fame + '.' : '');
  const story = [r.loop ? esc(through(r)) + '.' : '', esc([told, r.trip ? r.note : Story.tell(r)].filter(Boolean).join(' ')),
    r.travel && (!me || origin?.at) ? `Começa perto de ${esc(r.place || 'lá')}: uns ${duration(r.travel)} para chegar e o mesmo para voltar.` : ''].filter(Boolean).map(t => t.replace(/\.\.$/, '.'));
  const views = shots(r), rise = chart(r), warn = r.alert || extra(r).alert;
  d.innerHTML = `${bento(r, views)}
    <div class="top"><div>${plate(r)}<h1>${esc(place(r))}</h1></div>${medal(r, true)}<p class="reach">${reach(r)}</p></div>
    <dl class="four">${four.map(([v, k]) => `<div><dt>${k}</dt><dd>${String(v).replace(/ ?([a-z]+)/g, ' <small>$1</small>')}</dd></div>`).join('')}</dl>
    ${story.length ? `<section class="story"><h2>Sobre a rota</h2>${story.map(t => `<p>${t}</p>`).join('')}</section>` : ''}
    ${warn ? `<p class="alert" role="note"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.500 20h19ZM12 10v4.500m0 2.800v.2"/></svg><span>${esc(warn[0])} <a href="${esc(warn[1])}" target="_blank" rel="noopener">Ver a notícia</a></span></p>` : ''}
    ${r.trip ? stages(r) : ''}
    ${films(r)}
    ${r.cites ? `<section class="sites"><h2>Recomendada por</h2>${row(fromSites(r))}<p>${[...r.cites, ...(extra(r).more || []).filter(m => !r.cites.some(c => c[0] === m[0]))].map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join(', ')}</p></section>` : ''}
    <ul class="traits" aria-label="Características">${good.map(t => `<li>${esc(t)}</li>`).join('')}${care.map(t => `<li class="care"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.500 20h19ZM12 10v4.500m0 2.800v.2"/></svg><span class="sr">Atenção: </span>${esc(t)}</li>`).join('')}</ul>
    ${flies(r) ? aloft(r) : ''}
    ${rise ? `<section><h2>Altitude</h2>${rise}</section>` : ''}
    ${r.loop ? '' : '<section class="rate" role="group" aria-label="Sua avaliação"></section>'}
    <section class="notes"><h2>Entenda os dados</h2><dl>${explain(r, views, story.length).map(([t, x]) => `<div><dt>${t}</dt><dd>${x}</dd></div>`).join('')}</dl></section>`;
  if (!r.loop) rate(d.querySelector('.rate'), r);
  d.querySelectorAll('.film').forEach(b => { b.onclick = () => play(b); });
  d.querySelectorAll('.bento button').forEach((b, i, all) => { b.onclick = () => Gallery.open(views, i, n => all[Math.min(n, all.length - 1)]); if (i) watchShot(b.querySelector('img'), views[i].backup); });
  if (flies(r)) d.querySelector('.aloft .go').onclick = () => takeOff(r);
  const tap = d.querySelector('button.score'); if (tap) tap.onclick = () => reveal($('detail').querySelector('.notes dl>div'));
  d.querySelector('.reach').onclick = e => { if (e.target.closest('button')) locate(report); };
  watchPhoto(d, r);
  explore(d, r);
  return d.children;
}
// Tocar nos pontos leva até a explicação deles e a acende. O alvo é refeito a cada quadro, porque a folha ainda está subindo
let roll = 0;
function reveal(el) {
  const b = $('body'), from = b.scrollTop, t0 = performance.now(), fast = still(), time = fast ? 0 : 750;
  if (!wide.matches && level !== 'full') sheet('full');
  cancelAnimationFrame(roll); el.classList.remove('lit');
  const step = now => {
    const k = time ? Math.min(1, Math.max(0, now - t0) / time) : 1, e = k < .5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2, at = el.getBoundingClientRect(), box = b.getBoundingClientRect();
    const to = Math.max(0, Math.min(b.scrollHeight - b.clientHeight, b.scrollTop + at.top - box.top - (box.height - at.height) / 2));
    b.scrollTop = from + (to - from) * e;
    if (k < 1) roll = requestAnimationFrame(step); else { el.classList.add('lit'); el.tabIndex = -1; el.focus({ preventScroll: true, focusVisible: false }); }
  };
  if (fast) setTimeout(() => step(0), reduced.matches ? 400 : 0); else roll = requestAnimationFrame(step);
}
for (const e of ['touchstart', 'wheel']) $('body').addEventListener(e, () => cancelAnimationFrame(roll), { passive: true });   // a mão da pessoa manda
const flies = r => vector && !r.trip;   // centenas de quilômetros não cabem num sobrevoo
// Etapas de uma roadtrip: um dia por linha, cada um com seu trajeto no Google Maps
const stages = r => `<section class="stages"><h2>Etapas</h2><ol>${r.days.map((d, i) => `<li><div><b>Dia ${i + 1}</b><span>${Math.round(d.len / 1000)} km<i> · </i>~${duration(about5(d.minutes))}</span></div><p>${d.stops.map(esc).join(' <i>→</i> ')}</p><a target="_blank" rel="noopener" href="${dayLink(r, i)}" aria-label="Abrir o dia ${i + 1} no Google Maps">Abrir no Google Maps</a></li>`).join('')}</ol></section>`;
// Vídeos: só a capa até a pessoa tocar; aí entra o tocador do YouTube
function films(r) {
  const list = extra(r).videos;
  return list?.length ? `<section class="films"><h2>${list.length > 1 ? 'Vídeos' : 'Vídeo'}</h2><div class="reel">${list.map(v => `<div class="film-box"><button class="film" data-id="${v.id}" aria-label="Ver o vídeo: ${esc(v.title)}"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/${v.id}/hqdefault.jpg"><span>${glyph('play')}</span></button><p>${esc(v.title)}</p><small>${esc(v.by)}, no <a href="https://www.youtube.com/watch?v=${v.id}" target="_blank" rel="noopener">YouTube</a></small></div>`).join('')}</div></section>` : '';
}
function play(b) {
  flight?.pause(); document.querySelectorAll('.film-box iframe').forEach(f => f.remove());   // um por vez
  b.insertAdjacentHTML('afterend', `<iframe src="https://www.youtube-nocookie.com/embed/${b.dataset.id}?autoplay=1&playsinline=1&rel=0" title="${esc(b.getAttribute('aria-label'))}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`);
}
// O que é a nota, de onde vêm as imagens e quem escreveu a descrição, em palavras simples
function explain(r, views, told) {
  const [name, most] = { equilibrio: ['Equilíbrio', 'curvas e vista pesam mais'], curvas: ['Mais curvas', 'as curvas pesam mais'], vista: ['Mais vista', 'a vista pesa quase metade'] }[profile];
  const air = views.some(v => !v.real && mainland(v.c)), space = views.some(v => !v.real && !mainland(v.c)), real = views.some(v => v.real);
  return [
    r.trip ? ['Trajeto', `Calculado de parada em parada, evitando autoestradas, com os nomes que os sites citam. O tempo é só de volante e não conta trânsito.${r.official ? ` As fontes falam em ${r.official} km; aqui a conta deu ${Math.round(r.len / 1000)} km.` : ''} O Google Maps pode escolher outro caminho entre as paradas.`]
    : ['Pontos', `Vão de 0 a 100 e juntam curvas, ritmo, extensão, desnível, vista e largura da estrada. No filtro ${name}, ${most}. Trechos em povoação descontam.`],
    ['Imagens', [real && 'As fotos feitas no chão são de autores que liberaram o uso; toque nelas para ver o nome e a licença.', air && 'Fotos aéreas de 2018, da <a href="https://www.dgterritorio.gov.pt" target="_blank" rel="noopener">Direção-Geral do Território</a>.', space && `Imagens de satélite, com menos detalhe: ${SENTINEL}.`, (air || space) && 'A estrada pode ter mudado desde então.'].filter(Boolean).join(' ')],
    told && !r.trip && ['Descrição', `${r.fame ? 'A primeira frase vem de sites que falam da estrada. O resto foi escrito' : 'Escrita'} automaticamente a partir das medidas da estrada, do mapa e do relevo. Não é o relato de quem passou por lá.`],
    r.url && !r.cites && ['Nome e fama', `Segundo <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.source)}</a>.`],
  ].filter(Boolean);
}
function rate(el, r) {   // refeita sozinha, para não interromper o sobrevoo
  el.innerHTML = `<h2>${mine(r) ? 'Sua avaliação' : 'Já dirigiu essa rota?'}</h2><p>${mine(r) ? 'Toque na mesma estrela para apagar.' : 'Dê de 1 a 5 estrelas. Fica só neste aparelho.'}</p><div class="pick">${[1, 2, 3, 4, 5].map(n => `<button data-star="${n}" aria-pressed="${n === mine(r)}" aria-label="${n} estrela${n > 1 ? 's' : ''}" class="${n <= mine(r) ? 'on' : ''}">★</button>`).join('')}</div>`;
  el.querySelectorAll('[data-star]').forEach(b => b.onclick = () => {   // tocar na mesma estrela apaga a avaliação
    const n = +b.dataset.star, next = { ...stars };
    if (n === mine(r)) delete next[idOf(r)]; else next[idOf(r)] = { n, name: place(r), ref: r.name || '', at: new Date().toISOString().slice(0, 10) };
    if (!store.set('stars', next)) return toast('Não há espaço para guardar a avaliação neste aparelho.');
    stars = next;
    rate(el, r); el.querySelector(`[data-star="${n}"]`).focus({ preventScroll: true, focusVisible: false });
    const old = items.find(i => i.r === r)?.row.querySelector('.title');   // atualiza a linha da lista, que está por baixo
    if (old) { old.parentNode.querySelector('.stars')?.remove(); (old.parentNode.querySelector('.fame') || old).insertAdjacentHTML('afterend', rating(r)); }
  });
}
// ---------- sobrevoo em 3D ----------
const GLYPH = { play: '<path d="M8 5.500v13l10.500-6.500Z" fill="currentColor"/>', pause: '<path d="M8.500 6v12M15.500 6v12" stroke-width="3.600"/>', full: '<path d="M14 4.500h5.500V10M10 19.500H4.500V14M19 5l-6 6M5 19l6-6"/>', small: '<path d="M19.500 10H14V4.500M4.500 14H10v5.500M14.500 9.500 20 4M9.500 14.500 4 20"/>' };
const glyph = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${GLYPH[k]}</svg>`;
function aloft(r) {   // capa: a estrada inteira vista de cima, inclinada
  const la = r.pts.map(p => p[0]), lo = r.pts.map(p => p[1]), c = [(Math.min(...la) + Math.max(...la)) / 2, (Math.min(...lo) + Math.max(...lo)) / 2], k = Math.cos(c[0] * Math.PI / 180) * 111320;
  const m = 1.9 * Math.max((Math.max(...lo) - Math.min(...lo)) * k, (Math.max(...la) - Math.min(...la)) * 111320 * 1.5, 1500), at = p => `${(((p[1] - c[1]) * k / m + .5) * 300).toFixed(1)} ${((.5 * 2 / 3 - (p[0] - c[0]) * 111320 / m) * 300).toFixed(1)}`;
  return `<section class="aloft"><h2>Sobrevoo em 3D</h2><div class="stage"><div class="cover"><img crossorigin="anonymous" loading="lazy" alt="" src="${esc((mainland(c) && m < 6500 ? wms : eox)(c, 720, 480, m))}"${mainland(c) && m < 6500 ? '' : ' class="far"'}><svg viewBox="0 0 300 200" aria-hidden="true"><path d="M${Core.resample(r.pts, Math.max(50, r.len / 200)).map(at).join('L')}"/></svg></div>
    <button class="go">${glyph('play')}<span>Sobrevoar a estrada</span></button></div></section>`;
}
let flight = null, sync = null;   // sync: leva o gráfico de altitude e o ponto do mapa até onde o voo está
function landing() { flight?.end(); flight = null; }
function takeOff(r) {
  landing();
  const stage = $('detail').querySelector('.stage'), sky = $('sky');
  stage.classList.add('live', 'loading');
  stage.insertAdjacentHTML('beforeend', `<div class="flight"><div class="view"></div><p class="wait" role="status">Preparando o voo…</p>
    <div class="deck"><button class="run" aria-label="Pausar">${glyph('pause')}</button><input type="range" min="0" max="1000" value="0" aria-label="Ponto do sobrevoo"><output></output><button class="grow" aria-label="Tela cheia">${glyph('full')}</button></div>
    <small>${r.pts.some(mainland) ? 'DGT 2018 · ' : ''}Sentinel-2, EOX · Terrain Tiles</small></div>`);
  const el = stage.querySelector('.flight'), q = s => el.querySelector(s), slider = q('input');
  const showing = { ready() { stage.classList.remove('loading'); if (still()) this.state(false); else plane.play(); },
    fail() { toast('Não consegui carregar o 3D. Verifique a internet e tente de novo.'); landing(); },
    move(f) { slider.value = f * 1000; slider.style.setProperty('--at', f * 100 + '%'); const t = `km ${km(f * r.len)}`; if (q('output').textContent !== t) { q('output').textContent = t; slider.setAttribute('aria-valuetext', t); } sync?.(f); },
    state(on) { q('.run').innerHTML = glyph(on ? 'pause' : 'play'); q('.run').setAttribute('aria-label', on ? 'Pausar' : 'Continuar'); } };
  let plane;
  try {
    plane = Flight.start(q('.view'), r, { color: getComputedStyle(document.documentElement).getPropertyValue('--hot').trim(), on: showing,
      photos: { far: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg', near: r.pts.some(mainland) && `${WMS}&bbox={bbox-epsg-3857}&width=512&height=512&transparent=true&format=image/vnd.jpeg-png` } });
  } catch { stage.classList.remove('live', 'loading'); el.remove(); return toast('Este aparelho não conseguiu abrir o 3D.'); }
  q('.run').onclick = () => plane.playing ? plane.pause() : plane.play();
  slider.oninput = () => plane.seek(slider.value / 1000);
  const size = big => {
    if (big) { sky.append(el); sky.showModal(); } else { stage.append(el); if (sky.open) sky.close(); }
    q('.grow').innerHTML = glyph(big ? 'small' : 'full'); q('.grow').setAttribute('aria-label', big ? 'Sair da tela cheia' : 'Tela cheia');
    plane.free(big); plane.resize(); if (!still()) el.animate([{ opacity: .2, scale: big ? .94 : 1.04 }, {}], { duration: 380, easing: SPRING });
  };
  q('.grow').onclick = () => size(!sky.open);
  sky.oncancel = e => { e.preventDefault(); size(false); };
  const seen = new IntersectionObserver(([e]) => { if (!e.isIntersecting && !sky.open) plane.pause(); });   // fora da tela, para de gastar bateria
  seen.observe(stage);
  flight = { r, seek: f => plane.seek(f), pause: () => plane.pause(), plane, end() { seen.disconnect(); if (sky.open) sky.close(); plane.remove(); el.remove(); stage.classList.remove('live', 'loading'); } };
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flight?.pause(); });
// Quanto falta até o início: estimado pela linha reta, no aparelho, sem mandar a posição a ninguém
function reach(r) {
  const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.500S5 15.300 5 9.700a7 7 0 0 1 14 0c0 5.600-7 11.800-7 11.800Z"/><circle cx="12" cy="9.700" r="2.300"/></svg>';
  if (!me) return gps ? `<button>${icon}<span>Ver a distância até você</span></button>` : '';
  const m = toStart(r, me);
  return icon + `<span>${m < 700 ? 'A menos de 1 km de você' : byRoad(m, me, r.pts[0]) ? `A ~${Math.round(Catalog.roadKm(m))} km de você<i> · </i>${duration(about5(Catalog.roadMin(m)))}` : `A ${Math.round(m / 1000)} km de você, em linha reta`}</span>`;
}
// Botões do topo e ação principal: ficam fora da rolagem, sempre à vista
function frame() {
  const r = open; $('bar').hidden = $('cta').hidden = !r; $('find').hidden = $('filters').hidden = $('tabs').hidden = !!r && !wide.matches;
  document.body.classList.toggle('page', !!r && paged()); $('name').textContent = r ? place(r) : '';
  if (!r) return;
  const on = saved.some(x => idOf(x) === idOf(r)); $('save').setAttribute('aria-pressed', on);
  $('save').title = 'Salvar'; $('save').setAttribute('aria-label', 'Salvar');
  $('cta').innerHTML = mapsUrls(r).map((u, i, all) => `<a class="btn primary" target="_blank" rel="noopener" href="${u}">${all.length > 1 ? `Google Maps, parte ${i + 1} de ${all.length}` : r.trip ? 'Dirigir o dia 1 no Google Maps' : r.loop ? 'Dirigir com o Google Maps' : 'Ir até lá com o Google Maps'}</a>`).join('');
}
$('back').onclick = () => closeDetail();
$('save').onclick = () => {
  const r = open, on = saved.some(x => idOf(x) === idOf(r)), next = on ? saved.filter(x => idOf(x) !== idOf(r)) : [r, ...saved];
  if (!store.set('saved', next.map(x => x.trip ? { trip: x.trip } : x))) return toast('Não há espaço para salvar neste aparelho.');
  saved = next; toast(on ? 'Removida das salvas' : 'Salva neste aparelho');
  if (showSaved && on) return closeDetail();
  frame();
  if (!on) { $('save').classList.remove('beat'); void $('save').offsetWidth; $('save').classList.add('beat'); }
};
$('gpx').onclick = () => gpx(open);
$('share').onclick = async () => {
  const r = open, known = Catalog.all().some(x => x.pts === r.pts || idOf(x) === idOf(r)), s = r.pts[0];
  // só as estradas do catálogo podem ser reabertas pelo endereço; as outras vão como trajeto do Google Maps
  const url = r.trip ? `${location.origin}${location.pathname}?viagem=${r.trip}` : known ? `${location.origin}${location.pathname}?rota=${s[0].toFixed(4)},${s[1].toFixed(4)},${Math.round(r.len)}` : mapsUrls(r)[0];
  const title = `${place(r)}: ${km(r.len)} km, ${r.trip ? daysOf(r) : Core.score(r, profile) + ' pontos'} no Curvas`;
  if (navigator.share) { try { await navigator.share({ title, text: title, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(`${title}\n${url}`); toast('Link copiado'); } catch { toast('Não foi possível compartilhar aqui.'); }
};
let fading;
function toast(t, ms = 2600) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(fading); fading = setTimeout(() => { $('toast').hidden = true; }, ms); }
$('panel').addEventListener('scroll', () => { $('panel').scrollTop = 0; });   // a folha nunca rola por dentro: deslocaria busca e menu
$('body').addEventListener('scroll', () => $('panel').classList.toggle('scrolled', $('body').scrollTop > 4), { passive: true });
function linked() {   // ?rota=lat,lon,metros: estrada que alguém compartilhou
  const trip = trips.find(t => t.trip === new URLSearchParams(location.search).get('viagem'));
  if (trip) { history.replaceState(null, '', location.pathname + (fake ? `?pos=${fake}` : '')); setMode('trip'); pick(trip); return true; }
  const [a, b, m] = new URLSearchParams(location.search).get('rota')?.split(',').map(Number) || [];
  if (![a, b, m].every(Number.isFinite)) return false;
  const off = r => Core.dist(r.pts[0], [a, b]) + Math.abs(r.len - m) / 4, r = Catalog.all().reduce((x, y) => x && off(x) <= off(y) ? x : y, null);
  history.replaceState(null, '', location.pathname + (fake ? `?pos=${fake}` : ''));   // recarregar volta ao normal
  if (!r || off(r) > 1500) { toast('Não encontrei a estrada desse link.'); return false; }
  fly(r.pts[r.pts.length >> 1].slice(0, 2), 11, { jump: true }); roam();
  pinned = roads.find(x => x.pts === r.pts) || r; pick(pinned); return true;
}
function chart(r) {
  const h = r.profile;
  if (!h || h.length < 2) return '';
  const lo = Math.min(...h), hi = Math.max(...h), span = Math.max(hi - lo, 40);
  const pts = h.map((v, i) => `${(i / (h.length - 1) * 300).toFixed(1)},${(68 - (v - lo) / span * 62).toFixed(1)}`).join(' ');
  return `<div class="ground" role="img" aria-label="Mapa da rota"></div><div class="chart"><svg viewBox="0 0 300 76" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,76 ${pts} 300,76" fill="currentColor" fill-opacity=".13" stroke="none"/><polyline points="${pts}" vector-effect="non-scaling-stroke"/></svg><i></i><b></b>
    <input type="range" min="0" max="1000" value="0" aria-label="Altitude ao longo da estrada"></div><p class="read">De ${lo} a ${hi} m. Deslize no gráfico para percorrer a rota.</p>`;
}
// Mapa da seção Altitude: a página cobre o mapa grande, então o ponto do gráfico anda neste. Só é criado quando a seção se aproxima da tela
let plot = null;
function ground(el, r) {
  let m = null, back = [], dot = null, at = r.pts[0];
  const fit = () => { m.invalidateSize({ animate: false }); m.fitBounds(L.latLngBounds(latlng(r)), { padding: [26, 26], maxZoom: 15, animate: false }); };
  const draw = () => { if (m) { back.forEach(l => l.remove()); back = [drawn(), shade(.35)].filter(Boolean).map(l => l.addTo(m)); } };
  const place = p => { at = p; dot?.setLatLng(p.slice(0, 2)); };
  const start = () => {
    m = L.map(el, { zoomControl: false, zoomSnap: .05, dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false });   // parado: o dedo continua rolando a página
    m.attributionControl.setPrefix(false);
    for (const [k, z] of [['base', 200], ['shade', 210], ['names', 220]]) m.createPane(k).style.zIndex = z;
    fit(); draw();
    const pts = latlng(r), line = c => L.polyline(pts, { className: c, interactive: false, smoothFactor: .4 }).addTo(m);
    line('case on'); line('line on');
    for (const p of r.loop ? [pts[0]] : [pts[0], pts[pts.length - 1]]) L.circleMarker(p, { radius: 5, className: 'tip', interactive: false }).addTo(m);
    dot = L.circleMarker(at.slice(0, 2), GHOST).addTo(m); size.observe(el);
  };
  const size = new ResizeObserver(() => { if (el.offsetWidth) fit(); });
  const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) { near.disconnect(); start(); } }, { root: $('body'), rootMargin: '400px 0px' });
  near.observe(el);
  plot = { place, draw, end() { near.disconnect(); size.disconnect(); m?.remove(); m = null; plot = null; } };
}
const GHOST = { radius: 8, className: 'ghost', color: '#fff', weight: 3, fillColor: '#15201c', fillOpacity: 1, interactive: false };
function explore(d, r) {
  const input = d.querySelector('.chart input'); sync = null;
  if (!input) return;
  const line = Core.resample(r.pts, 100), h = r.profile, lo = Math.min(...h), span = Math.max(Math.max(...h) - lo, 40);
  const chart = d.querySelector('.chart'), bar = chart.querySelector('i'), knob = chart.querySelector('b'), read = d.querySelector('.read');
  ground(d.querySelector('.ground'), r);
  const point = f => {   // a marca do gráfico e o ponto do mapa da seção
    const x = f * (h.length - 1), a = Math.floor(x), v = h[a] + ((h[a + 1] ?? h[a]) - h[a]) * (x - a);
    bar.style.left = knob.style.left = f * 100 + '%'; knob.style.top = 68 - (v - lo) / span * 62 + 'px';
    const p = line[Math.round(f * (line.length - 1))]; plot?.place(p); return p;
  };
  const show = f => {
    const p = point(f), t = `${h[Math.round(f * (h.length - 1))]} m de altitude, no km ${km(f * r.len)}`;
    read.textContent = t; input.setAttribute('aria-valuetext', t);
    ghost ||= L.circleMarker(p, GHOST);
    ghost.setLatLng(p.slice(0, 2)).addTo(map).bringToFront();
  };
  point(0);
  sync = f => { input.value = f * 1000; show(f); };
  const lead = f => { if (flight?.plane.begun) { flight.pause(); flight.seek(f); } else show(f); };   // com o 3D aberto, o gráfico conduz o voo
  input.oninput = () => lead(input.value / 1000);   // teclado e leitor de tela
  // dedo e mouse: qualquer ponto do gráfico serve. O controle nativo do iPhone só responde se o dedo pegar o marcador
  const to = e => { const b = chart.getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)); input.value = f * 1000; return f; };
  let held = null;   // { x, y, on }: com o dedo, só depois que o gesto se mostra horizontal; na vertical é rolagem
  chart.onpointerdown = e => { if (e.button) return; held = { x: e.clientX, y: e.clientY, on: e.pointerType === 'mouse' }; chart.setPointerCapture(e.pointerId); if (held.on) lead(to(e)); };
  chart.onpointermove = e => {
    if (!held) { if (e.pointerType === 'mouse' && !flight?.plane.begun) show(to(e)); return; }
    const dx = Math.abs(e.clientX - held.x), dy = Math.abs(e.clientY - held.y);
    held.on ||= dx > 4 && dx > dy; if (held.on) lead(to(e));
  };
  chart.onpointerup = e => { if (held && (held.on || Math.abs(e.clientY - held.y) < 8)) lead(to(e)); held = null; };   // toque simples leva o ponto até ali
  chart.onpointercancel = () => { held = null; };
}
const duration = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
// Sem origem, o Maps parte de onde a pessoa está. O app aceita 9 paradas; o Maps no navegador do celular, só 3.
const coord = p => p.slice(0, 2).map(x => x.toFixed(6)).join(',');
const mapsLink = (stops, end) => 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + coord(end) +
  (stops.length ? '&waypoints=' + encodeURIComponent(stops.map(coord).join('|')) : '');
// Um dia de roadtrip: as paradas do dia e, entre elas, pontos do traçado, para o Google seguir a mesma estrada
function dayLink(r, i) {
  const d = r.days[i], pts = r.pts.slice(d.from, d.to + 1), line = Core.resample(pts, 200), n = 9;
  return mapsLink(Array.from({ length: n }, (_, k) => line[Math.round(k / n * (line.length - 1))]), line[line.length - 1]);
}
function mapsUrls(r) {
  if (r.trip) return [dayLink(r, 0)];
  if (r.loop) {
    const all = [...r.nav.stops, r.nav.end], out = [];
    for (let i = 0; i < all.length; i += 10) { const part = all.slice(i, i + 10); out.push(mapsLink(part.slice(0, -1), part[part.length - 1])); }
    return out;
  }
  let p = r.pts;
  if (me && !r.oneway && Core.dist(me, p[p.length - 1]) < Core.dist(me, p[0])) p = p.slice().reverse();
  const line = Core.resample(p, 100), at = f => line[Math.round(f * (line.length - 1))];
  // numa marginal o caminho mais rápido foge para o interior: mais pontos para o Google seguir junto ao mar
  const n = KINDS.mar[2](r) ? Math.min(9, Math.max(3, Math.round(r.len / 2000))) : 3;
  return [mapsLink(Array.from({ length: n }, (_, i) => at(i / n)), at(1))];
}
async function gpx(r) {
  const name = place(r) === r.name || !r.name ? place(r) : `${r.name} ${place(r)}`, file = name.replace(/[^\p{L}\p{N}]+/gu, '-') + '.gpx';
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
  const line = open && $('detail').querySelector('.reach'); if (line) line.innerHTML = reach(open);
}
const geoError = e => say(!isSecureContext ? 'O navegador só libera o GPS em páginas https. Leve o mapa até a zona e toque em Buscar nesta área.'
  : e?.code === 1 ? 'O acesso à localização está bloqueado. Libere nos ajustes do navegador ou use Buscar nesta área.'
  : 'Não consegui achar sua posição. Tente de novo ou use Buscar nesta área.');

// ?pos=lat,lon no endereço simula a posição, para testar sem GPS
const fake = new URLSearchParams(location.search).get('pos')?.split(',').map(Number);
const gps = fake?.length === 2 && fake.every(isFinite) ? {
  getCurrentPosition: ok => ok({ coords: { latitude: fake[0], longitude: fake[1] } }),
  watchPosition: ok => { gps.getCurrentPosition(ok); return 0; }, clearWatch() {},
} : isSecureContext && navigator.geolocation;
function locate(then, fail) {
  if (!gps) { fail?.(); return geoError(); }
  say('Procurando sua posição…'); busy(true);
  gps.getCurrentPosition(p => {
    busy(false); showMe(p); then(me);
  }, e => { busy(false); geoError(e); fail?.(); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}
// ---------- filtros e busca ----------
let touring = false;   // no modo Roadtrips a lista são as viagens, não o que está no mapa
let origin = null, hours = 0, radius = store.get('distance', 0);   // de onde partiu a última busca: a posição { me }, um lugar { at } ou uma área do mapa { box, c }
// Roadtrips: percursos de vários dias, já traçados (roadtrips.json, feito por backend/viagens.py)
let trips = [];
const TRIPSORT = ['nota', 'perto', 'longo', 'curto', 'desnivel'], nameOf = k => k === 'nota' && touring && !showSaved ? 'Mais conhecidas' : k === 'perto' && origin?.at ? 'Mais perto do lugar buscado' : SORTS[k][0];
function tour(list = trips) {
  roads = list; roaming = false; active = open = pinned = null; showSaved = false; limit = PAGE; $('here').hidden = true;
  if (!TRIPSORT.includes(sort)) sort = 'nota';
  labels(); ring(); render(); $('body').scrollTop = 0; sheet('half');
  if (trips.length) fit(trips); else say('Não consegui carregar as roadtrips. Verifique a internet e abra o app de novo.');
}
function setMode(v) {
  const from = touring || roads[0]?.loop; touring = v === 'trip'; hours = touring ? 0 : v; labels(); ring();
  if (touring) return tour();
  if (hours) return go();
  if (!from) return;
  sort = SORTS[store.get('sort')] ? store.get('sort') : 'nota';
  if (canRoam()) { roads = []; return roam(); }
  if (radius) return go();
  roads = []; whole(); if (canRoam()) roam(); else render();
}
// Busca livre: sem limite de distância, dentro do catálogo, a lista é o que está visível no mapa
let roaming = false;
const canRoam = () => !hours && !touring && !radius && !showSaved && watch === null && Catalog.touches(...visible().box);
function roam() {
  const from = origin?.at || me;
  roads = Catalog.within(...visible().box).map(r => from ? { ...r, away: Catalog.away(r, from) } : r);
  roaming = true; active = open = pinned = null; limit = PAGE; $('here').hidden = true;
  render(); $('body').scrollTop = 0;
}
const COUNTRY = [{ pts: [[36.95, -9.5], [42.15, -6.2]] }];
const whole = jump => { sheet(wide.matches ? 'half' : 'bar'); const snap = map.options.zoomSnap; map.options.zoomSnap = .05; fit(COUNTRY, jump); map.options.zoomSnap = snap; };   // o país preenche o espaço livre
$('all').onclick = () => { forget(); whole(); roam(); };
function abroad() {   // saiu da área analisada: a lista de lá não vale aqui
  roads = []; active = pinned = null; render(); $('here').hidden = false;
  say('Aqui as estradas ainda não estão analisadas. Aproxime o mapa e toque em Buscar nesta área.');
}
let pause;
map.on('moveend', () => {
  if (moving || open) return;
  clearTimeout(pause); pause = setTimeout(() => { if (!open && canRoam()) roam(); else if (roaming && !hours && !showSaved && watch === null) abroad(); }, 200);
});
map.on('moveend', () => { if (!aim) moving = false; });   // por último: os de cima ainda precisam saber quem moveu
function go() {
  roaming = false; if (touring) return tour();
  if (!origin && canRoam()) return roam();
  if (origin?.at) return hours ? circle(origin.at, hours) : searchNear(origin.at);
  if (origin?.box) return hours ? circle(origin.c, hours) : inArea(origin);
  origin = { me: true };
  locate(p => hours ? circle(p, hours) : searchNear(p));
}
async function inArea({ box: [s, w, n, e], c }) {
  await catalog;
  if (Catalog.covers(c)) return run('Procurando estradas…', NONE, async () => Catalog.within(s, w, n, e));
  if (Core.dist([s, w], [n, e]) > 75000) return say('O mapa mostra uma área grande demais. Aproxime um pouco e busque de novo.');
  // pelo menos 20 km de lado, para não cortar as estradas na borda da tela
  const dy = Math.max(10 / 111.2, (n - s) / 2), dx = Math.max(10 / 111.2 / Math.cos(c[0] * Math.PI / 180), (e - w) / 2);
  search([c[0] - dy, c[1] - dx, c[0] + dy, c[1] + dx]);
}
$('me').onclick = () => locate(p => { center(p, canRoam() ? 11 : 13); if (canRoam()) roam(); else { $('here').hidden = false; report(); } });
$('near').onclick = () => { forget(); origin = { me: true }; go(); };
$('here').onclick = () => { forget(); if (radius) { radius = 0; store.set('distance', 0); labels(); ring(); } origin = visible(); go(); };
$('zin').onclick = () => { grabMap(); map.zoomIn(); }; $('zout').onclick = () => { grabMap(); map.zoomOut(); };
const center = (p, zoom, jump) => frameTo([p, p], zoom, jump);

// Campo de busca: estradas já conhecidas, número de estrada e lugares (Photon, do komoot)
const q = $('q'), plainText = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const REF = /^([a-z]{1,3})[ -]?(\d{1,4}(?:-\d+)?)$/i, squash = t => plainText(t).replace(/[ -]/g, '');
// A mesma estrada aparece como N, EN, ER ou R: muitas nacionais viraram regionais e o povo continua a dizer N
const alike = t => squash(t).replace(/^(en|er|r)(?=\d)/, 'n').replace(/^em(?=\d)/, 'm');
let pin = null, hits = [], spot = -1, typing = 0;
function forget() {   // larga o lugar buscado
  pin?.remove(); pin = null; q.value = ''; $('clear').hidden = true; close();
  if (origin?.at) origin = null;
}
function close() { hits = []; spot = -1; $('hits').hidden = true; q.setAttribute('aria-expanded', false); q.removeAttribute('aria-activedescendant'); }
function suggest(list) {
  hits = list; spot = -1;
  $('hits').innerHTML = list.map((h, i) => `<li role="option" id="hit${i}" aria-selected="false"><b>${esc(h.title)}</b>${h.sub ? `<span>${esc(h.sub)}</span>` : ''}</li>`).join('');
  $('hits').hidden = !list.length; q.setAttribute('aria-expanded', list.length > 0); q.removeAttribute('aria-activedescendant');
  [...$('hits').children].forEach((li, i) => { li.onpointerdown = e => e.preventDefault(); li.onclick = () => choose(list[i]); });
}
const NEAR = { title: 'Perto de mim', sub: 'Usar minha posição', run: () => { forget(); origin = { me: true }; go(); } };
function known(text) {
  const t = plainText(text), s = alike(text), seen = new Set(), rank = r => Core.score(r, profile) + (r.nick ? 40 : r.fame ? 20 : 0);   // as famosas primeiro
  const ways = trips.filter(r => REF.test(text) ? r.ref?.split(/ e /).some(x => alike(x) === s) : text.length > 2 && plainText([r.name, r.ref, r.fame, r.also, ...r.days.flatMap(d => d.stops)].join(' ')).includes(t))
    .sort((a, b) => (REF.test(text) ? / e /.test(a.ref) - / e /.test(b.ref) : plainText(b.name).includes(t) - plainText(a.name).includes(t)) || a.rank - b.rank).slice(0, 2).map(r => ({ title: r.name, sub: `Roadtrip de ${daysOf(r)}, ${Math.round(r.len / 1000)} km`, run: () => { forget(); setMode('trip'); pick(r); } }));
  return [...ways, ...[...Catalog.all(), ...roads, ...saved].filter(r => !solo(r) && (r.name || r.from) && (REF.test(text) ? alike(r.name) === s || (r.also || '').split(', ').some(x => alike(x) === s) : text.length > 2 && plainText([r.name, r.nick, r.from, r.to, r.fame, r.also].join(' ')).includes(t)) && !seen.has(idOf(r)) && seen.add(idOf(r)))
    .sort((a, b) => rank(b) - rank(a)).slice(0, 4)
    .map(r => ({ title: r.nick || r.name || place(r), sub: r.nick ? [r.name !== r.nick && r.name, stretch(r)].filter(Boolean).join(', ') : r.name ? place(r) : '', run: () => goTo(r.pts[r.pts.length >> 1].slice(0, 2), r.nick || r.name || place(r), r) }))];
}
async function places(text) {
  const c = map.getCenter(), r = await fetch(`https://photon.komoot.io/api/?limit=8&lat=${c.lat.toFixed(2)}&lon=${c.lng.toFixed(2)}&q=${encodeURIComponent(text)}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error();
  const seen = new Set();
  return (await r.json()).features.filter(f => f.properties.name && !/^(highway|public_transport|railway|boundary)$/.test(f.properties.osm_key)).map(f => {
    const p = f.properties, sub = [...new Set([p.city, p.county, p.state, p.country])].filter(x => x && x !== p.name).slice(-3).join(', ');
    return { title: p.name, sub, run: () => goTo([f.geometry.coordinates[1], f.geometry.coordinates[0]], p.name) };
  }).filter(h => !seen.has(h.title + h.sub) && seen.add(h.title + h.sub)).slice(0, 5);
}
// Estrada pelo número, a mais próxima do meio do mapa. Em Portugal a mesma estrada pode estar como N ou EN
async function byNumber(text) {
  const [, kind, number] = text.trim().match(REF), k = kind.toUpperCase(), c = map.getCenter();
  const same = { N: '(N|EN|R|ER)', EN: '(N|EN|R|ER)', R: '(N|EN|R|ER)', ER: '(N|EN|R|ER)', M: '(M|EM)', EM: '(M|EM)' }[k] || k;
  busy(true); say(`Procurando ${text}…`);
  try {
    const box = [c.lat - 1.2, c.lng - 1.5, c.lat + 1.2, c.lng + 1.5].map(x => x.toFixed(3)).join(',');
    const found = (await overpass(`[out:json][timeout:40][bbox:${box}];way["highway"]["ref"~"^${same}[ -]?${number}$"];out ids center;`)).elements;
    busy(false);
    if (!found.length) return say(`Não encontrei a ${text} num raio de uns 130 km. Leve o mapa até a região e tente de novo.`);
    const best = found.map(w => [w.center.lat, w.center.lon]).sort((a, b) => Core.dist(a, [c.lat, c.lng]) - Core.dist(b, [c.lat, c.lng]))[0];
    goTo(best, text.trim());
  } catch (err) { busy(false); say(err.message); }
}
async function goTo(at, label, road) {
  if (touring) { touring = false; labels(); }
  forget(); q.value = label; $('clear').hidden = false; origin = { at };
  pin = L.marker(at, { keyboard: false, interactive: false, icon: L.divIcon({ className: 'pin', html: '<svg viewBox="0 0 24 32"><path d="M12 31S2 19 2 11.500a10 10 0 0 1 20 0C22 19 12 31 12 31Z"/><circle cx="12" cy="11.500" r="3.500"/></svg>', iconSize: [30, 40], iconAnchor: [15, 39] }) }).addTo(map);
  roads = []; active = open = pinned = null; showSaved = false; render();   // a lista de outro lugar não fica na tela se a busca falhar
  center(at, 11);
  await go();
  if (road && !roads[0]?.loop) { pinned = shown().find(r => idOf(r) === idOf(road)) || road; render(); pick(pinned); }
}
let seek = null, leaving;   // no celular, buscar abre a folha inteira; ao sair ela volta à altura em que estava
function leave() { clearTimeout(leaving); close(); if (!seek) return; const back = seek; seek = null; document.body.classList.remove('seek'); if (!q.value) $('clear').hidden = true; if (!drag) sheet(back); }
function choose(h) { q.blur(); leave(); h.run(); }
q.onfocus = () => {
  clearTimeout(leaving); q.select();
  if (!wide.matches && !seek) { seek = level; document.body.classList.add('seek'); $('clear').hidden = false; sheet('full'); }
  if (!q.value) suggest([NEAR]);
};
q.onblur = () => { leaving = setTimeout(leave, 120); };
window.visualViewport?.addEventListener('resize', () => { if (seek) scrollTo(0, 0); });   // o teclado não empurra a tela
q.oninput = () => {
  const text = q.value.trim(), turn = ++typing; $('clear').hidden = !q.value && !seek;
  if (!text) return suggest([NEAR]);
  const first = known(text);
  if (REF.test(text)) return suggest([...first, { title: text.toUpperCase(), sub: 'Procurar a estrada com esse número', run: () => byNumber(text.toUpperCase()) }]);
  suggest(first);
  if (text.length < 3) return;
  setTimeout(async () => {
    if (turn !== typing) return;
    let more; try { more = await places(text); } catch { more = null; }
    if (turn !== typing || document.activeElement !== q) return;
    suggest([...first, ...(more || [])]);
    if (!hits.length) suggest([{ title: more ? 'Nada encontrado' : 'A busca não respondeu', sub: more ? 'Tente outro nome' : 'Verifique a internet e tente de novo', run() {} }]);
  }, 350);
};
q.onkeydown = e => {
  if (e.key === 'Escape') { close(); if (seek) q.blur(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' || !hits.length) return;
  e.preventDefault(); spot = (spot + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
  [...$('hits').children].forEach((li, i) => li.setAttribute('aria-selected', i === spot)); q.setAttribute('aria-activedescendant', 'hit' + spot);
};
// No celular a busca só abre no toque completo, para dar tempo de o gesto virar arrasto
$('find').onmousedown = e => { if (!wide.matches && document.activeElement !== q) e.preventDefault(); };
$('find').onclick = e => { if (document.activeElement !== q && !e.target.closest('#clear,#hits')) q.focus(); };
$('find').onsubmit = e => { e.preventDefault(); const h = hits[Math.max(0, spot)]; if (h) choose(h); };
$('clear').onpointerdown = e => e.preventDefault();
$('clear').onclick = () => { if (seek && !q.value) return q.blur(); forget(); $('clear').hidden = !seek; q.focus(); suggest([NEAR]); };
$('more').onclick = () => { limit += PAGE; render(); };
let wander = null;   // onde o mapa estava antes de abrir as salvas
function visit(on) {
  if (on === showSaved && !open) return sheet(level === 'bar' ? 'half' : 'bar');   // tocar na seção atual abre e recolhe
  if (on && !showSaved) wander = roaming ? aim ? [aim.c, aim.z] : [map.getCenter(), map.getZoom()] : null;
  showSaved = on; active = open = pinned = null; ghost?.remove(); render(); $('body').scrollTop = 0;
  if (on) { sheet('half'); if (saved.length) fit(shown()); }
  else if (wander) { fly(...wander); wander = null; if (canRoam()) roam(); }
  else if (shown().length) fit(shown());
  else if (canRoam()) roam();
}
$('explore').onclick = () => visit(false);
$('saved').onclick = () => visit(wide.matches ? !showSaved : true);
// ---------- filtros: cada um abre uma gaveta (embaixo, no celular; junto ao botão, no computador) ----------
const drawer = $('drawer'), stuff = drawer.querySelector('.stuff');
const modeOf = () => touring ? 'trip' : hours;
const PICK = {
  mode: { title: 'O que você quer dirigir', now: modeOf, set: setMode, list: [[0, 'Estradas', 'Trechos bons de dirigir, de 3 km para cima'], ['trip', 'Roadtrips', 'Viagens famosas, de 1 a 6 dias'],
    ...[1, 2, 3, 4].map(n => [n, `Circuito de ${n} h`, 'Sai e volta ao mesmo lugar'])] },
  profile: { title: 'O que vale mais pontos', now: () => profile, list: [['equilibrio', 'Equilíbrio', 'Curvas e vista com pesos parecidos'], ['curvas', 'Mais curvas', 'Para quem quer dirigir'], ['vista', 'Mais vista', 'Serra, rio e mar contam mais']],
    set(v) { profile = v; store.set('tab', v); limit = PAGE; labels(); render(); if (!open && !roaming && shown().length) fit(shown()); } },
  sort: { title: 'Ordenar por', now: () => sort, list: () => Object.entries(SORTS).filter(([k]) => !touring || showSaved || TRIPSORT.includes(k)).map(([k, [name]]) => [k, nameOf(k)]),
    set(v) {
      const apply = () => { sort = v; store.set('sort', v); limit = PAGE; pinned = active = null; render(); $('body').scrollTop = 0; };
      if (v !== 'perto' || base()) return apply();
      locate(() => { if (roaming) roam(); apply(); });   // sem posição não há o que medir: pede a localização primeiro
    } },
  kinds: { title: 'Mostrar só rotas com', draw: drawKinds },
  radius: { title: 'Distância até o início', draw: drawRadius },
};
const chip = k => document.querySelector(`[data-pick=${k}]`);
function labels() {
  const text = (k, t, set) => { chip(k).firstElementChild.textContent = t; chip(k).classList.toggle('set', !!set); };
  text('mode', touring ? 'Roadtrips' : hours ? `Circuito de ${hours} h` : 'Estradas', touring || hours);
  text('profile', PICK.profile.list.find(x => x[0] === profile)[1]);
  text('kinds', kinds.length > 1 ? `${kinds.length} tipos` : kinds.length ? KINDS[kinds[0]][0] : 'Tipo', kinds.length);
  text('radius', radius ? `Até ${radius} km` : 'País inteiro', radius);
  chip('profile').hidden = touring; chip('kinds').hidden = chip('radius').hidden = touring || hours > 0;
}
let picking = null, wasOpen = null;   // wasOpen: tocar de novo no mesmo botão fecha
for (const b of document.querySelectorAll('[data-pick]')) {
  b.setAttribute('aria-haspopup', 'dialog');
  b.addEventListener('pointerdown', () => { wasOpen = drawer.matches(':popover-open') ? picking : null; });
  b.addEventListener('click', () => { const again = wasOpen === b.dataset.pick; wasOpen = null; if (!again) openDrawer(b.dataset.pick, b); });
}
function openDrawer(k, from) {
  const p = PICK[k]; picking = k; drawer.dataset.kind = k; drawer.style.translate = '';
  $('drawer-title').textContent = p.title; stuff.replaceChildren(); stuff.scrollTop = 0;
  if (p.draw) p.draw(); else {
    const list = typeof p.list === 'function' ? p.list() : p.list, now = p.now();
    stuff.innerHTML = `<div class="options" role="radiogroup" aria-labelledby="drawer-title">${list.map(([v, name, about], i) => `<button role="radio" aria-checked="${v === now}" data-i="${i}"><span>${name}${about ? `<small>${about}</small>` : ''}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg></button>`).join('')}</div>`;
    const all = [...stuff.querySelectorAll('button')];
    all.forEach((b, i) => { b.onclick = () => { drawer.hidePopover(); if (list[i][0] !== p.now()) p.set(list[i][0]); }; });
    stuff.onkeydown = e => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); all[(all.indexOf(document.activeElement) + d + all.length) % all.length].focus(); } };
  }
  const at = from.getBoundingClientRect(), under = innerHeight - at.bottom > 440;   // no computador, encosta no botão
  drawer.style.setProperty('--x', Math.max(12, Math.min(at.left, innerWidth - 332)) + 'px');
  drawer.style.setProperty('--y0', under ? at.bottom + 8 + 'px' : 'auto'); drawer.style.setProperty('--y1', under ? 'auto' : innerHeight - at.top + 8 + 'px'); drawer.style.setProperty('--from', under ? '0' : '100%');
  drawer.showPopover();
  (stuff.querySelector('[aria-checked=true]') || stuff.querySelector('input,button'))?.focus({ preventScroll: true, focusVisible: false });
}
drawer.addEventListener('toggle', e => { if (e.newState === 'closed' && !drawer.matches(':popover-open')) { picking = null; ring(); if (glimpse) { fly(...glimpse); glimpse = null; } } });
{ // puxar a gaveta para baixo fecha
  let g = null;
  const zone = e => !wide.matches && e.isPrimary && !e.target.closest('input') && (!e.target.closest('.stuff') || stuff.scrollTop <= 0 && stuff.scrollHeight <= stuff.clientHeight + 1);
  drawer.addEventListener('pointerdown', e => { if (zone(e)) g = { y: e.clientY, last: e.clientY, v: 0, on: false }; });
  addEventListener('pointermove', e => {
    if (!g || !e.isPrimary) return;
    const d = e.clientY - g.y; g.v = g.v * .4 + (e.clientY - g.last) * .6; g.last = e.clientY;
    if (!g.on && Math.abs(d) < 8) return;
    if (!g.on) { g.on = true; drawer.classList.add('held'); }
    drawer.style.translate = `0 ${d > 0 ? d : d * .12}px`;
  });
  for (const k of ['pointerup', 'pointercancel']) addEventListener(k, e => {
    if (!g || !e.isPrimary) return;
    const d = e.clientY - g.y, { on, v } = g; g = null; if (!on) return;
    drawer.classList.remove('held'); drawer.style.translate = '';
    drawer.addEventListener('click', swallow, { capture: true, once: true }); setTimeout(() => drawer.removeEventListener('click', swallow, true), 60);
    if (d > 90 || v > 6 && d > 20) drawer.hidePopover();
  });
}
// Tipos: dá para combinar, e a rota precisa ter todos
function drawKinds() {
  stuff.innerHTML = `<div class="options">${Object.entries(KINDS).map(([k, [name, about]]) => `<label><input type="checkbox" value="${k}"${kinds.includes(k) ? ' checked' : ''}><span>${name}<small>${about}</small></span></label>`).join('')}</div><div class="acts"><button class="btn" id="anykind">Limpar</button><button class="btn primary" id="seen"></button></div>`;
  const boxes = [...stuff.querySelectorAll('input')], tally = () => { const n = ranked(profile).length; $('seen').textContent = n ? `Ver ${count(n)}` : 'Nenhuma aqui'; $('anykind').disabled = !kinds.length; };
  boxes.forEach(b => { b.onchange = () => { setKinds(boxes.filter(x => x.checked).map(x => x.value)); tally(); }; });
  $('anykind').onclick = () => { setKinds([]); boxes.forEach(b => { b.checked = false; }); tally(); };
  $('seen').onclick = () => drawer.hidePopover(); tally();
}
function setKinds(list) {
  kinds = list; store.set('kinds', kinds); limit = PAGE;
  labels(); ghost?.remove(); open = active = pinned = null; render(); $('body').scrollTop = 0;
}
// Distância: um controle deslizante, com o país inteiro à parte. O círculo no mapa mostra o alcance antes de aplicar
const STEPS = [10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200];
let reachRing = null, glimpse = null;   // glimpse: onde o mapa estava antes de mostrar o alcance
const crow = km => 1000 * (km / 1.87) ** (1 / .94);   // o inverso de Catalog.roadKm: a linha reta que dá essa distância por estrada
function ring(km = radius) {   // o alcance, desenhado em volta de onde se conta a distância
  const at = base(); reachRing?.remove(); reachRing = null;
  if (km && at && !touring && !hours && !showSaved) reachRing = L.circle(at, { radius: crow(km), className: 'reach-ring', interactive: false }).addTo(map);
}
function drawRadius() {
  let km = radius || store.get('reach', 50);
  const near = STEPS.reduce((b, x, i) => Math.abs(x - km) < Math.abs(STEPS[b] - km) ? i : b, 0);
  stuff.innerHTML = `<p class="big"></p><p class="hint"></p><div class="dial"><input type="range" min="0" max="${STEPS.length - 1}" step="1" value="${near}" aria-label="Distância máxima"><div class="ends"><span>${STEPS[0]} km</span><span>${STEPS[STEPS.length - 1]} km</span></div></div>
    <label class="switch"><span>País inteiro<small>Sem limite: a lista acompanha o que está no mapa</small></span><input type="checkbox" role="switch"${radius ? '' : ' checked'}></label><button class="btn primary" id="seen"></button>`;
  const q = s => stuff.querySelector(s), slide = q('input[type=range]'), all = q('input[type=checkbox]');
  const show = () => {
    km = STEPS[slide.value]; const at = base(), free = all.checked;
    slide.style.setProperty('--at', slide.value / (STEPS.length - 1) * 100 + '%'); slide.setAttribute('aria-valuetext', `${km} km`); stuff.classList.toggle('any', free);
    q('.big').innerHTML = free ? 'País inteiro' : `<b>${km}</b> km`;
    const n = !free && at && Catalog.covers(at) ? Catalog.near(at, km).filter(r => Catalog.roadKm(toStart(r, at)) <= km && kinds.every(k => KINDS[k][2](r))).length : null;
    q('.hint').textContent = free ? 'Mova o controle para limitar a distância' : `por estrada, a partir ${origin?.at ? 'do lugar buscado' : 'da sua posição'}`;
    $('seen').textContent = free ? 'Ver o país inteiro' : n === null ? 'Buscar até aqui' : n ? `Ver ${count(n)}` : 'Nenhuma estrada até aqui'; $('seen').disabled = n === 0;
    ring(free ? 0 : km);
  };
  slide.oninput = () => { all.checked = false; show(); };
  slide.onchange = () => {   // soltou: o mapa abre até o círculo caber acima da gaveta
    if (!reachRing || wide.matches) return;
    if (!glimpse) glimpse = aim ? [aim.c, aim.z] : [map.getCenter(), map.getZoom()];
    const v = map._getBoundsCenterZoom(reachRing.getBounds(), { paddingTopLeft: L.point(16, safeTop() + 16), paddingBottomRight: L.point(16, drawer.offsetHeight + 16), maxZoom: 12 }); fly(v.center, v.zoom);
  }; all.onchange = show; show();
  $('seen').onclick = () => { const v = all.checked ? 0 : km; if (v) { store.set('reach', v); glimpse = null; } drawer.hidePopover(); setRadius(v); };
}
function setRadius(v) {
  const was = radius, changed = v !== was; radius = v; store.set('distance', v); labels(); ring();
  if (!Catalog.size || !changed && !v) return;
  if (canRoam()) { roaming = false; if (origin?.me) origin = null; return roam(); }
  if (!origin?.at) origin = { me: true };   // distância é sempre a partir do lugar buscado ou de onde a pessoa está
  if (origin.at || me) return go();
  locate(() => { ring(); go(); }, () => { radius = was; store.set('distance', was); origin = null; labels(); ring(); });   // sem posição não dá para limitar
}
map.on('dragend zoomend', () => { if (!moving && !touring && watch === null && !canRoam()) $('here').hidden = false; });
labels();

// ---------- camadas, dia e noite ----------
const night = matchMedia('(prefers-color-scheme:dark)');
function paint() {
  const t = store.get('theme', '') || (night.matches ? 'dark' : 'light'), changed = document.documentElement.dataset.theme !== t;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#17191c' : '#ffffff';
  if (changed) { drawMap(); plot?.draw(); }
}
document.querySelectorAll('#menu input').forEach(i => {
  i.checked = i.value === (i.name === 'layer' ? layer : store.get('theme', '') || '');
  i.onchange = () => { if (i.name === 'layer') { layer = i.value; store.set('layer', layer); drawMap(); } else { store.set('theme', i.value); paint(); } };
});
night.addEventListener('change', paint);
paint();

// Modo de acompanhamento: mapa inteiro, centrado na posição, com a tela acesa

const keepAwake = async () => { try { lock = await navigator.wakeLock?.request('screen'); if (watch === null) lock?.release(); } catch { /* sem suporte */ } };
$('follow').onclick = () => {
  const on = watch === null;
  $('follow').setAttribute('aria-pressed', on); $('follow').title = $('follow').querySelector('span').textContent = on ? 'Parar de seguir' : 'Seguir minha posição';
  document.body.classList.toggle('driving', on); if (on) {
    land(); document.documentElement.style.setProperty('--sheet', '0px');
    map.setView(me, 15, { animate: false });
    watch = gps.watchPosition(p => { showMe(p); map.panTo(me); }, () => {}, { enableHighAccuracy: true });
    keepAwake();
  } else { gps.clearWatch(watch); watch = null; lock?.release(); lock = null; sheet(); }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && watch !== null) keepAwake(); });
// Busca, filtros e seções são as mesmas peças: no computador ficam no cabeçalho e ao lado do painel; no celular, dentro da folha
function arrange() {
  if (wide.matches) { $('head').append($('find'), $('tabs')); $('head').after($('filters')); $('bar').after($('sum')); }
  else { $('handle').after($('find'), $('filters')); $('panel').append($('tabs')); $('body').prepend($('sum')); }   // contagem e ordem rolam com a lista
}
arrange();
wide.addEventListener('change', () => { arrange(); frame(); gauge(); if (wide.matches && level === 'bar') level = 'half'; sheet(); });
addEventListener('resize', () => { heal(); map.invalidateSize(); gauge(); sheet(); });
const remeasure = () => { if (heal()) dispatchEvent(new Event('resize')); };   // a faixa do relógio pode chegar depois, sem aviso
remeasure(); for (const t of [100, 400, 1200]) setTimeout(remeasure, t);
addEventListener('scroll', () => { if (scrollY && (seek || lost && !document.activeElement?.matches('input'))) scrollTo(0, 0); });   // a página fica mais alta que o informado, mas não deve rolar
window.visualViewport?.addEventListener('resize', remeasure);   // ao abrir o teclado, o iPhone encurta a página sem disparar o resize dela
addEventListener('pageshow', remeasure); document.addEventListener('visibilitychange', () => { if (!document.hidden) remeasure(); });

if (gps && gps !== navigator.geolocation) { gps.getCurrentPosition(showMe); fly(me, 10, { jump: true }); }
else if (gps) navigator.permissions?.query({ name: 'geolocation' }).then(s => { if (s.state === 'granted') gps.getCurrentPosition(showMe, () => {}, { maximumAge: 300000 }); }).catch(() => {});   // já autorizada: usa sem perguntar nem mexer no mapa
render();
if (roads.length) { $('here').hidden = true; if (radius && shown().length) fit(shown(), true); }
if (!store.get('distance', null) && !roads.length && !(gps && gps !== navigator.geolocation) && firstTime) {   // primeira vez: Portugal inteiro. No app instalado, o tamanho e a faixa do relógio só chegam depois: enquanto ninguém toca, enquadra de novo
  const size = () => `${innerWidth} ${tall()} ${safeTop()}`; let was = size(), idle = true;
  const again = () => { if (idle && was !== size()) { was = size(); whole(true); } };
  whole(true); addEventListener('pointerdown', () => { idle = false; }, { once: true, capture: true });
  addEventListener('resize', again); for (const t of [100, 400, 1200]) setTimeout(again, t);
}
Promise.all([catalog, journeys, spice]).then(() => { if (linked()) return; if (canRoam() && !open && !origin) { if (me) center(me, 9, true); roam(); } else if (!radius && !Catalog.size && shown().length && !roaming && !origin) fit(shown(), true); });
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
