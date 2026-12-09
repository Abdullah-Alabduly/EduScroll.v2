import { resolveVideoIsVertical } from '../video-orientation.ts';
import { type BehavioralProfile, computeBehavioralAdjustment } from './feedback-signals.ts';
import type { ScoredCandidate } from './types.ts';

// ============================================================================
// Phase G / Section 10 — Contextual Diversity & Educational Progression Ranker
//
// Formula:
//   FinalRankingScore = RelevanceScore - DiversityPenalty
//
// Key guarantees:
// 1. Relevance remains a hard minimum requirement (candidates < minRelevanceScore are filtered out).
// 2. DiversityPenalty is contextual (based on a recent sliding window of placed items),
//    so a topic is NOT permanently penalized forever after appearing once.
// 3. Deduplicates by externalVideoId and respects watched / Not Interested exclusions.
// ============================================================================

export interface RankingOptions {
  minRelevanceScore?: number; // default 65 in Document Mode, 0 in fallback/interest ranking
  diversityPenaltyWeight?: number; // default 8 (BALANCED), 4 (FOCUSED), 13 (HIGH)
  diversityWindowSize?: number; // sliding window of last N items (default 3)
  excludeWatched?: boolean;
  prerequisites?: string[]; // optional document prerequisites for progression nudge
  behavioralProfile?: BehavioralProfile | null;
  limit?: number;
}

export function resolveDiversityWeight(
  level: 'BALANCED' | 'FOCUSED' | 'HIGH' = 'BALANCED',
  overrideWeight?: number,
): number {
  if (typeof overrideWeight === 'number' && Number.isFinite(overrideWeight) && overrideWeight >= 0) {
    return overrideWeight;
  }
  switch (level) {
    case 'FOCUSED':
      return 4;
    case 'HIGH':
      return 13;
    default:
      return 8;
  }
}

/**
 * Ranks scored candidates using greedy contextual diversity reranking:
 * At each position, computes FinalRankingScore = AdjustedRelevance - DiversityPenalty
 * based strictly on the immediate sliding window of previously placed videos.
 */
export function rankWithContextualDiversity(
  candidates: ScoredCandidate[],
  options: RankingOptions = {},
): ScoredCandidate[] {
  const minRelevance = options.minRelevanceScore ?? 65;
  const diversityWeight = options.diversityPenaltyWeight ?? 8;
  const windowSize = Math.max(1, options.diversityWindowSize ?? 3);
  const behavioral = options.behavioralProfile ?? null;
  const prerequisitesLower = (options.prerequisites ?? []).map((p) => p.toLowerCase());

  // Step 1: Deduplicate, filter by relevance floor, apply behavioral signals & watched exclusion
  const seenExternalIds = new Set<string>();
  const pool: ScoredCandidate[] = [];

  for (const item of candidates) {
    const extId = item.video.externalVideoId;
    if (seenExternalIds.has(extId)) continue;
    seenExternalIds.add(extId);

    // Relevance remains a strict minimum gate — diversity can never push unrelated videos in
    if (item.score < minRelevance) continue;

    let adjustedScore = item.score;

    if (behavioral) {
      const adj = computeBehavioralAdjustment(item.video, behavioral);
      if (adj.excluded) continue;
      if (
        options.excludeWatched &&
        (behavioral.watchedVideoIds.has(item.video.id) ||
          behavioral.watchedVideoIds.has(item.video.externalVideoId))
      ) {
        continue;
      }
      adjustedScore = Math.max(0, Math.min(100, Number((item.score + adj.delta).toFixed(2))));
      // Still enforce relevance floor after negative behavioral adjustments
      if (adjustedScore < minRelevance) continue;
    }

    // Subtle educational progression bonus for prerequisite explainers near the start
    if (prerequisitesLower.length > 0) {
      const titleLower = item.video.title.toLowerCase();
      if (prerequisitesLower.some((pre) => pre.length >= 3 && titleLower.includes(pre))) {
        adjustedScore = Math.min(100, Number((adjustedScore + 1.5).toFixed(2)));
      }
    }

    pool.push({
      ...item,
      score: adjustedScore,
      finalRankingScore: adjustedScore,
      diversityPenalty: 0,
    });
  }

  // Deterministic initial tie-break sort before greedy contextual placement
  pool.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aVert = resolveVideoIsVertical(a.video) ? 1 : 0;
    const bVert = resolveVideoIsVertical(b.video) ? 1 : 0;
    if (bVert !== aVert) return bVert - aVert;
    return a.video.externalVideoId.localeCompare(b.video.externalVideoId);
  });

  // Step 2: Greedy contextual diversity selection (sliding window — never permanently bans a topic)
  const remaining = [...pool];
  const ranked: ScoredCandidate[] = [];
  const maxItems = options.limit ? Math.min(options.limit, remaining.length) : remaining.length;

  while (ranked.length < maxItems && remaining.length > 0) {
    const recentWindow = ranked.slice(-windowSize);
    const immediatePrev = ranked.length > 0 ? ranked[ranked.length - 1] : null;

    let bestIdx = 0;
    let bestEffectiveScore = -Infinity;
    let bestPenalty = 0;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const conceptKey = cand.matchedConcept.trim().toLowerCase();
      const topicKey = cand.matchedTopic.trim().toLowerCase();
      const channelKey = cand.video.channelId;

      let penalty = 0;

      // Stronger penalty if immediately consecutive on the same concept/topic/channel
      if (immediatePrev) {
        if (conceptKey && immediatePrev.matchedConcept.trim().toLowerCase() === conceptKey) {
          penalty += diversityWeight * 1.1;
        }
        if (topicKey && immediatePrev.matchedTopic.trim().toLowerCase() === topicKey) {
          penalty += diversityWeight * 0.45;
        }
        if (immediatePrev.video.channelId === channelKey) {
          penalty += diversityWeight * 0.8;
        }
      }

      // Lighter sliding-window recency penalty for items within the last `windowSize` positions
      for (const prev of recentWindow) {
        if (prev === immediatePrev) continue;
        if (conceptKey && prev.matchedConcept.trim().toLowerCase() === conceptKey) {
          penalty += diversityWeight * 0.4;
        }
        if (prev.video.channelId === channelKey) {
          penalty += diversityWeight * 0.35;
        }
      }

      const roundedPenalty = Number(penalty.toFixed(2));
      const finalRankingScore = Number((cand.score - roundedPenalty).toFixed(2));

      const isBetterTieBreak = (() => {
        if (finalRankingScore !== bestEffectiveScore) return false;
        const candVert = resolveVideoIsVertical(cand.video) ? 1 : 0;
        const bestVert = resolveVideoIsVertical(remaining[bestIdx].video) ? 1 : 0;
        if (candVert !== bestVert) return candVert > bestVert;
        return cand.video.externalVideoId < remaining[bestIdx].video.externalVideoId;
      })();

      if (finalRankingScore > bestEffectiveScore || isBetterTieBreak) {
        bestEffectiveScore = finalRankingScore;
        bestPenalty = roundedPenalty;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    ranked.push({
      ...chosen,
      diversityPenalty: bestPenalty,
      finalRankingScore: bestEffectiveScore,
    });
  }

  return ranked;
}
