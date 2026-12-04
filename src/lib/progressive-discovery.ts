import { useSyncExternalStore } from 'react';
import { api, getInMemoryAuthHeader } from './api.js';
import {
  appendReelsAfterActiveIndex,
  evaluateInitialClipsWaitOutcome,
  type ProgressiveFeedState,
  type ProgressiveStreamEventMap,
  type RawPageText,
  STRICT_MIN_MATCH_SCORE,
  type SupportedTargetLanguage,
} from '../shared/deep-curriculum.js';

export interface StartProgressiveStreamOptions {
  sessionId: string;
  sourceTitle: string;
  userTargetLanguage: SupportedTargetLanguage;
  maxDurationSeconds?: number;
  minMatchScore?: number;
  clientPages?: RawPageText[] | null;
}

function createInitialState(): ProgressiveFeedState {
  return {
    status: 'idle',
    jobId: null,
    sessionId: null,
    sourceTitle: '',
    userTargetLanguage: 'en',
    contextProfile: null,
    totalPages: 0,
    processedPages: 0,
    totalSubConcepts: 0,
    discoveredVideosCount: 0,
    newlyAppendedCount: 0,
    rejectedCount: 0,
    feedItems: [],
    pages: [],
    errorMessage: null,
    emptyReason: null,
    diagnosticDetail: null,
    providerFailoverNotice: null,
  };
}

class ProgressiveDiscoveryService {
  private state: ProgressiveFeedState = createInitialState();
  private listeners = new Set<() => void>();
  private abortController: AbortController | null = null;
  private activeJobToken = 0;
  private activeReelIndex = 0;

  getSnapshot = (): ProgressiveFeedState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private setState(updater: (prev: ProgressiveFeedState) => ProgressiveFeedState): void {
    const next = updater(this.state);
    if (next !== this.state) {
      this.state = next;
      this.emit();
    }
  }

  setActiveIndex(index: number): void {
    const safe = Math.max(0, Math.floor(index));
    this.activeReelIndex = safe;
    // Reset newly appended badge once user advances forward into newly loaded items
    if (this.state.newlyAppendedCount > 0 && safe >= this.state.feedItems.length - 1) {
      this.setState((prev) => ({
        ...prev,
        newlyAppendedCount: 0,
      }));
    }
  }

  getActiveIndex(): number {
    return this.activeReelIndex;
  }

