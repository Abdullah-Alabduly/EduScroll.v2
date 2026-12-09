import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANTI_FLASH_SETTLE_DELAY_MS,
  buildStablePlayerKey,
  buildYouTubeFallbackEmbedSrc,
  buildYouTubePlayerVars,
  checkAndLoopYouTubeBeforeEnd,
  detectHtml5VideoIsVertical,
  getOrientationLayoutClasses,
  handleYouTubePlayerStateChange,
  invokeYouTubePlaybackCommand,
  resolveEffectiveVideoOrientation,
  shouldPreemptivelyLoopYouTube,
  shouldShowAntiFlashCurtain,
  shouldShowCenteredPlayIcon,
  YOUTUBE_PURE_PLAYER_VARS,
} from './reels-video-player.ts';
import { YT_PLAYER_STATE } from './youtube-iframe-api.ts';

test('YOUTUBE_PURE_PLAYER_VARS enforces exact pure-video YouTube IFrame API params', () => {
  assert.deepEqual(YOUTUBE_PURE_PLAYER_VARS, {
    controls: 0,
    fs: 0,
    rel: 0,
    iv_load_policy: 3,
    disablekb: 1,
    playsinline: 1,
    cc_load_policy: 0,
    modestbranding: 1,
    enablejsapi: 1,
    loop: 1,
  });

  const vars = buildYouTubePlayerVars('dQw4w9WgXcQ', {
    autoplay: true,
    muted: false,
    origin: 'http://localhost:3000',
  });
  assert.equal(vars.controls, 0);
  assert.equal(vars.fs, 0);
  assert.equal(vars.rel, 0);
  assert.equal(vars.iv_load_policy, 3);
  assert.equal(vars.disablekb, 1);
  assert.equal(vars.playsinline, 1);
  assert.equal(vars.cc_load_policy, 0);
  assert.equal(vars.modestbranding, 1);
  assert.equal(vars.enablejsapi, 1);
  assert.equal(vars.loop, 1);
  assert.equal(vars.playlist, 'dQw4w9WgXcQ');
  assert.equal(vars.origin, 'http://localhost:3000');

  const fallbackSrc = buildYouTubeFallbackEmbedSrc('dQw4w9WgXcQ', {
    autoplay: true,
    muted: true,
  });
  const parsed = new URL(fallbackSrc);
  assert.equal(parsed.origin, 'https://www.youtube-nocookie.com');
  assert.equal(parsed.searchParams.get('controls'), '0');
  assert.equal(parsed.searchParams.get('fs'), '0');
  assert.equal(parsed.searchParams.get('rel'), '0');
  assert.equal(parsed.searchParams.get('iv_load_policy'), '3');
  assert.equal(parsed.searchParams.get('disablekb'), '1');
  assert.equal(parsed.searchParams.get('playsinline'), '1');
  assert.equal(parsed.searchParams.get('cc_load_policy'), '0');
  assert.equal(parsed.searchParams.get('modestbranding'), '1');
  assert.equal(parsed.searchParams.get('enablejsapi'), '1');
  assert.equal(parsed.searchParams.get('loop'), '1');
  assert.equal(parsed.searchParams.get('playlist'), 'dQw4w9WgXcQ');
});

test('getOrientationLayoutClasses renders vertical videos full-screen with overscan clip and horizontal videos centered 16:9 on black without cropping', () => {
  const vertical = getOrientationLayoutClasses(true);
  assert.match(vertical.stageClassName, /\bh-full\b/);
  assert.match(vertical.stageClassName, /\bw-full\b/);
  assert.match(vertical.stageClassName, /\boverflow-hidden\b/);
  assert.match(vertical.frameClassName, /\bh-full\b/);
  assert.match(vertical.frameClassName, /\bw-full\b/);
  assert.match(vertical.frameClassName, /\boverflow-hidden\b/);
  assert.doesNotMatch(vertical.frameClassName, /\baspect-video\b/);
  assert.match(vertical.iframeContainerClassName, /\bh-\[114%\]/);
  assert.match(vertical.iframeContainerClassName, /\btop-1\/2\b/);
  assert.match(vertical.iframeContainerClassName, /-translate-y-1\/2/);
  assert.match(vertical.iframeContainerClassName, /pointer-events-none/);

  const horizontal = getOrientationLayoutClasses(false);
  assert.match(horizontal.stageClassName, /\bflex\b/);
  assert.match(horizontal.stageClassName, /\bitems-center\b/);
  assert.match(horizontal.stageClassName, /\bjustify-center\b/);
  assert.match(horizontal.stageClassName, /\bbg-black\b/);
  assert.match(horizontal.frameClassName, /\bw-full\b/);
  assert.match(horizontal.frameClassName, /\baspect-video\b/);
  assert.doesNotMatch(horizontal.frameClassName, /\bh-\[104%\]/);
  assert.doesNotMatch(horizontal.iframeContainerClassName, /\bh-\[114%\]/);
  assert.doesNotMatch(horizontal.iframeContainerClassName, /-translate-y-1\/2/);
  assert.match(horizontal.mediaClassName, /\bobject-contain\b/);
  assert.match(horizontal.thumbnailClassName, /\bobject-contain\b/);
  assert.match(horizontal.iframeContainerClassName, /pointer-events-none/);
});

