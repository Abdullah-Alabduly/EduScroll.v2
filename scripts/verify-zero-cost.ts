import '../server/env.ts';
import type { CanonicalVideo } from '../src/shared/contracts.ts';
import {
  DEFAULT_INVIDIOUS_INSTANCES,
  InnerTubeProvider,
  InvidiousProvider,
  SerialJitterQueue,
  YouTubeOEmbedVerifier,
  ZeroCostYouTubeEngine,
} from '../server/modules/zero-cost-youtube/index.ts';

// ============================================================================
// Stage 3: Live Zero-Cost YouTube Engine Diagnostic Probe
// Tests real network egress for InnerTube (youtubei.js), Invidious pool,
// YouTube oEmbed, and simulated InnerTube-block failover.
// ============================================================================

const PROBE_QUERY = 'binary search algorithm explained';

interface InstanceAttemptLog {
  origin: string;
  outcome: string;
  latencyMs: number;
}

function formatMs(ms: number): string {
  return `${Math.round(ms)}ms`;
}

function createTracingFetch(logs: InstanceAttemptLog[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    let origin = urlStr;
    try {
      origin = new URL(urlStr).origin;
    } catch {
      // keep raw
    }

    const started = performance.now();
    try {
      const res = await globalThis.fetch(input, init);
      const elapsed = performance.now() - started;
      logs.push({
        origin,
        outcome: `HTTP ${res.status}`,
        latencyMs: Math.round(elapsed),
      });
      return res;
    } catch (err) {
      const elapsed = performance.now() - started;
      const msg = err instanceof Error ? err.message : String(err);
      logs.push({
        origin,
        outcome: `ERROR (${msg.slice(0, 80)})`,
        latencyMs: Math.round(elapsed),
      });
      throw err;
    }
  }) as typeof fetch;
}

