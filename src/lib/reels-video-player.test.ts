import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStablePlayerKey,
  buildYouTubeFallbackEmbedSrc,
  buildYouTubePlayerVars,
  detectHtml5VideoIsVertical,
  getOrientationLayoutClasses,
  handleYouTubePlayerStateChange,
  invokeYouTubePlaybackCommand,
  resolveEffectiveVideoOrientation,
  shouldShowCenteredPlayIcon,
  YOUTUBE_PURE_PLAYER_VARS,
} from './reels-video-player.ts';
import { YT_PLAYER_STATE } from './youtube-iframe-api.ts';

test('YOUTUBE_PURE_PLAYER_VARS enforces exact pure-video YouTube IFrame API params', () => {
  assert.deepEqual(YOUTUBE_PURE_PLAYER_VARS, {
    controls: 0,
    modestbranding: 1,
    rel: 0,
    iv_load_policy: 3,
    disablekb: 1,
    fs: 0,
    playsinline: 1,
  });

  const vars = buildYouTubePlayerVars('dQw4w9WgXcQ', {
    autoplay: true,
    muted: false,
    origin: 'http://localhost:3000',
  });
  assert.equal(vars.controls, 0);
  assert.equal(vars.modestbranding, 1);
  assert.equal(vars.rel, 0);
  assert.equal(vars.iv_load_policy, 3);
  assert.equal(vars.disablekb, 1);
  assert.equal(vars.fs, 0);
  assert.equal(vars.playsinline, 1);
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
  assert.equal(parsed.searchParams.get('modestbranding'), '1');
  assert.equal(parsed.searchParams.get('rel'), '0');
  assert.equal(parsed.searchParams.get('iv_load_policy'), '3');
  assert.equal(parsed.searchParams.get('disablekb'), '1');
  assert.equal(parsed.searchParams.get('fs'), '0');
  assert.equal(parsed.searchParams.get('playsinline'), '1');
});

test('getOrientationLayoutClasses renders vertical videos full-screen and horizontal videos centered 16:9 on black', () => {
  const vertical = getOrientationLayoutClasses(true);
  assert.match(vertical.stageClassName, /\bh-full\b/);
  assert.match(vertical.stageClassName, /\bw-full\b/);
  assert.match(vertical.frameClassName, /\bh-full\b/);
  assert.match(vertical.frameClassName, /\bw-full\b/);
  assert.doesNotMatch(vertical.frameClassName, /\baspect-video\b/);
  assert.match(vertical.iframeContainerClassName, /pointer-events-none/);

  const horizontal = getOrientationLayoutClasses(false);
  assert.match(horizontal.stageClassName, /\bflex\b/);
  assert.match(horizontal.stageClassName, /\bitems-center\b/);
  assert.match(horizontal.stageClassName, /\bjustify-center\b/);
  assert.match(horizontal.stageClassName, /\bbg-black\b/);
  assert.match(horizontal.frameClassName, /\bw-full\b/);
  assert.match(horizontal.frameClassName, /\baspect-video\b/);
  assert.doesNotMatch(horizontal.frameClassName, /\bh-\[104%\]/);
  assert.match(horizontal.mediaClassName, /\bobject-contain\b/);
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
