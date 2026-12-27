// Desenho do mapa (MapLibre) sobre os dados do OpenFreeMap, no claro e no escuro.
// labels = só nomes e números de estrada, para pôr por cima do satélite.
function mapStyle(dark, labels) {
  const c = dark
    ? { land: '#1d1f23', town: '#24272b', green: '#20292a', water: '#26394a', minor: '#34383e', major: '#4a5058', fast: '#5f6b7b', edge: '#1d1f23', text: '#d9dcdf', soft: '#8b9198', halo: '#1d1f23', blue: '#8db7d4', leaf: '#8fb08f', rail: '#33373c' }
    : { land: '#f0efed', town: '#eae9e7', green: '#dce9d6', water: '#b8def1', minor: '#ffffff', major: '#ffffff', fast: '#bcc6d3', edge: '#dcdad7', text: '#363c42', soft: '#8d9399', halo: '#ffffff', blue: '#4b86a8', leaf: '#4d7a45', rail: '#d6d4d1' };
  if (labels) Object.assign(c, { text: '#ffffff', soft: '#f0f0f0', halo: '#000000b0', blue: '#d6efff', leaf: '#dff5d8' });
  const z = (...s) => ['interpolate', ['exponential', 1.5], ['zoom'], ...s], is = (...v) => ['match', ['get', 'class'], v, true, false];
  const src = { source: 'osm' }, round = { 'line-cap': 'round', 'line-join': 'round' };
  const line = (id, filter, color, width, minzoom = 0) => ({ id, type: 'line', ...src, 'source-layer': 'transportation', minzoom, filter: ['all', filter, ['!=', ['get', 'brunnel'], 'tunnel']], layout: round, paint: { 'line-color': color, 'line-width': width } });
  const fill = (id, layer, color, filter, opacity = 1) => ({ id, type: 'fill', ...src, 'source-layer': layer, ...(filter && { filter }), paint: { 'fill-color': color, 'fill-opacity': opacity } });
  const full = ['to-string', ['coalesce', ['get', 'name:pt'], ['get', 'name']]];
  const name = ['case', ['==', ['slice', full, 0, 13], 'Freguesia de '], ['slice', full, 13], full];
  const ref = ['case', ['>', ['index-of', ';', ['get', 'ref']], 0], ['slice', ['get', 'ref'], 0, ['index-of', ';', ['get', 'ref']]], ['get', 'ref']];   // "A 3;IP 1" vira "A 3"
  const place = (id, filter, size, color, minzoom, extra = {}) => ({ id, type: 'symbol', ...src, 'source-layer': 'place', minzoom, filter,
    layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': size, 'text-max-width': 8, ...extra }, paint: { 'text-color': color, 'text-halo-color': c.halo, 'text-halo-width': 1.4 } });
  const shield = (id, icon, color, filter) => ({ id, type: 'symbol', ...src, 'source-layer': 'transportation_name', minzoom: 9, filter: ['all', ['has', 'ref'], ['!', ['in', ['slice', ['get', 'ref'], 0, 1], '0123456789']], ['<=', ['length', ref], 9], filter],
    layout: { 'symbol-placement': ['step', ['zoom'], 'point', 11, 'line'], 'symbol-spacing': 420, 'text-field': ref, 'text-font': ['Noto Sans Bold'], 'text-size': 10.5, 'text-rotation-alignment': 'viewport', 'icon-rotation-alignment': 'viewport', 'icon-image': icon, 'icon-text-fit': 'both', 'icon-text-fit-padding': [2, 4, 1, 4] }, paint: { 'text-color': color } });
  const motorway = ['==', ['slice', ['get', 'ref'], 0, 1], 'A'];
  const base = [
    { id: 'land', type: 'background', paint: { 'background-color': c.land } },
    fill('town', 'landuse', c.town, is('residential', 'commercial', 'industrial')),
    fill('wood', 'landcover', c.green, is('wood'), .75), fill('grass', 'landcover', c.green, is('grass'), .5), fill('park', 'park', c.green, null, .6),
    fill('water', 'water', c.water),
    { id: 'river', type: 'line', ...src, 'source-layer': 'waterway', layout: round, paint: { 'line-color': c.water, 'line-width': z(8, .6, 14, 2.5, 18, 8) } },
    { id: 'building', type: 'fill', ...src, 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': dark ? '#2b2f34' : '#e3e1de' } },
    line('rail', is('rail'), c.rail, 1.2, 11),
    line('path', is('path', 'track'), c.edge, z(13, .6, 18, 2), 13),
    line('minor-edge', is('minor', 'service'), c.edge, z(12, .8, 14, 3, 18, 15), 13),
    line('major-edge', is('primary', 'secondary', 'tertiary', 'trunk'), c.edge, z(8, 1.4, 12, 4.2, 18, 25)),
    line('minor', is('minor', 'service'), c.minor, z(11, .4, 14, 2, 18, 12), 11),
    line('major', is('secondary', 'tertiary'), c.major, z(8, .7, 12, 2.6, 18, 20), 8),
    line('primary', is('primary', 'trunk'), c.major, z(6, .7, 12, 3.2, 18, 22), 6),
    line('fast', is('motorway'), c.fast, z(5, .8, 10, 2.6, 13, 5, 18, 24)),
    { id: 'border', type: 'line', ...src, 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': c.soft, 'line-width': 1.2, 'line-dasharray': [3, 2] } },
  ];
  const names = [
    { id: 'river-name', type: 'symbol', ...src, 'source-layer': 'waterway', minzoom: 11, filter: ['has', 'name'], layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 12, 'symbol-spacing': 500 }, paint: { 'text-color': c.blue, 'text-halo-color': c.halo, 'text-halo-width': 1 } },
    { id: 'street-name', type: 'symbol', ...src, 'source-layer': 'transportation_name', minzoom: 14, filter: ['has', 'name'], layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5 }, paint: { 'text-color': c.soft, 'text-halo-color': c.halo, 'text-halo-width': 1.2 } },
    { id: 'park-name', type: 'symbol', ...src, 'source-layer': 'park', minzoom: 10, filter: ['==', ['geometry-type'], 'Point'], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-max-width': 9 }, paint: { 'text-color': c.leaf, 'text-halo-color': c.halo, 'text-halo-width': 1.2 } },
    place('area', is('suburb', 'neighbourhood', 'quarter'), 11.5, c.soft, 12, { 'text-transform': 'uppercase', 'text-letter-spacing': .1 }),
    place('hamlet', is('hamlet', 'isolated_dwelling'), 11.5, c.soft, 13),
    place('village', is('village'), z(9, 11, 14, 15), c.text, 10),
    shield('shield', 'plate-white', '#15201c', ['!', motorway]), shield('shield-a', 'plate-blue', '#ffffff', motorway),
    place('town-name', is('town'), z(7, 11.5, 14, 19), c.text, 7),
    place('city', is('city'), z(5, 13, 13, 24), c.text, 4),
    place('country', is('country'), 14, c.soft, 0),
  ];
  return { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: { osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } }, layers: labels ? names : [...base, ...names] };
}
// Placas com o número da estrada: fundo que estica conforme o texto
function mapPlate(id) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), blue = id === 'plate-blue'; c.width = c.height = 32;
  g.beginPath(); g.roundRect(2, 2, 28, 28, 7); g.fillStyle = blue ? '#4a62cf' : '#ffffff'; g.fill(); g.lineWidth = 2.4; g.strokeStyle = blue ? '#ffffff' : '#15201c'; g.stroke();
  return [g.getImageData(0, 0, 32, 32), { pixelRatio: 2, stretchX: [[12, 20]], stretchY: [[12, 20]], content: [5, 5, 27, 27] }];
}
