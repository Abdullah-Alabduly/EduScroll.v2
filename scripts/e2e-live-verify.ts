/**
 * Stage 5: End-to-End Live Document Upload, Source Provenance & YouTube Priority Verification.
 * Isolated verification harness under scripts/ — zero production code edits.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

interface SseEventRecord {
  event: string;
  elapsedMs: number;
  data: Record<string, unknown>;
}

interface ParsedZeroCostHit {
  ts: string;
  unitId?: string;
  source: string;
  videoCount: number;
  tiersAttempted?: number;
  winningTier?: number;
}

interface ParsedZeroCostBlocked {
  ts: string;
  unitId?: string;
  reason?: string;
  tiersAttempted?: number;
}

interface RunSummary {
  label: string;
  sessionId: string;
  sourceId: string;
  uploadMs: number;
  timeToContextLockMs: number | null;
  timeToFirstPageExtractedMs: number | null;
  timeToFirstVideoMs: number | null;
  totalStreamDurationMs: number;
  completedCleanly: boolean;
  contextProfile: Record<string, unknown> | null;
  errorEvents: SseEventRecord[];
  pagesExtracted: Array<{
    pageNumber: number;
    mainConceptTitle: string;
    subConceptCount: number;
    subConcepts: Array<{ id: string; title: string; searchQueries: string[] }>;
  }>;
  failoverEvents: SseEventRecord[];
  reels: Array<{
    pageNumber: number;
    subConceptId: string;
    subConceptTitle: string;
    provider: string;
    externalVideoId: string;
    videoId: string;
    channelTitle: string;
    title: string;
    durationSeconds: number;
    matchScore: number;
    embedUrl: string | null;
    directVideoUrl: string | null;
  }>;
  zeroCostHits: ParsedZeroCostHit[];
  zeroCostBlocks: ParsedZeroCostBlocked[];
  structuredYoutubeLogs: Array<Record<string, unknown>>;
  orchestratorLines: string[];
  fallbackLines: string[];
  circuitLines: string[];
  oembedChecks: Record<string, { ok: boolean; status: number; latencyMs: number }>;
  sqlite: {
    videosCount: number;
    persistedReelIdsFound: number;
    persistedReelIdsMissing: string[];
    discoveryCacheRows: number;
    discoveryCacheEntries: Array<{
      query_key: string;
      provider: string;
      result_count: number;
    }>;
    quotaUnitsUsedTotal: number;
    quotaRows: Array<{
      date_key: string;
      provider: string;
      used_units: number;
      daily_limit: number;
    }>;
  };
}

/**
 * Generates a minimal, spec-compliant multi-page PDF buffer using standard Type1 Helvetica
 * with exact byte xref offsets and explicit paragraph spacing so pdfjs-dist extracts clean
 * headings and paragraphs per page.
 */
function buildMinimalPdfBuffer(pages: Array<Array<string[]>>): Buffer {
  const objects: string[] = [];
  const fontObjId = 3;
  const pageObjIds: number[] = [];
  const contentObjIds: number[] = [];

  let nextId = 4;
  for (let i = 0; i < pages.length; i++) {
    pageObjIds.push(nextId++);
    contentObjIds.push(nextId++);
  }

  const escapePdfText = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push(
    `${fontObjId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );

  for (let i = 0; i < pages.length; i++) {
    const blocks = pages[i]!;
    const pageId = pageObjIds[i]!;
    const contentId = contentObjIds[i]!;

    const streamOps: string[] = ['BT', '/F1 11 Tf'];
    let y = 750;
    for (let bi = 0; bi < blocks.length; bi++) {
      const lines = blocks[bi]!;
      for (const line of lines) {
        streamOps.push(`1 0 0 1 50 ${y} Tm (${escapePdfText(line)}) Tj`);
        y -= 15;
      }
      // Extra vertical paragraph break between blocks
      y -= 24;
    }
    streamOps.push('ET');
    const streamBody = streamOps.join('\n');
    const streamLen = Buffer.byteLength(streamBody, 'utf8');

    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    );
  }

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'utf8')];
  const offsets: number[] = [0];
  let cursor = chunks[0]!.length;

  for (const objStr of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(objStr, 'utf8');
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefStart = cursor;
  const xrefLines: string[] = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f '];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]!).padStart(10, '0')} 00000 n `);
  }
  const trailer = [
    ...xrefLines,
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefStart),
    '%%EOF\n',
  ].join('\n');
  chunks.push(Buffer.from(trailer, 'utf8'));

  return Buffer.concat(chunks);
}

