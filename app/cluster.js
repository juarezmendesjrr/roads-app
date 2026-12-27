// Agrupa estradas próximas na tela, do zoom mais perto para o mais longe, para cada grupo se dividir ao aproximar.
// Sem DOM, como core.js.
const Cluster = (() => {
  const FAR = 4, NEAR = 12;   // de 13 em diante cada estrada aparece sozinha
  const gap = z => z < 8 ? 62 : 84;   // distância mínima, em pixels, entre dois grupos
  const x = lon => (lon + 180) / 360, y = lat => { const s = Math.sin(lat * Math.PI / 180); return .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const lat = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180 / Math.PI;
  function merge(list, d) {   // repete até não sobrar grupo encostado em outro
    for (;;) {
      const grid = new Map(), key = (a, b) => a + '|' + b, out = [], used = new Set();
      for (const c of list) { const k = key(Math.floor(c.x / d), Math.floor(c.y / d)); grid.get(k)?.push(c) ?? grid.set(k, [c]); }
      for (const c of list) {
        if (used.has(c)) continue;
        used.add(c);
        const with_ = [c], i = Math.floor(c.x / d), j = Math.floor(c.y / d);
        for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (const o of grid.get(key(a, b)) || [])
          if (!used.has(o) && Math.hypot(o.x - c.x, o.y - c.y) < d) { used.add(o); with_.push(o); }
        if (with_.length === 1) { out.push(c); continue; }
        const roads = with_.flatMap(o => o.roads), sum = k => with_.reduce((t, o) => t + o[k] * o.roads.length, 0) / roads.length;
        out.push({ x: sum('x'), y: sum('y'), roads });
      }
      if (out.length === list.length) return out;
      list = out.sort((a, b) => b.roads.length - a.roads.length);
    }
  }
  function build(roads) {   // devolve, para cada zoom, os grupos { at, roads }; um grupo de uma estrada é ela mesma
    const levels = {};
    let list = roads.map(r => { const p = r.pts[r.pts.length >> 1]; return { x: x(p[1]), y: y(p[0]), roads: [r] }; });
    const place = l => l.map(c => ({ at: [lat(c.y), c.x * 360 - 180], roads: c.roads }));
    levels[NEAR + 1] = place(list);
    for (let z = NEAR; z >= FAR; z--) { list = merge(list, gap(z) / (256 * 2 ** z)); levels[z] = place(list); }
    return z => levels[Math.max(FAR, Math.min(NEAR + 1, Math.floor(z)))];
  }
  return { build };
})();
