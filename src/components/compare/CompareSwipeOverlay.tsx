'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  ArrowLeftRight,
  Columns2,
  Crown,
  Flame,
  Share2,
  Shield,
  X,
} from 'lucide-react';
import { SITE_CONFIG } from '@/config/site';
import {
  TERRITORY_INDEX,
  getSnapshotForYear,
  scheduleWarmAllTerritoryChunks,
  subscribeTerritoryChunks,
} from '@/lib/territoryData';
import {
  createHistoricalBaseStyle,
  createTerrainDemSourceSpec,
  getTerrainExaggeration,
  registerTacticalSprites,
} from '@/engine/mapStyle';
import {
  buildPolityLabelGeoJSON,
  mountHistoricalLayers,
  resetLayerSyncGuards,
  setPlaceNameModeOnGpu,
  syncLayerVisibility,
  updateEventsOnMap,
} from '@/engine/MingMapLayers';
import {
  getPrimaryMapInstance,
  registerCompareMapInstanceForCapture,
} from '@/lib/mapCapture';
import { useAtlasStore, type LayerVisibility } from '@/store/useAtlasStore';
import type {
  CameraPose,
  PerformanceMode,
  TerritoryPolityProps,
} from '@/types/ming';

const EMPTY_STRING_SET = new Set<string>();

interface ComparePreset {
  id: string;
  label: string;
  leftYear: number;
  rightYear: number;
  rightFamineBoost: boolean;
  camera: CameraPose;
}

const COMPARE_PRESETS: ComparePreset[] = [
  {
    id: 'yongle-vs-chongzhen',
    label: '1415 永乐极盛 vs 1642 崇祯崩盘',
    leftYear: 1415,
    rightYear: 1642,
    rightFamineBoost: true,
    camera: { center: [113.8, 36.2], zoom: 4.15, pitch: 34, bearing: 0 },
  },
  {
    id: 'founding-vs-unified',
    label: '1356 元末群雄 vs 1388 洪武一统',
    leftYear: 1356,
    rightYear: 1388,
    rightFamineBoost: false,
    camera: { center: [115.2, 34.2], zoom: 4.55, pitch: 34, bearing: 0 },
  },
  {
    id: 'jingnan-vs-tumu',
    label: '1399 靖难起兵 vs 1449 土木危局',
    leftYear: 1399,
    rightYear: 1449,
    rightFamineBoost: false,
    camera: { center: [115.6, 38.4], zoom: 5.0, pitch: 36, bearing: 0 },
  },
  {
    id: 'wanli-vs-liaodong',
    label: '1582 万历中兴 vs 1621 辽沈沦陷',
    leftYear: 1582,
    rightYear: 1621,
    rightFamineBoost: false,
    camera: { center: [120.5, 40.5], zoom: 5.15, pitch: 36, bearing: 0 },
  },
  {
    id: 'jiashen-vs-nanming',
    label: '1644 甲申入关 vs 1652 南明复台',
    leftYear: 1644,
    rightYear: 1652,
    rightFamineBoost: false,
    camera: { center: [115.2, 28.8], zoom: 4.65, pitch: 34, bearing: 0 },
  },
];

function getTargetPixelRatio(perfMode: PerformanceMode): number {
  if (typeof window === 'undefined') return 1;
  const dpr = window.devicePixelRatio || 1;
  const cssPixels = Math.max(1, window.innerWidth * window.innerHeight);
  const isSmallScreen = window.innerWidth < 1024;

  if (perfMode === 'eco') {
    return isSmallScreen ? Math.min(dpr, 1.5) : 1;
  }
  if (perfMode === 'ultra') {
    return Math.min(dpr, 3);
  }
  const target = isSmallScreen ? Math.min(dpr, 3) : Math.min(dpr, 2);
  const physicalPixels = cssPixels * target * target;
  if (physicalPixels > 9_500_000) {
    return Math.max(1, Math.min(target, Math.sqrt(9_500_000 / cssPixels)));
  }
  return target;
}

function ensureTerrainDemSource(
  map: maplibregl.Map,
  perfMode: PerformanceMode
): boolean {
  if (map.getSource('terrain-dem')) return true;
  try {
    map.addSource('terrain-dem', createTerrainDemSourceSpec(perfMode));
    return true;
  } catch {
    return false;
  }
}