async function probeAllDefaultInvidiousInstances(query: string): Promise<void> {
  console.log('\n--- Invidious Default Pool Individual Health Check (3000ms timeout each) ---');
  await Promise.all(
    DEFAULT_INVIDIOUS_INSTANCES.map(async (origin) => {
      const url = new URL(`${origin}/api/v1/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('type', 'video');

      const started = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('TIMEOUT_3000MS')), 3000);
      try {
        const res = await globalThis.fetch(url.toString(), {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        const elapsed = performance.now() - started;
        if (!res.ok) {
          console.log(`  [FAIL] ${origin} -> HTTP ${res.status} (${formatMs(elapsed)})`);
          return;
        }
        const json = (await res.json()) as unknown;
        if (!Array.isArray(json)) {
          console.log(`  [FAIL] ${origin} -> HTTP 200 non-array payload (${formatMs(elapsed)})`);
          return;
        }
        console.log(`  [OK]   ${origin} -> HTTP 200, items=${json.length} (${formatMs(elapsed)})`);
      } catch (err) {
        const elapsed = performance.now() - started;
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`  [FAIL] ${origin} -> ${msg.slice(0, 90)} (${formatMs(elapsed)})`);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

async function main(): Promise<void> {
  console.log('========================================================================');
  console.log('STAGE 3: LIVE ZERO-COST YOUTUBE ENGINE DIAGNOSTIC PROBE');
  console.log(`Query: "${PROBE_QUERY}"`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('========================================================================\n');

  // --------------------------------------------------------------------------
  // 1. Live InnerTube Probe (youtubei.js)
  // --------------------------------------------------------------------------
  console.log('1) LIVE INNERTUBE PROBE (youtubei.js, retrieve_player: false)');
  const innertube = new InnerTubeProvider({
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const t1 = performance.now();
  const innerRes = await innertube.search(PROBE_QUERY, {
    language: 'en',
    limit: 6,
    preferShorts: false,
  });
  const innerLatencyMs = performance.now() - t1;

  console.log(`   status       : ${innerRes.status}`);
  console.log(`   latency      : ${formatMs(innerLatencyMs)}`);
  console.log(`   resultCount  : ${innerRes.videos.length}`);
  if (innerRes.errorReason) {
    console.log(`   errorReason  : ${innerRes.errorReason}`);
  }
  if (innerRes.videos.length > 0) {
    console.log('   top 2 videos :');
    for (const v of innerRes.videos.slice(0, 2)) {
      console.log(`     - [${v.externalVideoId}] "${v.title}" (${v.durationSeconds}s, channel="${v.channelTitle}")`);
    }
  }
  console.log(`   circuitOpen  : ${innertube.isCircuitOpen()}`);

  // --------------------------------------------------------------------------
  // 2. Live Invidious Pool Probe
  // --------------------------------------------------------------------------
  console.log('\n2) LIVE INVIDIOUS POOL PROBE');
  const invLogs: InstanceAttemptLog[] = [];
  const invidious = new InvidiousProvider({
    enableRemoteRefresh: false,
    fetchImpl: createTracingFetch(invLogs),
  });

  const t2 = performance.now();
  const invRes = await invidious.search(PROBE_QUERY, {
    language: 'en',
    limit: 6,
    preferShorts: false,
  });
  const invLatencyMs = performance.now() - t2;

  console.log(`   status           : ${invRes.status}`);
  console.log(`   latency          : ${formatMs(invLatencyMs)}`);
  console.log(`   instanceUsed     : ${invRes.instanceUsed ?? 'none'}`);
  console.log(`   resultCount      : ${invRes.videos.length}`);
  if (invRes.errorReason) {
    console.log(`   errorReason      : ${invRes.errorReason}`);
  }
  console.log('   attempt trace    :');
  for (const log of invLogs) {
    console.log(`     - ${log.origin} -> ${log.outcome} (${log.latencyMs}ms)`);
  }
  if (invRes.videos.length > 0) {
    console.log('   top 2 videos     :');
    for (const v of invRes.videos.slice(0, 2)) {
      console.log(`     - [${v.externalVideoId}] "${v.title}" (${v.durationSeconds}s, channel="${v.channelTitle}")`);
    }
  }

  // Also check every instance in DEFAULT_INVIDIOUS_INSTANCES so we can tune the pool if needed
  await probeAllDefaultInvidiousInstances(PROBE_QUERY);

  // --------------------------------------------------------------------------
  // 3. Live oEmbed Probe
  // --------------------------------------------------------------------------
  console.log('\n3) LIVE OEMBED VERIFIER PROBE');
  const topCandidates: CanonicalVideo[] =
    innerRes.videos.length > 0
      ? innerRes.videos.slice(0, 2)
      : invRes.videos.slice(0, 2);

  if (topCandidates.length === 0) {
    console.log('   No live search videos returned; probing 2 reference YouTube IDs (MFhxShGxHWc, P3YID7liBug) to verify oEmbed egress:');
    topCandidates.push(
      {
        id: 'yt:MFhxShGxHWc',
        provider: 'YOUTUBE',
        externalVideoId: 'MFhxShGxHWc',
        title: 'Reference Video 1',
        description: '',
        channelId: 'unknown',
        channelTitle: 'YouTube',
        thumbnailUrl: 'https://i.ytimg.com/vi/MFhxShGxHWc/hqdefault.jpg',
        durationSeconds: 120,
        language: 'en',
        publishedAt: new Date().toISOString(),
        viewCount: 0,
        embeddable: true,
        externalUrl: 'https://www.youtube.com/watch?v=MFhxShGxHWc',
        embedUrl: 'https://www.youtube-nocookie.com/embed/MFhxShGxHWc',
        cachedAt: new Date().toISOString(),
      },
      {
        id: 'yt:P3YID7liBug',
        provider: 'YOUTUBE',
        externalVideoId: 'P3YID7liBug',
        title: 'Reference Video 2',
        description: '',
        channelId: 'unknown',
        channelTitle: 'YouTube',
        thumbnailUrl: 'https://i.ytimg.com/vi/P3YID7liBug/hqdefault.jpg',
        durationSeconds: 120,
        language: 'en',
        publishedAt: new Date().toISOString(),
        viewCount: 0,
        embeddable: true,
        externalUrl: 'https://www.youtube.com/watch?v=P3YID7liBug',
        embedUrl: 'https://www.youtube-nocookie.com/embed/P3YID7liBug',
        cachedAt: new Date().toISOString(),
      },
    );
  }

  const oembedVerifier = new YouTubeOEmbedVerifier();
  const t3 = performance.now();
  const oembedOut = await oembedVerifier.verifyBatch(topCandidates);
  const oembedLatencyMs = performance.now() - t3;

  console.log(`   batchLatency  : ${formatMs(oembedLatencyMs)}`);
  console.log(`   checkedCount  : ${topCandidates.length}`);
  console.log(`   verifiedCount : ${oembedOut.verified.length}`);
  console.log(`   droppedCount  : ${oembedOut.droppedCount}`);
  console.log(`   failOpenCount : ${oembedOut.failOpenCount}`);
  const verifiedSet = new Set(oembedOut.verified.map((v) => v.externalVideoId));
  for (const c of topCandidates) {
    const passed = verifiedSet.has(c.externalVideoId);
    console.log(`     - [${c.externalVideoId}] ${passed ? 'PASS' : 'FAIL'} — "${c.title}"`);
  }

  // --------------------------------------------------------------------------
  // 4. Simulated Block Failover Check (InnerTube blocked -> Invidious)
  // --------------------------------------------------------------------------
  console.log('\n4) SIMULATED INNERTUBE-BLOCK FAILOVER CHECK');
  const failoverInvLogs: InstanceAttemptLog[] = [];
  const blockedEngine = new ZeroCostYouTubeEngine({
    innertube: new InnerTubeProvider({
      env: { ...process.env, SIMULATE_INNERTUBE_BLOCK: 'true' },
      queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    }),
    invidious: new InvidiousProvider({
      enableRemoteRefresh: false,
      fetchImpl: createTracingFetch(failoverInvLogs),
    }),
    oembedVerifier: new YouTubeOEmbedVerifier(),
  });

  const t4 = performance.now();
  const failoverRes = await blockedEngine.search({
    query: PROBE_QUERY,
    language: 'en',
    limit: 5,
    preferShorts: false,
  });
  const failoverLatencyMs = performance.now() - t4;

  console.log(`   innertubeCircuitOpen : ${failoverRes.healthSnapshot.innertube.open}`);
  console.log(`   innertubeTripReason  : ${failoverRes.healthSnapshot.innertube.lastTripReason ?? 'none'}`);
  console.log(`   winningSource        : ${failoverRes.source}`);
  console.log(`   status               : ${failoverRes.status}`);
  console.log(`   latency              : ${formatMs(failoverLatencyMs)}`);
  console.log(`   resultCount          : ${failoverRes.videos.length}`);
  if (failoverRes.errorReason) {
    console.log(`   errorReason          : ${failoverRes.errorReason}`);
  }
  console.log('   invidious attempts   :');
  for (const log of failoverInvLogs) {
    console.log(`     - ${log.origin} -> ${log.outcome} (${log.latencyMs}ms)`);
  }
  if (failoverRes.videos.length > 0) {
    console.log('   top 2 videos         :');
    for (const v of failoverRes.videos.slice(0, 2)) {
      console.log(`     - [${v.externalVideoId}] "${v.title}" (${v.durationSeconds}s, channel="${v.channelTitle}")`);
    }
  }

  console.log('\n========================================================================');
  console.log('PROBE COMPLETE');
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('Probe failed unexpectedly:', err);
  process.exitCode = 1;
});
