import { useMemo, useState } from 'react';
import { ChevronRight, Loader2, Play, Search, X } from 'lucide-react';
import libraryImg from '../assets/images/explore_library_reading_1796000361367.jpg';
import mathImg from '../assets/images/explore_math_notebook_1796000361180.jpg';
import programmingImg from '../assets/images/explore_programming_study_1796000359550.jpg';
import scienceImg from '../assets/images/explore_science_botany_1796000363740.jpg';
import {
  type FeedRecommendationDTO,
  formatDurationMMSS,
  type Locale,
  type SamplePreset,
  type SavedVideoDTO,
} from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import type { ShortVideoItem } from './ShortVideoModal.js';
import { CategoryChip, EmptyStateCard, IconInput } from './ui/DesignPrimitives.js';

interface ExploreViewProps {
  samples: SamplePreset[];
  recommendations: FeedRecommendationDTO[];
  savedVideos: SavedVideoDTO[];
  locale: Locale;
  t: Translations;
  onLaunchSample: (presetId: string) => Promise<void>;
  onOpenShortPlayer: (items: ShortVideoItem[], initialIndex: number) => void;
}

const RECENT_SEARCHES_KEY = 'eduscroll_recent_searches';

const ARTWORK_POOL = [scienceImg, programmingImg, libraryImg, mathImg] as const;

function assignDistinctArtwork(presets: SamplePreset[]): Map<string, string> {
  const result = new Map<string, string>();
  const used = new Set<string>();

  const preferredFor = (preset: SamplePreset): string => {
    const hay = `${preset.title} ${preset.subjectArea} ${preset.slug}`.toLowerCase();
    if (hay.includes('photo') || hay.includes('bio') || hay.includes('ضوئي') || hay.includes('علم')) {
      return preset.language === 'ar' ? libraryImg : scienceImg;
    }
    if (
      hay.includes('algorithm') ||
      hay.includes('binary') ||
      hay.includes('code') ||
      hay.includes('web') ||
      hay.includes('خوارزم') ||
      hay.includes('برمج')
    ) {
      return preset.language === 'ar' ? mathImg : programmingImg;
    }
    if (hay.includes('math') || hay.includes('calc') || hay.includes('رياض')) {
      return mathImg;
    }
    return libraryImg;
  };

  for (const preset of presets) {
    const preferred = preferredFor(preset);
    if (!used.has(preferred)) {
      result.set(preset.id, preferred);
      used.add(preferred);
    } else {
      const nextUnused = ARTWORK_POOL.find((img) => !used.has(img));
      const chosen = nextUnused ?? preferred;
      result.set(preset.id, chosen);
      used.add(chosen);
    }
  }

  return result;
}

function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

function saveRecentSearches(items: string[]): void {
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items.slice(0, 5)));
  } catch {
    // Ignore storage unavailability
  }
}