interface SpawnedServer {
  proc: ChildProcess;
  baseUrl: string;
  dbPath: string;
  logs: string[];
  getLogsSince: (idx: number) => string[];
  stop: () => Promise<void>;
}

async function startIsolatedServer(options: {
  port: number;
  dbPath: string;
  simulateInnerTubeBlock?: boolean;
}): Promise<SpawnedServer> {
  const logs: string[] = [];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(options.port),
    SQLITE_DB_PATH: options.dbPath,
    YOUTUBE_DISCOVERY_MODE: 'zero_cost_only',
    SIMULATE_INNERTUBE_BLOCK: options.simulateInnerTubeBlock ? 'true' : 'false',
  };

  // Spawn node directly in its own process group so stopping kills every descendant cleanly.
  const proc = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const handleChunk = (buf: Buffer) => {
    const text = buf.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) logs.push(line);
    }
  };
  proc.stdout?.on('data', handleChunk);
  proc.stderr?.on('data', handleChunk);

  const killGroup = (sig: NodeJS.Signals) => {
    if (proc.pid) {
      try {
        process.kill(-proc.pid, sig);
      } catch {
        try {
          proc.kill(sig);
        } catch {
          // already exited
        }
      }
    }
  };

  const baseUrl = `http://127.0.0.1:${options.port}`;
  const startDeadline = Date.now() + 25_000;
  while (Date.now() < startDeadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health/live`);
      if (res.ok) break;
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  const readyRes = await fetch(`${baseUrl}/api/v1/health/ready`);
  if (!readyRes.ok) {
    killGroup('SIGKILL');
    throw new Error(`Server failed to become ready on ${baseUrl}. Logs:\n${logs.join('\n')}`);
  }

  return {
    proc,
    baseUrl,
    dbPath: options.dbPath,
    logs,
    getLogsSince: (idx: number) => logs.slice(idx),
    stop: async () => {
      if (proc.exitCode === null) {
        killGroup('SIGTERM');
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            killGroup('SIGKILL');
            resolve();
          }, 2500);
          proc.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      proc.stdout?.destroy();
      proc.stderr?.destroy();
    },
  };
}

function extractCookieHeader(res: Response): string {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
  if (rawList.length > 0) {
    return rawList.map((c) => c.split(';')[0]!).join('; ');
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[a-zA-Z0-9_-]+=)/)
    .map((c) => c.split(';')[0]!.trim())
    .join('; ');
}

async function registerTempUser(baseUrl: string, email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-eduscroll-client': 'web',
    },
    body: JSON.stringify({
      email,
      password: 'Stage5VerifyPassword!',
      displayName: 'Stage 5 E2E Verifier',
      preferredLocale: 'en',
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Register failed (${res.status}): ${body}`);
  }
  const cookie = extractCookieHeader(res);
  if (!cookie) {
    throw new Error('No auth cookies returned from /api/v1/auth/register');
  }
  return cookie;
}

