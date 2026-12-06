'use client';

import React, { useEffect, useState } from 'react';
import { Columns2, Flame, Sparkles, Swords, Video, X } from 'lucide-react';
import { useAtlasStore } from '@/store/useAtlasStore';

const WELCOME_DISMISSED_KEY = 'ming_atlas_welcome_v1';

function WelcomeGuideBannerInner() {
  const [visible, setVisible] = useState(false);

  const activeCampaignId = useAtlasStore((s) => s.activeCampaignId);
  const activeCharacterId = useAtlasStore((s) => s.activeCharacterId);
  const isStoryTourPlaying = useAtlasStore((s) => s.isStoryTourPlaying);
  const isCompareMode = useAtlasStore((s) => s.isCompareMode);
  const isImmersionMode = useAtlasStore((s) => s.isImmersionMode);
  const theme = useAtlasStore((s) => s.theme);
  const perfMode = useAtlasStore((s) => s.perfMode);
  const is3D = useAtlasStore((s) => s.is3D);
  const toggle3D = useAtlasStore((s) => s.toggle3D);
  const startCampaign = useAtlasStore((s) => s.startCampaign);
  const startStoryTour = useAtlasStore((s) => s.startStoryTour);
  const startCompareMode = useAtlasStore((s) => s.startCompareMode);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Skip welcome strip if arriving via an explicit scene deep-link
    const params = new URLSearchParams(window.location.search);
    if (
      params.has('campaign') ||
      params.has('character') ||
      params.has('compare') ||
      params.has('event')
    ) {
      return;
    }
    try {
      if (window.localStorage.getItem(WELCOME_DISMISSED_KEY) === '1') {
        return;
      }
    } catch {
      // ignore
    }
    setVisible(true);
  }, []);

  const dismiss = () => {
    setVisible(false);
    try {
      window.localStorage.setItem(WELCOME_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  };

  // Auto-dismiss once the visitor engages with any guided mode
  useEffect(() => {
    if (
      visible &&
      (activeCampaignId ||
        activeCharacterId ||
        isStoryTourPlaying ||
        isCompareMode)
    ) {
      dismiss();
    }
  }, [
    visible,
    activeCampaignId,
    activeCharacterId,
    isStoryTourPlaying,
    isCompareMode,
  ]);

  if (!visible || isImmersionMode) return null;

  const isDark = theme === 'xuanmo';

  return (
    <div
      role="region"
      aria-label="首次访问快速体验引导"
      className={`hidden sm:flex fixed top-[100px] xl:top-[58px] left-1/2 -translate-x-1/2 z-25 max-w-[calc(100vw-24px)] px-3 py-1.5 rounded-xl border shadow-xl items-center gap-2 text-xs ${
        isDark
          ? 'bg-[#0D131D]/96 border-amber-500/40 text-amber-50'
          : 'bg-[#FAF5E8]/96 border-[#9E2318]/30 text-stone-900'
      }`}
    >
      <span className="flex items-center gap-1 font-serif font-bold text-[#9E2318] dark:text-amber-300 whitespace-nowrap">
        <Sparkles className="w-3.5 h-3.5 shrink-0" />
        <span>初展舆图 · 3秒直入名场面：</span>
      </span>

      <button
        type="button"
        onClick={() => {
          dismiss();
          startCampaign('cmp-1399-jingnan', 1);
        }}
        className="px-2 py-1 rounded-lg bg-[#9E2318] hover:bg-[#821B12] text-amber-50 font-serif font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
      >
        <Swords className="w-3 h-3" />
        <span>靖难动态箭矢</span>
      </button>

      <button
        type="button"
        onClick={() => {
          dismiss();
          if (!is3D && perfMode !== 'eco') toggle3D();
          startCampaign('cmp-1363-poyang', 3);
        }}
        className="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-serif font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
      >
        <Flame className="w-3 h-3" />
        <span>鄱阳湖3D火攻</span>
      </button>

      <button
        type="button"
        onClick={() => {
          dismiss();
          startCompareMode(1415, 1642);
        }}
        className="px-2 py-1 rounded-lg border border-current/20 hover:bg-current/10 font-serif font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
      >
        <Columns2 className="w-3 h-3 text-[#9E2318] dark:text-amber-400" />
        <span>永乐vs崇祯卷帘</span>
      </button>

      <button
        type="button"
        onClick={() => {
          dismiss();
          startStoryTour();
        }}
        className="px-2 py-1 rounded-lg border border-current/20 hover:bg-current/10 font-serif font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
      >
        <Video className="w-3 h-3 text-[#9E2318] dark:text-amber-400" />
        <span>全史自动运镜</span>
      </button>

      <span className="hidden 2xl:inline text-[11px] opacity-70 whitespace-nowrap pl-1 border-l border-current/15">
        快捷键：<kbd className="px-1 py-0.5 rounded bg-current/10 font-mono text-[10px]">Space</kbd> 推演 ·{' '}
        <kbd className="px-1 py-0.5 rounded bg-current/10 font-mono text-[10px]">←/→</kbd> 切站 ·{' '}
        <kbd className="px-1 py-0.5 rounded bg-current/10 font-mono text-[10px]">/</kbd> 搜索
      </span>

      <button
        type="button"
        onClick={dismiss}
        className="p-1 rounded-md opacity-65 hover:opacity-100 hover:bg-current/10 cursor-pointer"
        title="不再显示此引导条"
        aria-label="关闭快速体验引导"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

const WelcomeGuideBanner = React.memo(WelcomeGuideBannerInner);
export default WelcomeGuideBanner;
