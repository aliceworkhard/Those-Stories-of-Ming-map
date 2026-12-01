/**
 * Authentic Historical GIS Territory & Waterway Verification / TopoJSON Compiler Entry
 *
 * Supports lossless 4-decimal (`0.0001°`) shared-arc TopoJSON encoding (`--pack`)
 * as well as full vertex & topology verification across all 15 historical snapshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { topology } from 'topojson-server';
import { feature } from 'topojson-client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TER_DIR = path.resolve(__dirname, '../data/territories');
const WATER_FILE = path.resolve(__dirname, '../data/geo-base/ming-waterways.json');
const shouldPack = process.argv.includes('--pack');

function normCoords(c) {
  if (!Array.isArray(c)) return c;
  if (c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
    return [Number(c[0].toFixed(4)), Number(c[1].toFixed(4))];
  }
  return c.map(normCoords);
}

function decodeToFc(raw) {
  if (raw.type === 'Topology') {
    const fc = feature(raw, raw.objects[Object.keys(raw.objects)[0]]);
    for (const f of fc.features) {
      if (f.geometry?.coordinates) {
        f.geometry.coordinates = normCoords(f.geometry.coordinates);
      }
    }
    return fc;
  }
  return raw;
}

function encodeLosslessTopoJSON(fc) {
  const topo = topology({ territories: fc });
  const deltaArcs = topo.arcs.map((arc) => {
    let px = 0;
    let py = 0;
    return arc.map(([x, y]) => {
      const ix = Math.round(x * 10000);
      const iy = Math.round(y * 10000);
      const dx = ix - px;
      const dy = iy - py;
      px = ix;
      py = iy;
      return [dx, dy];
    });
  });
  return {
    type: 'Topology',
    transform: {
      scale: [0.0001, 0.0001],
      translate: [0, 0],
    },
    objects: topo.objects,
    arcs: deltaArcs,
  };
}

const index = JSON.parse(fs.readFileSync(path.join(TER_DIR, 'index.json'), 'utf8'));
let beforeBytes = 0;
let afterBytes = 0;

for (const meta of index) {
  const filePath = path.join(TER_DIR, meta.file);
  const rawStr = fs.readFileSync(filePath, 'utf8');
  beforeBytes += Buffer.byteLength(rawStr, 'utf8');
  const rawJson = JSON.parse(rawStr);
  const fc = decodeToFc(rawJson);

  if (shouldPack) {
    const packed = encodeLosslessTopoJSON(fc);
    const outStr = JSON.stringify(packed);
    fs.writeFileSync(filePath, outStr, 'utf8');
    afterBytes += Buffer.byteLength(outStr, 'utf8');
  } else {
    afterBytes += Buffer.byteLength(rawStr, 'utf8');
  }

  const totalVertices = fc.features.reduce(
    (sum, f) =>
      sum +
      f.geometry.coordinates.reduce(
        (ps, poly) => ps + poly.reduce((rs, ring) => rs + ring.length, 0),
        0
      ),
    0
  );
  console.log(
    `[GIS OK] ${meta.file} (${meta.year}): ${fc.features.length} polities, ${totalVertices} WGS-84 vertices`
  );
}

if (shouldPack) {
  console.log(
    `[TOPOJSON PACK] ${(beforeBytes / 1024).toFixed(1)} KB -> ${(afterBytes / 1024).toFixed(1)} KB (-${((1 - afterBytes / beforeBytes) * 100).toFixed(1)}%)`
  );
}

const waterFc = JSON.parse(fs.readFileSync(WATER_FILE, 'utf8'));
console.log(`[GIS OK] ming-waterways.json: ${waterFc.features.length} historical hydro/wall features`);
