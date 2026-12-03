import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { LocalComment } from '../lib/social-local.js';
import type { FeedbackReaction, Locale } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { ReelsScroller, type ShortVideoItem } from './ReelsScroller.js';

export type { ShortVideoItem };

interface ShortVideoModalProps {
  items: ShortVideoItem[];
  initialIndex: number;
  locale?: Locale;
  t: Translations;
  isChannelFollowed?: (channelTitle: string) => boolean;
  onToggleFollow?: (channelTitle: string) => void;
  getComments?: (videoId: string) => LocalComment[];
  onAddComment?: (videoId: string, text: string) => void;
  onClose: () => void;
  onFeedback: (
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) => Promise<void>;
  onToggleSave: (item: ShortVideoItem) => Promise<void>;
}

export function ShortVideoModal({
  items,
  initialIndex,
  locale = 'en',
  t,
  isChannelFollowed,
  onToggleFollow,
  getComments,
  onAddComment,
  onClose,
  onFeedback,
  onToggleSave,
}: ShortVideoModalProps) {
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  if (items.length === 0) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.reelsTitle}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 md:p-4"
    >
      <div className="h-[100dvh] w-full md:h-[94dvh]">
        <ReelsScroller
          items={items}
          initialIndex={initialIndex}
          locale={locale}
          t={t}
          isChannelFollowed={isChannelFollowed}
          onToggleFollow={onToggleFollow}
          getComments={getComments}
          onAddComment={onAddComment}
          onFeedback={onFeedback}
          onToggleSave={onToggleSave}
          topOverlay={
            <div className="flex items-center justify-between px-3.5 pt-3.5 text-white">
              <span className="text-sm font-bold tracking-tight drop-shadow">
                {t.reelsTitle}
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label={t.shortVideoClose}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-[#111216]/85 text-white transition-colors hover:bg-[#111216]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          }
        />
      </div>
    </div>
  );
}
