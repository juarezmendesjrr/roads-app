// Sobrevoo em 3D: a câmera segue a estrada sobre o relevo, com as fotos aéreas por cima. Só carrega quando a pessoa pede.
const Flight = (() => {
  const STEP = 50, TALL = 1.25;   // metros entre pontos do caminho; exagero do relevo
  const smooth = (v, k) => v.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(v.length - 1, i + k); j++) { s += v[j]; n++; } return s / n; });
  // Caminho da câmera: a estrada suavizada, para as curvas fechadas não a sacudirem
  function route(r) {
    const line = Core.resample(r.pts, STEP).map(p => [p[0], p[1]]), k = Math.cos(line[0][0] * Math.PI / 180);
    const lat = smooth(smooth(line.map(p => p[0]), 6), 6), lon = smooth(smooth(line.map(p => p[1]), 6), 6), turn = [];
    for (let i = 0; i < line.length; i++) {
      const a = Math.max(0, i - 7), b = Math.min(line.length - 1, i + 12);
      let d = Math.atan2((lon[b] - lon[a]) * k, lat[b] - lat[a]) * 180 / Math.PI;
      if (i) d = turn[i - 1] + ((d - turn[i - 1]) % 360 + 540) % 360 - 180;   // sem saltos ao passar pelo norte
      turn.push(d);
    }
    return { line, latLine: line.map(p => p[0]), lonLine: line.map(p => p[1]), lat, lon, turn: smooth(smooth(turn, 9), 9) };
  }
  const mix = (v, f) => { const i = Math.min(v.length - 2, Math.floor(f * (v.length - 1))), t = f * (v.length - 1) - i; return v[i] + (v[i + 1] - v[i]) * t; };

  // on: { ready, fail, move(f), state(playing) }
  function start(el, r, { photos, color, on }) {
    const way = route(r), secs = Math.min(150, Math.max(35, r.len / 260));
    let f = 0, playing = false, height = null, last = 0, gone = false, frame = 0, held = false;
    // A DGT não serve blocos maiores que 5 km: longe, fica o satélite
    const src = o => ({ type: 'raster', ...o });
    const map = new maplibregl.Map({
      container: el, attributionControl: false, maxPitch: 75, pixelRatio: Math.min(devicePixelRatio, 2), fadeDuration: 0, interactive: true, maxTileCacheSize: 120,
      center: [way.lon[0], way.lat[0]], zoom: 13, pitch: 62, bearing: way.turn[0],
      style: { version: 8,
        sources: {
          far: src({ tiles: [photos.far], tileSize: 256, maxzoom: 14 }), ...photos.near && { near: src({ tiles: [photos.near], tileSize: 512, minzoom: 13, maxzoom: 17, bounds: [-9.6, 36.9, -6.15, 42.2] }) },
          dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 13 },
          road: { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.pts.map(p => [p[1], p[0]]) } } },
        },
        layers: [{ id: 'ground', type: 'background', paint: { 'background-color': '#4b5a48' } }, { id: 'far', type: 'raster', source: 'far' }, ...photos.near ? [{ id: 'near', type: 'raster', source: 'near' }] : [],
          { id: 'edge', type: 'line', source: 'road', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 7, 'line-opacity': .85 } },
          { id: 'road', type: 'line', source: 'road', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': 4 } }],
        terrain: { source: 'dem', exaggeration: TALL },
        sky: { 'sky-color': '#8fbbe0', 'horizon-color': '#dfe9ee', 'fog-color': '#dfe9ee', 'sky-horizon-blend': .6, 'horizon-fog-blend': .6, 'fog-ground-blend': .85 },
      },
    });
    const hands = ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'];
    let loose = false, was = false;   // loose: em tela cheia, a pessoa pode girar e aproximar
    const free = yes => (loose = yes, hands.forEach(h => map[h][yes ? 'enable' : 'disable']()));
    free(false);
    const dot = document.createElement('i'); dot.className = 'flydot';
    const pin = new maplibregl.Marker({ element: dot, opacityWhenCovered: '1' }).setLngLat([way.line[0][1], way.line[0][0]]).addTo(map);
    // A mesma distância até o chão em qualquer tamanho de tela
    const zoom = () => Math.log2(78271.5 * Math.cos(way.lat[0] * Math.PI / 180) * 1.5 * Math.max(200, el.clientHeight) / 2300);
    const ground = () => map.queryTerrainElevation([mix(way.lon, f), mix(way.lat, f)]);
    function pose() {
      const lon = mix(way.lonLine, f), lat = mix(way.latLine, f);
      pin.setLngLat([lon, lat]);
      return { center: [mix(way.lon, f), mix(way.lat, f)], elevation: height ?? 0, bearing: mix(way.turn, f), pitch: 62, zoom: zoom() };
    }
    function draw(dt) {   // a altura segue o terreno devagar, para não tremer quando os blocos chegam
      const g = ground();
      if (g != null) height = height == null || dt === null ? g : height + (g - height) * (1 - Math.exp(-dt * 1.6));
      map.jumpTo(pose()); on.move(f);
    }
    function tick(t) {
      frame = 0; if (!playing || gone) return;
      const dt = Math.min(.1, (t - last) / 1000 || 0); last = t; f = Math.min(1, f + dt / secs); draw(dt);
      if (f >= 1) return pause();
      frame = requestAnimationFrame(tick);
    }
    function play() {
      if (gone || playing) return;
      if (f >= 1) { f = 0; height = null; draw(null); }
      playing = true; on.state(true);
      const go = () => { if (!playing || gone) return; last = performance.now(); cancelAnimationFrame(frame); frame = requestAnimationFrame(tick); };
      if (!held) return go();
      held = false; map.setCenterClampedToGround(false); const g = ground(); if (g != null) height = g;
      map.easeTo({ ...pose(), duration: 700 }); setTimeout(go, 720);   // a pessoa tinha mexido na vista: volta à estrada
    }
    function pause() { if (!playing) return; playing = false; cancelAnimationFrame(frame); on.state(false); }
    const mine = e => { if (!e.originalEvent) return; pause(); if (!held) { held = true; map.setCenterClampedToGround(true); } };
    for (const k of ['dragstart', 'rotatestart', 'zoomstart', 'pitchstart']) map.on(k, mine);
    // Tocar pausa e continua, como num vídeo. Em tela cheia pausa já no encostar, senão o voo atropela o gesto
    for (const k of ['mousedown', 'touchstart']) map.on(k, () => { was = playing; if (loose) pause(); });
    map.on('wheel', () => { if (loose) pause(); });
    map.on('click', () => { if (begun) was ? pause() : play(); });
    let begun = false;
    const ready = () => { if (begun || gone) return; begun = true; clearTimeout(limit); draw(null); on.ready(); };
    const limit = setTimeout(() => map.isStyleLoaded() && ground() != null ? ready() : on.fail(), 15000);
    map.once('load', () => { map.setCenterClampedToGround(false); height = ground(); map.jumpTo(pose()); map.once('idle', ready); setTimeout(() => { if (ground() != null) ready(); }, 5000); });
    map.on('error', () => {});   // um bloco que falha não interrompe o voo
    return {
      play, pause, free, map, get playing() { return playing; }, get at() { return f; }, get begun() { return begun; },
      seek(v) { f = Math.min(1, Math.max(0, v)); if (!begun) return; if (held) { held = false; map.setCenterClampedToGround(false); } draw(null); },
      resize() { map.resize(); if (begun && !held) draw(null); },
      remove() { gone = true; clearTimeout(limit); cancelAnimationFrame(frame); map.remove(); },
    };
  }
  return { start };
})();
