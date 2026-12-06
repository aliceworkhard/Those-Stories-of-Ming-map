'use client';

import React, { useEffect } from 'react';
import dynamic from 'next/dynamic';
import TopAtlasBar from '@/components/header/TopAtlasBar';
import WelcomeGuideBanner from '@/components/onboarding/WelcomeGuideBanner';
import EventDirectoryPanel from '@/components/directory/EventDirectoryPanel';
import EventDetailDrawer from '@/components/drawer/EventDetailDrawer';
import TerritoryLegendCard from '@/components/map/TerritoryLegendCard';
import StoryTourPlayer from '@/components/tour/StoryTourPlayer';
import CampaignPlayer from '@/components/campaign/CampaignPlayer';
import CharacterOdysseyPlayer from '@/components/odyssey/CharacterOdysseyPlayer';
import TimelineBar from '@/components/timeline/TimelineBar';
import BookTocModal from '@/components/modals/BookTocModal';
import ShareAtlasModal from '@/components/modals/ShareAtlasModal';
import ReleaseNotesModal from '@/components/modals/ReleaseNotesModal';
import { CHARACTER_MAP } from '@/lib/atlasData';
import { buildAtlasQueryString } from '@/lib/urlState';
import { useAtlasStore } from '@/store/useAtlasStore';

const MingMapCanvas = dynamic(
  () => import('@/components/map/MingMapCanvas'),
  {
    ssr: false,
    loading: () => (
      <div className="w-full h-full flex flex-col items-center justify-center bg-[#EFE6D4] text-stone-800 gap-3">
        <div className="w-11 h-11 rounded-xl bg-[#9E2318] border-2 border-amber-300 flex items-center justify-center shadow-lg">
          <span className="font-serif font-bold text-amber-100 text-base">
            明舆
          </span>
        </div>
        <p className="font-serif text-sm tracking-widest opacity-80">
          正在展卷《明途 · 舆图纪》青绿山水舆图……
        </p>
      </div>
    ),
  }
);

const CompareSwipeOverlay = dynamic(
  () => import('@/components/compare/CompareSwipeOverlay'),
  { ssr: false }
);

