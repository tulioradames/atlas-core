(function (root) {
  'use strict';

  const MAX_KML_BYTES = 20 * 1024 * 1024;
  const MAX_ENTRIES = 1000;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  // KML deveria ser UTF-8, mas exportacoes antigas (Windows) chegam em
  // windows-1252. Em vez de falhar com o erro cru do TextDecoder, tenta a
  // codificacao legada e so entao explica o problema.
  function decodeKml(bytes) {
    try {
      return decoder.decode(bytes);
    } catch (_) {
      try {
        return new TextDecoder('windows-1252').decode(bytes);
      } catch (__) {
        throw new Error('O arquivo KML precisa estar em UTF-8. Salve-o novamente com essa codificação e tente de novo.');
      }
    }
  }

  function children(element, name) {
    return Array.from(element.children).filter((child) => child.localName === name);
  }

  function childText(element, name) {
    return children(element, name)[0]?.textContent?.trim() || '';
  }

  async function kmlFromKmz(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let eocd = -1;
    for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
    }
    if (eocd < 0) throw new Error('KMZ inválido: diretório ZIP não encontrado.');
    const count = view.getUint16(eocd + 10, true);
    const directorySize = view.getUint32(eocd + 12, true);
    let offset = view.getUint32(eocd + 16, true);
    if (!count || count > MAX_ENTRIES || offset + directorySize > bytes.length) throw new Error('KMZ inválido ou grande demais.');
    const candidates = [];
    for (let index = 0; index < count; index++) {
      if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new Error('Diretório KMZ corrompido.');
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const compressed = view.getUint32(offset + 20, true);
      const expanded = view.getUint32(offset + 24, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const end = offset + 46 + nameLength + extraLength + commentLength;
      if (end > bytes.length) throw new Error('Diretório KMZ corrompido.');
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (/\.kml$/i.test(name) && !name.startsWith('__MACOSX/')) candidates.push({ name, flags, method, compressed, expanded, localOffset });
      offset = end;
    }
    const selected = candidates.sort((a, b) => (/(^|\/)doc\.kml$/i.test(b.name) ? 1 : 0) - (/(^|\/)doc\.kml$/i.test(a.name) ? 1 : 0))[0];
    if (!selected) throw new Error('O KMZ não contém um arquivo KML.');
    if ((selected.flags & 1) || selected.expanded > MAX_KML_BYTES || ![0, 8].includes(selected.method)) throw new Error('KML criptografado, grande demais ou com compactação não suportada.');
    const local = selected.localOffset;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error('Entrada KML inválida.');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + selected.compressed > bytes.length) throw new Error('Entrada KML incompleta.');
    const payload = bytes.subarray(start, start + selected.compressed);
    let content;
    if (selected.method === 0) content = payload;
    else {
      if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador não suporta a descompactação de KMZ.');
      const stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      const chunks = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_KML_BYTES || size > selected.expanded) throw new Error('KML descompactado grande demais.');
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      content = new Uint8Array(size);
      let position = 0;
      for (const chunk of chunks) { content.set(chunk, position); position += chunk.length; }
    }
    if (content.length !== selected.expanded || content.length > MAX_KML_BYTES) throw new Error('Tamanho do KML inconsistente.');
    return decodeKml(content);
  }

  function parseDocument(xml) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('KML com entidades externas não é aceito.');
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror') || document.documentElement.localName !== 'kml') throw new Error('KML inválido.');
    return document;
  }

  function parseKml(xml) {
    const document = parseDocument(xml);
    const rows = [];
    const types = [];
    const extraNames = new Set();
    function walk(container, folders) {
      for (const element of Array.from(container.children)) {
        if (element.localName === 'Document') walk(element, folders);
        else if (element.localName === 'Folder') walk(element, [...folders, childText(element, 'name') || 'Pasta sem nome']);
        else if (element.localName === 'Placemark') {
          if (rows.length >= 5000) throw new Error('O KMZ ultrapassa o limite de 5.000 registros.');
          const geometry = Array.from(element.getElementsByTagName('*')).find((node) => ['Point', 'LineString', 'Polygon', 'MultiGeometry'].includes(node.localName));
          const geometryName = geometry?.localName || '';
          const coordinates = Array.from(element.getElementsByTagName('*')).filter((node) => node.localName === 'coordinates');
          const points = coordinates.flatMap((node) => node.textContent.trim().split(/\s+/).map((pair) => pair.split(',').map(Number)))
            .filter(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180);
          const bounds = points.reduce((result, [lng, lat]) => ({
            minLng: Math.min(result.minLng, lng), maxLng: Math.max(result.maxLng, lng),
            minLat: Math.min(result.minLat, lat), maxLat: Math.max(result.maxLat, lat),
          }), { minLng: 180, maxLng: -180, minLat: 90, maxLat: -90 });
          const lng = points.length ? (bounds.minLng + bounds.maxLng) / 2 : null;
          const lat = points.length ? (bounds.minLat + bounds.maxLat) / 2 : null;
          const row = {
            'Nome': childText(element, 'name') || `Local ${rows.length + 1}`,
            'Setor': folders[0] || '',
            'Elemento pai': folders.length > 1 ? folders.slice(1).join(' / ') : '',
            'Descrição': childText(element, 'description').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
            'Localização': lat === null ? '' : `${lat}, ${lng}`,
            'Geometria': geometryName,
          };
          let itemType = '';
          for (const node of Array.from(element.getElementsByTagName('*'))) {
            if (node.localName !== 'Data' && node.localName !== 'SimpleData') continue;
            const key = String(node.getAttribute('name') || '').trim().slice(0, 100);
            if (/^(tipo|type|categoria|category)$/i.test(key)) {
              itemType = (node.localName === 'Data' ? childText(node, 'value') : node.textContent.trim()) || itemType;
            }
            if (!key || RESERVED_KEYS.has(key) || ['Nome', 'Setor', 'Elemento pai', 'Descrição', 'Localização', 'Geometria'].includes(key)) continue;
            extraNames.add(key);
            row[key] = node.localName === 'Data' ? childText(node, 'value') : node.textContent.trim();
          }
          rows.push(row);
          types.push(itemType.trim() || folders[folders.length - 1] || '');
        }
      }
    }
    walk(document.documentElement, []);
    if (!rows.length) throw new Error('O KML não contém marcadores ou traçados para importar.');
    const headers = ['Nome', 'Setor', 'Elemento pai', 'Descrição', 'Localização', 'Geometria', ...extraNames];
    if (headers.length > 100) throw new Error('O KML contém mais de 100 campos distintos.');
    return { headers, rows, types };
  }

  function coordinateKey(value) {
    const match = String(value || '').trim().match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
    if (!match) return '';
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return '';
    return `${lat.toFixed(6)},${lng.toFixed(6)}`;
  }

  function plan(rows, types, mainType = '') {
    if (!mainType) return rows.map((row, index) => ({ row, index, parentIndex: -1 }));
    const mainIndexes = rows.map((_, index) => index).filter((index) => types[index] === mainType);
    if (!mainIndexes.length) throw new Error('O tipo principal não foi encontrado no KMZ.');
    const parentByCoordinate = new Map();
    mainIndexes.forEach((index) => {
      const key = coordinateKey(rows[index]['Localização']);
      if (key && !parentByCoordinate.has(key)) parentByCoordinate.set(key, index);
    });
    const mainSet = new Set(mainIndexes);
    return [...mainIndexes, ...rows.map((_, index) => index).filter((index) => !mainSet.has(index))]
      .map((index) => ({
        row: rows[index], index,
        parentIndex: mainSet.has(index) ? -1 : (parentByCoordinate.get(coordinateKey(rows[index]['Localização'])) ?? -1),
      }));
  }

  root.AtlasKmzImport = {
    async mapDocument(buffer, compressed) {
      if (buffer.byteLength > MAX_KML_BYTES) throw new Error('O mapa ultrapassa o limite de 20 MB.');
      return parseDocument(compressed ? await kmlFromKmz(buffer) : decodeKml(new Uint8Array(buffer)));
    },
    coordinateKey,
    plan,
    async read(file) {
      if (!/\.kmz$/i.test(file.name) && Number(file.size) > MAX_KML_BYTES) throw new Error('O arquivo KML ultrapassa o limite de 20 MB.');
      const buffer = await file.arrayBuffer();
      if (!/\.kmz$/i.test(file.name) && buffer.byteLength > MAX_KML_BYTES) throw new Error('O arquivo KML ultrapassa o limite de 20 MB.');
      const xml = /\.kmz$/i.test(file.name) ? await kmlFromKmz(buffer) : decodeKml(new Uint8Array(buffer));
      return parseKml(xml);
    },
  };
})(window);
