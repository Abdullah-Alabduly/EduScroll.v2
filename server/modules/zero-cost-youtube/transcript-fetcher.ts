import { type CanonicalVideo, normalizeTextNFC } from '../../../src/shared/contracts.ts';

// ============================================================================
// Bounded Optional YouTube Transcript Fetcher (Server-Only)
// - Completely isolated from InnerTubeProvider & its CircuitBreaker/Queue.
// - Hard timeout <= 2,500ms per video, bounded excerpt <= 1,500 chars.
// - Returns `null` silently on any error, timeout, missing captions, or
//   non-YouTube provider.
// ============================================================================

export const HARD_MAX_TRANSCRIPT_TIMEOUT_MS = 2_500;
export const HARD_MAX_TRANSCRIPT_CHARS = 1_500;

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export interface BoundedTranscriptFetchOptions {
  timeoutMs?: number;
  maxChars?: number;
  preferredLanguage?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

interface RawCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ' ';
    });
}

function isAllowedCaptionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'www.youtube.com' ||
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host.endsWith('.googlevideo.com')
    );
  } catch {
    return false;
  }
}

/**
 * Extracts the JSON array assigned to `"captionTracks": [...]` inside YouTube's
 * watch page HTML using a balanced bracket scanner (avoids fragile regex).
 */
export function extractCaptionTracksFromWatchHtml(html: string): RawCaptionTrack[] {
  const marker = '"captionTracks":';
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return [];

  const startIdx = html.indexOf('[', markerIdx + marker.length);
  if (startIdx === -1) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIdx = -1;

  for (let i = startIdx; i < html.length && i - startIdx < 60_000; i += 1) {
    const ch = html[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx === -1) return [];

  try {
    const parsed = JSON.parse(html.slice(startIdx, endIdx + 1)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RawCaptionTrack =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RawCaptionTrack).baseUrl === 'string',
    );
  } catch {
    return [];
  }
}

function selectPreferredCaptionTrack(
  tracks: RawCaptionTrack[],
  preferredLangs: string[],
): RawCaptionTrack | null {
  const valid = tracks.filter(
    (t) => typeof t.baseUrl === 'string' && isAllowedCaptionUrl(t.baseUrl),
  );
  if (valid.length === 0) return null;

  const normalizedPrefs = preferredLangs
    .map((l) => l.trim().toLowerCase().split(/[-_]/)[0] ?? '')
    .filter(Boolean);

  for (const pref of normalizedPrefs) {
    const manual = valid.find(
      (t) =>
        (t.languageCode ?? '').toLowerCase().split(/[-_]/)[0] === pref &&
        t.kind !== 'asr',
    );
    if (manual) return manual;

    const auto = valid.find(
      (t) => (t.languageCode ?? '').toLowerCase().split(/[-_]/)[0] === pref,
    );
    if (auto) return auto;
  }

  return valid.find((t) => t.kind !== 'asr') ?? valid[0] ?? null;
}

/**
 * Parses YouTube timedtext XML or JSON3 payloads into clean plain text.
 */
export function parseTimedTextPayload(rawPayload: string, maxChars: number): string | null {
  const trimmed = rawPayload.trim();
  if (!trimmed) return null;

  const segments: string[] = [];

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        events?: Array<{ segs?: Array<{ utf8?: string }> }>;
      };
      if (Array.isArray(parsed.events)) {
        for (const ev of parsed.events) {
          if (!Array.isArray(ev?.segs)) continue;
          for (const seg of ev.segs) {
            if (typeof seg?.utf8 === 'string' && seg.utf8.trim()) {
              segments.push(seg.utf8);
            }
          }
        }
      }
    } catch {
      return null;
    }
  } else {
    const matches = trimmed.matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/gi);
    for (const m of matches) {
      const inner = (m[1] ?? '').replace(/<[^>]+>/g, ' ');
      const decoded = decodeHtmlEntities(inner).trim();
      if (decoded) segments.push(decoded);
    }
  }

  if (segments.length === 0) return null;

  const cleaned = normalizeTextNFC(segments.join(' '))
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 12) return null;
  return cleaned.slice(0, maxChars).trim();
}

/**
 * Fetches an optional, bounded YouTube transcript excerpt (<= 1,500 chars) under a
 * hard <= 2,500ms budget without touching `InnerTubeProvider` or its circuit breaker.
 */
export async function fetchBoundedYouTubeTranscriptExcerpt(
  video: Pick<CanonicalVideo, 'externalVideoId' | 'provider' | 'language' | 'defaultAudioLanguage'>,
  options: BoundedTranscriptFetchOptions = {},
): Promise<string | null> {
  const provider = video.provider ?? 'YOUTUBE';
  if (provider !== 'YOUTUBE') return null;

  const videoId = (video.externalVideoId ?? '').trim();
  if (!YOUTUBE_ID_PATTERN.test(videoId)) return null;

  if (options.signal?.aborted) return null;

  const timeoutMs = Math.max(
    100,
    Math.min(HARD_MAX_TRANSCRIPT_TIMEOUT_MS, Math.floor(options.timeoutMs ?? HARD_MAX_TRANSCRIPT_TIMEOUT_MS)),
  );
  const maxChars = Math.max(
    100,
    Math.min(HARD_MAX_TRANSCRIPT_CHARS, Math.floor(options.maxChars ?? HARD_MAX_TRANSCRIPT_CHARS)),
  );
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const watchRes = await fetchFn(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!watchRes.ok) return null;

    const html = await watchRes.text();
    const tracks = extractCaptionTracksFromWatchHtml(html);
    const chosen = selectPreferredCaptionTrack(tracks, [
      options.preferredLanguage ?? '',
      video.defaultAudioLanguage ?? '',
      video.language ?? '',
      'en',
    ]);
    if (!chosen?.baseUrl) return null;

    const captionRes = await fetchFn(chosen.baseUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!captionRes.ok) return null;

    const payload = await captionRes.text();
    return parseTimedTextPayload(payload, maxChars);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}
