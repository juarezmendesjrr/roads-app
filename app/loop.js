// Rota circular: sai de um ponto, encadeia as melhores estradas e volta, no tempo pedido.
// Sem DOM, como core.js.
const Loop = (() => {
  const SPEED = { trunk: 80, primary: 65, secondary: 58, tertiary: 50, unclassified: 40 }; // km/h, estimativa
  const REUSED = [6, 2];       // quanto custa repetir um trecho; o segundo valor é para rotas que passam do tempo

  // Malha: nós são cruzamentos e pontas; arestas são os pedaços de estrada entre eles
  function buildGraph(elements, urbanAt) {
    const key = p => p.lat + ',' + p.lon, uses = new Map(), nodes = [], ids = new Map(), edges = [], out = [];
    const ways = elements.filter(e => e.geometry && SPEED[e.tags?.highway] && e.geometry.length > 1);
    for (const w of ways) w.geometry.forEach((p, i, g) => {
      const k = key(p); uses.set(k, (uses.get(k) || 0) + (i === 0 || i === g.length - 1 ? 2 : 1));
    });
    const node = p => {
      const k = key(p);
      if (!ids.has(k)) { ids.set(k, nodes.length); nodes.push([p.lat, p.lon]); out.push([]); }
      return ids.get(k);
    };
    for (const w of ways) {
      const t = w.tags, g = w.geometry, ring = t.junction === 'roundabout';
      const dir = ring || t.oneway === 'yes' ? 1 : t.oneway === '-1' ? -1 : 0;
      for (let a = 0, b = 1; b < g.length; b++) {
        if (uses.get(key(g[b])) < 2) continue;
        const pts = g.slice(a, b + 1).map(p => [p.lat, p.lon, 0, Core.roadWidth(t), !!t.surface]);
        const from = node(g[a]), to = node(g[b]), m = Core.measure(pts, urbanAt);
        a = b;
        if (from === to || !(m.len > 0)) continue;
        const bend = ring ? 0 : Math.min(1, m.ratio);
        const kmh = m.urban > .5 ? 35 : SPEED[t.highway] * (1 - .35 * bend);
        const time = m.len / kmh * 3.6;
        const e = {
          id: edges.length, from, to, pts, len: m.len, time, fun: ring ? 0 : m.ratio * m.len,
          cost: time * (1.6 - 1.1 * bend) * (t.highway === 'trunk' ? 1.6 : t.highway === 'unclassified' ? 1.1 : 1),
          ref: (t.ref || '').split(';')[0].trim() || t.name || '',
        };
        edges.push(e);
        if (dir >= 0) out[from].push([e, to]);
        if (dir <= 0) out[to].push([e, from]);
      }
    }
    return { nodes, edges, out };
  }

  // Dijkstra. `weigh(e)` é o custo da aresta; para ao chegar em `target`, se houver.
  function explore(g, start, weigh, target = -1, inside = null) {
    const n = g.nodes.length, cost = new Float64Array(n).fill(Infinity), via = new Array(n).fill(null), prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n), order = [], heap = [[0, start]];
    cost[start] = 0;
    while (heap.length) {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
          if (heap[c][0] >= last[0]) break;
          heap[i] = heap[c]; i = c;
        }
        heap[i] = last;
      }
      const u = top[1];
      if (done[u]) continue;
      done[u] = 1; order.push(u);
      if (u === target) break;
      for (const [e, v] of g.out[u]) {
        if (inside && !inside[v]) continue;
        const c = cost[u] + weigh(e);
        if (c >= cost[v]) continue;
        cost[v] = c; via[v] = e; prev[v] = u;
        let i = heap.length;
        const item = [c, v];
        heap.push(item);
        while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= c) break; heap[i] = heap[p]; i = p; }
        heap[i] = item;
      }
    }
    return { cost, via, prev, order };
  }
  function trace(tree, start, end) {
    if (end !== start && tree.prev[end] < 0) return null;
    const steps = [];
    for (let v = end; v !== start; v = tree.prev[v]) steps.push([tree.via[v], tree.prev[v], v]);
    return steps.reverse();
  }

  function nearest(g, p, ok) {
    let best = -1, bd = Infinity;
    g.nodes.forEach((q, i) => { if (ok(i)) { const d = Core.dist(p, q); if (d < bd) { bd = d; best = i; } } });
    return { node: best, d: bd };
  }
  // Nós da maior parte conectada: evita partir de uma ruela isolada
  function mainland(g) {
    const near = g.nodes.map(() => []), group = new Int32Array(g.nodes.length).fill(-1), sizes = [];
    for (const e of g.edges) { near[e.from].push(e.to); near[e.to].push(e.from); }
    g.nodes.forEach((_, s) => {
      if (group[s] >= 0) return;
      const id = sizes.length, stack = [s]; let n = 0;
      group[s] = id;
      while (stack.length) { const u = stack.pop(); n++; for (const v of near[u]) if (group[v] < 0) { group[v] = id; stack.push(v); } }
      sizes.push(n);
    });
    const big = sizes.indexOf(Math.max(...sizes));
    return i => group[i] === big;
  }

  // Paradas para o navegador seguir este traçado: só onde o caminho mais rápido se desviaria dele
  function viaPoints(g, steps) {
    const at = [];
    for (let i = 0; i < steps.length;) {
      const tree = explore(g, steps[i][1], e => e.time);
      let k = i;
      while (k < steps.length && tree.via[steps[k][2]] === steps[k][0] && tree.prev[steps[k][2]] === steps[k][1]) k++;
      if (k >= steps.length) break;
      at.push(k);
      i = k + 1;
    }
    // O navegador estima tempos de outro jeito: reforça os intervalos longos, até 8 paradas
    const pos = [0];
    for (const [e] of steps) pos.push(pos[pos.length - 1] + e.len);
    while (at.length < 8) {
      const ends = [-1, ...at, steps.length];
      let wide = 6000, a = 0, b = 0;
      for (let i = 1; i < ends.length; i++) {
        const d = pos[ends[i]] - pos[ends[i - 1] + 1];
        if (d > wide) { wide = d; a = ends[i - 1] + 1; b = ends[i]; }
      }
      if (!b) break;
      const mid = (pos[a] + pos[b]) / 2;
      let k = a;
      while (k < b - 1 && pos[k + 1] < mid) k++;
      if (at.includes(k)) break;
      at.push(k); at.sort((x, y) => x - y);
    }
    return at.map(k => {
      const p = steps[k][0].pts, m = p.length >> 1;
      return p.length > 2 ? [p[m][0], p[m][1]] : [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];
    });
  }

  function assemble(g, steps, urbanAt) {
    const pts = [], used = new Set(), refs = new Map();
    let time = 0, len = 0, repeated = 0;
    for (const [e, from] of steps) {
      const line = e.from === from ? e.pts : e.pts.slice().reverse();
      for (const p of pts.length ? line.slice(1) : line) pts.push(p);
      time += e.time; len += e.len;
      used.has(e.id) ? repeated += e.len : used.add(e.id);
      if (e.ref && e.fun > .3 * e.len) refs.set(e.ref, (refs.get(e.ref) || 0) + e.fun);
    }
    return { pts, used, steps, time, repeated: repeated / len, ...Core.measure(pts, urbanAt), ...Core.flow(pts, urbanAt),
      refs: [...refs].sort((a, b) => b[1] - a[1]).map(x => x[0]) };
  }

  // start: [lat, lon]; minutes: tempo disponível. Devolve até `want` rotas bem diferentes entre si.
  function plan(elements, start, minutes, want = 4) {
    const urbanAt = Core.urbanIndex(elements), g = buildGraph(elements, urbanAt);
    if (!g.nodes.length) return [];
    const main = mainland(g), s = nearest(g, start, main), T = minutes * 60;
    if (s.d > 5000) return [];
    const S = s.node, good = Core.buildRoads(elements, urbanAt);
    // tempo e curvas acumulados de cada ponta até todos os outros nós
    const trees = new Map();
    let inside = null;         // nós que dá para visitar e voltar a tempo
    const tree = v => {
      if (!trees.has(v)) {
        const t = explore(g, v, e => e.cost, -1, inside), n = g.nodes.length;
        t.time = new Float64Array(n).fill(Infinity); t.fun = new Float64Array(n);
        t.time[v] = 0;
        for (const u of t.order) if (u !== v) { t.time[u] = t.time[t.prev[u]] + t.via[u].time; t.fun[u] = t.fun[t.prev[u]] + t.via[u].fun; }
        trees.set(v, t);
      }
      return trees.get(v);
    };
    // Só interessam estradas que cabem no tempo, contando ir e voltar
    const home = tree(S).time;
    inside = Uint8Array.from(home, t => t < T * .7 ? 1 : 0);
    const roads = good.map(r => [Core.score(r, 'equilibrio') * Math.sqrt(Math.min(r.len, 15000)), r])
      .sort((a, b) => b[0] - a[0])
      .map(([, r]) => [r.pts[0], r.pts[r.pts.length - 1]].map(p => nearest(g, p, main)))
      .filter(([a, b]) => a.d < 1500 && b.d < 1500 && a.node !== b.node && home[a.node] + home[b.node] < T * 1.1)
      .slice(0, 24).map(x => x.map(y => y.node));
    // Pontos de passagem espalhados, para haver circuitos mesmo com poucas estradas de destaque
    const reach = g.nodes.map((_, i) => i).filter(i => home[i] > T * .15 && home[i] < T * .45), spread = [];
    if (reach.length) {
      const gap = new Map(reach.map(i => [i, Core.dist(g.nodes[S], g.nodes[i])]));
      while (spread.length < 24) {
        let v = -1, far = 500;
        gap.forEach((d, i) => { if (d > far) { far = d; v = i; } });
        if (v < 0) break;
        spread.push(v);
        gap.forEach((d, i) => gap.set(i, Math.min(d, Core.dist(g.nodes[v], g.nodes[i]))));
      }
    }
    const options = [], consider = (stops, ids) => {
      let time = 0, fun = 0, at = S;
      for (const v of [...stops, S]) { const t = tree(at); time += t.time[v]; fun += t.fun[v]; at = v; if (time > T * 1.1) return; }
      if (time > T * .5) options.push({ stops, ids, value: fun / time });
    };
    const units = [...roads.flatMap((r, i) => [[i, r], [i, [r[1], r[0]]]]), ...spread.map((v, i) => [100 + i, [v]])];
    for (const [i, a] of units) {
      consider(a, [i]);
      for (const [j, b] of units) if (j !== i) consider([...a, ...b], [i, j]);
    }
    options.sort((a, b) => b.value - a.value);
    const count = {}, found = [], back = []; // back: ida e volta, só se faltar circuito
    let tries = 0;
    for (const o of options) {
      if (found.length >= 40 || tries >= 140) break;
      if (o.ids.some(i => (count[i] || 0) >= 9)) continue;
      o.ids.forEach(i => count[i] = (count[i] || 0) + 1);
      tries++;
      // caminho exato, agora evitando o que já foi percorrido
      let r = null;
      for (const again of REUSED) {
        const used = new Set(), steps = [];
        let at = S;
        for (const v of [...o.stops, S]) {
          if (v === at) continue;
          const leg = trace(explore(g, at, e => e.cost * (used.has(e.id) ? again : 1), v, inside), at, v);
          if (!leg) { steps.length = 0; break; }
          leg.forEach(x => { steps.push(x); used.add(x[0].id); });
          at = v;
        }
        r = steps.length ? assemble(g, steps, urbanAt) : null;
        if (!r || r.time <= T * 1.1) break;
      }
      // ida e volta repete metade; mais que isso é ficar indo e vindo
      if (!r || r.time < T * .75 || r.time > T * 1.25 || r.repeated > .52 || r.ratio < .2) continue;
      const late = Math.max(0, r.time / T - 1.05);
      r.rank = (1 - 1.5 * late) * Core.score({ ...r, views: 0 }, 'equilibrio') * (r.repeated > .3 ? 1 - r.repeated / 2 : (1 - r.repeated) ** 2);
      (r.repeated > .3 ? back : found).push(r);
    }
    const byRank = (a, b) => b.rank - a.rank, picked = [];
    for (const r of [...found.sort(byRank), ...back.sort(byRank)]) {
      if (r.repeated > .3 && picked.length >= 2) break;
      const shared = q => { let x = 0; r.used.forEach(id => { if (q.used.has(id)) x += g.edges[id].len; }); return x / (r.len * (1 - r.repeated)); };
      if (picked.length && r.rank < picked[0].rank * .7) break;
      if (picked.every(q => shared(q) < .55)) picked.push(r);
      if (picked.length >= want) break;
    }
    return picked.map(r => {
      const pts = r.pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
      let area = 0;
      for (let i = 1; i < pts.length; i++) area += (pts[i][1] - pts[i - 1][1]) * (pts[i][0] + pts[i - 1][0] - 2 * pts[0][0]);
      return {
        loop: true, pts, len: r.len, ratio: r.ratio, urban: r.urban, wide: r.wide, flow: r.flow, peak: r.peak, known: r.known, repeated: r.repeated,
        minutes: Math.round(r.time / 60), refs: r.refs.slice(0, 4), clockwise: area > 0, oneway: true,
        nav: { stops: viaPoints(g, r.steps), end: start },
        ...Core.scenery(r.pts, elements),
      };
    });
  }
  return { plan, buildGraph, explore };
})();
