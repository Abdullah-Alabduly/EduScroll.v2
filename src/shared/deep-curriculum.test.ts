import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CanonicalVideo } from './contracts.ts';
import {
  appendReelsAfterActiveIndex,
  buildContextAnchoredQueries,
  buildDeepRetryQueries,
  buildPass0SampleText,
  detectDocumentLanguage,
  enrichDocumentContextProfile,
  estimateCompactTokens,
  evaluateInitialClipsWaitOutcome,
  evaluateStrictQualityGate,
  formatCurriculumTag,
  formatProgressiveStatusPill,
  groupPagesForPass1Batches,
  isSkippableCoverOrTocPage,
  normalizeArabicOrthography,
  passesStrictTargetLanguageRule,
  sanitizeAnchorPhrase,
  type DocumentContextProfile,
  type ProgressiveFeedState,
  type ProgressiveReelItem,
  type RawPageText,
  STRICT_MIN_MATCH_SCORE,
  type SubConceptNode,
} from './deep-curriculum.ts';

function makeVideo(overrides: Partial<CanonicalVideo> & { externalVideoId: string; title: string }): CanonicalVideo {
  const now = new Date().toISOString();
  return {
    id: `vid_${overrides.externalVideoId}`,
    provider: 'YOUTUBE',
    externalVideoId: overrides.externalVideoId,
    title: overrides.title,
    description: overrides.description ?? '',
    channelId: overrides.channelId ?? 'ch_edu',
    channelTitle: overrides.channelTitle ?? 'Edu Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? `https://i.ytimg.com/vi/${overrides.externalVideoId}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 120,
    language: overrides.language ?? 'en',
    publishedAt: now,
    viewCount: overrides.viewCount ?? 15000,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${overrides.externalVideoId}`,
    cachedAt: now,
  };
}

function makeAspNetContext(userTargetLanguage: 'ar' | 'en' | 'ru'): DocumentContextProfile {
  return enrichDocumentContextProfile(
    {
      sourceDocumentLanguage: 'en',
      userTargetLanguage,
      primaryDomain: 'ASP.NET Core MVC Web Development',
      techStackOrFramework: ['ASP.NET Core', 'C#', '.NET'],
      requiredContextAnchors: ['ASP.NET Core', 'MVC', 'C#'],
      forbiddenDriftTerms: [],
      documentSummary: 'Comprehensive ASP.NET Core MVC architecture lecture covering Routing, Controllers, Middleware, and Razor Views.',
    },
    'ASP.NET Core MVC Web Development in C# and .NET',
  );
}

describe('Deep Curriculum Upgrade — Pass 0, Pass 1, Context Anchoring, Strict Quality Gate & Scroll Stability', () => {
  it('keeps Pass 0 sample compact (< 3,000 tokens) and populates competing-stack forbiddenDriftTerms', () => {
    const pages: RawPageText[] = Array.from({ length: 20 }, (_, i) => ({
      pageNumber: i + 1,
      text: `Page ${i + 1}: ASP.NET Core MVC in C# (.NET 8) covers Middleware pipeline, Dependency Injection, Controller actions, and Attribute Routing. `.repeat(15),
    }));

    const sample = buildPass0SampleText(pages, 2600);
    assert.ok(estimateCompactTokens(sample) <= 2700, 'Pass 0 sample should remain well below 3,000 tokens');

    const enriched = makeAspNetContext('ar');
    assert.ok(enriched.requiredContextAnchors.some((a) => /asp\.net/i.test(a)));
    assert.ok(
      enriched.forbiddenDriftTerms.some((t) => /laravel/i.test(t)),
      'ASP.NET Core context must forbid Laravel drift',
    );
    assert.ok(
      enriched.forbiddenDriftTerms.some((t) => /django/i.test(t)),
      'ASP.NET Core context must forbid Django drift',
    );
    assert.ok(
      enriched.forbiddenDriftTerms.some((t) => /spring/i.test(t)),
      'ASP.NET Core context must forbid Spring drift',
    );
  });

  it('detects Arabic, English, and Russian Cyrillic documents accurately', () => {
    assert.equal(detectDocumentLanguage('مقدمة في قواعد البيانات العلائقية والفهرسة في PostgreSQL'), 'ar');
    assert.equal(detectDocumentLanguage('Введение в архитектуру ASP.NET Core MVC и маршрутизацию контроллеров'), 'ru');
    assert.equal(detectDocumentLanguage('Introduction to ASP.NET Core MVC Routing and Middleware'), 'en');
  });

  it('skips empty/cover/TOC pages and keeps Page 1 solo for instant progressive startup', () => {
    const pages: RawPageText[] = [
      { pageNumber: 1, text: 'Table of Contents\n1. Introduction .... 2\n2. Routing .... 3\n3. Controllers .... 4' },
      { pageNumber: 2, text: '   ' },
      {
        pageNumber: 3,
        text: 'ASP.NET Core Middleware Pipeline processes HTTP requests sequentially using RequestDelegate and app.Use middleware components.',
      },
      {
        pageNumber: 4,
        text: 'Controller Actions and Attribute Routing map HTTP GET and POST endpoints to C# action methods with model binding.',
      },
      {
        pageNumber: 5,
        text: 'Dependency Injection in ASP.NET Core supports Transient, Scoped, and Singleton service lifetimes via IServiceCollection.',
      },
    ];

    assert.equal(isSkippableCoverOrTocPage(pages[0].text, 1, pages.length).skip, true);
    assert.equal(isSkippableCoverOrTocPage(pages[1].text, 2, pages.length).skip, true);
    assert.equal(isSkippableCoverOrTocPage(pages[2].text, 3, pages.length).skip, false);

    const { batches, skippedPages } = groupPagesForPass1Batches(pages, 2800);
    assert.deepEqual(skippedPages, [1, 2]);
    assert.equal(batches[0].pages.length, 1, 'First meaningful page batch must run solo for instant startup');
    assert.equal(batches[0].pages[0].pageNumber, 3);
    for (const batch of batches) {
      assert.ok(batch.estimatedTokens <= 3200, `Batch ${batch.batchIndex} exceeded 3,200 token ceiling`);
    }
  });

  it('generates context-anchored queries in ar, en, and ru while preserving technical identifiers', () => {
    const subConcept: SubConceptNode = {
      id: 'p1_c2',
      pageNumber: 1,
      orderInPage: 2,
      title: 'Attribute Routing',
      explanation: 'Maps URL templates directly to controller action methods in ASP.NET Core MVC.',
      keyFactsFromPdf: ['Uses [Route] and [HttpGet] attributes on controller actions'],
      isMainConcept: false,
      technicalTerms: ['Attribute Routing', 'HttpGet'],
    };

    const arQueries = buildContextAnchoredQueries(subConcept, 'MVC Routing', makeAspNetContext('ar'));
    assert.ok(arQueries.length >= 2);
    assert.ok(arQueries.some((q) => /[\u0600-\u06FF]/.test(q) && /ASP\.NET Core/i.test(q)));

    const ruQueries = buildContextAnchoredQueries(subConcept, 'MVC Routing', makeAspNetContext('ru'));
    assert.ok(ruQueries.length >= 2);
    assert.ok(ruQueries.some((q) => /[\u0400-\u04FF]/.test(q) && /ASP\.NET Core/i.test(q)));

    const enQueries = buildContextAnchoredQueries(subConcept, 'MVC Routing', makeAspNetContext('en'));
    assert.ok(enQueries.length >= 2);
    assert.ok(enQueries.some((q) => /ASP\.NET Core/i.test(q) && /Attribute Routing/i.test(q)));
  });

  it('enforces Strict Quality Gate Rule 1 (CONTEXT_DRIFT): ASP.NET Core MVC rejects Laravel/PHP/Django MVC with score 0', () => {
    const context = makeAspNetContext('en');
    const subConcept: SubConceptNode = {
      id: 'p2_c1',
      pageNumber: 2,
      orderInPage: 1,
      title: 'MVC Routing and Controllers',
      explanation: 'How ASP.NET Core MVC routes HTTP requests to C# Controller actions.',
      keyFactsFromPdf: ['Controller actions return IActionResult', 'Uses MapControllerRoute in Program.cs'],
      isMainConcept: true,
      technicalTerms: ['ASP.NET Core', 'MVC', 'Controller', 'Routing'],
    };

    const laravelVideo = makeVideo({
      externalVideoId: 'laravel1234',
      title: 'Laravel PHP MVC Routing and Controllers Crash Course',
      description: 'Learn PHP Laravel MVC controllers, routes/web.php, and Eloquent models in 2 minutes.',
      language: 'en',
    });

    const evalLaravel = evaluateStrictQualityGate({
      candidate: laravelVideo,
      subConcept,
      mainConceptTitle: 'MVC Architecture',
      contextProfile: context,
      minMatchScore: STRICT_MIN_MATCH_SCORE,
    });

    assert.equal(evalLaravel.passed, false);
    assert.equal(evalLaravel.score, 0);
    assert.equal(evalLaravel.rejectionReason, 'CONTEXT_DRIFT');

    const aspNetVideo = makeVideo({
      externalVideoId: 'aspnet12345',
      title: 'ASP.NET Core MVC Routing and Controllers in C# Explained',
      description:
        'Step-by-step guide to ASP.NET Core MVC Controller actions returning IActionResult and configuring MapControllerRoute in Program.cs.',
      language: 'en',
    });

    const evalAspNet = evaluateStrictQualityGate({
      candidate: aspNetVideo,
      subConcept,
      mainConceptTitle: 'MVC Architecture',
      contextProfile: context,
      minMatchScore: STRICT_MIN_MATCH_SCORE,
    });

    assert.equal(evalAspNet.passed, true);
    assert.ok(evalAspNet.score >= STRICT_MIN_MATCH_SCORE);
  });

  it('enforces Strict Quality Gate Rule 2 (WRONG_LANGUAGE) while allowing bilingual technical titles in ar and ru', () => {
    // Pure English video must be rejected when userTargetLanguage = 'ar'
    const pureEnglishVideo = makeVideo({
      externalVideoId: 'enonly12345',
      title: 'ASP.NET Core MVC Dependency Injection Tutorial',
      description: 'Learn AddScoped, AddTransient, and AddSingleton in ASP.NET Core C#.',
      language: 'en',
    });

    const arCheck = passesStrictTargetLanguageRule(pureEnglishVideo, 'ar');
    assert.equal(arCheck.passed, false);

    // Bilingual Arabic technical video with English stack terms MUST be accepted
    const bilingualArabicVideo = makeVideo({
      externalVideoId: 'arbili12345',
      title: 'شرح ASP.NET Core MVC Dependency Injection بالعربي باختصار',
      description: 'تعلم الفرق بين AddScoped و AddTransient و AddSingleton في ASP.NET Core C# خطوة بخطوة.',
      language: 'ar',
    });
    assert.equal(passesStrictTargetLanguageRule(bilingualArabicVideo, 'ar').passed, true);

    // Bilingual Russian technical video with English stack terms MUST be accepted
    const bilingualRussianVideo = makeVideo({
      externalVideoId: 'rubili12345',
      title: 'ASP.NET Core MVC Dependency Injection объяснение простыми словами',
      description: 'Разбираем AddScoped, AddTransient и AddSingleton в ASP.NET Core на C# за 2 минуты.',
      language: 'ru',
    });
    assert.equal(passesStrictTargetLanguageRule(bilingualRussianVideo, 'ru').passed, true);
    assert.equal(passesStrictTargetLanguageRule(pureEnglishVideo, 'ru').passed, false);

    // Full Strict Quality Gate rejects wrong language with score = 0
    const subConcept: SubConceptNode = {
      id: 'p3_c1',
      pageNumber: 3,
      orderInPage: 1,
      title: 'حقن التبعيات (Dependency Injection)',
      explanation: 'شرح دورات حياة الخدمات AddScoped و AddTransient في ASP.NET Core.',
      keyFactsFromPdf: ['AddScoped', 'AddTransient', 'AddSingleton'],
      isMainConcept: true,
      technicalTerms: ['Dependency Injection', 'AddScoped', 'ASP.NET Core'],
    };

    const rejectedWrongLang = evaluateStrictQualityGate({
      candidate: pureEnglishVideo,
      subConcept,
      mainConceptTitle: 'Dependency Injection',
      contextProfile: makeAspNetContext('ar'),
    });
    assert.equal(rejectedWrongLang.passed, false);
    assert.equal(rejectedWrongLang.score, 0);
    assert.equal(rejectedWrongLang.rejectionReason, 'WRONG_LANGUAGE');

    const acceptedBilingualAr = evaluateStrictQualityGate({
      candidate: bilingualArabicVideo,
      subConcept,
      mainConceptTitle: 'Dependency Injection',
      contextProfile: makeAspNetContext('ar'),
    });
    assert.equal(acceptedBilingualAr.passed, true);
    assert.ok(acceptedBilingualAr.score >= STRICT_MIN_MATCH_SCORE);
  });

  it('enforces Strict Quality Gate Rule 3 (SUPERFICIAL_MISMATCH) with score 0', () => {
    const context = makeAspNetContext('en');
    const subConcept: SubConceptNode = {
      id: 'p4_c2',
      pageNumber: 4,
      orderInPage: 2,
      title: 'Tag Helpers and Razor Views',
      explanation: 'Server-side HTML generation using asp-controller and asp-action Tag Helpers in Razor.',
      keyFactsFromPdf: ['asp-controller and asp-action attributes bind links to MVC actions'],
      isMainConcept: false,
      technicalTerms: ['Tag Helpers', 'Razor Views', 'asp-action'],
    };

    const superficialVideo = makeVideo({
      externalVideoId: 'superf12345',
      title: 'Top 5 Coding Motivation Tips for Beginners',
      description: 'Stay productive while learning software engineering and build a daily habit.',
      language: 'en',
    });

    const result = evaluateStrictQualityGate({
      candidate: superficialVideo,
      subConcept,
      mainConceptTitle: 'Razor Views',
      contextProfile: context,
    });
    assert.equal(result.passed, false);
    assert.equal(result.score, 0);
    assert.equal(result.rejectionReason, 'SUPERFICIAL_MISMATCH');
  });

  it('preserves Scroll-Stability Rule: strictly appends after currentIndex, deduplicates, and sorts unseen tail', () => {
    const makeReel = (
      youtubeVideoId: string,
      pageNumber: number,
      orderInPage: number,
      matchScore = 90,
    ): ProgressiveReelItem => ({
      id: `p${pageNumber}_c${orderInPage}_${youtubeVideoId}`,
      youtubeVideoId,
      video: makeVideo({ externalVideoId: youtubeVideoId, title: `Lesson P${pageNumber}.${orderInPage}` }),
      pageNumber,
      orderInPage,
      mainConceptTitle: `Page ${pageNumber} Main`,
      subConceptTitle: `Sub ${pageNumber}.${orderInPage}`,
      subConceptId: `p${pageNumber}_c${orderInPage}`,
      isMainConcept: orderInPage === 1,
      matchScore,
      targetLanguage: 'en',
      reasonShort: 'Verified match',
      keyFactsFromPdf: ['Fact'],
    });

    const initial = [
      makeReel('vid_p1_sub1', 1, 1),
      makeReel('vid_p2_sub1', 2, 1),
      makeReel('vid_p4_sub1', 4, 1),
    ];

    // User is currently watching index 1 (vid_p2_sub1).
    // Background worker finishes Page 1 sub 2 (late arrival!), Page 3 sub 1, and a duplicate of vid_p1_sub1.
    const incoming = [
      makeReel('vid_p1_sub2', 1, 2), // earlier page number than active index, MUST STILL append AFTER index 1!
      makeReel('vid_p3_sub1', 3, 1),
      makeReel('vid_p1_sub1', 1, 1), // duplicate -> must be ignored
    ];

    const { nextItems, addedCount } = appendReelsAfterActiveIndex(initial, incoming, 1);
    assert.equal(addedCount, 2);

    // Frozen prefix [0..1] must be 100% untouched in exact same positions!
    assert.equal(nextItems[0].youtubeVideoId, 'vid_p1_sub1');
    assert.equal(nextItems[1].youtubeVideoId, 'vid_p2_sub1');

    // Unseen tail [2..4] must be sorted by (pageNumber ASC, orderInPage ASC)
    assert.deepEqual(
      nextItems.slice(2).map((it) => it.youtubeVideoId),
      ['vid_p1_sub2', 'vid_p3_sub1', 'vid_p4_sub1'],
    );
  });

  it('formats localized Reels progress pills and curriculum tags cleanly in ar, en, and ru', () => {
    const arPill = formatProgressiveStatusPill({
      status: 'streaming',
      language: 'ar',
      processedPages: 2,
      totalPages: 12,
      newlyAppendedCount: 4,
      discoveredVideosCount: 6,
    });
    assert.ok(arPill.includes('الصفحة 3 من 12') && arPill.includes('+4'));

    const ruPill = formatProgressiveStatusPill({
      status: 'streaming',
      language: 'ru',
      processedPages: 1,
      totalPages: 8,
      newlyAppendedCount: 2,
      discoveredVideosCount: 4,
    });
    assert.ok(ruPill.includes('стр. 2 из 8') && ruPill.includes('+2'));

    const enTag = formatCurriculumTag({
      pageNumber: 3,
      mainConceptTitle: 'Middleware Pipeline',
      subConceptTitle: 'Short-Circuiting Requests',
      language: 'en',
    });
    assert.equal(enTag, 'Page 3 • Middleware Pipeline • Short-Circuiting Requests');

    const ruTag = formatCurriculumTag({
      pageNumber: 2,
      mainConceptTitle: 'Маршрутизация',
      subConceptTitle: 'Атрибуты Route',
      language: 'ru',
    });
    assert.equal(ruTag, 'Стр. 2 • Маршрутизация • Атрибуты Route');
  });

  it('sanitizes overly long anchors and builds strict context-anchored Wave-2 deep retry queries', () => {
    const condensed = sanitizeAnchorPhrase(
      'الفصل التاسع: مقدمة شاملة إلى طبقة ربط البيانات في الشبكات الحاسوبية الحديثة',
    );
    assert.ok(condensed.length <= 38, `Expected concise anchor <= 38 chars, got ${condensed.length}`);
    assert.ok(condensed.split(/\s+/).length <= 4);

    const subConcept: SubConceptNode = {
      id: 'p1_c2',
      pageNumber: 1,
      orderInPage: 2,
      title: 'التأطير وإطار البيانات',
      explanation: 'تقسيم تدفق البتات إلى إطارات في طبقة ربط البيانات.',
      keyFactsFromPdf: ['تستخدم طبقة ربط البيانات Framing لتحديد بداية ونهاية الإطار'],
      isMainConcept: false,
      technicalTerms: ['Framing', 'Data Link Layer'],
    };

    const arRetry = buildDeepRetryQueries(subConcept, 'طبقة ربط البيانات', makeAspNetContext('ar'));
    assert.ok(arRetry.length >= 2);
    assert.ok(arRetry.every((q) => /ASP\.NET Core/i.test(q) && /[\u0600-\u06FF]/.test(q)));

    const enRetry = buildDeepRetryQueries(subConcept, 'Data Link Layer', makeAspNetContext('en'));
    assert.ok(enRetry.length >= 2);
    assert.ok(enRetry.every((q) => /ASP\.NET Core/i.test(q)));
  });

  it('normalizes Arabic orthography & الـ prefixes so genuine Arabic educational videos pass >= 80%', () => {
    assert.equal(normalizeArabicOrthography('التأطيرُ في طَبَقَةِ ربط البيانات'), 'التاطير في طبقه ربط البيانات');

    const arabicNetContext = enrichDocumentContextProfile(
      {
        sourceDocumentLanguage: 'ar',
        userTargetLanguage: 'ar',
        primaryDomain: 'شبكات الحاسوب - طبقة ربط البيانات',
        techStackOrFramework: [],
        requiredContextAnchors: ['طبقة ربط البيانات', 'الشبكات'],
        forbiddenDriftTerms: [],
        documentSummary: 'شرح طبقة ربط البيانات والتأطير واكتشاف الأخطاء في شبكات الحاسوب.',
      },
      'طبقة ربط البيانات في شبكات الحاسوب والتأطير واكتشاف الأخطاء',
    );

    const subConcept: SubConceptNode = {
      id: 'p1_c1',
      pageNumber: 1,
      orderInPage: 1,
      title: 'التأطير وإطار البيانات',
      explanation: 'تقوم طبقة ربط البيانات بتقسيم البيانات إلى إطارات لتسهيل النقل واكتشاف الأخطاء.',
      keyFactsFromPdf: ['التأطير يحدد بداية الإطار ونهايته في طبقة ربط البيانات'],
      isMainConcept: true,
      technicalTerms: ['Data Link Layer', 'Framing'],
    };

    // Real Arabic video title using orthographic/prefix variations ("تاطير" vs "التأطير", "طبقه" vs "طبقة", "شبكات" vs "الشبكات")
    const matchingArabicVideo = makeVideo({
      externalVideoId: 'arnet123456',
      title: 'شرح تاطير البيانات في طبقه ربط البيانات - شبكات الحاسوب Data Link Layer',
      description: 'فيديو قصير يشرح مفهوم تاطير الاطارات وتحديد بداية ونهاية الاطار في طبقه ربط البيانات وFraming.',
      language: 'ar',
      durationSeconds: 135,
    });

    const evalMatch = evaluateStrictQualityGate({
      candidate: matchingArabicVideo,
      subConcept,
      mainConceptTitle: 'طبقة ربط البيانات',
      contextProfile: arabicNetContext,
      minMatchScore: STRICT_MIN_MATCH_SCORE,
    });

    assert.equal(evalMatch.passed, true, `Expected genuine Arabic match to pass, got: ${evalMatch.reasonShort} (${evalMatch.score})`);
    assert.ok(evalMatch.score >= STRICT_MIN_MATCH_SCORE);

    // Unrelated Arabic video must STILL be hard-rejected as SUPERFICIAL_MISMATCH
    const unrelatedArabicVideo = makeVideo({
      externalVideoId: 'arcook12345',
      title: 'أفضل 5 نصائح لتنظيم وقت الدراسة والنجاح في الامتحانات',
      description: 'كيف تذاكر بذكاء وتنظم جدولك اليومي للطلاب.',
      language: 'ar',
      durationSeconds: 120,
    });

    const evalUnrelated = evaluateStrictQualityGate({
      candidate: unrelatedArabicVideo,
      subConcept,
      mainConceptTitle: 'طبقة ربط البيانات',
      contextProfile: arabicNetContext,
      minMatchScore: STRICT_MIN_MATCH_SCORE,
    });

    assert.equal(evalUnrelated.passed, false);
    assert.equal(evalUnrelated.score, 0);
    assert.equal(evalUnrelated.rejectionReason, 'SUPERFICIAL_MISMATCH');
  });

  it('supports backward-compatible SubConceptNode abstraction & bilingual query fields', () => {
    const llmContext: DocumentContextProfile = {
      sourceDocumentLanguage: 'en',
      userTargetLanguage: 'en',
      primaryDomain: 'Artificial Intelligence / Large Language Models',
      techStackOrFramework: ['LLM', 'GRPO', 'Reinforcement Learning'],
      requiredContextAnchors: ['LLM', 'Reinforcement Learning', 'AI'],
      forbiddenDriftTerms: ['Cisco', 'CCNA', 'WiFi router', 'network switching'],
      documentSummary:
        'Router-R1 trains a reinforcement-learning router across LLM candidates with cost normalization.',
    };

    const enrichedNode: SubConceptNode = {
      id: 'p2_c2',
      pageNumber: 2,
      orderInPage: 2,
      title: 'Router-R1 Sliding Window Cost Reward',
      explanation: 'Normalizes latency and API cost across candidate models using a sliding min-max window.',
      keyFactsFromPdf: [
        'Uses sliding window min-max normalization to bound reward variance',
        'Prevents outlier token costs from destabilizing RL policy updates',
      ],
      isMainConcept: false,
      technicalTerms: ['Min-Max Normalization', 'Reinforcement Learning', 'LLM'],
      searchableConceptEn: 'Min-Max Normalization and Outliers',
      searchableConceptAr: 'تطبيع البيانات Min-Max Normalization',
      conceptCriteriaForJudge:
        'Must explain how min-max normalization scales values into a bounded range and handles outliers.',
      searchQueriesByLang: {
        en: ['"min-max normalization" outliers RL explained', 'LLM reward normalization short'],
        ar: ['شرح Min-Max Normalization بالعربي', 'تطبيع البيانات الذكاء الاصطناعي'],
      },
    };

    const enQueries = buildContextAnchoredQueries(enrichedNode, 'Reward Shaping', llmContext);
    assert.ok(enQueries.length >= 2);
    assert.ok(enQueries.every((q) => /LLM/i.test(q)), `Expected LLM anchor in all queries: ${enQueries.join(' | ')}`);
    assert.ok(
      enQueries.some((q) => /min-max normalization/i.test(q)),
      `Expected searchQueriesByLang.en to seed queries: ${enQueries.join(' | ')}`,
    );

    const arContext: DocumentContextProfile = {
      ...llmContext,
      userTargetLanguage: 'ar',
    };
    const arQueries = buildContextAnchoredQueries(enrichedNode, 'Reward Shaping', arContext);
    assert.ok(arQueries.length >= 2);
    assert.ok(arQueries.every((q) => /[\u0600-\u06FF]/.test(q)), `Expected Arabic script in all queries: ${arQueries.join(' | ')}`);
    assert.ok(arQueries.some((q) => /Min-Max Normalization/i.test(q)));
  });

  it('evaluates initial clip readiness before transitioning from upload to Reels', () => {
    const sampleReel: ProgressiveReelItem = {
      id: 'p1_c1_vid_1',
      youtubeVideoId: 'vid_1',
      video: makeVideo({ externalVideoId: 'vid_1', title: 'Lesson 1' }),
      pageNumber: 1,
      orderInPage: 1,
      mainConceptTitle: 'Page 1 Main',
      subConceptTitle: 'Sub 1.1',
      subConceptId: 'p1_c1',
      isMainConcept: true,
      matchScore: 90,
      targetLanguage: 'ar',
      reasonShort: 'Verified match',
      keyFactsFromPdf: ['Fact'],
    };

    const baseState: ProgressiveFeedState = {
      status: 'extracting_context',
      jobId: 'job_1',
      sessionId: 'sess_1',
      sourceTitle: 'Test PDF',
      userTargetLanguage: 'ar',
      contextProfile: null,
      totalPages: 4,
      processedPages: 0,
      totalSubConcepts: 0,
      discoveredVideosCount: 0,
      newlyAppendedCount: 0,
      rejectedCount: 0,
      feedItems: [],
      pages: [],
      errorMessage: null,
    };

    assert.equal(evaluateInitialClipsWaitOutcome(baseState, 'sess_1'), 'pending');
    assert.equal(evaluateInitialClipsWaitOutcome(baseState, 'other_sess'), 'cancelled');

    const withOneClip: ProgressiveFeedState = {
      ...baseState,
      status: 'streaming',
      feedItems: [sampleReel],
      discoveredVideosCount: 1,
    };
    assert.equal(evaluateInitialClipsWaitOutcome(withOneClip, 'sess_1'), 'ready');

    const completedWithClip: ProgressiveFeedState = {
      ...withOneClip,
      status: 'completed',
    };
    assert.equal(evaluateInitialClipsWaitOutcome(completedWithClip, 'sess_1'), 'ready');

    const completedEmpty: ProgressiveFeedState = {
      ...baseState,
      status: 'completed',
    };
    assert.equal(evaluateInitialClipsWaitOutcome(completedEmpty, 'sess_1'), 'empty');

    const errored: ProgressiveFeedState = {
      ...baseState,
      status: 'error',
      errorMessage: 'Network failed',
    };
    assert.equal(evaluateInitialClipsWaitOutcome(errored, 'sess_1'), 'error');

    const cancelled: ProgressiveFeedState = {
      ...baseState,
      status: 'cancelled',
    };
    assert.equal(evaluateInitialClipsWaitOutcome(cancelled, 'sess_1'), 'cancelled');
  });
});


