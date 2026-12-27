// Descrição de uma rota a partir do que foi medido nela (curvas, relevo, água, povoações). Sem DOM.
// Só afirma o que os dados mostram; as frases variam de rota para rota, mas cada rota tem sempre a mesma.
const Story = (() => {
  const km = m => m < 9500 ? (m / 1000).toFixed(1).replace('.', ',').replace(',0', '') : String(Math.round(m / 1000));
  const kms = m => `${km(m)} km`;
  const part = x => x >= .9 ? 'Quase todo o caminho' : x >= .6 ? 'A maior parte do caminho' : x >= .4 ? 'Cerca de metade do caminho' : 'Uma parte do caminho';
  // Os 5 km com mais curvas: em que km começam e terminam
  function best(r) {
    const p = Core.resample(r.pts, 50), k = Math.cos(p[0][0] * Math.PI / 180), n = 100;
    if (p.length < n * 2.4) return null;
    const dir = p.slice(1).map((q, i) => Math.atan2(q[0] - p[i][0], (q[1] - p[i][1]) * k)), sum = [0];
    dir.slice(1).forEach((a, i) => sum.push(sum[i] + Math.min(.6, Math.abs(Math.atan2(Math.sin(a - dir[i]), Math.cos(a - dir[i]))))));   // cruzamento não conta como curva fechada
    let at = 0; for (let i = 0; i + n < sum.length; i++) if (sum[i + n] - sum[i] > sum[at + n] - sum[at]) at = i;
    return { from: at * 50, share: (sum[at + n] - sum[at]) / sum[sum.length - 1], even: n / sum.length };
  }
  function tell(r) {
    const pick = (...v) => v[Math.round(r.len + Math.abs(r.pts[0][1]) * 1e4) % v.length], out = [], c = r.ratio;
    const where = r.from && r.to && r.from !== r.to ? `entre ${r.from} e ${r.to}` : r.from || r.to ? `perto de ${r.from || r.to}` : '';
    const size = kms(r.len), at = where && ' ' + where;

    // 1. o que é
    if (r.loop) out.push(`Circuito de ${size} que ${c >= .5 ? 'junta muitas curvas' : c >= .3 ? 'alterna curvas e retas' : 'tem um traçado tranquilo'} e termina onde começou.`);
    else out.push(c >= .8 ? pick(`São ${size} de curvas quase sem parar${at}.`, `Quase não há retas nestes ${size}${at}.`)
      : c >= .5 ? pick(`São ${size} com muitas curvas${at}.`, `Estrada de ${size}${at}, com curvas na maior parte do caminho.`, `Curvas em boa parte dos ${size}${at}.`)
        : c >= .3 ? pick(`São ${size}${at}, alternando curvas e retas.`, `Estrada de ${size}${at}, com curvas entre trechos mais retos.`)
          : `Estrada de ${size}${at}, de traçado tranquilo e poucas curvas fechadas.`);

    // 2. como sobe e desce
    const h = r.profile;
    if (h?.length > 4) {
      const lo = Math.min(...h), hi = Math.max(...h), a = h[0], b = h[h.length - 1], span = hi - lo, top = h.indexOf(hi) / (h.length - 1), low = h.indexOf(lo) / (h.length - 1);
      const wavy = need => (r.up || 0) + (r.down || 0) > 1.7 * need + 60;   // sobe e desce bem mais do que o resumo diria
      const hills = r.around >= 400 ? pick(', com serra em volta', ', no meio da serra') : r.around >= 250 ? pick(', entre montes', ', com montes em volta') : '';
      if (span < 60) out.push(`O percurso é quase plano, entre ${lo} e ${hi} m de altitude${hills}.`);
      else if (Math.abs(b - a) >= .7 * span && wavy(span)) out.push(`Começa a ${a} m e termina a ${b} m de altitude, com subidas e descidas pelo caminho${hills}.`);
      else if (Math.abs(b - a) >= .7 * span) out.push(b > a ? pick(`Vai subindo de ${a} até ${b} m de altitude${hills}.`, `Começa a ${a} m e termina a ${b} m de altitude${hills}.`) : pick(`Vai descendo de ${a} até ${b} m de altitude${hills}.`, `Começa a ${a} m e desce até ${b} m de altitude${hills}.`));
      else if (top > .15 && top < .85 && hi - Math.max(a, b) >= .45 * span && !wavy(2 * hi - a - b)) out.push(`Sobe até ${hi} m de altitude e depois volta a descer${hills}.`);
      else if (low > .15 && low < .85 && Math.min(a, b) - lo >= .45 * span && !wavy(a + b - 2 * lo)) out.push(`Desce até ${lo} m de altitude e depois volta a subir${hills}.`);
      else out.push(`Sobe e desce entre ${lo} e ${hi} m de altitude${hills}.`);
    }

    // 3. o que se vê
    const sea = r.coast || 0, wet = r.water || 0, n = r.views || 0, stops = n === 1 ? 'há um mirante por perto' : `há ${n} mirantes por perto`;
    const shore = sea >= .3 ? `${part(sea)} fica perto do mar` : wet >= .25 ? `${part(wet)} passa junto à água` : '';
    if (shore) out.push(`${shore}${n ? `, e ${stops}` : ''}.`);
    else if (n) out.push(`${n === 1 ? 'Há um mirante' : `Há ${n} mirantes`} perto da estrada.`);

    // 4. como é dirigir
    const b = r.loop ? null : best(r);
    if (b && b.share > b.even * 1.35) out.push(b.from < 1000 ? 'O trecho com mais curvas está logo nos primeiros 5 km.' : b.from + 6000 > r.len ? 'O trecho com mais curvas fica nos últimos 5 km.' : `O trecho com mais curvas vai do km ${Math.round(b.from / 1000)} ao ${Math.round(b.from / 1000) + 5}.`);
    else if (r.flow >= .6) out.push(pick('As curvas vêm em sequência, com bom ritmo.', 'O ritmo é bom: uma curva puxa a outra.'));

    // 5. o que pede atenção
    const wide = r.wide ?? 1 - .8 * (r.narrow || 0), care = [r.urban >= .2 && 'passa por povoações em boa parte do caminho', wide < .4 && 'pode ser estreita'].filter(Boolean);
    if (care.length) out.push(`Vá com calma: ${care.join(' e ')}.`);
    return out.join(' ');
  }
  return { tell };
})();
