// Cálculo das estradas. Sem dependências e sem DOM, para poder ser testado sozinho.
// Um ponto é [lat, lon, sentido, estreita, pisoConhecido]:
//   sentido: 1 = mão única na ordem dos pontos, -1 = contra, 0 = mão dupla.
const Core = (() => {
  const RAD = Math.PI / 180;
  const MIN_LEN = 3000;        // trecho mínimo, em metros
  const BORING = 0.3;          // custo por metro: trechos com menos curva que isso são cortados
  const URBAN_COST = 0.5;      // custo extra por metro dentro de povoação

  function dist(a, b) {
    const x = (b[1] - a[1]) * RAD * Math.cos((a[0] + b[0]) / 2 * RAD), y = (b[0] - a[0]) * RAD;
    return Math.hypot(x, y) * 6371000;
  }
  function radius(a, b, c) {
    const x = dist(a, b), y = dist(b, c), z = dist(a, c), s = (x + y + z) / 2;
    const area = Math.sqrt(Math.max(0, s * (s - x) * (s - y) * (s - z)));
    return area < 1e-6 ? Infinity : x * y * z / (4 * area);
  }
  const weight = r => r < 30 ? 1.3 : r < 60 ? 1.6 : r < 100 ? 1.3 : r < 175 ? 1 : r < 350 ? 0.4 : 0;

  // Índice espacial simples: "há algo a menos de X metros?"
  function grid(points, cell) {
    const lat0 = points.length ? points[0][0] : 0;
    const dy = cell / 111195, dx = dy / Math.cos(lat0 * RAD), m = new Map();
    const id = (i, j) => i + ':' + j;
    for (const p of points) {
      const k = id(Math.floor(p[0] / dy), Math.floor(p[1] / dx));
      m.has(k) ? m.get(k).push(p) : m.set(k, [p]);
    }
    return p => {              // pontos a no máximo `cell` metros de p
      const i = Math.floor(p[0] / dy), j = Math.floor(p[1] / dx), out = [];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
        for (const q of m.get(id(i + a, j + b)) || []) if (dist(p, q) <= cell) out.push(q);
      return out;
    };
  }

  const flip = line => line.slice().reverse().map(p => [p[0], p[1], -p[2] || 0, p[3], p[4]]);
  // Mudança de direção (0 a 180) ao passar de a→b para c→d
  function turn(a, b, c, d) {
    const h = (p, q) => Math.atan2((q[1] - p[1]) * Math.cos(p[0] * RAD), q[0] - p[0]) / RAD;
    const x = Math.abs(h(a, b) - h(c, d)) % 360;
    return x > 180 ? 360 - x : x;
  }
  // Une trechos seguindo sempre a continuação mais reta. `gap` permite saltar rotatórias.
  function chain(ways, gap) {
    const left = ways.slice(), out = [];
    const extend = line => {
      for (;;) {
        const end = line[line.length - 1], prev = line[line.length - 2];
        let best = null;
        left.forEach((w, i) => [0, 1].forEach(rev => {
          const n = w.length, s = rev ? w[n - 1] : w[0], t = rev ? w[n - 2] : w[1];
          if (Math.abs(s[0] - end[0]) > 0.002) return;
          const d = dist(end, s);
          if (d > (gap || 1)) return;
          const ang = turn(prev, end, s, t);
          if (ang > (d > 1 ? 70 : 120)) return;
          const cost = ang + d * 2;
          if (!best || cost < best.cost) best = { i, rev, cost, d };
        }));
        if (!best) return line;
        let w = left.splice(best.i, 1)[0];
        if (best.rev) w = flip(w);
        line = line.concat(best.d > 1 ? w : w.slice(1));
      }
    };
    while (left.length) out.push(extend(flip(extend(left.pop()))));
    return out;
  }

  // Trechos onde vale a pena dirigir: soma máxima de (curvas - tédio), repetida no que sobra.
  function bestStretches(pts, urbanAt) {
    const n = pts.length, val = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      const seg = (dist(pts[i - 1], pts[i]) + dist(pts[i], pts[i + 1])) / 2;
      const c = Math.min(seg, 60) * weight(radius(pts[i - 1], pts[i], pts[i + 1]));
      val[i] = urbanAt(pts[i]) ? -seg * URBAN_COST : c - seg * BORING;
    }
    const out = [];
    (function cut(from, to) {
      if (to - from < 5) return;
      let sum = 0, start = from, best = 0, a = from, b = from;
      for (let i = from; i <= to; i++) {
        if (sum <= 0) { sum = 0; start = i; }
        sum += val[i];
        if (sum > best) { best = sum; a = start; b = i; }
      }
      if (best < 300) return;
      out.push(pts.slice(a, b + 1));
      cut(from, a - 1); cut(b + 1, to);
    })(0, n - 1);
    return out;
  }

  function measure(pts, urbanAt) {
    let len = 0, curvy = 0, urban = 0, narrow = 0, known = 0, oneway = 0;
    for (let i = 1; i < pts.length; i++) {
      const s = dist(pts[i - 1], pts[i]);
      len += s;
      if (urbanAt(pts[i])) urban += s;
      if (pts[i][3]) narrow += s;
      if (pts[i][4]) known += s;
      oneway += s * pts[i][2];
    }
    for (let i = 1; i < pts.length - 1; i++) {
      const seg = (dist(pts[i - 1], pts[i]) + dist(pts[i], pts[i + 1])) / 2;
      if (!urbanAt(pts[i])) curvy += Math.min(seg, 60) * weight(radius(pts[i - 1], pts[i], pts[i + 1]));
    }
    return { len, ratio: curvy / len, urban: urban / len, narrow: narrow / len, known: known / len, oneway };
  }

  // Pontos a cada `step` metros ao longo da linha
  function resample(pts, step) {
    const out = [pts[0]];
    let need = step;
    for (let i = 1; i < pts.length; i++) {
      const s = dist(pts[i - 1], pts[i]);
      let at = need;
      for (; at <= s; at += step) {
        const f = at / s;
        out.push([pts[i - 1][0] + f * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + f * (pts[i][1] - pts[i - 1][1])]);
      }
      need = at - s;
    }
    return out;
  }

  // Povoação: pelo menos 4 ruas residenciais a menos de 250 m
  function urbanIndex(elements) {
    const near = grid(elements.filter(e => e.center).map(e => [e.center.lat, e.center.lon]), 250), memo = new Map();
    return p => {
      if (!memo.has(p)) memo.set(p, near(p).length >= 4);
      return memo.get(p);
    };
  }

  // Mirantes a menos de 600 m e parte do percurso a menos de 350 m de rio ou mar
  function sceneryIndex(elements) {
    const views = [], water = [];
    for (const e of elements) {
      const t = e.tags || {};
      if (t.tourism === 'viewpoint') views.push([e.lat, e.lon]);
      else if ((t.waterway || t.natural === 'coastline') && e.geometry?.length > 1)
        for (const p of resample(e.geometry.map(g => [g.lat, g.lon]), 150)) water.push(p);
    }
    const viewsNear = grid(views, 600), waterNear = grid(water, 350);
    return pts => {
      const seen = new Set(), steps = resample(pts, 200);
      let wet = 0;
      for (const p of steps) { viewsNear(p).forEach(v => seen.add(v)); if (waterNear(p).length) wet++; }
      return { views: seen.size, water: wet / steps.length };
    };
  }
  const scenery = (pts, elements) => sceneryIndex(elements)(pts);

  // Todas as estradas interessantes de uma resposta da Overpass
  function buildRoads(elements, urbanAt = urbanIndex(elements)) {
    const groups = {}, places = [], sceneryOf = sceneryIndex(elements);
    for (const e of elements) {
      const t = e.tags || {};
      if (e.type === 'node') {
        if (t.place && t.name) places.push([e.lat, e.lon, t.name]);
      } else if (e.geometry && t.highway && t.junction !== 'roundabout' && t.highway !== 'trunk' && e.geometry.length > 1) {
        const ref = (t.ref || '').split(';')[0].trim(), name = ref || t.name || '';
        const ow = t.oneway === 'yes' ? 1 : t.oneway === '-1' ? -1 : 0;
        const g = groups[name] ??= { name, isRef: !!ref, ways: [] };
        g.ways.push(e.geometry.map(p => [p.lat, p.lon, ow, t.highway === 'unclassified', !!t.surface]));
      }
    }
    const closest = p => {
      let best = null, bd = 6000;
      for (const q of places) { const d = dist(p, q); if (d < bd) { bd = d; best = q[2]; } }
      return best;
    };
    const roads = [];
    for (const g of Object.values(groups)) {
      for (const line of chain(g.ways, g.isRef ? 80 : 0)) {
        for (let pts of bestStretches(line, urbanAt)) {
          let m = measure(pts, urbanAt);
          if (m.len < MIN_LEN) continue;
          if (m.oneway < -300) { pts = flip(pts); m.oneway = -m.oneway; }
          roads.push({
            name: g.name, pts, ...m, oneway: m.oneway > 300, ...sceneryOf(pts),
            from: closest(pts[0]), to: closest(pts[pts.length - 1]),
          });
        }
      }
    }
    return dropTwins(roads);
  }
  // Pistas separadas da mesma estrada aparecem duas vezes: fica a mais longa
  function dropTwins(roads) {
    const keep = [];
    for (const r of roads.sort((a, b) => b.len - a.len)) {
      const mid = r.pts[r.pts.length >> 1];
      if (!keep.some(k => k.name === r.name && k.pts.some(p => dist(p, mid) < 60))) keep.push(r);
    }
    return keep;
  }

  // Relevo. elevAt(lat, lon) devolve metros ou null.
  function addRelief(r, elevAt) {
    const line = resample(r.pts, 100), raw = line.map(p => elevAt(p[0], p[1]));
    if (raw.some(h => h == null)) return;
    // média móvel de ~500 m: o modelo de terreno é grosso e oscila em encostas
    const h = raw.map((_, i) => {
      const w = raw.slice(Math.max(0, i - 2), i + 3);
      return w.reduce((a, b) => a + b, 0) / w.length;
    });
    let up = 0, down = 0, last = h[0];
    for (const x of h) if (Math.abs(x - last) >= 8) { x > last ? up += x - last : down += last - x; last = x; }
    // Amplitude: quanto o terreno sobe ou desce num raio de 1,5 km
    let around = 0, n = 0;
    for (let i = 0; i < line.length; i += 10) {
      const [la, lo] = line[i], hs = [raw[i]];
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4;
        for (const d of [700, 1500]) {
          const e = elevAt(la + d * Math.cos(a) / 111195, lo + d * Math.sin(a) / 111195 / Math.cos(la * RAD));
          if (e != null) hs.push(e);
        }
      }
      around += Math.max(...hs) - Math.min(...hs); n++;
    }
    Object.assign(r, { profile: h.map(Math.round), up: Math.round(up), down: Math.round(down), around: Math.round(around / n) });
  }

  const PROFILES = {
    curvas:     { curve: .50, size: .25, relief: .20, view: .05 },
    equilibrio: { curve: .35, size: .20, relief: .20, view: .25 },
    vista:      { curve: .15, size: .20, relief: .15, view: .50 },
  };
  // Nota absoluta (0 a 100): uma zona plana não ganha 100 só por ser a melhor dali
  function score(r, profile) {
    const w = PROFILES[profile], cap = x => Math.min(1, Math.max(0, x));
    const parts = {
      curve: cap(r.ratio / 1.0),
      size: Math.sqrt(cap(r.len / 15000)),
      relief: cap(((r.up || 0) + (r.down || 0)) / (r.len / 1000) / 60),
      view: cap(.6 * cap((r.around || 0) / 500) + .3 * cap(2 * (r.water || 0)) + .1 * Math.min(2, r.views)),
    };
    const sum = Object.keys(w).reduce((a, k) => a + w[k] * parts[k], 0);
    return Math.round(100 * sum * (1 - .5 * r.urban) * (1 - .12 * r.narrow));
  }

  return { dist, radius, weight, chain, resample, measure, urbanIndex, scenery, buildRoads, addRelief, score, PROFILES };
})();