async function uploadPdfAndStream(options: {
  server: SpawnedServer;
  cookie: string;
  label: string;
  filename: string;
  pdfBuffer: Buffer;
}): Promise<RunSummary> {
  const logOffset = options.server.logs.length;

  const uploadStart = Date.now();
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(options.pdfBuffer)], { type: 'application/pdf' }),
    options.filename,
  );
  form.append('progressive', 'true');
  form.append('targetLanguages', JSON.stringify(['en']));
  form.append('maxDurationSeconds', '240');

  const uploadRes = await fetch(`${options.server.baseUrl}/api/v1/sources/pdf`, {
    method: 'POST',
    headers: {
      'x-eduscroll-client': 'web',
      Cookie: options.cookie,
    },
    body: form,
  });

  const uploadMs = Date.now() - uploadStart;
  if (!uploadRes.ok) {
    const body = await uploadRes.text();
    throw new Error(`[${options.label}] PDF upload failed (${uploadRes.status}): ${body}`);
  }
  const uploadJson = (await uploadRes.json()) as {
    data: { sessionId: string; sourceId: string; status: string };
  };
  const { sessionId, sourceId } = uploadJson.data;

  const streamStart = Date.now();
  const sseRes = await fetch(
    `${options.server.baseUrl}/api/v1/sessions/${sessionId}/progressive-stream`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-eduscroll-client': 'web',
        Cookie: options.cookie,
      },
      body: JSON.stringify({
        targetLanguage: 'en',
        maxDurationSeconds: 240,
      }),
    },
  );

  if (!sseRes.ok || !sseRes.body) {
    const body = await sseRes.text();
    throw new Error(`[${options.label}] SSE stream failed (${sseRes.status}): ${body}`);
  }

  const events: SseEventRecord[] = [];
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length > 0) {
        const rawData = dataLines.join('\n');
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(rawData) as Record<string, unknown>;
        } catch {
          parsed = { raw: rawData };
        }
        events.push({
          event: eventName,
          elapsedMs: Date.now() - streamStart,
          data: parsed,
        });
      }
      sepIdx = buffer.indexOf('\n\n');
    }
  }

  const totalStreamDurationMs = Date.now() - streamStart;
  const runLogs = options.server.getLogsSince(logOffset);

  const contextLockEvent = events.find((e) => e.event === 'context_lock');
  const timeToContextLockMs = contextLockEvent?.elapsedMs ?? null;
  const contextProfile =
    contextLockEvent && typeof contextLockEvent.data.contextProfile === 'object'
      ? (contextLockEvent.data.contextProfile as Record<string, unknown>)
      : null;

  const timeToFirstPageExtractedMs =
    events.find((e) => e.event === 'page_extracted')?.elapsedMs ?? null;
  const timeToFirstVideoMs =
    events.find((e) => e.event === 'videos_discovered')?.elapsedMs ?? null;
  const completedCleanly = events.some((e) => e.event === 'completed');
  const errorEvents = events.filter((e) => e.event === 'error');
  const failoverEvents = events.filter((e) => e.event === 'provider_failover');

  const pagesExtracted = events
    .filter((e) => e.event === 'page_extracted')
    .map((e) => {
      const pc = (e.data.pageCurriculum ?? {}) as Record<string, unknown>;
      const mainConcept = (pc.mainConcept ?? {}) as Record<string, unknown>;
      const subs = Array.isArray(pc.subConcepts)
        ? (pc.subConcepts as Array<Record<string, unknown>>)
        : [];
      return {
        pageNumber: Number(pc.pageNumber ?? 0),
        mainConceptTitle: String(mainConcept.title ?? ''),
        subConceptCount: subs.length,
        subConcepts: subs.map((s) => ({
          id: String(s.id ?? ''),
          title: String(s.title ?? ''),
          searchQueries: Array.isArray(s.searchQueries)
            ? (s.searchQueries as unknown[]).map(String)
            : [],
        })),
      };
    });

  const reels: RunSummary['reels'] = [];
  for (const ev of events.filter((e) => e.event === 'videos_discovered')) {
    const items = Array.isArray(ev.data.items)
      ? (ev.data.items as Array<Record<string, unknown>>)
      : [];
    for (const item of items) {
      const video = (item.video ?? {}) as Record<string, unknown>;
      reels.push({
        pageNumber: Number(item.pageNumber ?? ev.data.pageNumber ?? 0),
        subConceptId: String(item.subConceptId ?? ''),
        subConceptTitle: String(item.subConceptTitle ?? ''),
        provider: String(video.provider ?? 'UNKNOWN'),
        externalVideoId: String(video.externalVideoId ?? item.youtubeVideoId ?? ''),
        videoId: String(video.id ?? ''),
        channelTitle: String(video.channelTitle ?? ''),
        title: String(video.title ?? ''),
        durationSeconds: Number(video.durationSeconds ?? 0),
        matchScore: Number(item.matchScore ?? 0),
        embedUrl: video.embedUrl ? String(video.embedUrl) : null,
        directVideoUrl: video.directVideoUrl ? String(video.directVideoUrl) : null,
      });
    }
  }

  // Parse server logs for exact engine provenance
  const zeroCostHits: ParsedZeroCostHit[] = [];
  const zeroCostBlocks: ParsedZeroCostBlocked[] = [];
  const structuredYoutubeLogs: Array<Record<string, unknown>> = [];
  const orchestratorLines: string[] = [];
  const fallbackLines: string[] = [];
  const circuitLines: string[] = [];

  for (const line of runLogs) {
    if (line.includes('[ProviderOrchestrator]')) orchestratorLines.push(line);
    if (line.includes('[Fallback:')) fallbackLines.push(line);
    if (line.includes('[CircuitBreaker]')) circuitLines.push(line);
    if (line.startsWith('{')) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const evName = String(obj.event ?? '');
        if (evName.startsWith('youtube.')) {
          structuredYoutubeLogs.push(obj);
        }
        if (evName === 'youtube.zero_cost_hit') {
          zeroCostHits.push({
            ts: String(obj.ts ?? ''),
            unitId: obj.unitId ? String(obj.unitId) : undefined,
            source: String(obj.source ?? 'unknown'),
            videoCount: Number(obj.videoCount ?? 0),
            tiersAttempted:
              typeof obj.tiersAttempted === 'number' ? obj.tiersAttempted : undefined,
            winningTier: typeof obj.winningTier === 'number' ? obj.winningTier : undefined,
          });
        } else if (evName === 'youtube.zero_cost_blocked') {
          zeroCostBlocks.push({
            ts: String(obj.ts ?? ''),
            unitId: obj.unitId ? String(obj.unitId) : undefined,
            reason: obj.reason ? String(obj.reason) : undefined,
            tiersAttempted:
              typeof obj.tiersAttempted === 'number' ? obj.tiersAttempted : undefined,
          });
        }
      } catch {
        // Non-JSON log line
      }
    }
  }

  // Verify live oEmbed for discovered YouTube videos
  const oembedChecks: RunSummary['oembedChecks'] = {};
  const ytIds = Array.from(
    new Set(reels.filter((r) => r.provider === 'YOUTUBE').map((r) => r.externalVideoId)),
  );
  for (const ytId of ytIds) {
    const t0 = Date.now();
    try {
      const oRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`,
        { signal: AbortSignal.timeout(4_000) },
      );
      oembedChecks[ytId] = {
        ok: oRes.ok,
        status: oRes.status,
        latencyMs: Date.now() - t0,
      };
    } catch {
      oembedChecks[ytId] = { ok: false, status: 0, latencyMs: Date.now() - t0 };
    }
  }

  // Inspect SQLite directly for persistence, cache & quota verification
  const db = new DatabaseSync(options.server.dbPath, { readOnly: true });
  try {
    const vCountRow = db.prepare('SELECT COUNT(*) as c FROM videos').get() as { c: number };
    const cacheRows = db
      .prepare('SELECT cache_key, video_ids_json FROM discovery_query_cache')
      .all() as Array<{ cache_key: string; video_ids_json: string }>;
    const quotaRows = db
      .prepare('SELECT date_key, provider, used_units, daily_limit FROM provider_quota_ledger')
      .all() as Array<{
      date_key: string;
      provider: string;
      used_units: number;
      daily_limit: number;
    }>;

    const persistedReelIdsMissing: string[] = [];
    let persistedReelIdsFound = 0;
    const findVideoStmt = db.prepare('SELECT id FROM videos WHERE id = ?');
    for (const r of reels) {
      const row = findVideoStmt.get(r.videoId);
      if (row) persistedReelIdsFound += 1;
      else persistedReelIdsMissing.push(r.videoId);
    }

    const discoveryCacheEntries = cacheRows.map((row) => {
      let count = 0;
      try {
        const parsed = JSON.parse(row.video_ids_json) as unknown[];
        count = Array.isArray(parsed) ? parsed.length : 0;
      } catch {
        count = 0;
      }
      return {
        query_key: row.cache_key,
        provider: row.cache_key.startsWith('yt:') || row.cache_key.includes('youtube') ? 'YOUTUBE' : 'DISCOVERY',
        result_count: count,
      };
    });

    const quotaUnitsUsedTotal = quotaRows.reduce((sum, r) => sum + Number(r.used_units ?? 0), 0);

    return {
      label: options.label,
      sessionId,
      sourceId,
      uploadMs,
      timeToContextLockMs,
      timeToFirstPageExtractedMs,
      timeToFirstVideoMs,
      totalStreamDurationMs,
      completedCleanly,
      contextProfile,
      errorEvents,
      pagesExtracted,
      failoverEvents,
      reels,
      zeroCostHits,
      zeroCostBlocks,
      structuredYoutubeLogs,
      orchestratorLines,
      fallbackLines,
      circuitLines,
      oembedChecks,
      sqlite: {
        videosCount: Number(vCountRow?.c ?? 0),
        persistedReelIdsFound,
        persistedReelIdsMissing,
        discoveryCacheRows: cacheRows.length,
        discoveryCacheEntries,
        quotaUnitsUsedTotal,
        quotaRows,
      },
    };
  } finally {
    db.close();
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eduscroll-stage5-'));
  const mainDbPath = path.join(tmpDir, 'stage5-main.sqlite');
  const chaosDbPath = path.join(tmpDir, 'stage5-chaos.sqlite');

  // Realistic 2-page technical study PDF with clean section headings & paragraph spacing
  const studyPdf = buildMinimalPdfBuffer([
    [
      [
        'Binary Search Algorithm',
        'Binary search is a divide-and-conquer search algorithm that finds the position of a target',
        'value inside a sorted array. At each iteration, binary search compares the target against',
        'the middle element computed as mid = left + (right - left) / 2 to avoid integer overflow.',
        'If the target equals array[mid], the search terminates immediately. If the target is smaller,',
        'the algorithm discards the right half; otherwise it discards the left half.',
      ],
      [
        'Time Complexity Big O Notation',
        'Because binary search shrinks the remaining search interval by half on every comparison,',
        'its worst-case time complexity is O(log n) compared to O(n) for linear search. Iterative',
        'binary search runs in O(1) auxiliary space, making it essential for sorted data lookups.',
      ],
    ],
    [
      [
        'HTTP REST API Architecture',
        'Representational State Transfer (REST API) is an architectural style for stateless web APIs',
        'built on top of HTTP methods and resource URIs. Clients use GET to retrieve representations,',
        'POST to create resources, PUT or PATCH to update resources, and DELETE to remove them.',
      ],
      [
        'HTTP Status Codes',
        'Every HTTP response returns a three-digit status code indicating the outcome of a request.',
        'Common codes include 200 OK for successful reads, 201 Created after resource creation, 400',
        'Bad Request for invalid input, 401 Unauthorized, 404 Not Found, 429 Too Many Requests, and',
        '500 Internal Server Error for unhandled server faults.',
      ],
    ],
  ]);

  const chaosPdf = buildMinimalPdfBuffer([
    [
      [
        'Merge Sort Algorithm',
        'Merge sort is a stable, comparison-based sorting algorithm using divide and conquer.',
        'It recursively splits an unsorted array into two halves until subarrays have length one,',
        'then merges sorted halves in linear time O(n) to produce a fully sorted output array.',
        'Merge sort guarantees O(n log n) worst-case time complexity with O(n) auxiliary space.',
      ],
    ],
  ]);

  let mainServer: SpawnedServer | null = null;
  let chaosServer: SpawnedServer | null = null;

  try {
    // --- RUN 1 & RUN 2: Cold Start + Warm Cache on zero_cost_only ---
    mainServer = await startIsolatedServer({
      port: 3451,
      dbPath: mainDbPath,
      simulateInnerTubeBlock: false,
    });
    const cookie = await registerTempUser(mainServer.baseUrl, `stage5-${Date.now()}@example.com`);

    const run1 = await uploadPdfAndStream({
      server: mainServer,
      cookie,
      label: 'RUN_1_COLD_START',
      filename: 'Computer-Science-Algorithms-REST-API.pdf',
      pdfBuffer: studyPdf,
    });

    const run2 = await uploadPdfAndStream({
      server: mainServer,
      cookie,
      label: 'RUN_2_WARM_CACHE',
      filename: 'Computer-Science-Algorithms-REST-API.pdf',
      pdfBuffer: studyPdf,
    });

    await mainServer.stop();
    mainServer = null;

    // --- RUN 3: Chaos Failover (SIMULATE_INNERTUBE_BLOCK=true) on fresh uncached DB ---
    chaosServer = await startIsolatedServer({
      port: 3452,
      dbPath: chaosDbPath,
      simulateInnerTubeBlock: true,
    });
    const chaosCookie = await registerTempUser(
      chaosServer.baseUrl,
      `stage5-chaos-${Date.now()}@example.com`,
    );

    const run3 = await uploadPdfAndStream({
      server: chaosServer,
      cookie: chaosCookie,
      label: 'RUN_3_CHAOS_FAILOVER',
      filename: 'Merge-Sort-Algorithm.pdf',
      pdfBuffer: chaosPdf,
    });

    await chaosServer.stop();
    chaosServer = null;

    console.log(JSON.stringify({ run1, run2, run3 }, null, 2));
  } finally {
    if (mainServer) await mainServer.stop();
    if (chaosServer) await chaosServer.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Stage 5 E2E verification failed:', err);
    process.exit(1);
  });