test('HTML5 video onLoadedMetadata orientation fallback detects portrait vs landscape accurately', () => {
  assert.equal(detectHtml5VideoIsVertical(720, 1280), true);
  assert.equal(detectHtml5VideoIsVertical(1920, 1080), false);
  assert.equal(detectHtml5VideoIsVertical(1080, 1080), false);
  assert.equal(detectHtml5VideoIsVertical(0, 1080), null);
  assert.equal(detectHtml5VideoIsVertical(Number.NaN, 1080), null);

  // When backend metadata is missing, HTML5 video detected orientation drives layout
  assert.equal(
    resolveEffectiveVideoOrientation(
      {
        provider: 'WIKIMEDIA',
        externalUrl: 'https://commons.wikimedia.org/wiki/File:Demo.webm',
        directVideoUrl: 'https://upload.wikimedia.org/demo.webm',
        title: 'Portrait demonstration',
      },
      true,
    ),
    true,
  );

  // When direct video had default false without explicit dimensions, metadata overrides cleanly
  assert.equal(
    resolveEffectiveVideoOrientation(
      {
        provider: 'WIKIMEDIA',
        isVertical: false,
        externalUrl: 'https://commons.wikimedia.org/wiki/File:Demo.webm',
        directVideoUrl: 'https://upload.wikimedia.org/demo.webm',
        title: 'Portrait demonstration',
      },
      true,
    ),
    true,
  );

  // Explicit YouTube backend isVertical flag is respected
  assert.equal(
    resolveEffectiveVideoOrientation(
      {
        provider: 'YOUTUBE',
        isVertical: true,
        externalUrl: 'https://www.youtube.com/shorts/AbCdEf12345',
        title: 'Short clip',
      },
      null,
    ),
    true,
  );
  assert.equal(
    resolveEffectiveVideoOrientation(
      {
        provider: 'YOUTUBE',
        isVertical: false,
        externalUrl: 'https://www.youtube.com/watch?v=AbCdEf12345',
        title: 'Horizontal clip',
      },
      null,
    ),
    false,
  );
});

test('buildStablePlayerKey never includes playback or mute state', () => {
  const key = buildStablePlayerKey('YOUTUBE', 'dQw4w9WgXcQ');
  assert.equal(key, 'YOUTUBE:dQw4w9WgXcQ');
  assert.doesNotMatch(key, /play|pause|mute/i);
});

test('shouldShowCenteredPlayIcon shows ONLY when active and paused', () => {
  assert.equal(shouldShowCenteredPlayIcon(true, false), true);
  assert.equal(shouldShowCenteredPlayIcon(true, true), false);
  assert.equal(shouldShowCenteredPlayIcon(false, false), false);
  assert.equal(shouldShowCenteredPlayIcon(false, true), false);
});