export function ExploreView({
  samples,
  recommendations,
  savedVideos,
  locale,
  t,
  onLaunchSample,
  onOpenShortPlayer,
}: ExploreViewProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [showAllTrending, setShowAllTrending] = useState(false);

  const allVideos = useMemo<ShortVideoItem[]>(() => {
    const seen = new Set<string>();
    const combined: ShortVideoItem[] = [];
    for (const rec of recommendations) {
      if (seen.has(rec.video.id)) continue;
      seen.add(rec.video.id);
      combined.push({
        video: rec.video,
        viewerState: rec.viewerState,
        matchedConcept: rec.matchedConcept,
        reasonShort: rec.reasonShort,
        sessionId: rec.sessionId,
      });
    }
    for (const sv of savedVideos) {
      if (seen.has(sv.videoId)) continue;
      seen.add(sv.videoId);
      combined.push({
        video: sv.video,
        viewerState: sv.viewerState,
        matchedConcept: sv.preservedTopicLabel,
        sessionId: sv.originSessionId,
        sourceTitle: sv.preservedSourceTitle,
      });
    }
    return combined;
  }, [recommendations, savedVideos]);

  const categories = useMemo(() => {
    const base = [
      { id: 'all', label: t.homeAllTopics },
      { id: 'programming', label: locale === 'ar' ? 'البرمجة' : 'Programming' },
      { id: 'ai', label: locale === 'ar' ? 'الذكاء الاصطناعي' : 'AI' },
      { id: 'science', label: locale === 'ar' ? 'العلوم' : 'Science' },
      { id: 'math', label: locale === 'ar' ? 'الرياضيات' : 'Math' },
    ];
    const discovered = new Set<string>();
    for (const item of allVideos) {
      if (item.matchedConcept) discovered.add(item.matchedConcept);
    }
    for (const concept of Array.from(discovered).slice(0, 4)) {
      if (!base.some((b) => b.label.toLowerCase() === concept.toLowerCase())) {
        base.push({ id: concept.toLowerCase(), label: concept });
      }
    }
    return base;
  }, [allVideos, locale, t.homeAllTopics]);

  const q = query.trim().toLowerCase();

  const filteredSamples = useMemo(() => {
    return samples.filter((s) => {
      const hay = `${s.title} ${s.subtitle} ${s.subjectArea}`.toLowerCase();
      const matchesQuery = !q || hay.includes(q);
      const matchesCat =
        activeCategory === 'all' ||
        hay.includes(activeCategory) ||
        (activeCategory === 'science' && (hay.includes('photo') || hay.includes('biology') || hay.includes('ضوئي'))) ||
        (activeCategory === 'programming' && (hay.includes('algorithm') || hay.includes('code') || hay.includes('خوارزم')));
      return matchesQuery && matchesCat;
    });
  }, [activeCategory, q, samples]);

  const filteredVideos = useMemo(() => {
    return allVideos.filter((item) => {
      const hay = `${item.video.title} ${item.video.channelTitle} ${item.matchedConcept ?? ''}`.toLowerCase();
      const matchesQuery = !q || hay.includes(q);
      const matchesCat =
        activeCategory === 'all' ||
        hay.includes(activeCategory) ||
        (activeCategory === 'science' && (hay.includes('photo') || hay.includes('plant') || hay.includes('cell') || hay.includes('bio')));
      return matchesQuery && matchesCat;
    });
  }, [activeCategory, allVideos, q]);

  const displayedSamples = showAllTrending ? filteredSamples : filteredSamples.slice(0, 6);
  const artworkMap = useMemo(() => assignDistinctArtwork(displayedSamples), [displayedSamples]);
  const nothingFound = filteredSamples.length === 0 && filteredVideos.length === 0;

  function commitSearch(term: string) {
    const clean = term.trim();
    if (!clean) return;
    const next = [clean, ...recentSearches.filter((x) => x.toLowerCase() !== clean.toLowerCase())];
    setRecentSearches(next.slice(0, 5));
    saveRecentSearches(next);
  }

  async function handleLaunch(presetId: string) {
    setLaunchingId(presetId);
    try {
      await onLaunchSample(presetId);
    } finally {
      setLaunchingId(null);
    }
  }

  return (
    <div className="space-y-6 animate-fade-subtle">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)]">
          {t.navExplore}
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          {locale === 'ar'
            ? 'ابحث في المواضيع الدراسية أو افتح حزمة جاهزة لبدء تغذية مقاطع قصيرة.'
            : 'Search study topics or open a curated lesson pack to launch a short-video feed.'}
        </p>
      </header>

      {/* Search Bar & Subject Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commitSearch(query);
        }}
        className="space-y-3"
      >
        <label htmlFor="explore-search-input" className="sr-only">
          {t.exploreSearchPlaceholder}
        </label>
        <IconInput
          id="explore-search-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.exploreSearchPlaceholder}
          leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
          trailingSlot={
            query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={t.exploreClearSearch}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : undefined
          }
        />

        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
          {categories.map((cat) => (
            <CategoryChip
              key={cat.id}
              label={cat.label}
              active={activeCategory === cat.id}
              onClick={() => setActiveCategory(cat.id)}
            />
          ))}
        </div>

        {recentSearches.length > 0 && !query && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-[var(--text-secondary)]">
              {t.exploreRecentSearches}:
            </span>
            {recentSearches.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => setQuery(term)}
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-sage-soft)]"
              >
                {term}
              </button>
            ))}
          </div>
        )}
      </form>

      {nothingFound ? (
        <EmptyStateCard
          icon={<Search className="h-6 w-6" aria-hidden="true" />}
          title={t.exploreEmptySearchTitle}
          description={t.exploreEmptySearchDesc}
        />
      ) : (
        <>
          {/* Curated Topic Packs — Balanced 2-Column Editorial Grid */}
          {displayedSamples.length > 0 && (
            <section className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
                  {t.exploreTrending}
                </h2>
                {filteredSamples.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowAllTrending((prev) => !prev)}
                    className="inline-flex items-center gap-0.5 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                  >
                    <span>{t.exploreSeeAll}</span>
                    <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {displayedSamples.map((preset) => {
                  const busy = launchingId === preset.id;
                  const artwork = artworkMap.get(preset.id) ?? libraryImg;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={launchingId !== null}
                      onClick={() => void handleLaunch(preset.id)}
                      className="group relative aspect-[3/4] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#14141B] text-start shadow-xs transition-all hover:border-[var(--accent-primary)]/60 disabled:opacity-60"
                    >
                      {artwork ? (
                        <img
                          src={artwork}
                          alt={preset.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          className="h-full w-full bg-gradient-to-br from-[#1A1625] via-[#12121A] to-[#0B0B10]"
                        />
                      )}
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent"
                      />

                      <span className="absolute start-2.5 top-2.5 rounded-full bg-black/55 px-2.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-xs">
                        {t.languageLabels[preset.language]}
                      </span>

                      <div className="absolute inset-x-0 bottom-0 space-y-1 p-3 text-white">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-[#F472B6]">
                          {preset.subjectArea}
                        </p>
                        <h3
                          dir={preset.language === 'ar' ? 'rtl' : 'ltr'}
                          className="line-clamp-2 text-sm font-bold leading-snug text-white"
                        >
                          {preset.title}
                        </h3>
                        <div className="flex items-center gap-1 pt-0.5 text-[11px] font-medium text-white/80">
                          {busy ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin text-[#EC4899]" aria-hidden="true" />
                              <span>{t.composerSubmitting}</span>
                            </>
                          ) : (
                            <>
                              <span>{t.exploreStartTopic}</span>
                              <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Recommended Clips Grid */}
          {filteredVideos.length > 0 && (
            <section className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
                  {t.exploreRecommended}
                </h2>
                <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                  {filteredVideos.length} {t.exploreClipsCountLabel}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {filteredVideos.map((item, idx) => (
                  <button
                    key={item.video.id}
                    type="button"
                    onClick={() => onOpenShortPlayer(filteredVideos, idx)}
                    className="group relative aspect-[3/4] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#101116] text-start transition-colors hover:border-[var(--border-strong)]"
                  >
                    {item.video.thumbnailUrl?.trim() ? (
                      <img
                        src={item.video.thumbnailUrl}
                        alt={item.video.title}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="h-full w-full bg-gradient-to-br from-[#1A1625] via-[#12121A] to-[#0B0B10]"
                      />
                    )}
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent"
                    />
                    <span className="absolute end-2 top-2 rounded-md border border-white/15 bg-[#111216]/85 px-2 py-0.5 font-mono text-[10px] font-medium text-white tabular-nums">
                      {formatDurationMMSS(item.video.durationSeconds)}
                    </span>
                    <div className="absolute inset-x-0 bottom-0 space-y-0.5 p-3 text-white">
                      <p
                        dir={item.video.language === 'ar' ? 'rtl' : 'ltr'}
                        className="line-clamp-2 text-xs font-semibold leading-snug"
                      >
                        {item.video.title}
                      </p>
                      <div className="flex items-center gap-1 text-[11px] text-white/80">
                        <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                        <span className="truncate">{item.video.channelTitle}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
