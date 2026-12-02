import { useCallback, useEffect, useState } from 'react';
import { Bookmark, Loader2, Search } from 'lucide-react';
import { api } from '../lib/api.js';
import type { FeedbackReaction, SavedVideoDTO } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { VideoCard } from './VideoCard.js';

interface SavedLibraryViewProps {
  t: Translations;
  onOpenSession: (sessionId: string) => void;
}

export function SavedLibraryView({ t, onOpenSession }: SavedLibraryViewProps) {
  const [items, setItems] = useState<SavedVideoDTO[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSaved = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const res = await api.listSavedVideos(q || undefined);
      setItems(res.savedVideos);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load saved videos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadSaved(query);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, loadSaved]);

  async function handleFeedback(
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) {
    try {
      const res = await api.updateVideoFeedback(videoId, payload);
      setItems((prev) =>
        prev.map((item) =>
          item.videoId === videoId ? { ...item, viewerState: res.viewerState } : item,
        ),
      );
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update video feedback.');
    }
  }

  async function handleRemove(videoId: string) {
    try {
      await api.unsaveVideo(videoId);
      setItems((prev) => prev.filter((item) => item.videoId !== videoId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove saved video.');
    }
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#14181F]">{t.savedTitle}</h1>
          <p className="text-sm text-[#4E5968]">{t.savedSubtitle}</p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 start-3 h-4 w-4 -translate-y-1/2 text-[#4E5968]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.savedSearchPlaceholder}
            className="w-full rounded-lg border border-[#DCE2DA] bg-white py-2 ps-9 pe-3 text-sm text-[#14181F] placeholder:text-[#4E5968]/70 focus:border-[#0D7377] focus:outline-none focus:ring-2 focus:ring-[#0D7377]/20"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-[#B91C1C]/25 bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center rounded-xl border border-[#DCE2DA] bg-white py-16">
          <Loader2 className="h-6 w-6 animate-spin text-[#0D7377]" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-10 text-center space-y-2">
          <Bookmark className="mx-auto h-7 w-7 text-[#4E5968]/60" />
          <h2 className="text-base font-bold text-[#14181F]">{t.savedEmptyTitle}</h2>
          <p className="mx-auto max-w-md text-sm text-[#4E5968]">{t.savedEmptyDesc}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {items.map((item) => (
            <div key={item.id} className="space-y-2">
              <VideoCard
                video={item.video}
                viewerState={item.viewerState}
                matchedConcept={item.preservedTopicLabel}
                preservedOriginLabel={`${t.savedOriginLabel}: ${item.preservedSourceTitle}${
                  item.originSessionId ? '' : ` · ${t.savedOriginDeleted}`
                }`}
                t={t}
                onFeedback={(payload) => handleFeedback(item.videoId, payload)}
                onToggleSave={() => handleRemove(item.videoId)}
              />
              {item.originSessionId && (
                <div className="px-1">
                  <button
                    type="button"
                    onClick={() => onOpenSession(item.originSessionId!)}
                    className="text-xs font-semibold text-[#0D7377] hover:underline"
                  >
                    {t.savedOpenOrigin}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