test('handleYouTubePlayerStateChange syncs PLAYING/PAUSED and loops ENDED cleanly without end screens', () => {
  const calls: string[] = [];
  const fakePlayer = {
    seekTo: (seconds: number, allowSeekAhead?: boolean) => {
      calls.push(`seekTo:${seconds}:${String(allowSeekAhead)}`);
    },
    playVideo: () => {
      calls.push('playVideo');
    },
    pauseVideo: () => {
      calls.push('pauseVideo');
    },
  };

  assert.deepEqual(handleYouTubePlayerStateChange(YT_PLAYER_STATE.PLAYING, fakePlayer), {
    isPlaying: true,
  });
  assert.deepEqual(handleYouTubePlayerStateChange(YT_PLAYER_STATE.PAUSED, fakePlayer), {
    isPlaying: false,
  });
  assert.equal(handleYouTubePlayerStateChange(YT_PLAYER_STATE.BUFFERING, fakePlayer), null);
  assert.deepEqual(handleYouTubePlayerStateChange(YT_PLAYER_STATE.ENDED, fakePlayer), {
    isPlaying: true,
  });
  assert.deepEqual(calls, ['seekTo:0:true', 'playVideo']);
});

test('invokeYouTubePlaybackCommand invokes direct playVideo / pauseVideo methods only', () => {
  const calls: string[] = [];
  const fakePlayer = {
    playVideo: () => calls.push('playVideo'),
    pauseVideo: () => calls.push('pauseVideo'),
  };

  assert.equal(invokeYouTubePlaybackCommand(fakePlayer, false), true);
  assert.equal(invokeYouTubePlaybackCommand(fakePlayer, true), true);
  assert.equal(invokeYouTubePlaybackCommand(null, true), false);
  assert.deepEqual(calls, ['pauseVideo', 'playVideo']);
});

test('Anti-flash curtain stays visible until YouTube reaches PLAYING + settle delay', () => {
  assert.equal(ANTI_FLASH_SETTLE_DELAY_MS, 350);
  // Inactive slides stay covered
  assert.equal(
    shouldShowAntiFlashCurtain({ isActive: false, provider: 'YOUTUBE', isCurtainRevealed: false }),
    true,
  );
  assert.equal(
    shouldShowAntiFlashCurtain({ isActive: false, provider: 'YOUTUBE', isCurtainRevealed: true }),
    true,
  );
  // Active YouTube slide stays covered while initializing/buffering
  assert.equal(
    shouldShowAntiFlashCurtain({ isActive: true, provider: 'YOUTUBE', isCurtainRevealed: false }),
    true,
  );
  // Active YouTube slide fades out only after PLAYING + settle delay reveals it
  assert.equal(
    shouldShowAntiFlashCurtain({ isActive: true, provider: 'YOUTUBE', isCurtainRevealed: true }),
    false,
  );
  // Non-YouTube active slides do not use the YouTube anti-flash curtain
  assert.equal(
    shouldShowAntiFlashCurtain({ isActive: true, provider: 'WIKIMEDIA', isCurtainRevealed: false }),
    false,
  );
});

test('Pre-end seamless loop guard seeks back to 0 right before video ends to prevent end-screen cards', () => {
  assert.equal(shouldPreemptivelyLoopYouTube(0, 30), false);
  assert.equal(shouldPreemptivelyLoopYouTube(15, 30), false);
  assert.equal(shouldPreemptivelyLoopYouTube(29.4, 30), false);
  assert.equal(shouldPreemptivelyLoopYouTube(29.55, 30), true);
  assert.equal(shouldPreemptivelyLoopYouTube(29.9, 30), true);
  assert.equal(shouldPreemptivelyLoopYouTube(1.8, 1.9), false); // too-short / uninitialized guard
  assert.equal(shouldPreemptivelyLoopYouTube(Number.NaN, 30), false);

  const calls: string[] = [];
  const nearEndPlayer = {
    getCurrentTime: () => 29.7,
    getDuration: () => 30,
    seekTo: (s: number, allowSeekAhead?: boolean) => calls.push(`seekTo:${s}:${String(allowSeekAhead)}`),
    playVideo: () => calls.push('playVideo'),
  };
  assert.equal(checkAndLoopYouTubeBeforeEnd(nearEndPlayer), true);
  assert.deepEqual(calls, ['seekTo:0:true', 'playVideo']);

  const midPlaybackCalls: string[] = [];
  const midPlayer = {
    getCurrentTime: () => 10,
    getDuration: () => 30,
    seekTo: (s: number) => midPlaybackCalls.push(`seekTo:${s}`),
    playVideo: () => midPlaybackCalls.push('playVideo'),
  };
  assert.equal(checkAndLoopYouTubeBeforeEnd(midPlayer), false);
  assert.deepEqual(midPlaybackCalls, []);
});
