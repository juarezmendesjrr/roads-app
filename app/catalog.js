// Estradas de Portugal já analisadas (portugal.json, gerado por backend/build_portugal.py).
// Sem DOM, como core.js.
const Catalog = (() => {
  let boxes = [], roads = [];
  function decode(s) {
    const out = []; let i = 0, a = 0, b = 0;
    const next = () => { let v = 0, k = 0, c; do { c = s.charCodeAt(i++) - 63; v |= (c & 31) << k; k += 5; } while (c >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
    while (i < s.length) { a += next(); b += next(); out.push([a / 1e5, b / 1e5]); }
    return out;
  }
  function load(data) {
    boxes = data.boxes;
    roads = data.roads.map(({ line, ...r }) => ({ ...r, pts: decode(line) }));
  }
  const covers = p => boxes.some(([s, w, n, e]) => p[0] >= s && p[0] <= n && p[1] >= w && p[1] <= e);
  const touches = (s, w, n, e) => boxes.some(b => b[0] <= n && b[2] >= s && b[1] <= e && b[3] >= w);
  const marks = r => [r.pts[0], r.pts[r.pts.length >> 1], r.pts[r.pts.length - 1]];
  const away = (r, p) => Math.min(...marks(r).map(q => Core.dist(p, q)));
  const near = (p, km) => roads.map(r => ({ ...r, away: away(r, p) })).filter(r => r.away <= km * 1000);
  const within = (s, w, n, e) => roads.filter(r => marks(r).some(q => q[0] >= s && q[0] <= n && q[1] >= w && q[1] <= e));

  // Trajeto por estrada estimado só com a linha reta. Curvas ajustadas a 433 trajetos do OSRM em Portugal (27/12/2026),
  // sem trânsito: erro mediano de 9% na distância e 12% no tempo
  const roadKm = m => 1.87 * (m / 1000) ** .94, roadMin = m => 2.8 * (m / 1000) ** .8;
  const reachTime = m => m < 3000 ? 0 : roadMin(m);
  // Onde vale a pena começar um circuito: qualidade das estradas ao redor, descontado o tempo de ir e voltar
  function hub(home, minutes) {
    const cand = near(home, minutes / 2).map(r => ({ r, q: Core.score(r, 'equilibrio'), mid: marks(r)[1], mins: Math.min(r.len, 12000) / 750 }))
      .filter(c => c.q >= 40).sort((a, b) => b.q - a.q);
    const value = (at, left) => {
      const reach = left * 170;     // metros: até onde o circuito consegue se afastar
      let room = left * .6, sum = 0;
      for (const c of cand) {
        if (Math.abs(c.mid[0] - at[0]) * 111195 > reach || Core.dist(c.mid, at) > reach) continue;
        const m = Math.min(c.mins, room); sum += m * c.q; room -= m;
        if (room <= 0) break;
      }
      return sum / minutes;
    };
    let best = { at: home, travel: 0, left: minutes, value: value(home, minutes) * 1.15 };
    for (const c of cand) for (const at of [c.r.pts[0], c.r.pts[c.r.pts.length - 1]]) {
      const travel = reachTime(Core.dist(home, at)), left = minutes - 2 * travel;
      if (travel === 0 || left < 40) continue;
      const v = value(at, left);
      if (v > best.value) best = { at, travel, left, value: v, place: c.r.from && at === c.r.pts[0] ? c.r.from : c.r.to || c.r.from };
    }
    return best;
  }
  return { load, decode, roadKm, roadMin, all: () => roads, covers, touches, away, near, within, hub, get size() { return roads.length; } };
})();
