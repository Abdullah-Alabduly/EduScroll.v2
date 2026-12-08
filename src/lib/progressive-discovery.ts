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
  localVaultKeyId?: string;
  fileSizeBytes?: number;
  sourceFormat?: 'pdf' | 'docx' | 'txt' | 'md';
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
  private lastOptions: StartProgressiveStreamOptions | null = null;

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
      try {
        this.abortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.abortController = null;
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
    this.lastOptions = null;
    this.state = createInitialState();
    this.emit();
  }

  canRetryLastStream(): boolean {
    return this.lastOptions !== null;
  }

  async retryLastStream(): Promise<void> {
    if (!this.lastOptions) return;
    await this.startProgressiveStream(this.lastOptions);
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
    this.lastOptions = options;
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

    try {
      const streamUrl = `/api/v1/sessions/${encodeURIComponent(options.sessionId)}/progressive-stream`;
      const streamBody = JSON.stringify({
        userTargetLanguage: options.userTargetLanguage,
        maxDurationSeconds: options.maxDurationSeconds,
        minMatchScore,
        ...(options.clientPages && options.clientPages.length > 0
          ? { clientPages: options.clientPages }
          : {}),
        ...(options.localVaultKeyId ? { localVaultKeyId: options.localVaultKeyId } : {}),
        ...(typeof options.fileSizeBytes === 'number' ? { fileSizeBytes: options.fileSizeBytes } : {}),
        ...(options.sourceFormat ? { sourceFormat: options.sourceFormat } : {}),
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

      // If stream ended without an explicit terminal `completed`/`error` event, surface non-blocking retry state
      if (
        myToken === this.activeJobToken &&
        (this.state.status === 'extracting_context' || this.state.status === 'streaming')
      ) {
        this.setState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage:
            prev.userTargetLanguage === 'ar'
              ? 'انقطع الاتصال أثناء اكتشاف الفيديوهات. اضغط إعادة المحاولة للمتابعة.'
              : 'Connection interrupted during video discovery. Tap Retry to resume.',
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
      this.setState((prev) => ({
        ...prev,
        rejectedCount: prev.rejectedCount + 1,
      }));
      return;
    }

    if (eventName === 'videos_discovered') {
      const data = payload as ProgressiveStreamEventMap['videos_discovered'];
      if (!data.items || data.items.length === 0) return;

      this.setState((prev) => {
        const hadItems = prev.feedItems.length > 0;
        const { nextItems, addedCount } = appendReelsAfterActiveIndex(
          prev.feedItems,
          data.items,
          this.activeReelIndex,
        );

        if (addedCount === 0) return prev;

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
      if (data.type === 'youtube_circuit_opened') {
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