  private abortCurrentController(reason: string): void {
    if (this.abortController) {
      const previousJobId = this.state.jobId;
      try {
        this.abortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.abortController = null;
      console.info('[LiveReels]', {
        action: 'JOB_ABORTED',
        previousJobId,
        reason,
      });
    }
  }

  cancelActiveJob(): void {
    this.activeJobToken += 1;
    this.abortCurrentController('user_cancelled');
    if (this.state.status === 'extracting_context' || this.state.status === 'streaming') {
      this.setState((prev) => ({
        ...prev,
        status: 'cancelled',
      }));
    }
  }

  dismissProviderFailoverNotice(): void {
    if (!this.state.providerFailoverNotice) return;
    this.setState((prev) => ({
      ...prev,
      providerFailoverNotice: null,
    }));
  }

  clear(): void {
    this.activeJobToken += 1;
    this.abortCurrentController('store_cleared');
    this.activeReelIndex = 0;
    this.state = createInitialState();
    this.emit();
  }

  waitForInitialClips(
    sessionId: string,
    minClips: number = 1,
  ): Promise<'ready' | 'empty' | 'error' | 'cancelled'> {
    const initialOutcome = evaluateInitialClipsWaitOutcome(this.state, sessionId, minClips);
    if (initialOutcome !== 'pending') {
      return Promise.resolve(initialOutcome);
    }

    return new Promise((resolve) => {
      const unsubscribe = this.subscribe(() => {
        const outcome = evaluateInitialClipsWaitOutcome(this.state, sessionId, minClips);
        if (outcome !== 'pending') {
          unsubscribe();
          resolve(outcome);
        }
      });
    });
  }

  async startProgressiveStream(options: StartProgressiveStreamOptions): Promise<void> {
    // 1. Abort any previous running background discovery job immediately
    this.activeJobToken += 1;
    const myToken = this.activeJobToken;
    this.abortCurrentController('new_source_uploaded');

    const controller = new AbortController();
    this.abortController = controller;
    this.activeReelIndex = 0;

    const jobId = `job_${Date.now()}_${myToken}`;
    const minMatchScore = Math.max(
      STRICT_MIN_MATCH_SCORE,
      Math.min(100, options.minMatchScore ?? STRICT_MIN_MATCH_SCORE),
    );

    this.setState(() => ({
      ...createInitialState(),
      status: 'extracting_context',
      jobId,
      sessionId: options.sessionId,
      sourceTitle: options.sourceTitle,
      userTargetLanguage: options.userTargetLanguage,
    }));

    console.info('[LiveReels]', {
      action: 'JOB_STARTED',
      jobId,
      sessionId: options.sessionId,
      userTargetLanguage: options.userTargetLanguage,
      minMatchScore,
      clientPageCount: options.clientPages?.length ?? 0,
    });

    try {
      const streamUrl = `/api/v1/sessions/${encodeURIComponent(options.sessionId)}/progressive-stream`;
      const streamBody = JSON.stringify({
        userTargetLanguage: options.userTargetLanguage,
        maxDurationSeconds: options.maxDurationSeconds,
        minMatchScore,
        ...(options.clientPages && options.clientPages.length > 0
          ? { clientPages: options.clientPages }
          : {}),
      });
      const doStreamFetch = () => {
        const bearer = getInMemoryAuthHeader();
        return fetch(streamUrl, {
          method: 'POST',
          credentials: 'include',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-EduScroll-Client': 'web',
            'X-EduScroll-Locale': options.userTargetLanguage === 'ar' ? 'ar' : 'en',
            ...(bearer ? { Authorization: bearer } : {}),
          },
          body: streamBody,
        });
      };

      let response = await doStreamFetch();
      if (response.status === 401) {
        const refreshed = await api.refreshAuthSession();
        if (refreshed) {
          response = await doStreamFetch();
        }
      }

      if (myToken !== this.activeJobToken) return;

      if (!response.ok || !response.body) {
        const errorText = await response.text().catch(() => '');
        let message = 'Unable to start progressive discovery stream.';
        try {
          const parsed = JSON.parse(errorText) as { error?: { localizedMessage?: string } };
          if (parsed?.error?.localizedMessage) message = parsed.error.localizedMessage;
        } catch {
          // Keep default message
        }
        this.setState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage: message,
        }));
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        if (myToken !== this.activeJobToken) {
          await reader.cancel().catch(() => {});
          return;
        }

        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const normalized = buffer.replace(/\r\n/g, '\n');
        const frames = normalized.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          if (myToken !== this.activeJobToken) return;
          this.processSseFrame(frame, myToken);
        }
      }

      if (buffer.trim() && myToken === this.activeJobToken) {
        this.processSseFrame(buffer.replace(/\r\n/g, '\n'), myToken);
      }

      // If stream closed cleanly without explicit terminal event, mark completed
      if (
        myToken === this.activeJobToken &&
        (this.state.status === 'extracting_context' || this.state.status === 'streaming')
      ) {
        this.setState((prev) => ({
          ...prev,
          status: 'completed',
        }));
      }
    } catch (err) {
      if (myToken !== this.activeJobToken) return;
      if (err instanceof Error && err.name === 'AbortError') {
        this.setState((prev) => ({
          ...prev,
          status: 'cancelled',
        }));
        return;
      }
      this.setState((prev) => ({
        ...prev,
        status: 'error',
        errorMessage:
          err instanceof Error ? err.message : 'Connection interrupted during video discovery.',
      }));
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  private processSseFrame(rawFrame: string, jobToken: number): void {
    if (jobToken !== this.activeJobToken) return;

    const lines = rawFrame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;

    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }

    this.handleEvent(eventName as keyof ProgressiveStreamEventMap, payload, jobToken);
  }

  private handleEvent(
    eventName: keyof ProgressiveStreamEventMap,
    payload: unknown,
    jobToken: number,
  ): void {
    if (jobToken !== this.activeJobToken) return;

    if (eventName === 'context_lock') {
      const data = payload as ProgressiveStreamEventMap['context_lock'];
      console.info('[ContextLock]', {
        primaryDomain: data.contextProfile.primaryDomain,
        techStackOrFramework: data.contextProfile.techStackOrFramework,
        requiredContextAnchors: data.contextProfile.requiredContextAnchors,
        forbiddenDriftTerms: data.contextProfile.forbiddenDriftTerms,
        sourceDocumentLanguage: data.contextProfile.sourceDocumentLanguage,
        userTargetLanguage: data.contextProfile.userTargetLanguage,
        totalPages: data.totalPages,
        skippedPages: data.skippedPages,
      });

      this.setState((prev) => ({
        ...prev,
        status: 'streaming',
        contextProfile: data.contextProfile,
        totalPages: data.totalPages,
      }));
      return;
    }

    if (eventName === 'page_extracted') {
      const data = payload as ProgressiveStreamEventMap['page_extracted'];
      console.info('[PageExtractor]', {
        pageNumber: data.pageCurriculum.pageNumber,
        mainConcept: data.pageCurriculum.mainConcept.title,
        subConceptCount: data.pageCurriculum.subConcepts.length,
        subConcepts: data.pageCurriculum.subConcepts.map((sc) => ({
          orderInPage: sc.orderInPage,
          title: sc.title,
          isMainConcept: sc.isMainConcept,
          keyFactsCount: sc.keyFactsFromPdf.length,
        })),
      });

      this.setState((prev) => {
        const exists = prev.pages.some(
          (p) => p.pageNumber === data.pageCurriculum.pageNumber,
        );
        const nextPages = exists
          ? prev.pages.map((p) =>
              p.pageNumber === data.pageCurriculum.pageNumber ? data.pageCurriculum : p,
            )
          : [...prev.pages, data.pageCurriculum].sort((a, b) => a.pageNumber - b.pageNumber);

        return {
          ...prev,
          status: 'streaming',
          pages: nextPages,
          totalPages: Math.max(prev.totalPages, data.totalPages),
          totalSubConcepts: nextPages.reduce((sum, p) => sum + p.subConcepts.length, 0),
        };
      });
      return;
    }

    if (eventName === 'candidate_rejected') {
      const data = payload as ProgressiveStreamEventMap['candidate_rejected'];
      console.info('[QualityGate]', {
        status: 'REJECTED',
        reason: data.rejectionReason,
        score: data.score,
        videoId: data.videoId,
        videoTitle: data.videoTitle,
        subConceptTitle: data.subConceptTitle,
        pageNumber: data.pageNumber,
        detail: data.reasonShort,
      });

      this.setState((prev) => ({
        ...prev,
        rejectedCount: prev.rejectedCount + 1,
      }));
      return;
    }

    if (eventName === 'videos_discovered') {
      const data = payload as ProgressiveStreamEventMap['videos_discovered'];
      if (!data.items || data.items.length === 0) return;

      for (const item of data.items) {
        console.info('[QualityGate]', {
          status: 'ACCEPTED',
          score: item.matchScore,
          videoId: item.youtubeVideoId,
          videoTitle: item.video.title,
          language: item.targetLanguage,
          pageNumber: item.pageNumber,
          mainConcept: item.mainConceptTitle,
          subConcept: item.subConceptTitle,
        });
      }

      this.setState((prev) => {
        const hadItems = prev.feedItems.length > 0;
        const { nextItems, addedCount } = appendReelsAfterActiveIndex(
          prev.feedItems,
          data.items,
          this.activeReelIndex,
        );

        if (addedCount === 0) return prev;

        console.info('[LiveReels]', {
          action: hadItems ? 'APPEND_AFTER_ACTIVE' : 'INITIAL_FEED_READY',
          currentIndex: this.activeReelIndex,
          addedCount,
          totalFeedItems: nextItems.length,
          pageNumber: data.pageNumber,
        });

        return {
          ...prev,
          status: 'streaming',
          feedItems: nextItems,
          discoveredVideosCount: nextItems.length,
          newlyAppendedCount: hadItems ? prev.newlyAppendedCount + addedCount : 0,
        };
      });
      return;
    }

    if (eventName === 'provider_failover') {
      const data = payload as ProgressiveStreamEventMap['provider_failover'];
      if (data.type === 'fallback_diagnostic') {
        const providerLabel =
          data.provider === 'dailymotion'
            ? 'Dailymotion'
            : data.provider === 'peertube'
              ? 'PeerTube'
              : data.provider === 'wikimedia'
                ? 'Wikimedia'
                : data.provider ?? 'Fallback';
        const reasonEntries = Object.entries(data.droppedReasons ?? {}).filter(([, c]) => c > 0);
        const reasonsStr =
          reasonEntries.length > 0
            ? reasonEntries.map(([k, v]) => `${k}=${v}`).join(', ')
            : 'none';
        console.info(
          `[Fallback:${providerLabel}] query="${data.query ?? ''}" -> rawCount=${data.rawCount ?? 0} -> acceptedCount=${data.acceptedCount ?? 0} (droppedReasons: ${reasonsStr})`,
        );
        return;
      }
      if (data.type === 'youtube_circuit_opened') {
        console.info('[CircuitBreaker]', data);
        console.info(
          '[ProviderOrchestrator] YouTube API unavailable/quota exceeded -> bypassing directly to fallback providers',
        );
        this.setState((prev) => ({
          ...prev,
          providerFailoverNotice: {
            active: true,
            fromProvider: 'youtube',
            toProvider: data.toProvider ?? 'dailymotion',
            reason: data.reason ?? 'QUOTA_EXHAUSTED',
            timestamp: data.timestamp,
          },
        }));
      } else if (data.type === 'provider_circuit_opened') {
        console.info('[CircuitBreaker]', data);
      } else {
        console.info('[ProviderOrchestrator]', data);
      }
      return;
    }

    if (eventName === 'page_completed') {
      const data = payload as ProgressiveStreamEventMap['page_completed'];
      this.setState((prev) => ({
        ...prev,
        processedPages: Math.max(prev.processedPages, data.processedPages),
        totalPages: Math.max(prev.totalPages, data.totalPages),
      }));
      return;
    }

    if (eventName === 'completed') {
      const data = payload as ProgressiveStreamEventMap['completed'];
      console.info('[LiveReels]', {
        action: 'DISCOVERY_COMPLETED',
        totalPages: data.totalPages,
        processedPages: data.processedPages,
        totalSubConcepts: data.totalSubConcepts,
        discoveredVideosCount: data.discoveredVideosCount,
        rejectedCount: data.rejectedCount,
      });

      this.setState((prev) => ({
        ...prev,
        status: 'completed',
        processedPages: Math.max(prev.processedPages, data.processedPages),
        totalPages: Math.max(prev.totalPages, data.totalPages),
        totalSubConcepts: Math.max(prev.totalSubConcepts, data.totalSubConcepts),
        discoveredVideosCount: prev.feedItems.length || data.discoveredVideosCount,
        rejectedCount: Math.max(prev.rejectedCount, data.rejectedCount ?? 0),
        emptyReason: data.emptyReason ?? prev.emptyReason ?? null,
        diagnosticDetail: data.diagnosticDetail ?? prev.diagnosticDetail ?? null,
      }));
      return;
    }

    if (eventName === 'error') {
      const data = payload as ProgressiveStreamEventMap['error'];
      this.setState((prev) => ({
        ...prev,
        status: 'error',
        errorMessage: data.message || 'Progressive discovery encountered an error.',
      }));
    }
  }
}

export const progressiveDiscoveryService = new ProgressiveDiscoveryService();

export function useProgressiveFeed(): ProgressiveFeedState {
  return useSyncExternalStore(
    progressiveDiscoveryService.subscribe,
    progressiveDiscoveryService.getSnapshot,
    progressiveDiscoveryService.getSnapshot,
  );
}

// Expose handle on window for deterministic browser inspection and verification
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__EDUSCROLL_PROGRESSIVE_STORE__ =
    progressiveDiscoveryService;
}
