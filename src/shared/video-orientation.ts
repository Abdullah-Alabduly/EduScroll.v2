export interface VideoOrientationInput {
  url?: string | null;
  externalUrl?: string | null;
  urls?: Array<string | null | undefined>;
  title?: string | null;
  tags?: Array<string | null | undefined> | null;
  width?: number | null;
  height?: number | null;
  aspectRatio?: number | null;
  explicitIsVertical?: boolean | null;
}

const SHORTS_URL_PATTERN = /\/shorts\//i;
const SHORTS_TAG_PATTERN = /#shorts\b/i;

/**
 * Deterministic backend & frontend video orientation detector.
 * Returns `true` (vertical Shorts/Reels) if:
 *  - Any video URL contains `/shorts/`
 *  - The title or tags contain `#shorts` (case-insensitive)
 *  - Video metadata or oEmbed dimensions indicate `height > width` (or `aspectRatio < 1`)
 * Returns `false` for standard horizontal (16:9) videos.
 */
export function detectIsVerticalVideo(input: VideoOrientationInput): boolean {
  // 1. URL contains `/shorts/`
  const candidateUrls: Array<string | null | undefined> = [
    input.url,
    input.externalUrl,
    ...(Array.isArray(input.urls) ? input.urls : []),
  ];
  for (const rawUrl of candidateUrls) {
    if (typeof rawUrl === 'string' && SHORTS_URL_PATTERN.test(rawUrl)) {
      return true;
    }
  }

  // 2. Title or tags contain `#shorts` (case-insensitive)
  if (typeof input.title === 'string' && SHORTS_TAG_PATTERN.test(input.title)) {
    return true;
  }

  if (Array.isArray(input.tags)) {
    for (const rawTag of input.tags) {
      if (typeof rawTag === 'string' && SHORTS_TAG_PATTERN.test(rawTag)) {
        return true;
      }
    }
  }

  // 3. Video metadata or oEmbed dimensions indicate `height > width`
  if (
    typeof input.width === 'number' &&
    typeof input.height === 'number' &&
    Number.isFinite(input.width) &&
    Number.isFinite(input.height) &&
    input.width > 0 &&
    input.height > 0
  ) {
    if (input.height > input.width) {
      return true;
    }
  }

  if (
    typeof input.aspectRatio === 'number' &&
    Number.isFinite(input.aspectRatio) &&
    input.aspectRatio > 0 &&
    input.aspectRatio < 1
  ) {
    return true;
  }

  if (input.explicitIsVertical === true) {
    return true;
  }

  return false;
}

/**
 * Checks whether reliable numeric dimension metadata is present on a video object.
 */
export function hasExplicitVideoDimensions(video: {
  width?: number | null;
  height?: number | null;
}): boolean {
  return (
    typeof video.width === 'number' &&
    typeof video.height === 'number' &&
    Number.isFinite(video.width) &&
    Number.isFinite(video.height) &&
    video.width > 0 &&
    video.height > 0
  );
}

/**
 * Ensures any video-like object carries a guaranteed boolean `isVertical` flag.
 */
export function resolveVideoIsVertical(video: {
  isVertical?: boolean;
  externalUrl?: string | null;
  embedUrl?: string | null;
  directVideoUrl?: string | null;
  title?: string | null;
  tags?: string[] | null;
  width?: number | null;
  height?: number | null;
}): boolean {
  return detectIsVerticalVideo({
    urls: [video.externalUrl, video.embedUrl, video.directVideoUrl],
    title: video.title,
    tags: video.tags,
    width: video.width,
    height: video.height,
    explicitIsVertical: video.isVertical === true,
  });
}
