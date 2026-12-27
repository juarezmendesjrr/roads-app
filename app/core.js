// Cálculo das estradas. Sem dependências e sem DOM, para poder ser testado sozinho.
// Um ponto é [lat, lon, sentido, largura, pisoConhecido]:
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

  // Largura estimada: 1 = duas faixas folgadas, 0 = uma só. A medida real quase nunca está no mapa
  const CLASS_WIDTH = { trunk: 1, primary: 1, secondary: .9, tertiary: .6, unclassified: .2 };
  function roadWidth(t) {
    const w = parseFloat(t.width), lanes = parseInt(t.lanes, 10);
    if (w > 0) return Math.min(1, Math.max(0, (w - 3.5) / 2.5));
    if (lanes === 1 && t.oneway !== 'yes') return 0;
    return Math.max(CLASS_WIDTH[t.highway] ?? .5, lanes >= 2 || t.lane_markings === 'yes' ? .85 : 0);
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
    let len = 0, curvy = 0, urban = 0, wide = 0, known = 0, oneway = 0;
    for (let i = 1; i < pts.length; i++) {
      const s = dist(pts[i - 1], pts[i]);
      len += s;
      if (urbanAt(pts[i])) urban += s;
      wide += s * pts[i][3];
      if (pts[i][4]) known += s;
      oneway += s * pts[i][2];
    }
    for (let i = 1; i < pts.length - 1; i++) {
      const seg = (dist(pts[i - 1], pts[i]) + dist(pts[i], pts[i + 1])) / 2;
      if (!urbanAt(pts[i])) curvy += Math.min(seg, 60) * weight(radius(pts[i - 1], pts[i], pts[i + 1]));
    }
    return { len, ratio: curvy / len, urban: urban / len, wide: wide / len, known: known / len, oneway };
  }

  // Ritmo: parte do percurso em sequências de curvas (retas de até LINK metros entre elas, RUN metros ou mais ao todo).
  // Melhor trecho: a maior concentração de curvas em BEST metros seguidos, ou na estrada toda se for menor.
  const LINK = 120, RUN = 800, BEST = 5000;
  function flow(pts, urbanAt) {
    const n = pts.length, at = [0], sum = [0];
    let from = -1, last = -1, linked = 0;
    const close = () => { if (from >= 0 && last - from >= RUN) linked += last - from; from = -1; };
    for (let i = 1; i < n; i++) at.push(at[i - 1] + dist(pts[i - 1], pts[i]));
    for (let i = 1; i < n; i++) {
      let c = 0;
      if (i < n - 1 && !urbanAt(pts[i])) {
        const w = weight(radius(pts[i - 1], pts[i], pts[i + 1]));
        c = Math.min((at[i + 1] - at[i - 1]) / 2, 60) * w;
        if (w > 0) { if (from >= 0 && at[i] - last > LINK) close(); if (from < 0) from = at[i]; last = at[i]; }
      }
      sum.push(sum[i - 1] + c);
    }
    close();
    const len = at[n - 1];
    let peak = sum[n - 1] / len;
    if (len > BEST) for (let i = 0, j = 0; ; i++) {
      while (j < n && at[j] - at[i] < BEST) j++;
      if (j >= n) break;
      peak = Math.max(peak, (sum[j] - sum[i]) / (at[j] - at[i]));
    }
    return { flow: linked / len, peak };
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

  // Mirantes a menos de 600 m, parte do percurso a menos de 350 m de rio ou mar e parte a menos de 600 m do mar
  function sceneryIndex(elements) {
    const views = [], water = [], sea = [];
    for (const e of elements) {
      const t = e.tags || {};
      if (t.tourism === 'viewpoint') views.push([e.lat, e.lon]);
      else if ((t.waterway || t.natural === 'coastline') && e.geometry?.length > 1)
        for (const p of resample(e.geometry.map(g => [g.lat, g.lon]), 150)) { water.push(p); if (t.natural) sea.push(p); }
    }
    const viewsNear = grid(views, 600), waterNear = grid(water, 350), seaNear = grid(sea, 600);
    return pts => {
      const seen = new Set(), steps = resample(pts, 200);
      let wet = 0, shore = 0;
      for (const p of steps) { viewsNear(p).forEach(v => seen.add(v)); if (waterNear(p).length) wet++; if (seaNear(p).length) shore++; }
      return { views: seen.size, water: wet / steps.length, coast: shore / steps.length };
    };
  }
  const scenery = (pts, elements) => sceneryIndex(elements)(pts);

  // O nome vem da povoação mais conhecida por perto: uma vila a 3 km ganha de um lugarejo ao lado
  const near = (p, places, not) => {
    let best = null, bd = 6;
    for (const q of places) {
      if (Math.abs(q[0] - p[0]) > .12 || q[2] === not) continue;
      const d = dist(p, q) / q[3];
      if (d < bd) { bd = d; best = q; }
    }
    return best && { name: best[2], d: bd };
  };
  const ends = (pts, places) => {
    const p = pts[0], q = pts[pts.length - 1];
    let a = near(p, places), b = near(q, places);
    if (a && b && a.name === b.name) {   // a mesma vila nas duas pontas: a ponta mais longe dela usa outro nome
      const a2 = near(p, places, a.name), b2 = near(q, places, b.name);
      if (a.d > b.d && a2) a = a2; else if (b2) b = b2; else if (a2) a = a2;
    }
    return { from: a?.name ?? null, to: b?.name ?? null };
  };
  // Até que distância, em metros, uma povoação serve de referência
  function fame(t) {
    const known = t.wikipedia || t.wikidata || +t.population >= 500;
    return { city: 6000, town: 5000, village: known ? 2600 : 1600 }[t.place] ?? (known ? 900 : 600);
  }
  const town = e => [e.lat, e.lon, (e.tags['name:pt'] || e.tags.name).replace(/ \(.*\)$/, ''), fame(e.tags)];
  // Todas as estradas interessantes de uma resposta da Overpass
  function buildRoads(elements, urbanAt = urbanIndex(elements)) {
    const groups = {}, places = [], sceneryOf = sceneryIndex(elements);
    for (const e of elements) {
      const t = e.tags || {};
      if (e.type === 'node') {
        if (t.place && t.name) places.push(town(e));
      } else if (e.geometry && t.highway && t.junction !== 'roundabout' && t.highway !== 'trunk' && e.geometry.length > 1) {
        const ref = (t.ref || '').split(';')[0].trim(), name = ref || t.name || '';
        const ow = t.oneway === 'yes' ? 1 : t.oneway === '-1' ? -1 : 0;
        const g = groups[name] ??= { name, isRef: !!ref, ways: [] };
        g.ways.push(e.geometry.map(p => [p.lat, p.lon, ow, roadWidth(t), !!t.surface]));
      }
    }
    const roads = [];
    for (const g of Object.values(groups)) {
      for (const line of chain(g.ways, g.isRef ? 80 : 0)) {
        for (let pts of bestStretches(line, urbanAt)) {
          let m = measure(pts, urbanAt);
          if (m.len < MIN_LEN) continue;
          if (m.oneway < -300) { pts = flip(pts); m.oneway = -m.oneway; }
          roads.push({
            name: g.name, pts, ...m, ...flow(pts, urbanAt), oneway: m.oneway > 300, ...sceneryOf(pts),
            ...ends(pts, places),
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
      if (!keep.some(k => k.name === r.name && k.pts.some(p => Math.abs(p[0] - mid[0]) < .001 && dist(p, mid) < 60))) keep.push(r);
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

  // Pesos calibrados em dezembro de 2026 com a N304 (Campeã a Mondim) de referência
  const PROFILES = {
    curvas:     { curve: .38, flow: .12, size: .18, relief: .15, view: .05, wide: .12 },
    equilibrio: { curve: .25, flow: .08, size: .18, relief: .15, view: .24, wide: .10 },
    vista:      { curve: .08, flow: .04, size: .18, relief: .12, view: .48, wide: .10 },
  };
  const cap = x => Math.min(1, Math.max(0, x));
  // Cada critério de 0 a 1. Estradas salvas antes desta versão não têm peak, flow e wide
  function parts(r) {
    const climb = (r.up || 0) + (r.down || 0);
    return {
      curve: cap((r.ratio + (r.peak ?? r.ratio)) / 2 / .95),
      flow: cap((r.flow ?? .3) / .9),
      size: Math.sqrt(cap(r.len / 25000)),
      relief: .5 * cap(climb / (r.len / 1000) / 60) + .5 * cap(climb / 800),
      // à beira-mar a vista é o próprio mar, mesmo sem montanha
      view: cap(Math.max(.6 * cap((r.around || 0) / 500) + .3 * cap(2 * (r.water || 0)), .5 * cap((r.around || 0) / 500) + .7 * (r.coast || 0)) + .1 * Math.min(2, r.views)),
      wide: r.wide ?? 1 - .8 * (r.narrow || 0),
    };
  }
  // Nota absoluta (0 a 100): uma zona plana não ganha 100 só por ser a melhor dali
  function score(r, profile) {
    const w = PROFILES[profile], p = parts(r);
    return Math.round(100 * Object.keys(w).reduce((a, k) => a + w[k] * p[k], 0) * (1 - .5 * r.urban * (1 - .6 * (r.coast || 0))));   // marginal com casas incomoda menos
  }

  return { dist, radius, weight, roadWidth, chain, resample, measure, flow, urbanIndex, scenery, buildRoads, town, ends, dropTwins, addRelief, parts, score, PROFILES };
})();
