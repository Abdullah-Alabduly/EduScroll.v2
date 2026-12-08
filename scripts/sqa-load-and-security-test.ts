/**
 * EduScroll Production Readiness SQA Verification Harness
 * Runs against a live `node server.ts` process with an isolated temporary SQLite database.
 *
 * Covers:
 *  A. Native Node TS boot + /healthz & /readyz probes
 *  B. Multi-user concurrency stress test (18 virtual users + concurrent SSE streams)
 *  C. Chaos / client-disconnect SSE resilience test (3 concurrent streams, 2 forcefully aborted)
 *  D. Automated negative security test suite (401, IDOR, CSRF, CORS, 413, spoofed PDF, SSRF, 429, headers, error masking)
 *  E. Graceful SIGTERM shutdown verification
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

interface LatencySample {
  ms: number;
  status: number;
  ok: boolean;
  label: string;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate free TCP port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function readProcessRssMb(pid: number): number {
  try {
    const statusPath = `/proc/${pid}/status`;
    if (fs.existsSync(statusPath)) {
      const text = fs.readFileSync(statusPath, 'utf8');
      const m = text.match(/VmRSS:\s+(\d+)\s+kB/);
      if (m) return Number((Number(m[1]) / 1024).toFixed(2));
    }
  } catch {
    // fallback to ps
  }
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const kb = Number(out);
    if (Number.isFinite(kb) && kb > 0) return Number((kb / 1024).toFixed(2));
  } catch {
    // ignore
  }
  return 0;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(2));
}

function extractCookies(res: Response): string {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const list = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
  if (list.length > 0) {
    return list.map((c) => c.split(';')[0]!).filter(Boolean).join('; ');
  }
  const single = res.headers.get('set-cookie');
  if (!single) return '';
  return single
    .split(/,(?=\s*[A-Za-z0-9_-]+=)/)
    .map((c) => c.split(';')[0]!.trim())
    .filter(Boolean)
    .join('; ');
}

async function waitForServerReady(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.status === 200) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function timedFetch(
  samples: LatencySample[],
  label: string,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const t0 = performance.now();
  const res = await fetch(url, init);
  const ms = performance.now() - t0;
  samples.push({
    ms,
    status: res.status,
    ok: res.status >= 200 && res.status < 400,
    label,
  });
  return res;
}

async function main(): Promise<void> {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tmpDbPath = path.join(os.tmpdir(), `eduscroll-sqa-${Date.now()}-${process.pid}.sqlite`);
  const testSessionSecret = 'sqa-test-secret-0123456789abcdef0123456789abcdef';

  const serverLogs: string[] = [];
  const serverErrors: string[] = [];

  const child: ChildProcess = spawn(process.execPath, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      SQLITE_DB_PATH: tmpDbPath,
      AUTH_SESSION_SECRET: testSessionSecret,
      DEMO_ACCOUNT_ENABLED: 'false',
      // Isolate from paid/external AI & YouTube keys during deterministic local stress testing
      GEMINI_API_KEY: '',
      GROQ_API_KEY: '',
      OPENROUTER_API_KEY: '',
      YOUTUBE_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    serverLogs.push(chunk.toString('utf8'));
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    serverErrors.push(chunk.toString('utf8'));
  });

  const cleanupDbFiles = () => {
    for (const suffix of ['', '-wal', '-shm']) {
      const f = `${tmpDbPath}${suffix}`;
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  };

  let sigtermExitCode: number | null = null;
  let sigtermDurationMs = 0;

  try {
    await waitForServerReady(baseUrl);
    const pid = child.pid!;

    // =========================================================================
    // SUITE A: Health Probes & Baseline Memory
    // =========================================================================
    const healthzRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthzRes.status, 200, 'GET /healthz must return 200');
    const healthzBody = (await healthzRes.json()) as { status: string };
    assert.equal(healthzBody.status, 'ok');

    const readyzRes = await fetch(`${baseUrl}/readyz`);
    assert.equal(readyzRes.status, 200, 'GET /readyz must return 200');
    const readyzBody = (await readyzRes.json()) as { status: string; db: string };
    assert.equal(readyzBody.status, 'ready');
    assert.equal(readyzBody.db, 'ok');

    const rssBeforeMb = readProcessRssMb(pid);

    // =========================================================================
    // SUITE B: Multi-User Concurrency Stress Test (18 Concurrent Virtual Users)
    // =========================================================================
    const VU_COUNT = 18;
    const samples: LatencySample[] = [];
    const loadStart = performance.now();

    interface VuContext {
      index: number;
      email: string;
      token: string;
      cookie: string;
      sessionId: string;
      sourceId: string;
    }

    const vuContexts: VuContext[] = await Promise.all(
      Array.from({ length: VU_COUNT }, async (_, i) => {
        const email = `vu_${i}_${Date.now()}@eduscroll.test`;
        const regRes = await timedFetch(samples, 'auth.register', `${baseUrl}/api/v1/auth/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-EduScroll-Client': 'web',
          },
          body: JSON.stringify({
            email,
            password: 'StrongPassword123!',
            displayName: `Learner ${i}`,
            preferredLocale: i % 2 === 0 ? 'en' : 'ar',
          }),
        });
        assert.equal(regRes.status, 201, `VU ${i} register failed with ${regRes.status}`);
        const cookie = extractCookies(regRes);
        const regJson = (await regRes.json()) as {
          data: { accessToken: string; user: { id: string } };
        };
        const token = regJson.data.accessToken;
        const authHeaders = {
          'Content-Type': 'application/json',
          'X-EduScroll-Client': 'web',
          Authorization: `Bearer ${token}`,
        };

        // Concurrent reads + writes per virtual user
        const [hz, rz, me, prefPut, samplePost] = await Promise.all([
          timedFetch(samples, 'healthz', `${baseUrl}/healthz`),
          timedFetch(samples, 'readyz', `${baseUrl}/readyz`),
          timedFetch(samples, 'auth.me', `${baseUrl}/api/v1/auth/me`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          timedFetch(samples, 'prefs.put', `${baseUrl}/api/v1/preferences`, {
            method: 'PUT',
            headers: authHeaders,
            body: JSON.stringify({
              academicSpecialization: 'Computer Science',
              selectedInterests: ['Algorithms', 'Data Structures', 'Physics'],
            }),
          }),
          timedFetch(samples, 'sources.sample', `${baseUrl}/api/v1/sources/sample`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              presetId: i % 2 === 0 ? 'preset-en-binary-search' : 'preset-en-photosynthesis',
              targetLanguages: ['en'],
              progressive: true,
            }),
          }),
        ]);

        assert.equal(hz.status, 200);
        assert.equal(rz.status, 200);
        assert.equal(me.status, 200);
        assert.equal(prefPut.status, 200);
        assert.equal(samplePost.status, 202);
        const sampleJson = (await samplePost.json()) as {
          data: { sessionId: string; sourceId: string };
        };
        const { sessionId, sourceId } = sampleJson.data;

        // Second wave of concurrent session/feed/library/analytics queries
        const [sessList, sessDetail, sessStatus, adaptFeed, savedList, fbSummary, eventPost] =
          await Promise.all([
            timedFetch(samples, 'sessions.list', `${baseUrl}/api/v1/sessions`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'sessions.detail', `${baseUrl}/api/v1/sessions/${sessionId}`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'sessions.status', `${baseUrl}/api/v1/sessions/${sessionId}/status`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'feed.adaptive', `${baseUrl}/api/v1/feed/adaptive`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'saved.list', `${baseUrl}/api/v1/saved-videos`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'feedback.summary', `${baseUrl}/api/v1/feedback/summary`, {
              headers: { Authorization: `Bearer ${token}` },
            }),
            timedFetch(samples, 'rec.events', `${baseUrl}/api/v1/recommendations/events`, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                eventType: 'VIDEO_IMPRESSION',
                sessionId,
                watchSeconds: 12,
              }),
            }),
          ]);

        assert.equal(sessList.status, 200);
        assert.equal(sessDetail.status, 200);
        assert.equal(sessStatus.status, 200);
        assert.equal(adaptFeed.status, 200);
        assert.equal(savedList.status, 200);
        assert.equal(fbSummary.status, 200);
        assert.equal(eventPost.status, 201);

        // Concurrent SSE stream for first 6 VUs to stress simultaneous SSE + SQLite writes
        if (i < 6) {
          const sseRes = await timedFetch(
            samples,
            'sessions.sse',
            `${baseUrl}/api/v1/sessions/${sessionId}/progressive-stream`,
            {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                userTargetLanguage: 'en',
                minMatchScore: 80,
                clientPages: [
                  {
                    pageNumber: 1,
                    text: 'Binary search is an efficient divide and conquer algorithm that locates a target value within a sorted array in logarithmic O(log n) time by repeatedly halving the search interval.',
                  },
                ],
              }),
            },
          );
          assert.equal(sseRes.status, 200, `VU ${i} SSE status=${sseRes.status}`);
          const sseText = await sseRes.text();
          assert.ok(sseText.includes('event: context_lock'), `VU ${i} SSE missing context_lock`);
          assert.ok(sseText.includes('event: completed'), `VU ${i} SSE missing completed`);
        }

        return { index: i, email, token, cookie, sessionId, sourceId };
      }),
    );

    const loadDurationMs = Number((performance.now() - loadStart).toFixed(1));
    const rssAfterLoadMb = readProcessRssMb(pid);

    const sortedLatencies = samples.map((s) => s.ms).sort((a, b) => a - b);
    const totalRequests = samples.length;
    const successCount = samples.filter((s) => s.ok).length;
    const fiveXxCount = samples.filter((s) => s.status >= 500).length;
    const successRatePct = Number(((successCount / totalRequests) * 100).toFixed(2));
    const p50Ms = percentile(sortedLatencies, 50);
    const p95Ms = percentile(sortedLatencies, 95);
    const p99Ms = percentile(sortedLatencies, 99);

    assert.equal(fiveXxCount, 0, `Expected 0 5xx errors during load test, got ${fiveXxCount}`);
    assert.equal(successRatePct, 100, `Expected 100% success rate, got ${successRatePct}%`);

    // =========================================================================
    // SUITE C: Chaos / Client-Disconnect SSE Resilience Test
    // =========================================================================
    const chaosUser = vuContexts[0]!;
    const chaosSessions = await Promise.all(
      [1, 2, 3].map(async (idx) => {
        const r = await fetch(`${baseUrl}/api/v1/sources/sample`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-EduScroll-Client': 'web',
            Authorization: `Bearer ${chaosUser.token}`,
          },
          body: JSON.stringify({
            presetId: idx % 2 === 0 ? 'preset-en-photosynthesis' : 'preset-en-binary-search',
            targetLanguages: ['en'],
            progressive: true,
          }),
        });
        assert.equal(r.status, 202);
        const j = (await r.json()) as { data: { sessionId: string } };
        return j.data.sessionId;
      }),
    );

    const abort1 = new AbortController();
    const abort2 = new AbortController();

    const multiPagePayload = JSON.stringify({
      userTargetLanguage: 'en',
      minMatchScore: 80,
      clientPages: [
        {
          pageNumber: 1,
          text: 'Photosynthesis converts solar energy into chemical energy inside chloroplasts via light-dependent reactions producing ATP and NADPH.',
        },
        {
          pageNumber: 2,
          text: 'The Calvin cycle fixes carbon dioxide using RuBisCO enzyme in the stroma to synthesize glucose molecules.',
        },
      ],
    });

    const startAbortedStream = async (sid: string, ac: AbortController): Promise<'aborted'> => {
      try {
        const res = await fetch(`${baseUrl}/api/v1/sessions/${sid}/progressive-stream`, {
          method: 'POST',
          signal: ac.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-EduScroll-Client': 'web',
            Authorization: `Bearer ${chaosUser.token}`,
          },
          body: multiPagePayload,
        });
        const reader = res.body?.getReader();
        if (reader) {
          await reader.read(); // Read initial `: connected` chunk
          ac.abort();
          await reader.cancel().catch(() => {});
        } else {
          ac.abort();
        }
        return 'aborted';
      } catch {
        return 'aborted';
      }
    };

    const startCompletingStream = async (sid: string): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/v1/sessions/${sid}/progressive-stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-EduScroll-Client': 'web',
          Authorization: `Bearer ${chaosUser.token}`,
        },
        body: multiPagePayload,
      });
      assert.equal(res.status, 200);
      return res.text();
    };

    const [chaos1, chaos2, chaos3Body] = await Promise.all([
      startAbortedStream(chaosSessions[0]!, abort1),
      startAbortedStream(chaosSessions[1]!, abort2),
      startCompletingStream(chaosSessions[2]!),
    ]);

    assert.equal(chaos1, 'aborted');
    assert.equal(chaos2, 'aborted');
    assert.ok(chaos3Body.includes('event: context_lock'), 'Surviving chaos SSE stream missing context_lock');
    assert.ok(chaos3Body.includes('event: completed'), 'Surviving chaos SSE stream missing completed');

    // Confirm server remains responsive immediately after chaos disconnects
    const postChaosHealth = await fetch(`${baseUrl}/readyz`);
    assert.equal(postChaosHealth.status, 200);

    // =========================================================================
    // SUITE D: Automated Negative Security Test Suite
    // =========================================================================
    const securityChecks: Array<{ name: string; status: number; passed: boolean; detail: string }> = [];
    const recordSec = (name: string, status: number, passed: boolean, detail: string) => {
      securityChecks.push({ name, status, passed, detail });
      assert.ok(passed, `Security check FAILED [${name}]: ${detail} (HTTP ${status})`);
    };

    // D1: Unauthenticated access -> 401
    for (const protectedPath of ['/api/v1/sessions', '/api/v1/preferences', '/api/v1/saved-videos', '/api/v1/auth/me']) {
      const r = await fetch(`${baseUrl}${protectedPath}`);
      recordSec(`Unauthenticated ${protectedPath}`, r.status, r.status === 401, 'Must return 401');
    }

    // D2: Cross-user IDOR (User B accessing User A's session/source) -> 403 or 404
    const userA = vuContexts[0]!;
    const userB = vuContexts[1]!;

    const idorGetSession = await fetch(`${baseUrl}/api/v1/sessions/${userA.sessionId}`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    recordSec(
      'Cross-user IDOR GET /sessions/:id',
      idorGetSession.status,
      idorGetSession.status === 403 || idorGetSession.status === 404,
      'User B blocked from reading User A session',
    );

    const idorStream = await fetch(`${baseUrl}/api/v1/sessions/${userA.sessionId}/progressive-stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EduScroll-Client': 'web',
        Authorization: `Bearer ${userB.token}`,
      },
      body: JSON.stringify({ userTargetLanguage: 'en' }),
    });
    recordSec(
      'Cross-user IDOR POST /sessions/:id/progressive-stream',
      idorStream.status,
      idorStream.status === 403 || idorStream.status === 404,
      'User B blocked from streaming User A session',
    );

    const idorAdaptive = await fetch(
      `${baseUrl}/api/v1/feed/adaptive?sessionId=${encodeURIComponent(userA.sessionId)}`,
      { headers: { Authorization: `Bearer ${userB.token}` } },
    );
    recordSec(
      'Cross-user IDOR GET /feed/adaptive?sessionId=',
      idorAdaptive.status,
      idorAdaptive.status === 403 || idorAdaptive.status === 404,
      'User B blocked from querying adaptive feed with User A sessionId',
    );

    const idorDelete = await fetch(`${baseUrl}/api/v1/sessions/${userA.sessionId}`, {
      method: 'DELETE',
      headers: {
        'X-EduScroll-Client': 'web',
        Authorization: `Bearer ${userB.token}`,
      },
    });
    recordSec(
      'Cross-user IDOR DELETE /sessions/:id',
      idorDelete.status,
      idorDelete.status === 403 || idorDelete.status === 404,
      'User B blocked from deleting User A session',
    );

    const idorSource = await fetch(`${baseUrl}/api/v1/sources/${userA.sourceId}`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    recordSec(
      'Cross-user IDOR GET /sources/:id',
      idorSource.status,
      idorSource.status === 403 || idorSource.status === 404,
      'User B blocked from reading User A source',
    );

    // Confirm User A's session survived User B's delete attempt
    const ownerStillExists = await fetch(`${baseUrl}/api/v1/sessions/${userA.sessionId}`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    recordSec(
      'Owner session integrity after cross-user DELETE',
      ownerStillExists.status,
      ownerStillExists.status === 200,
      'User A session remained intact',
    );

    // D3: CSRF protection on cookie-authenticated mutations + pure Bearer support
    const csrfNoHeader = await fetch(`${baseUrl}/api/v1/sources/sample`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
      },
      body: JSON.stringify({ presetId: 'preset-en-binary-search', progressive: true }),
    });
    recordSec(
      'CSRF cookie mutation missing X-EduScroll-Client',
      csrfNoHeader.status,
      csrfNoHeader.status === 403,
      'Blocked cookie CSRF missing custom header',
    );

    const csrfBadOrigin = await fetch(`${baseUrl}/api/v1/sources/sample`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EduScroll-Client': 'web',
        Origin: 'https://evil.attacker.example',
        Cookie: userA.cookie,
      },
      body: JSON.stringify({ presetId: 'preset-en-binary-search', progressive: true }),
    });
    recordSec(
      'CSRF cookie mutation with untrusted Origin',
      csrfBadOrigin.status,
      csrfBadOrigin.status === 403,
      'Blocked cookie CSRF with cross-site Origin',
    );

    const bearerWithoutCustomHeader = await fetch(`${baseUrl}/api/v1/sources/sample`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ presetId: 'preset-en-binary-search', progressive: true }),
    });
    recordSec(
      'Pure Bearer API call without cookie',
      bearerWithoutCustomHeader.status,
      bearerWithoutCustomHeader.status === 202,
      'Pure Authorization: Bearer cleanly supported',
    );

    // D4: Strict CORS preflight rejection for untrusted origin
    const corsEvil = await fetch(`${baseUrl}/api/v1/sessions`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.attacker.example' },
    });
    recordSec(
      'CORS preflight untrusted origin rejected',
      corsEvil.status,
      corsEvil.status === 403 && !corsEvil.headers.get('access-control-allow-origin'),
      'Untrusted origin returned 403 with no ACAO header',
    );

    // D5: Oversized JSON payload (> 1 MB) -> 413
    const oversizedBody = JSON.stringify({ pad: 'A'.repeat(1_200_000) });
    const oversizedRes = await fetch(`${baseUrl}/api/v1/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-EduScroll-Client': 'web',
        Authorization: `Bearer ${userA.token}`,
      },
      body: oversizedBody,
    });
    recordSec(
      'Oversized JSON body (>1MB)',
      oversizedRes.status,
      oversizedRes.status === 413,
      'Rejected oversized JSON payload with 413',
    );

    // D6: Spoofed PDF file upload (invalid magic bytes renamed to .pdf) -> 400
    const spoofForm = new FormData();
    spoofForm.append(
      'file',
      new Blob(['<html><script>alert(1)</script></html>'], { type: 'application/pdf' }),
      '../../etc/passwd_spoofed.pdf',
    );
    const spoofRes = await fetch(`${baseUrl}/api/v1/sources/pdf`, {
      method: 'POST',
      headers: {
        'X-EduScroll-Client': 'web',
        Authorization: `Bearer ${userA.token}`,
      },
      body: spoofForm,
    });
    const spoofText = await spoofRes.text();
    recordSec(
      'Spoofed PDF magic bytes rejected',
      spoofRes.status,
      spoofRes.status === 400 && spoofText.includes('PDF_INVALID_SIGNATURE'),
      'Rejected non-%PDF- file renamed to .pdf',
    );

    // D7: SSRF probes against URL & provider-proxy routes -> 400/403
    const ssrfUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:3000/healthz',
      'http://[::1]:3000/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://192.168.1.1/admin',
    ];
    for (const target of ssrfUrls) {
      const r = await fetch(`${baseUrl}/api/v1/sources/url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-EduScroll-Client': 'web',
          Authorization: `Bearer ${userA.token}`,
        },
        body: JSON.stringify({ url: target, progressive: true }),
      });
      recordSec(
        `SSRF /sources/url (${target})`,
        r.status,
        r.status === 400 || r.status === 403,
        'Blocked private/loopback/metadata target',
      );
    }

    const ssrfProxy1 = await fetch(
      `${baseUrl}/api/providers/dailymotion?q=math&url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`,
    );
    recordSec(
      'SSRF probe /api/providers/dailymotion?url=metadata',
      ssrfProxy1.status,
      ssrfProxy1.status === 400 || ssrfProxy1.status === 403,
      'Strict Zod rejected injected url param',
    );

    const ssrfProxy2 = await fetch(
      `${baseUrl}/api/providers/peertube?q=math&target=${encodeURIComponent('http://127.0.0.1:3000')}`,
    );
    recordSec(
      'SSRF probe /api/providers/peertube?target=127.0.0.1',
      ssrfProxy2.status,
      ssrfProxy2.status === 400 || ssrfProxy2.status === 403,
      'Strict Zod rejected injected target param',
    );

    // D8: Security headers & production error masking check
    const secHeadersRes = await fetch(`${baseUrl}/healthz`);
    const xcto = secHeadersRes.headers.get('x-content-type-options');
    const rp = secHeadersRes.headers.get('referrer-policy');
    const pp = secHeadersRes.headers.get('permissions-policy');
    const csp = secHeadersRes.headers.get('content-security-policy');
    const hsts = secHeadersRes.headers.get('strict-transport-security');
    const xpb = secHeadersRes.headers.get('x-powered-by');
    recordSec(
      'HTTP Security Headers (XCTO/RP/PP/CSP/HSTS/no-XPB)',
      secHeadersRes.status,
      xcto === 'nosniff' &&
        rp === 'strict-origin-when-cross-origin' &&
        Boolean(pp && pp.includes('camera=()')) &&
        Boolean(csp && csp.includes("object-src 'none'")) &&
        Boolean(hsts && hsts.includes('max-age=31536000')) &&
        xpb === null,
      'All hardened HTTP security headers present and X-Powered-By disabled',
    );

    const malformedJsonRes = await fetch(`${baseUrl}/api/v1/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-EduScroll-Client': 'web',
        Authorization: `Bearer ${userA.token}`,
      },
      body: '{"broken_json":',
    });
    const malformedBodyText = await malformedJsonRes.text();
    recordSec(
      'Safe production error payload (no stack trace)',
      malformedJsonRes.status,
      malformedJsonRes.status === 400 &&
        !/\bat\s+\S+|\.ts:\d+|SyntaxError|SQLITE_/i.test(malformedBodyText),
      'Malformed JSON returned 400 with zero stack trace leakage',
    );

    // D9: Rate-limit burst probe -> 429 + Retry-After
    let triggered429 = false;
    let retryAfterVal: string | null = null;
    for (let attempt = 0; attempt < 25; attempt++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-EduScroll-Client': 'web',
        },
        body: JSON.stringify({
          email: 'burst-probe@eduscroll.test',
          password: 'WrongPassword123!',
        }),
      });
      if (r.status === 429) {
        triggered429 = true;
        retryAfterVal = r.headers.get('retry-after');
        break;
      }
    }
    recordSec(
      'Auth login rate-limit burst probe',
      triggered429 ? 429 : 200,
      triggered429 && Boolean(retryAfterVal && Number(retryAfterVal) >= 1),
      `Triggered 429 with Retry-After=${retryAfterVal}`,
    );

    // =========================================================================
    // SUITE E: Graceful SIGTERM Shutdown & Log Integrity Audit
    // =========================================================================
    const sigtermStart = performance.now();
    const exitPromise = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    child.kill('SIGTERM');
    sigtermExitCode = await Promise.race([
      exitPromise,
      new Promise<number | null>((resolve) => setTimeout(() => resolve(-999), 6_000)),
    ]);
    sigtermDurationMs = Number((performance.now() - sigtermStart).toFixed(1));
    assert.equal(sigtermExitCode, 0, `Expected clean SIGTERM exit code 0, got ${sigtermExitCode}`);

    const combinedLogs = `${serverLogs.join('\n')}\n${serverErrors.join('\n')}`;
    const sqliteBusyCount = (combinedLogs.match(/SQLITE_BUSY/gi) ?? []).length;
    const unhandledCount = (combinedLogs.match(/unhandled_rejection|uncaught_exception/gi) ?? []).length;
    const secretLeakCount = (combinedLogs.match(new RegExp(testSessionSecret, 'g')) ?? []).length;

    assert.equal(sqliteBusyCount, 0, `Found ${sqliteBusyCount} SQLITE_BUSY errors in server logs`);
    assert.equal(unhandledCount, 0, `Found ${unhandledCount} unhandled errors in server logs`);
    assert.equal(secretLeakCount, 0, `Found ${secretLeakCount} secret leaks in server logs`);

    const summary = {
      status: 'ALL_PASSED',
      loadTest: {
        virtualUsers: VU_COUNT,
        concurrentSseUsers: 6,
        totalRequests,
        successCount,
        successRatePct,
        fiveXxCount,
        sqliteBusyCount,
        durationMs: loadDurationMs,
        p50Ms,
        p95Ms,
        p99Ms,
        rssBeforeMb,
        rssAfterLoadMb,
        rssDeltaMb: Number((rssAfterLoadMb - rssBeforeMb).toFixed(2)),
      },
      chaosTest: {
        concurrentSseStreams: 3,
        forcefullyAborted: 2,
        completedCleanly: 1,
        unhandledErrors: unhandledCount,
      },
      securitySuite: {
        totalChecks: securityChecks.length,
        passedChecks: securityChecks.filter((c) => c.passed).length,
        secretLeakCount,
        checks: securityChecks,
      },
      gracefulShutdown: {
        signal: 'SIGTERM',
        exitCode: sigtermExitCode,
        durationMs: sigtermDurationMs,
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGKILL');
    }
    cleanupDbFiles();
  }
}

main().catch((err) => {
  console.error('SQA Load & Security Test FAILED:', err);
  process.exit(1);
});
