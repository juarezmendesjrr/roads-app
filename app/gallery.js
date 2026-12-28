// Foto ampliada: tela cheia no celular e janela sobre fundo escuro no computador (tamanho em style.css), com pinça para aproximar e deslize para passar. Só interface: as fotos vêm de app.js.
const Gallery = (() => {
  const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const box = document.createElement('dialog'); box.id = 'viewer'; box.setAttribute('aria-label', 'Fotos da estrada');
  box.innerHTML = `<div class="track"></div>
    <div class="bar"><b class="count"></b><button class="zoomer" aria-label="Aproximar">${icon('M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13Zm5 11.500 5 5M8 10.500h5"/><path class="plus" d="M10.500 8v5')}</button><button class="shut" aria-label="Fechar">${icon('M6 6l12 12M18 6 6 18')}</button></div>
    <button class="step prev" aria-label="Foto anterior">${icon('m15 5-7 7 7 7')}</button><button class="step next" aria-label="Próxima foto">${icon('m9 5 7 7-7 7')}</button>
    <div class="legend"><span class="mini"></span><p role="status"></p></div>`;
  document.body.append(box);
  const q = s => box.querySelector(s), track = q('.track');
  let shots = [], n = 0, home = () => null, s = 1, x = 0, y = 0, slides = [];
  const frame = () => ({ w: box.offsetWidth, h: box.offsetHeight, cx: box.offsetLeft + box.offsetWidth / 2, cy: box.offsetTop + box.offsetHeight / 2 });   // sem contar a animação de abrir
  const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;

  function fill(i) {   // a miniatura já carregada aparece desfocada até a foto grande chegar
    const el = slides[i]; if (!el || el.firstChild) return;
    el.innerHTML = '<img class="blur" alt="" draggable="false"><img class="big" crossorigin="anonymous" draggable="false">';
    const [low, big] = el.children; low.src = shots[i].thumb; big.alt = shots[i].text; el.classList.toggle('real', !!shots[i].real);
    big.onload = () => { big.classList.add('in'); el.classList.add('done'); };
    big.onerror = () => { if (big.src !== shots[i].backup) big.src = shots[i].backup; else el.classList.add('done', 'fail'); };
    big.src = shots[i].big(box.offsetWidth, box.offsetHeight);
  }
  function place(soft, dx = 0) {
    track.style.transition = soft && !calm() ? 'transform .45s var(--ease)' : 'none';
    track.style.transform = `translateX(calc(${-n} * (100% + 16px) + ${dx}px))`;
  }
  function look(soft) {
    const el = slides[n]; if (!el) return;
    const mx = Math.max(0, (s - 1) * box.offsetWidth / 2), my = Math.max(0, (s - 1) * box.offsetHeight / 2);
    if (soft) { x = Math.max(-mx, Math.min(mx, x)); y = Math.max(-my, Math.min(my, y)); }
    el.style.transition = soft && !calm() ? 'transform .35s var(--ease)' : 'none';
    el.style.transform = s === 1 && !x && !y ? '' : `translate(${x}px,${y}px) scale(${s})`;
    box.classList.toggle('near', s > 1.01);
    q('.zoomer').setAttribute('aria-label', s > 1.01 ? 'Afastar' : 'Aproximar');
  }
  const reset = soft => { s = 1; x = y = 0; look(soft); };
  function zoomAt(k, px, py, soft) {   // o ponto sob o dedo fica parado
    const to = Math.max(1, Math.min(5, k)), cx = px - frame().cx, cy = py - frame().cy;
    x = cx - (cx - x) * to / s; y = cy - (cy - y) * to / s; s = to; if (s === 1) x = y = 0; look(soft);
  }
  function go(i, soft = true) {
    reset(false); n = Math.max(0, Math.min(shots.length - 1, i)); place(soft);
    for (const k of [n, n + 1, n - 1]) fill(k);
    q('.count').textContent = `${n + 1} de ${shots.length}`; q('.legend .mini').innerHTML = shots[n].map; q('.legend p').innerHTML = `<b>${shots[n].text}</b><small>${shots[n].credit}</small>`;
    q('.prev').disabled = n === 0; q('.next').disabled = n === shots.length - 1;
  }
  function grow(back) {   // cresce a partir do quadro tocado e volta para ele
    const t = home(n)?.getBoundingClientRect(), f = frame(); if (!t?.width || calm()) return null;
    const k = Math.max(t.width / f.w, t.height / f.h), ix = (f.w - t.width / k) / 2, iy = (f.h - t.height / k) / 2;
    const small = { transform: `translate(${t.left + t.width / 2 - f.cx}px,${t.top + t.height / 2 - f.cy}px) scale(${k})`, clipPath: `inset(${iy}px ${ix}px round ${14 / k}px)` }, whole = { transform: 'none', clipPath: `inset(0px 0px round ${getComputedStyle(box).borderTopLeftRadius})` };
    return box.animate(back ? [whole, small] : [small, whole], { duration: back ? 260 : 460, easing: back ? 'cubic-bezier(.4,0,.2,1)' : getComputedStyle(document.documentElement).getPropertyValue('--ease').trim() });
  }
  let leaving = false;
  async function close() {
    if (leaving || !box.open) return;
    leaving = true; reset(false); place(false); box.classList.add('bare');
    await grow(true)?.finished.catch(() => {});
    box.close(); leaving = false;
  }
  box.addEventListener('close', () => { track.replaceChildren(); slides = []; home(n)?.focus({ preventScroll: true, focusVisible: false }); });
  box.addEventListener('cancel', e => { e.preventDefault(); close(); });

  const touch = new Map(); let from = null, tap = null;
  const mid = () => { const p = [...touch.values()]; return p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) } : { ...p[0], d: 0 }; };
  const begin = () => { from = touch.size ? { ...mid(), s, x0: x, y0: y, t: performance.now(), two: touch.size > 1, way: null, dx: 0, dy: 0 } : null; };
  track.addEventListener('pointerdown', e => {
    if (e.button || leaving) return;
    try { track.setPointerCapture(e.pointerId); } catch { /* ponteiro já solto */ }
    if (touch.size) { tap = null; place(true); slides[n].style.opacity = ''; }
    touch.set(e.pointerId, { x: e.clientX, y: e.clientY }); begin();
  });
  track.addEventListener('pointermove', e => {
    if (!touch.has(e.pointerId) || !from) return;
    touch.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const m = mid(), dx = from.dx = m.x - from.x, dy = from.dy = m.y - from.y;
    if (from.two) {
      s = Math.max(.7, Math.min(6, from.s * m.d / from.d));
      const cx = from.x - frame().cx, cy = from.y - frame().cy;
      x = cx + dx - (cx - from.x0) * s / from.s; y = cy + dy - (cy - from.y0) * s / from.s; return look(false);
    }
    if (!from.way && Math.hypot(dx, dy) > 8) from.way = s > 1.01 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'side' : 'down';
    if (from.way === 'pan') { x = from.x0 + dx; y = from.y0 + dy; look(false); }
    if (from.way === 'side') place(false, (n === 0 && dx > 0) || (n === shots.length - 1 && dx < 0) ? dx / 3 : dx);
    if (from.way === 'down') { x = 0; y = Math.max(0, dy); look(false); slides[n].style.opacity = Math.max(.35, 1 - y / 500); }
  });
  function end(e) {
    if (!touch.delete(e.pointerId) || !from) return;
    const { way, two, dx, dy, t } = from, quick = performance.now() - t < 260;
    if (touch.size) return begin();
    from = null; slides[n].style.opacity = '';
    if (two || way === 'pan') { if (s < 1.05) reset(true); else { s = Math.min(5, s); look(true); } return; }
    if (e.type === 'pointercancel') { reset(true); return place(true); }
    if (way === 'side') { const by = Math.abs(dx) > box.offsetWidth * .25 || quick && Math.abs(dx) > 30 ? -Math.sign(dx) : 0; return go(n + by); }
    if (way === 'down') return dy > 110 || quick && dy > 50 ? close() : reset(true);
    const now = performance.now();
    if (tap && now - tap.t < 320 && Math.hypot(tap.x - e.clientX, tap.y - e.clientY) < 40) { tap = null; zoomAt(s > 1.01 ? 1 : 2.5, e.clientX, e.clientY, true); }
    else tap = { t: now, x: e.clientX, y: e.clientY };
  }
  for (const k of ['pointerup', 'pointercancel']) track.addEventListener(k, end);
  box.addEventListener('wheel', e => { e.preventDefault(); if (e.target === box) return; if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(s * Math.exp(-e.deltaY * (e.ctrlKey ? .012 : .0025)), e.clientX, e.clientY); }, { passive: false });
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') go(n + 1); else if (e.key === 'ArrowLeft') go(n - 1);
    else if (e.key === '+' || e.key === '=') zoomAt(s * 1.5, frame().cx, frame().cy, true); else if (e.key === '-') zoomAt(s / 1.5, frame().cx, frame().cy, true);
  });
  box.addEventListener('click', e => { if (e.target === box) close(); });   // no fundo escuro
  q('.shut').onclick = close; q('.prev').onclick = () => go(n - 1); q('.next').onclick = () => go(n + 1);
  q('.zoomer').onclick = () => zoomAt(s > 1.01 ? 1 : 2.5, frame().cx, frame().cy, true);
  addEventListener('resize', () => { if (box.open) { reset(false); place(false); } });

  // list: { text, credit, map, thumb, backup, big(w, h) }; tile(i): o quadro da foto na página
  function open(list, i, tile) {
    shots = list; home = tile; touch.clear(); from = null;
    slides = list.map(() => { const el = document.createElement('div'); el.className = 'slide'; return el; });
    track.replaceChildren(...slides); box.classList.remove('bare', 'near'); box.classList.toggle('single', list.length < 2);
    box.showModal(); go(i, false); q('.shut').focus({ focusVisible: false }); grow(false);
  }
  return { open, close };
})();