export default function AtlasWorkspace() {
  const isDark = useAtlasStore((s) => s.theme === 'xuanmo');
  const isCompareMode = useAtlasStore((s) => s.isCompareMode);
  const drawerTakesRight = useAtlasStore((s) =>
    s.isCompareMode
      ? false
      : s.activeCampaignId
      ? s.isCampaignPanelOpen
      : s.isDrawerOpen
  );

  useEffect(() => {
    useAtlasStore.getState().hydrateFromStorage();

    // Global Desktop Keyboard Shortcuts (`Space` play/pause, `←/→` step, `3` 3D, `/` search, `Esc` exit)
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        if (e.key === 'Escape') {
          target.blur();
        }
        return;
      }

      const st = useAtlasStore.getState();
      const anyModalOpen =
        st.isTocModalOpen || st.isShareModalOpen || st.isReleaseModalOpen;

      if (e.key === 'Escape') {
        if (anyModalOpen) return; // Handled by modal Escape listeners
        if (st.activeCampaignId) {
          st.exitCampaign();
        } else if (st.isCompareMode) {
          st.exitCompareMode();
        } else if (st.isStoryTourPlaying || st.storyTourProgress > 0) {
          st.stopStoryTour();
        } else if (st.activeCharacterId) {
          st.exitCharacterOdyssey();
        } else if (st.isImmersionMode) {
          st.toggleImmersionMode();
        }
        return;
      }

      if (anyModalOpen) return;

      if (e.key === ' ') {
        e.preventDefault();
        if (st.activeCampaignId) {
          st.setCampaignPlaying(!st.isCampaignPlaying);
        } else if (st.isStoryTourPlaying || st.storyTourProgress > 0) {
          st.setStoryTourPlaying(!st.isStoryTourPlaying);
        } else {
          st.startStoryTour();
        }
        return;
      }

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        if (st.activeCampaignId) {
          st.setCampaignPlaying(false);
          if (delta > 0) st.nextCampaignPhase();
          else st.prevCampaignPhase();
        } else if (st.activeCharacterId) {
          const ch = CHARACTER_MAP[st.activeCharacterId];
          if (ch) {
            const nextIdx = st.activeCharacterStopIndex + delta;
            if (nextIdx >= 0 && nextIdx < ch.stops.length) {
              st.setCharacterStop(nextIdx);
            }
          }
        } else {
          st.stepStoryEvent(delta);
        }
        return;
      }

      if (e.key === '3') {
        st.toggle3D();
        return;
      }

      if (e.key === 'c' || e.key === 'C') {
        if (st.isCompareMode) st.exitCompareMode();
        else st.startCompareMode();
        return;
      }

      if (e.key === '/') {
        if (st.activeCampaignId || st.isCompareMode) return;
        e.preventDefault();
        if (!st.isDirectoryOpen) {
          st.setDirectoryOpen(true);
        }
        window.requestAnimationFrame(() => {
          const input = document.getElementById(
            'atlas-directory-search-input'
          ) as HTMLInputElement | null;
          input?.focus();
        });
      }
    };

    window.addEventListener('keydown', onGlobalKeyDown);

    // Imperative zero-re-render URL query sync via Zustand subscribe (debounced 280ms)
    let timer: number | null = null;
    let lastSig = '';
    const scheduleUrlSync = () => {
      const s = useAtlasStore.getState();
      if (!s.hasHydratedCache || typeof window === 'undefined') return;
      const sig = `${s.currentYear}|${s.isCompareMode ? 1 : 0}|${
        s.compareYear
      }|${s.selectedEventId ?? ''}|${
        s.activeCampaignId ?? ''
      }|${s.activePhaseIndex}|${s.campaignArrowMode}|${
        s.activeCharacterId ?? ''
      }|${s.activeCharacterStopIndex}|${s.theme}|${s.is3D ? 1 : 0}`;
      if (sig === lastSig) return;
      lastSig = sig;

      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const cur = useAtlasStore.getState();
        const qs = buildAtlasQueryString({
          currentYear: cur.currentYear,
          isCompareMode: cur.isCompareMode,
          compareYear: cur.compareYear,
          selectedEventId: cur.selectedEventId,
          activeCampaignId: cur.activeCampaignId,
          activePhaseIndex: cur.activePhaseIndex,
          campaignArrowMode: cur.campaignArrowMode,
          activeCharacterId: cur.activeCharacterId,
          activeCharacterStopIndex: cur.activeCharacterStopIndex,
          theme: cur.theme,
          is3D: cur.is3D,
        });
        const nextUrl = `${window.location.pathname}${qs}`;
        if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
          window.history.replaceState(null, '', nextUrl);
        }
      }, 280);
    };

    scheduleUrlSync();
    const unsub = useAtlasStore.subscribe(scheduleUrlSync);
    return () => {
      window.removeEventListener('keydown', onGlobalKeyDown);
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  return (
    <main
      data-drawer-open={drawerTakesRight ? 'true' : 'false'}
      data-compare-mode={isCompareMode ? 'true' : 'false'}
      className={`${
        isDark ? 'dark bg-[#0F141D] text-amber-50' : 'bg-[#EFE6D4] text-stone-900'
      } relative w-screen h-dvh overflow-hidden select-none`}
    >
      <MingMapCanvas />
      {isCompareMode && <CompareSwipeOverlay />}
      <TopAtlasBar />
      <WelcomeGuideBanner />
      <EventDirectoryPanel />
      <EventDetailDrawer />
      <TerritoryLegendCard />
      <StoryTourPlayer />
      <CampaignPlayer />
      <CharacterOdysseyPlayer />
      <TimelineBar />
      <BookTocModal />
      <ShareAtlasModal />
      <ReleaseNotesModal />
    </main>
  );
}
