import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import territoriesIndexJson from '@data/territories/index.json';
import ter1356 from '@data/territories/ter-1356.json';
import type { TerritorySnapshotMeta } from '@/types/ming';

export const TERRITORY_INDEX =
  territoriesIndexJson as unknown as TerritorySnapshotMeta[];

const EMPTY_GEOJSON: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

function normalizeRingCoords(coords: unknown): unknown {
  if (!Array.isArray(coords)) return coords;
  if (
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number'
  ) {
    return [Number(coords[0].toFixed(4)), Number(coords[1].toFixed(4))];
  }
  return coords.map(normalizeRingCoords);
}

/**
 * Decodes either a compact shared-arc `TopoJSON` Topology OR a standard `GeoJSON`
 * FeatureCollection into a clean 4-decimal WGS-84 `FeatureCollection`.
 */
export function decodeTerritoryGeoJSON(
  raw: unknown
): GeoJSON.FeatureCollection {
  if (!raw || typeof raw !== 'object') return EMPTY_GEOJSON;
  const obj = raw as Record<string, unknown>;

  if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
    return raw as GeoJSON.FeatureCollection;
  }

  if (obj.type === 'Topology' && obj.objects && typeof obj.objects === 'object') {
    const topo = raw as Topology;
    const firstKey = Object.keys(topo.objects)[0];
    if (!firstKey) return EMPTY_GEOJSON;
    const geomObj = topo.objects[firstKey] as GeometryCollection;
    const fc = feature(topo, geomObj) as unknown as GeoJSON.FeatureCollection;

    for (let i = 0; i < fc.features.length; i++) {
      const f = fc.features[i];
      if (f.id === undefined) f.id = i;
      if (f.geometry && 'coordinates' in f.geometry) {
        (f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon).coordinates =
          normalizeRingCoords(
            (f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon).coordinates
          ) as number[][][] & number[][][][];
      }
    }
    return fc;
  }

  return EMPTY_GEOJSON;
}

const BUNDLED_1356_GEOJSON = decodeTerritoryGeoJSON(ter1356);

const loadedGeoJsonByFile: Record<string, GeoJSON.FeatureCollection> = {
  'ter-1356.json': BUNDLED_1356_GEOJSON,
};

const inFlightByFile: Partial<Record<string, Promise<GeoJSON.FeatureCollection>>> =
  {};

const TERRITORY_CHUNK_LOADERS: Record<
  string,
  () => Promise<{ default: unknown }>
> = {
  'ter-1356.json': () => Promise.resolve({ default: ter1356 }),
  'ter-1363.json': () => import('@data/territories/ter-1363.json'),
  'ter-1368.json': () => import('@data/territories/ter-1368.json'),
  'ter-1388.json': () => import('@data/territories/ter-1388.json'),
  'ter-1399.json': () => import('@data/territories/ter-1399.json'),
  'ter-1402.json': () => import('@data/territories/ter-1402.json'),
  'ter-1415.json': () => import('@data/territories/ter-1415.json'),
  'ter-1435.json': () => import('@data/territories/ter-1435.json'),
  'ter-1449.json': () => import('@data/territories/ter-1449.json'),
  'ter-1479.json': () => import('@data/territories/ter-1479.json'),
  'ter-1582.json': () => import('@data/territories/ter-1582.json'),
  'ter-1621.json': () => import('@data/territories/ter-1621.json'),
  'ter-1642.json': () => import('@data/territories/ter-1642.json'),
  'ter-1644.json': () => import('@data/territories/ter-1644.json'),
  'ter-1652.json': () => import('@data/territories/ter-1652.json'),
};

export const TERRITORY_SNAPSHOT_BY_ID: Record<
  string,
  { meta: TerritorySnapshotMeta; geojson: GeoJSON.FeatureCollection }
> = Object.fromEntries(
  TERRITORY_INDEX.map((meta) => [
    meta.snapshotId,
    {
      meta,
      geojson: loadedGeoJsonByFile[meta.file] ?? EMPTY_GEOJSON,
    },
  ])
);

const loadedSnapshotIdSet = new Set<string>(['ter-1356']);
type TerritoryChunkListener = (loadedSnapshotIds: string[]) => void;
const listeners = new Set<TerritoryChunkListener>();

function notifyTerritoryListeners(loadedSnapshotIds: string[]): void {
  for (const fn of listeners) {
    fn(loadedSnapshotIds);
  }
}

