(function () {
  'use strict';

  const pins = {
    POP: ['#406695', 'Server', 'POP'],
    CEO: ['#925a23', 'Circle', 'CEO'],
    CTO: ['#236e62', 'Router', 'CTO'],
    RESERVA: ['#6a4c9c', 'CircleDashed', 'Reserva técnica'],
    FALHA: ['#b3362f', 'Zap', 'Falha'],
    POSTE: ['#5b6470', 'UtilityPole', 'Poste'],
    PONTO: ['#526560', 'MapPin', 'Ponto']
  };

  function detect(value) {
    const text = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    if (/\bCAIXAS? (?:DE )?EMENDAS?\b/.test(text)) return 'CEO';
    if (/\b(?:CAIXAS? )?TERMIN(?:AL|AIS) (?:DE ATENDIMENTO|OPTICAS?)\b/.test(text)) return 'CTO';
    if (/^(?:ESTACAO|ESTACOES|PONTOS? DE PRESENCA)(?: |$)/.test(text)) return 'POP';
    return text.match(/^(POP|CEO|CTO|RESERVA|FALHA|POSTE)S?(?![A-Z])/)?.[1];
  }

  function equipment(mark, name) {
    for (const field of mark.querySelectorAll('Data, SimpleData')) {
      if (/^(tipo|type|categoria|equipamento)$/i.test(field.getAttribute('name'))) {
        const key = detect(field.querySelector('value')?.textContent || field.textContent);
        if (key) return key;
      }
    }
    // Exportações de rede usam códigos no nome e a categoria na pasta.
    for (let parent = mark.parentElement; parent; parent = parent.parentElement) {
      if (parent.localName !== 'Folder') continue;
      const folder = Array.from(parent.children).find(el => el.localName === 'name');
      const key = detect(folder?.textContent);
      if (key) return key;
    }
    const prefix = name?.trim().toUpperCase().match(/^(CE|TA|ES)\d{5,}\b/)?.[1];
    return detect(name) || ({ CE: 'CEO', TA: 'CTO', ES: 'POP' })[prefix]
      || detect(mark.querySelector('styleUrl')?.textContent) || 'PONTO';
  }

  function marker(L, { position, items }) {
    const type = items[0].type;
    const [color, icon] = pins[type];
    const pin = document.createElement('span');
    pin.className = 'atlas-network-pin';
    pin.dataset.type = type;
    pin.style.background = color;
    const svg = window.lucide.createElement(window.lucide[icon]);
    if (type === 'CEO') svg.innerHTML = '<path d="M1 12h3M20 12h3"/><rect x="4" y="6.5" width="16" height="11" rx="5.5"/><path d="M9 7v10M15 7v10"/>';
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    pin.append(svg);
    if (items.length > 1) {
      const badge = document.createElement('b');
      badge.textContent = items.length < 100 ? String(items.length) : '99+';
      pin.append(badge);
    }
    const title = items.length > 1 ? items.length + ' pontos neste local' : items[0].name || pins[type][2];
    const layer = L.marker(position, { title, riseOnHover: true, icon: L.divIcon({
      html: pin, className: 'atlas-network-marker', iconSize: [30,30], iconAnchor: [15,15], popupAnchor: [0,-16]
    }) });
    return layer.bindPopup(() => {
      const list = document.createElement('div');
      for (const item of items) {
        const row = document.createElement('div');
        const tag = document.createElement('strong');
        tag.textContent = pins[item.type][2];
        tag.style.color = pins[item.type][0];
        row.append(tag, item.name ? ' · ' + item.name : '');
        list.append(row);
      }
      return list;
    }, { maxHeight: 190 });
  }

  function cableColors(doc) {
    const styles = new Map();
    for (const node of doc.querySelectorAll('Style[id], StyleMap[id]')) {
      styles.set('#' + node.getAttribute('id'), node);
    }
    function resolve(node, depth = 0) {
      if (!node || depth > 12) return null;
      if (node.localName === 'StyleMap') {
        const normal = Array.from(node.children).find(pair =>
          pair.localName === 'Pair' && pair.querySelector('key')?.textContent.trim() === 'normal');
        return resolve(normal, depth + 1);
      }
      if (node.localName === 'Style') {
        // KML uses AABBGGRR, Leaflet expects RGB and a separate opacity.
        const value = node.querySelector('LineStyle > color')?.textContent.trim();
        const parts = /^#?([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})$/i.exec(value);
        return parts && { color: '#' + parts[4] + parts[3] + parts[2], opacity: parseInt(parts[1], 16) / 255 };
      }
      const children = Array.from(node.children);
      const inline = children.find(el => el.localName === 'Style' || el.localName === 'StyleMap');
      const ref = children.find(el => el.localName === 'styleUrl')?.textContent.trim();
      return resolve(inline, depth + 1) || resolve(styles.get(ref), depth + 1);
    }
    return resolve;
  }

  // Cache cable pixels in the same world grid as the basemap. A pan only
  // translates existing tiles; projection changes once per zoom level.
  function cableGrid(L, map, lines) {
    const grid = L.gridLayer({
      pane: 'overlayPane', zIndex: 150, tileSize: 256, noWrap: true,
      updateWhenIdle: false, updateInterval: 32, keepBuffer: 2, maxZoom: 22
    });
    grid.cables = lines;
    let zoom;
    let paths;
    function projected(z) {
      if (zoom !== z) {
        zoom = z;
        paths = lines.map(line => {
          const points = line.getLatLngs().map(ll => map.project(ll, z));
          return { line, points, bounds: L.bounds(points) };
        });
      }
      return paths;
    }
    // Leaflet 1.9: request a one-tile border before it scrolls into view.
    const visibleBounds = grid._getTiledPixelBounds;
    grid._getTiledPixelBounds = function (center) {
      const bounds = visibleBounds.call(this, center);
      const margin = this.getTileSize();
      return L.bounds(bounds.min.subtract(margin), bounds.max.add(margin));
    };
    grid.createTile = coords => {
      const size = grid.getTileSize().x;
      const origin = coords.scaleBy(grid.getTileSize());
      const area = L.bounds(origin.subtract([4, 4]), origin.add([size + 4, size + 4]));
      const tile = document.createElement('canvas');
      tile.className = 'atlas-cable-tile';
      const scale = Math.min(2, Math.ceil(window.devicePixelRatio || 1));
      tile.width = tile.height = size * scale;
      const ctx = tile.getContext('2d');
      ctx.scale(scale, scale);
      ctx.lineJoin = ctx.lineCap = 'round';
      for (const { line, points, bounds } of projected(coords.z)) {
        if (!area.intersects(bounds)) continue;
        ctx.lineWidth = line.options.weight;
        ctx.strokeStyle = line.options.color;
        ctx.globalAlpha = line.options.opacity;
        ctx.beginPath();
        for (const p of points) ctx.lineTo(p.x - origin.x, p.y - origin.y);
        ctx.stroke();
      }
      return tile;
    };
    map.on('click', event => {
      const p = map.project(event.latlng);
      const area = L.bounds(p.subtract([7, 7]), p.add([7, 7]));
      let nearest = 7;
      let selected;
      for (const { line, points, bounds } of projected(map.getZoom())) {
        if (!area.intersects(bounds) || !line.options.opacity) continue;
        for (let i = 1; i < points.length; i++) {
          const distance = L.LineUtil.pointToSegmentDistance(p, points[i - 1], points[i]);
          if (distance <= nearest) {
            nearest = distance;
            selected = line;
          }
        }
      }
      if (selected) L.popup().setLatLng(event.latlng).setContent(selected.getPopup().getContent()).openOn(map);
    });
    return grid;
  }

  function draw(host, doc) {
    const L = window.L;
    const cableColor = cableColors(doc);
    const cables = [];
    const layers = L.featureGroup();
    const locations = new Map();
    const styles = {
      LineString: { color: '#0962cb', weight: 4 },
      Polygon: { color: '#9136ad', weight: 2, fillOpacity: 0.18 }
    };
    let vertices = 0;
    let count = 0;
    function coordinates(node) {
      const value = node?.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent.trim();
      if (!value) return [];
      const points = [];
      for (const token of value.split(/\s+/)) {
        if (++vertices > 250000) throw new Error('Mapa muito detalhado para a prévia.');
        const [x, y] = token.split(',');
        if (!x || !y || !(Math.abs(x) <= 180 && Math.abs(y) <= 90)) return [];
        points.push([Number(y), Number(x)]);
      }
      return points;
    }

    for (const mark of doc.getElementsByTagNameNS('*', 'Placemark')) {
      const name = Array.from(mark.children).find(el => el.localName === 'name')?.textContent.trim();
      for (const geom of mark.querySelectorAll('Point, LineString, Polygon')) {
        const type = geom.localName;
        const polygon = type === 'Polygon';
        const points = coordinates(polygon ? geom.querySelector('outerBoundaryIs') : geom);
        if (points.length < (polygon ? 3 : type === 'Point' ? 1 : 2)) continue;
        if (++count > 5000) throw new Error('A prévia suporta até 5.000 geometrias.');
        let layer;
        if (polygon) {
          const holes = Array.from(geom.querySelectorAll('innerBoundaryIs'), coordinates);
          layer = L.polygon([points, ...holes.filter(ring => ring.length >= 3)], styles.Polygon);
        } else if (type === 'Point') {
          const key = points[0].join(',');
          if (!locations.has(key)) locations.set(key, { position: points[0], items: [] });
          locations.get(key).items.push({ type: equipment(mark, name), name });
          continue;
        } else layer = L.polyline(points, { ...styles.LineString, ...cableColor(mark) });
        const label = document.createElement('strong');
        label.textContent = name || ({ Point: 'Ponto', Polygon: 'Área', LineString: 'Trajeto' })[type];
        layer.bindPopup(label);
        if (type === 'LineString') cables.push(layer);
        else layers.addLayer(layer);
      }
    }
    if (!count) throw new Error('Nenhum ponto, trajeto ou área com coordenadas válidas.');
    for (const location of locations.values()) marker(L, location).addTo(layers);
    host.replaceChildren();
    const bounds = layers.getBounds();
    for (const cable of cables) bounds.extend(cable.getBounds());
    const map = L.map(host, { preferCanvas: true, maxZoom: 22, zoomControl: false, inertia: false, fadeAnimation: false });
    // Fractional display scaling can resample thin cables on every drag frame.
    // Snap only the shared visual transform, not Leaflet's logical position.
    const pane = map.getPane('mapPane');
    map.on('move', () => {
      const scale = window.devicePixelRatio || 1;
      const position = L.DomUtil.getPosition(pane);
      const aligned = position.multiplyBy(scale).round().divideBy(scale);
      if (!aligned.equals(position)) L.DomUtil.setTransform(pane, aligned);
    });
    L.control.zoom({ zoomInTitle: 'Aproximar', zoomOutTitle: 'Afastar' }).addTo(map);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19, maxZoom: 22, referrerPolicy: 'origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    });
    const control = L.control({ position: 'topright' });
    control.onAdd = () => {
      const box = L.DomUtil.create('div', 'leaflet-bar');
      const fit = L.DomUtil.create('button', 'atlas-map-fit', box);
      fit.type = 'button';
      fit.textContent = 'Enquadrar';
      fit.onclick = () => map.fitBounds(bounds, { padding: [36, 48], maxZoom: 18 });
      L.DomEvent.disableClickPropagation(box);
      return box;
    };
    control.addTo(map);
    tiles.once('tileerror', () => {
      const note = L.control({ position: 'bottomleft' });
      note.onAdd = () => {
        const el = L.DomUtil.create('span', 'atlas-map-fit');
        el.textContent = 'Fundo indisponível em parte do mapa';
        return el;
      };
      note.addTo(map);
      tiles.once('tileload', () => note.remove());
    });
    tiles.addTo(map);
    layers.addTo(map);
    if (cables.length) cableGrid(L, map, cables).addTo(map);
    map.fitBounds(bounds, { padding: [36, 48], maxZoom: 18 });
    const resize = new ResizeObserver(() => map.invalidateSize());
    resize.observe(host);
    const observer = new MutationObserver(() => {
      if (host.isConnected) return;
      observer.disconnect();
      resize.disconnect();
      map.remove();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return map;
  }

  window.AtlasKmzViewer = { draw };
})();