function extractPolitySwatches(
  geojson: GeoJSON.FeatureCollection
): TerritoryPolityProps[] {
  const seen = new Set<string>();
  const out: TerritoryPolityProps[] = [];
  for (const f of geojson.features) {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const id = String(p.polityId ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      polityId: id,
      polityName: String(p.polityName || p.shortLabel || id),
      shortLabel: String(p.shortLabel || p.polityName || id),
      ruler: String(p.ruler || ''),
      controlType:
        p.controlType === 'tributary-garrison' ? 'tributary-garrison' : 'direct',
      color: String(p.color || '#B83B2A'),
      labelCoord: [0, 0],
      capitalName: String(p.capitalName || ''),
      changeReason: String(p.changeReason || ''),
    });
  }
  return out;
}

export default function CompareSwipeOverlay() {
  const clippedWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const dividerLineRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);
  const lastGeoRef = useRef<GeoJSON.FeatureCollection | null>(null);
  const lastPixelRatioRef = useRef(1);
  const hoveredFeatureIdRef = useRef<string | number | null>(null);
  const hoveredPolityIdRef = useRef<string | null>(null);
  const splitPctRef = useRef(50);
  const draggingSplitRef = useRef(false);

  const currentYear = useAtlasStore((s) => s.currentYear);
  const compareYear = useAtlasStore((s) => s.compareYear);
  const hoveredPolity = useAtlasStore((s) => s.hoveredPolity);
  const theme = useAtlasStore((s) => s.theme);
  const perfMode = useAtlasStore((s) => s.perfMode);
  const is3D = useAtlasStore((s) => s.is3D);
  const placeNameMode = useAtlasStore((s) => s.placeNameMode);
  const layers = useAtlasStore((s) => s.layers);
  const isImmersionMode = useAtlasStore((s) => s.isImmersionMode);

  const setCurrentYear = useAtlasStore((s) => s.setCurrentYear);
  const setCompareYear = useAtlasStore((s) => s.setCompareYear);
  const swapCompareYears = useAtlasStore((s) => s.swapCompareYears);
  const startCompareMode = useAtlasStore((s) => s.startCompareMode);
  const exitCompareMode = useAtlasStore((s) => s.exitCompareMode);
  const toggleLayer = useAtlasStore((s) => s.toggleLayer);
  const setShareModalOpen = useAtlasStore((s) => s.setShareModalOpen);

  const [chunkRev, setChunkRev] = useState(0);
  const [zoomBucket, setZoomBucket] = useState<'far' | 'mid' | 'close'>('far');
  const [rightFamineBoost, setRightFamineBoost] = useState(
    () => compareYear >= 1627 && compareYear <= 1645 && currentYear < 1600
  );

  const leftSnapshot = useMemo(
    () => getSnapshotForYear(currentYear),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentYear, chunkRev]
  );
  const rightSnapshot = useMemo(
    () => getSnapshotForYear(compareYear),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compareYear, chunkRev]
  );

  const neededSnapshotIdsRef = useRef<Set<string>>(new Set());
  neededSnapshotIdsRef.current = new Set([
    leftSnapshot.meta.snapshotId,
    rightSnapshot.meta.snapshotId,
  ]);

  useEffect(() => {
    scheduleWarmAllTerritoryChunks();
    if (
      (leftSnapshot.geojson.features.length === 0 &&
        getSnapshotForYear(currentYear).geojson.features.length > 0) ||
      (rightSnapshot.geojson.features.length === 0 &&
        getSnapshotForYear(compareYear).geojson.features.length > 0)
    ) {
      setChunkRev((v) => v + 1);
    }
    return subscribeTerritoryChunks((loadedIds) => {
      if (loadedIds.some((id) => neededSnapshotIdsRef.current.has(id))) {
        setChunkRev((v) => v + 1);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentYear, compareYear]);

  const effectiveRightLayers = useMemo<LayerVisibility>(
    () => ({
      ...layers,
      famineZones: layers.famineZones || rightFamineBoost,
    }),
    [layers, rightFamineBoost]
  );
  const effectiveRightLayersRef = useRef(effectiveRightLayers);
  effectiveRightLayersRef.current = effectiveRightLayers;

  const leftPolities = useMemo(
    () => extractPolitySwatches(leftSnapshot.geojson),
    [leftSnapshot.geojson]
  );
  const rightPolities = useMemo(
    () => extractPolitySwatches(rightSnapshot.geojson),
    [rightSnapshot.geojson]
  );

  const applySplitPct = (rawPct: number) => {
    const clamped = Math.max(6, Math.min(94, rawPct));
    splitPctRef.current = clamped;
    const pctStr = `${clamped.toFixed(2)}%`;
    if (clippedWrapperRef.current) {
      clippedWrapperRef.current.style.clipPath = `inset(0 0 0 ${pctStr})`;
    }
    if (dividerLineRef.current) {
      dividerLineRef.current.style.left = pctStr;
    }
    if (handleRef.current) {
      handleRef.current.setAttribute('aria-valuenow', String(Math.round(clamped)));
    }
  };

  const uploadRightTerritories = (
    map: maplibregl.Map,
    nextGeo: GeoJSON.FeatureCollection
  ) => {
    if (lastGeoRef.current === nextGeo) return;
    lastGeoRef.current = nextGeo;
    hoveredFeatureIdRef.current = null;
    if (map.getSource('ming-territories')) {
      try {
        map.removeFeatureState({ source: 'ming-territories' });
      } catch {
        // ignore
      }
    }
    const terSrc = map.getSource('ming-territories') as
      | maplibregl.GeoJSONSource
      | undefined;
    const polPtSrc = map.getSource('ming-polity-points') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (terSrc) terSrc.setData(nextGeo);
    if (polPtSrc) polPtSrc.setData(buildPolityLabelGeoJSON(nextGeo));
  };

  const syncRightEvents = (map: maplibregl.Map) => {
    const st = useAtlasStore.getState();
    const z = map.getZoom();
    const bucket: 'far' | 'mid' | 'close' =
      z >= 6.6 ? 'close' : z >= 5.6 ? 'mid' : 'far';
    updateEventsOnMap(map, {
      selectedEventId: null,
      currentYear: st.compareYear,
      zoomBucket: bucket,
      macroVis: st.layers.macroEvents,
      allMicroVis: st.layers.showAllMicroEvents,
      inCampaign: false,
      inOdyssey: false,
      causalIds: EMPTY_STRING_SET,
    });
  };

  const mountFullRightStyle = (map: maplibregl.Map) => {
    const st = useAtlasStore.getState();
    const snap = getSnapshotForYear(st.compareYear);
    lastGeoRef.current = null;
    hoveredFeatureIdRef.current = null;

    registerTacticalSprites(map);
    mountHistoricalLayers(
      map,
      snap.geojson,
      st.theme,
      st.placeNameMode,
      st.perfMode
    );
    resetLayerSyncGuards(map);
    lastGeoRef.current = snap.geojson;
    syncLayerVisibility(map, effectiveRightLayersRef.current, st.perfMode);
    syncRightEvents(map);
  };

  // 1. Mount Right-Half MapLibre Instance & Bidirectional Camera Sync
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const st = useAtlasStore.getState();
    const primaryNow = getPrimaryMapInstance();

    const initCenter = primaryNow
      ? ([primaryNow.getCenter().lng, primaryNow.getCenter().lat] as [
          number,
          number,
        ])
      : st.cameraCommand?.pose.center ?? [113.8, 36.2];
    const initZoom = primaryNow
      ? primaryNow.getZoom()
      : st.cameraCommand?.pose.zoom ?? 4.15;
    const initPitch = primaryNow
      ? primaryNow.getPitch()
      : st.is3D && st.perfMode !== 'eco'
      ? 34
      : 0;
    const initBearing = primaryNow ? primaryNow.getBearing() : 0;

    const initialPixelRatio = getTargetPixelRatio(st.perfMode);
    lastPixelRatioRef.current = initialPixelRatio;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: createHistoricalBaseStyle(st.theme, st.is3D, st.perfMode),
      center: initCenter,
      zoom: initZoom,
      pitch: initPitch,
      bearing: initBearing,
      pixelRatio: initialPixelRatio,
      maxTileCacheSize: st.perfMode === 'eco' ? 48 : 96,
      maxPitch: 52,
      minZoom: 2.5,
      maxZoom: 13.0,
      fadeDuration: 0,
      renderWorldCopies: false,
      refreshExpiredTiles: false,
      validateStyle: false,
      attributionControl: false,
      canvasContextAttributes: {
        antialias: st.perfMode !== 'eco',
        powerPreference: 'high-performance',
      },
      localIdeographFontFamily:
        "'PingFang SC', 'HarmonyOS Sans SC', 'MiSans', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
    });

    map.addControl(
      new maplibregl.NavigationControl({
        visualizePitch: true,
        showCompass: true,
        showZoom: true,
      }),
      'bottom-right'
    );

    const clearHover = () => {
      if (
        hoveredFeatureIdRef.current !== null &&
        map.getSource('ming-territories')
      ) {
        try {
          map.setFeatureState(
            { source: 'ming-territories', id: hoveredFeatureIdRef.current },
            { hover: false }
          );
        } catch {
          // ignore
        }
      }
      hoveredFeatureIdRef.current = null;
      if (hoveredPolityIdRef.current !== null) {
        hoveredPolityIdRef.current = null;
        useAtlasStore.getState().setHoveredPolity(null);
      }
    };

    let lastHoverMs = 0;
    map.on('mousemove', (e) => {
      if (!styleReadyRef.current || map.isMoving() || draggingSplitRef.current) {
        return;
      }
      if (e.originalEvent && e.originalEvent.buttons !== 0) return;
      const now = performance.now();
      if (now - lastHoverMs < 90) return;
      lastHoverMs = now;

      const cur = useAtlasStore.getState();
      if (!cur.layers.territories || !map.getLayer('ming-territories-fill')) {
        clearHover();
        return;
      }
      const hits = map.queryRenderedFeatures(e.point, {
        layers: ['ming-territories-fill'],
      });
      const hit = hits[0];
      if (!hit) {
        clearHover();
        return;
      }
      const nextFid = hit.id ?? null;
      if (nextFid !== hoveredFeatureIdRef.current) {
        if (hoveredFeatureIdRef.current !== null) {
          try {
            map.setFeatureState(
              { source: 'ming-territories', id: hoveredFeatureIdRef.current },
              { hover: false }
            );
          } catch {
            // ignore
          }
        }
        hoveredFeatureIdRef.current = nextFid;
        if (nextFid !== null) {
          try {
            map.setFeatureState(
              { source: 'ming-territories', id: nextFid },
              { hover: true }
            );
          } catch {
            // ignore
          }
        }
      }
      const p = (hit.properties ?? {}) as Record<string, unknown>;
      const pid = String(p.polityId ?? '');
      if (pid && pid !== hoveredPolityIdRef.current) {
        hoveredPolityIdRef.current = pid;
        cur.setHoveredPolity({
          polityId: pid,
          polityName: String(p.polityName || p.shortLabel || pid),
          shortLabel: String(p.shortLabel || p.polityName || pid),
          ruler: String(p.ruler || ''),
          controlType:
            p.controlType === 'tributary-garrison'
              ? 'tributary-garrison'
              : 'direct',
          color: String(p.color || '#B83B2A'),
          labelCoord: [0, 0],
          capitalName: String(p.capitalName || ''),
          changeReason: String(p.changeReason || ''),
        });
      }
    });

    const onLeave = () => {
      if (styleReadyRef.current) clearHover();
    };
    map.getCanvas().addEventListener('mouseleave', onLeave);

    const updateBucket = () => {
      const z = map.getZoom();
      const next = z >= 6.6 ? 'close' : z >= 5.6 ? 'mid' : 'far';
      setZoomBucket((prev) => (prev === next ? prev : next));
    };
    map.on('zoomend', updateBucket);

    map.on('load', () => {
      styleReadyRef.current = true;
      mountFullRightStyle(map);
      updateBucket();
    });

    // Bidirectional zero-drift camera lock with Primary Map
    let isSyncing = false;
    let boundPrimary: maplibregl.Map | null = null;
    let bindRaf: number | null = null;

    const syncFromPrimary = () => {
      if (isSyncing || !boundPrimary) return;
      isSyncing = true;
      try {
        map.jumpTo({
          center: boundPrimary.getCenter(),
          zoom: boundPrimary.getZoom(),
          bearing: boundPrimary.getBearing(),
          pitch: boundPrimary.getPitch(),
        });
      } finally {
        isSyncing = false;
      }
    };

    const syncFromCompare = () => {
      if (isSyncing || !boundPrimary) return;
      isSyncing = true;
      try {
        boundPrimary.jumpTo({
          center: map.getCenter(),
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
        });
      } finally {
        isSyncing = false;
      }
    };

    let retries = 0;
    const tryBindPrimary = () => {
      const p = getPrimaryMapInstance();
      if (p) {
        boundPrimary = p;
        syncFromPrimary();
        p.on('move', syncFromPrimary);
        map.on('move', syncFromCompare);
        return;
      }
      if (retries++ < 90) {
        bindRaf = window.requestAnimationFrame(tryBindPrimary);
      }
    };
    tryBindPrimary();

    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        const cur = useAtlasStore.getState();
        const nextRatio = getTargetPixelRatio(cur.perfMode);
        if (Math.abs(nextRatio - lastPixelRatioRef.current) > 0.04) {
          lastPixelRatioRef.current = nextRatio;
          map.setPixelRatio(nextRatio);
        }
      }, 160);
    };
    window.addEventListener('resize', onResize);

    mapRef.current = map;
    registerCompareMapInstanceForCapture(map, () => splitPctRef.current / 100);

    return () => {
      registerCompareMapInstanceForCapture(null);
      if (bindRaf !== null) window.cancelAnimationFrame(bindRaf);
      if (boundPrimary) {
        boundPrimary.off('move', syncFromPrimary);
      }
      map.off('move', syncFromCompare);
      map.getCanvas().removeEventListener('mouseleave', onLeave);
      window.removeEventListener('resize', onResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      clearHover();
      styleReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2. Sync Theme, Performance Mode, and 3D Relief on Right Map
  const prevThemeRef = useRef(theme);
  const prevPerfRef = useRef(perfMode);
  const prev3DRef = useRef(is3D);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (prevPerfRef.current !== perfMode) {
      const nextRatio = getTargetPixelRatio(perfMode);
      lastPixelRatioRef.current = nextRatio;
      map.setPixelRatio(nextRatio);
    }

    if (prevThemeRef.current !== theme || prevPerfRef.current !== perfMode) {
      prevThemeRef.current = theme;
      prevPerfRef.current = perfMode;
      prev3DRef.current = is3D;
      styleReadyRef.current = false;
      if (map.getTerrain()) {
        map.setTerrain(null);
      }
      map.setStyle(createHistoricalBaseStyle(theme, is3D, perfMode), {
        diff: false,
      });
      map.once('styledata', () => {
        styleReadyRef.current = true;
        mountFullRightStyle(map);
      });
      return;
    }

    if (prev3DRef.current !== is3D) {
      prev3DRef.current = is3D;
      const wants3D = is3D && perfMode !== 'eco';
      if (styleReadyRef.current) {
        if (wants3D) {
          if (ensureTerrainDemSource(map, perfMode)) {
            map.setTerrain({
              source: 'terrain-dem',
              exaggeration: getTerrainExaggeration(perfMode),
            });
          }
        } else {
          map.setTerrain(null);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, is3D, perfMode]);

  // 3. Sync Place Name Mode, Layer Visibility, Right Territory Snapshot & Right Events
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    setPlaceNameModeOnGpu(map, placeNameMode);
  }, [placeNameMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    syncLayerVisibility(map, effectiveRightLayers, perfMode);
  }, [effectiveRightLayers, perfMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    uploadRightTerritories(map, rightSnapshot.geojson);
  }, [rightSnapshot, chunkRev]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    syncRightEvents(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    compareYear,
    zoomBucket,
    layers.macroEvents,
    layers.showAllMicroEvents,
  ]);

  const isDark = theme === 'xuanmo';
  const surfaceClass = isDark
    ? 'bg-[#0D131D]/96 border-amber-500/35 text-amber-50'
    : 'bg-[#FAF5E8]/96 border-amber-900/25 text-stone-900';

  const onHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    draggingSplitRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (typeof window !== 'undefined' && window.innerWidth > 0) {
      applySplitPct((e.clientX / window.innerWidth) * 100);
    }
  };

  const onHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    if (typeof window !== 'undefined' && window.innerWidth > 0) {
      applySplitPct((e.clientX / window.innerWidth) * 100);
    }
  };

  const onHandlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    draggingSplitRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const onHandleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      applySplitPct(splitPctRef.current - 3);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      applySplitPct(splitPctRef.current + 3);
    } else if (e.key === 'Home' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      applySplitPct(50);
    }
  };

  return (
    <>
      {/* 1. Right-Side GPU-Clipped Synchronized MapLibre Canvas (0 resize reflow on drag!) */}
      <div
        ref={clippedWrapperRef}
        style={{ clipPath: 'inset(0 0 0 50%)' }}
        className="fixed inset-0 z-12 overflow-hidden"
        aria-label={`右卷对比舆图：${compareYear}年`}
      >
        <div ref={mapContainerRef} className="w-full h-full" />
      </div>

      {/* 2. Draggable Classical Bronze-Gold Ruler & Medallion Handle (`古典铜尺卷帘`) */}
      <div
        ref={dividerLineRef}
        style={{ left: '50%' }}
        className="fixed top-0 bottom-0 z-26 -translate-x-1/2 pointer-events-none flex flex-col items-center"
      >
        {/* Bronze-gold vertical rule with classical ruler tick marks */}
        <div
          className="w-[3px] h-full shadow-[0_0_14px_rgba(217,119,6,0.75)]"
          style={{
            backgroundImage:
              'repeating-linear-gradient(to bottom, #FDE68A 0px, #D97706 14px, #92400E 15px, #D97706 16px, #F59E0B 30px)',
          }}
        />

        {/* Interactive Bronze Seal Drag Handle */}
        <div
          ref={handleRef}
          role="slider"
          tabIndex={0}
          aria-label="左右拖动古典铜尺对比两期山河版图"
          aria-valuemin={6}
          aria-valuemax={94}
          aria-valuenow={50}
          title="左右按住拖动铜尺卷帘对比（双击归中 50%）"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerUp}
          onPointerCancel={onHandlePointerUp}
          onDoubleClick={() => applySplitPct(50)}
          onKeyDown={onHandleKeyDown}
          className="pointer-events-auto absolute top-1/2 -translate-y-1/2 flex flex-col items-center gap-1 cursor-ew-resize touch-none select-none group focus:outline-none"
        >
          <div className="w-11 h-11 rounded-full bg-[#1C120C] border-2 border-amber-400 shadow-[0_4px_20px_rgba(0,0,0,0.55)] flex items-center justify-center text-amber-200 group-hover:scale-108 group-hover:border-amber-300 transition-transform">
            <ArrowLeftRight className="w-5 h-5 text-amber-300" />
          </div>
          <span className="px-2 py-0.5 rounded-full bg-[#1C120C]/92 border border-amber-400/70 text-amber-100 text-[10px] font-serif font-bold whitespace-nowrap shadow-md tabular-nums">
            {currentYear} ⇄ {compareYear}
          </span>
        </div>
      </div>

      {/* 3. Left & Right Era Comparison Cartouches (hidden in pure Immersion Mode) */}
      {!isImmersionMode && (
        <>
          {/* LEFT ERA CARTOUCHE */}
          <aside
            aria-label="左卷时代与势力对照卡"
            className={`pointer-events-auto fixed top-[98px] xl:top-[58px] left-2.5 sm:left-3 z-25 w-[calc(50vw-18px)] max-w-[330px] rounded-xl border shadow-xl px-2.5 sm:px-3 py-2 space-y-1.5 ${surfaceClass}`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="px-1.5 py-0.5 rounded bg-[#9E2318] text-amber-50 text-[10px] sm:text-[11px] font-serif font-bold shrink-0">
                左卷 · {currentYear}年
              </span>
              <select
                aria-label="选择左卷对比时代快照"
                value={leftSnapshot.meta.year}
                onChange={(e) => setCurrentYear(Number(e.target.value), true)}
                className={`min-w-0 flex-1 px-1.5 py-0.5 rounded-lg border text-[11px] font-serif font-bold truncate cursor-pointer focus:outline-none ${
                  isDark
                    ? 'bg-slate-900 border-amber-500/35 text-amber-100'
                    : 'bg-[#FFFDF8] border-amber-900/25 text-stone-900'
                }`}
              >
                {TERRITORY_INDEX.map((snap) => (
                  <option key={snap.snapshotId} value={snap.year}>
                    {snap.year}年 · {snap.title.split('·')[1]?.trim() ?? snap.title}
                  </option>
                ))}
              </select>
            </div>

            <p className="hidden sm:block text-[11px] leading-snug opacity-85 line-clamp-2">
              {leftSnapshot.meta.eraNote}
            </p>

            <div className="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5 border-t border-current/10">
              {leftPolities.map((pol) => (
                <span
                  key={pol.polityId}
                  className="inline-flex items-center gap-1 text-[10px] font-serif font-semibold"
                >
                  <span
                    className="w-2.5 h-2 rounded-[2px] inline-block shrink-0 border"
                    style={{
                      backgroundColor: `${pol.color}${
                        pol.controlType === 'tributary-garrison' ? '45' : 'CC'
                      }`,
                      borderColor: pol.color,
                    }}
                  />
                  <span className="truncate max-w-[96px]">{pol.shortLabel}</span>
                </span>
              ))}
            </div>
          </aside>

          {/* RIGHT ERA CARTOUCHE */}
          <aside
            aria-label="右卷时代与势力对照卡"
            className={`pointer-events-auto fixed top-[98px] xl:top-[58px] right-2.5 sm:right-3 z-25 w-[calc(50vw-18px)] max-w-[330px] rounded-xl border shadow-xl px-2.5 sm:px-3 py-2 space-y-1.5 ${surfaceClass}`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="px-1.5 py-0.5 rounded bg-amber-700 text-amber-50 text-[10px] sm:text-[11px] font-serif font-bold shrink-0">
                右卷 · {compareYear}年
              </span>
              <select
                aria-label="选择右卷对比时代快照"
                value={rightSnapshot.meta.year}
                onChange={(e) => {
                  const yr = Number(e.target.value);
                  setCompareYear(yr);
                  setRightFamineBoost(yr >= 1627 && yr <= 1645);
                }}
                className={`min-w-0 flex-1 px-1.5 py-0.5 rounded-lg border text-[11px] font-serif font-bold truncate cursor-pointer focus:outline-none ${
                  isDark
                    ? 'bg-slate-900 border-amber-500/35 text-amber-100'
                    : 'bg-[#FFFDF8] border-amber-900/25 text-stone-900'
                }`}
              >
                {TERRITORY_INDEX.map((snap) => (
                  <option key={snap.snapshotId} value={snap.year}>
                    {snap.year}年 · {snap.title.split('·')[1]?.trim() ?? snap.title}
                  </option>
                ))}
              </select>
            </div>

            <p className="hidden sm:block text-[11px] leading-snug opacity-85 line-clamp-2">
              {rightSnapshot.meta.eraNote}
            </p>

            <div className="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5 border-t border-current/10">
              {rightPolities.map((pol) => (
                <span
                  key={pol.polityId}
                  className="inline-flex items-center gap-1 text-[10px] font-serif font-semibold"
                >
                  <span
                    className="w-2.5 h-2 rounded-[2px] inline-block shrink-0 border"
                    style={{
                      backgroundColor: `${pol.color}${
                        pol.controlType === 'tributary-garrison' ? '45' : 'CC'
                      }`,
                      borderColor: pol.color,
                    }}
                  />
                  <span className="truncate max-w-[96px]">{pol.shortLabel}</span>
                </span>
              ))}
              {effectiveRightLayers.famineZones && (
                <span className="inline-flex items-center gap-1 text-[10px] font-serif font-bold text-red-700 dark:text-red-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-600/45 border border-red-600 inline-block shrink-0" />
                  <span>小冰期旱蝗疫区</span>
                </span>
              )}
            </div>
          </aside>
        </>
      )}

      {/* 4. Hovered Polity Historical Inspection Pill (above bottom control dock) */}
      {hoveredPolity && !isImmersionMode && (
        <div
          className={`pointer-events-none fixed bottom-[98px] sm:bottom-[86px] left-1/2 -translate-x-1/2 z-26 max-w-[90vw] sm:max-w-lg px-3 py-1.5 rounded-xl border shadow-xl text-xs ${surfaceClass}`}
        >
          <div className="flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-[2px] shrink-0"
              style={{ backgroundColor: hoveredPolity.color }}
            />
            <span className="font-serif font-bold">{hoveredPolity.polityName}</span>
            {hoveredPolity.ruler && (
              <span className="opacity-75 text-[11px]">
                · {hoveredPolity.ruler}
              </span>
            )}
            {hoveredPolity.capitalName && (
              <span className="opacity-75 text-[11px] hidden sm:inline">
                （治所：{hoveredPolity.capitalName}）
              </span>
            )}
          </div>
          {hoveredPolity.changeReason && (
            <p className="text-[11px] opacity-85 line-clamp-1 mt-0.5">
              {hoveredPolity.changeReason}
            </p>
          )}
        </div>
      )}

      {/* 5. Bottom Centered Swipe Compare Control Dock */}
      <section
        aria-label="双屏卷帘时空对比控制台"
        className={`pointer-events-auto fixed bottom-2.5 left-2.5 right-2.5 xl:left-1/2 xl:right-auto xl:-translate-x-1/2 xl:w-max xl:max-w-[calc(100vw-120px)] z-30 rounded-2xl border shadow-2xl px-3 py-2 flex flex-col gap-1.5 ${surfaceClass}`}
      >
        {/* Row A: Curated Contrast Presets */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <span className="text-[11px] font-serif font-bold text-[#9E2318] dark:text-amber-300 flex items-center gap-1 shrink-0">
            <Columns2 className="w-3.5 h-3.5" />
            <span>名场面兴衰对照：</span>
          </span>
          {COMPARE_PRESETS.map((preset) => {
            const active =
              currentYear === preset.leftYear && compareYear === preset.rightYear;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setRightFamineBoost(preset.rightFamineBoost);
                  startCompareMode(preset.leftYear, preset.rightYear, preset.camera);
                }}
                className={`px-2 py-1 rounded-lg text-[11px] font-serif font-bold whitespace-nowrap transition cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[#9E2318] text-amber-50 shadow-xs'
                    : 'bg-current/8 hover:bg-current/15 opacity-90'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* Row B: Fine Year Scrub, Swap, Thematic Layer Overlays, Share & Exit */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-current/10 text-xs">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {/* Fine Year Stepper for Left & Right */}
            <div className="hidden md:flex items-center gap-1 px-2 py-0.5 rounded-lg bg-current/6 text-[11px] font-mono">
              <span className="font-serif font-bold text-[#9E2318] dark:text-amber-300">
                左
              </span>
              <input
                type="number"
                min={SITE_CONFIG.timeline.minYear}
                max={SITE_CONFIG.timeline.extendedMaxYear}
                value={currentYear}
                aria-label="输入左卷年份"
                onChange={(e) => setCurrentYear(Number(e.target.value), true)}
                className="w-13 bg-transparent text-center font-bold focus:outline-none"
              />
              <span className="opacity-45">vs</span>
              <span className="font-serif font-bold text-amber-700 dark:text-amber-400">
                右
              </span>
              <input
                type="number"
                min={SITE_CONFIG.timeline.minYear}
                max={SITE_CONFIG.timeline.extendedMaxYear}
                value={compareYear}
                aria-label="输入右卷年份"
                onChange={(e) => setCompareYear(Number(e.target.value))}
                className="w-13 bg-transparent text-center font-bold focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={swapCompareYears}
              className="px-2 py-1 rounded-lg border border-current/20 hover:bg-current/10 text-[11px] font-serif font-bold flex items-center gap-1 shrink-0 cursor-pointer transition"
              title="一键互换左右两卷年份"
            >
              <ArrowLeftRight className="w-3 h-3" />
              <span>左右互换</span>
            </button>

            <button
              type="button"
              onClick={() => setRightFamineBoost((v) => !v)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-serif font-bold flex items-center gap-1 shrink-0 cursor-pointer transition ${
                effectiveRightLayers.famineZones
                  ? 'border-red-600/60 bg-red-600/15 text-red-800 dark:text-red-300'
                  : 'border-current/20 hover:bg-current/10 opacity-80'
              }`}
              title="在右卷叠加明末崇祯小冰期特大旱蝗鼠疫空间热区"
            >
              <Flame className="w-3 h-3" />
              <span>右卷叠灾荒</span>
            </button>

            <button
              type="button"
              onClick={() => toggleLayer('nineGarrisons')}
              className={`px-2 py-1 rounded-lg border text-[11px] font-serif font-bold flex items-center gap-1 shrink-0 cursor-pointer transition ${
                layers.nineGarrisons
                  ? 'border-[#9E2318]/60 bg-[#9E2318]/15 text-[#9E2318] dark:text-amber-300'
                  : 'border-current/20 hover:bg-current/10 opacity-80'
              }`}
              title="双屏同步叠加九边重镇防区对比"
            >
              <Shield className="w-3 h-3" />
              <span>九边防区</span>
            </button>

            <button
              type="button"
              onClick={() => toggleLayer('princelyFiefs')}
              className={`hidden sm:flex px-2 py-1 rounded-lg border text-[11px] font-serif font-bold items-center gap-1 shrink-0 cursor-pointer transition ${
                layers.princelyFiefs
                  ? 'border-purple-600/60 bg-purple-600/15 text-purple-800 dark:text-purple-300'
                  : 'border-current/20 hover:bg-current/10 opacity-80'
              }`}
              title="双屏同步叠加洪武藩王与塞王封国"
            >
              <Crown className="w-3 h-3" />
              <span>藩王封国</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            <button
              type="button"
              onClick={() => setShareModalOpen(true)}
              className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-serif font-bold flex items-center gap-1 shrink-0 shadow-xs cursor-pointer transition"
              title="拓印当前左右分屏山河对照宣纸朱印战报卡"
            >
              <Share2 className="w-3 h-3" />
              <span>分享对照海报</span>
            </button>

            <button
              type="button"
              onClick={exitCompareMode}
              className="px-2.5 py-1 rounded-lg bg-stone-800 hover:bg-stone-900 dark:bg-slate-800 dark:hover:bg-slate-700 text-amber-50 text-[11px] font-serif font-bold flex items-center gap-1 shrink-0 cursor-pointer transition"
              title="退出双屏卷帘对比模式（Esc）"
            >
              <X className="w-3.5 h-3.5" />
              <span>退出卷帘</span>
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
