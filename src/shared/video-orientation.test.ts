import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectIsVerticalVideo,
  hasExplicitVideoDimensions,
  resolveVideoIsVertical,
} from './video-orientation.ts';

test('detectIsVerticalVideo returns true when URL contains /shorts/', () => {
  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      title: 'Standard physics concept',
    }),
    true,
  );

  assert.equal(
    detectIsVerticalVideo({
      externalUrl: 'https://m.youtube.com/SHORTS/AbCdEf12345?feature=share',
      title: 'Quick tip',
    }),
    true,
  );
});

test('detectIsVerticalVideo returns true when title or tags contain #shorts (case-insensitive)', () => {
  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/watch?v=AbCdEf12345',
      title: 'Newton Second Law Explained #Shorts',
    }),
    true,
  );

  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/watch?v=AbCdEf12345',
      title: 'Organic Chemistry Reaction',
      tags: ['chemistry', '#SHORTS', 'study'],
    }),
    true,
  );
});

test('detectIsVerticalVideo returns true when metadata or oEmbed dimensions have height > width', () => {
  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/watch?v=AbCdEf12345',
      title: 'Calculus derivative trick',
      width: 113,
      height: 200,
    }),
    true,
  );

  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.dailymotion.com/video/x8abcde',
      title: 'Vertical biology clip',
      aspectRatio: 0.5625,
    }),
    true,
  );
});

test('detectIsVerticalVideo returns false for standard horizontal 16:9 videos', () => {
  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Complete Linear Algebra Lecture',
      tags: ['math', 'linear algebra', 'education'],
      width: 200,
      height: 113,
    }),
    false,
  );

  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.dailymotion.com/video/x9fghij',
      title: 'Horizontal clip',
      aspectRatio: 1.777,
    }),
    false,
  );

  // Even a short-duration video without /shorts/, #shorts, or vertical dimensions defaults to false
  assert.equal(
    detectIsVerticalVideo({
      url: 'https://www.youtube.com/watch?v=12345678901',
      title: 'Short 40s horizontal animation',
    }),
    false,
  );
});

test('hasExplicitVideoDimensions checks positive finite width and height', () => {
  assert.equal(hasExplicitVideoDimensions({ width: 1080, height: 1920 }), true);
  assert.equal(hasExplicitVideoDimensions({ width: 0, height: 1920 }), false);
  assert.equal(hasExplicitVideoDimensions({ width: undefined, height: 1080 }), false);
  assert.equal(hasExplicitVideoDimensions({}), false);
});

test('resolveVideoIsVertical respects explicit boolean flag or computes fallback', () => {
  assert.equal(
    resolveVideoIsVertical({
      isVertical: true,
      externalUrl: 'https://www.youtube.com/watch?v=AbCdEf12345',
      title: 'No hashtag in title',
    }),
    true,
  );

  assert.equal(
    resolveVideoIsVertical({
      isVertical: false,
      externalUrl: 'https://www.youtube.com/watch?v=AbCdEf12345',
      title: 'Regular horizontal lesson',
    }),
    false,
  );

  // Missing boolean falls back to URL/title/dimension detection
  assert.equal(
    resolveVideoIsVertical({
      externalUrl: 'https://www.youtube.com/shorts/AbCdEf12345',
      title: 'Fallback vertical detection',
    }),
    true,
  );
});