export function subscribeTerritoryChunks(
  listener: TerritoryChunkListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isSnapshotChunkLoaded(snapshotId: string): boolean {
  return loadedSnapshotIdSet.has(snapshotId);
}

export async function ensureTerritoryFileLoaded(
  fileName: string
): Promise<GeoJSON.FeatureCollection> {
  if (loadedGeoJsonByFile[fileName]) {
    return loadedGeoJsonByFile[fileName];
  }
  const existing = inFlightByFile[fileName];
  if (existing) return existing;

  const loader = TERRITORY_CHUNK_LOADERS[fileName];
  if (!loader) return EMPTY_GEOJSON;

  const loadWithRetry = async (): Promise<{ default: unknown }> => {
    try {
      return await loader();
    } catch {
      await new Promise((r) => setTimeout(r, 350));
      return await loader();
    }
  };

  const promise = loadWithRetry()
    .then((mod) => {
      delete inFlightByFile[fileName];
      const fc = decodeTerritoryGeoJSON(mod.default ?? mod);
      loadedGeoJsonByFile[fileName] = fc;
      const updatedIds: string[] = [];
      for (const meta of TERRITORY_INDEX) {
        if (meta.file === fileName) {
          TERRITORY_SNAPSHOT_BY_ID[meta.snapshotId] = { meta, geojson: fc };
          loadedSnapshotIdSet.add(meta.snapshotId);
          updatedIds.push(meta.snapshotId);
        }
      }
      if (updatedIds.length > 0) {
        notifyTerritoryListeners(updatedIds);
      }
      return fc;
    })
    .catch(() => {
      delete inFlightByFile[fileName];
      return EMPTY_GEOJSON;
    });

  inFlightByFile[fileName] = promise;
  return promise;
}

export async function ensureSnapshotIdLoaded(snapshotId: string): Promise<void> {
  const entry = TERRITORY_INDEX.find((m) => m.snapshotId === snapshotId);
  if (!entry) return;
  await ensureTerritoryFileLoaded(entry.file);
}

let warmStarted = false;

/**
 * Gently pre-warms remaining historical GIS territory chunks ONE BY ONE during browser
 * idle periods AFTER initial map tiles have settled.
 */
export function scheduleWarmAllTerritoryChunks(): void {
  if (typeof window === 'undefined' || warmStarted) return;
  warmStarted = true;

  const queue = Object.keys(TERRITORY_CHUNK_LOADERS).filter(
    (file) => !loadedGeoJsonByFile[file]
  );
  if (queue.length === 0) return;

  const ric = (
    window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout: number }
      ) => number;
    }
  ).requestIdleCallback;

  let idx = 0;
  const loadNext = () => {
    while (idx < queue.length && loadedGeoJsonByFile[queue[idx]]) {
      idx++;
    }
    if (idx >= queue.length) return;
    const nextFile = queue[idx++];
    void ensureTerritoryFileLoaded(nextFile).finally(() => {
      if (idx >= queue.length) return;
      if (typeof ric === 'function') {
        window.setTimeout(() => ric(loadNext, { timeout: 2500 }), 180);
      } else {
        window.setTimeout(loadNext, 280);
      }
    });
  };

  window.setTimeout(() => {
    if (typeof ric === 'function') {
      ric(loadNext, { timeout: 3000 });
    } else {
      loadNext();
    }
  }, 2200);
}

export function getSnapshotForYear(year: number): {
  meta: TerritorySnapshotMeta;
  geojson: GeoJSON.FeatureCollection;
} {
  const matched =
    TERRITORY_INDEX.find(
      (item) => year >= item.effectiveRange[0] && year <= item.effectiveRange[1]
    ) ??
    (year < TERRITORY_INDEX[0].effectiveRange[0]
      ? TERRITORY_INDEX[0]
      : TERRITORY_INDEX[TERRITORY_INDEX.length - 1]);

  if (!loadedGeoJsonByFile[matched.file] && typeof window !== 'undefined') {
    void ensureTerritoryFileLoaded(matched.file);
  }

  return (
    TERRITORY_SNAPSHOT_BY_ID[matched.snapshotId] ?? {
      meta: matched,
      geojson: loadedGeoJsonByFile[matched.file] ?? EMPTY_GEOJSON,
    }
  );
}
