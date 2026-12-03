import type { Locale } from './contracts.ts';

export type DiscoveryDiagnosticCode =
  | 'VIDEO_PROVIDER_NOT_CONFIGURED'
  | 'VIDEO_QUOTA_EXCEEDED'
  | 'VIDEO_API_NOT_ENABLED'
  | 'VIDEO_KEY_INVALID'
  | 'VIDEO_KEY_RESTRICTED'
  | 'VIDEO_NETWORK_ERROR'
  | 'VIDEO_SEARCH_INTERRUPTED'
  | 'VIDEO_FILTERED_OUT'
  | 'VIDEO_CONCEPT_FILTER_EMPTY'
  | 'VIDEO_NO_MATCHING_RESULTS';

export interface EmptyFeedDiagnosticMessage {
  code: DiscoveryDiagnosticCode;
  severity: 'error' | 'warning' | 'info';
  title: string;
  description: string;
  actionHint: string;
  canClearConceptFilter: boolean;
  canRetry: boolean;
}

export interface ResolveEmptyFeedDiagnosticInput {
  locale: Locale;
  selectedConcept?: string | null;
  emptyReason?: string | null;
  degradedReason?: string | null;
  rejectedCount?: number;
  quotaMode?: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED' | null;
  failoverReason?: string | null;
}

const KNOWN_CODES = new Set<string>([
  'VIDEO_PROVIDER_NOT_CONFIGURED',
  'VIDEO_QUOTA_EXCEEDED',
  'VIDEO_API_NOT_ENABLED',
  'VIDEO_KEY_INVALID',
  'VIDEO_KEY_RESTRICTED',
  'VIDEO_NETWORK_ERROR',
  'VIDEO_SEARCH_INTERRUPTED',
  'VIDEO_FILTERED_OUT',
  'VIDEO_CONCEPT_FILTER_EMPTY',
  'VIDEO_NO_MATCHING_RESULTS',
]);

export function normalizeDiscoveryDiagnosticCode(raw?: string | null): DiscoveryDiagnosticCode | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (KNOWN_CODES.has(upper)) {
    return upper as DiscoveryDiagnosticCode;
  }
  if (upper === 'PROVIDER_UNCONFIGURED') return 'VIDEO_PROVIDER_NOT_CONFIGURED';
  if (upper === 'QUOTA_EXHAUSTED' || upper === 'QUOTA_CIRCUIT_OPEN') return 'VIDEO_QUOTA_EXCEEDED';
  if (upper === 'API_NOT_ENABLED') return 'VIDEO_API_NOT_ENABLED';
  if (upper === 'KEY_INVALID') return 'VIDEO_KEY_INVALID';
  if (upper === 'KEY_RESTRICTED') return 'VIDEO_KEY_RESTRICTED';
  if (upper === 'NETWORK_ERROR' || upper === 'TIMEOUT') return 'VIDEO_NETWORK_ERROR';
  if (upper === 'API_ERROR') return 'VIDEO_SEARCH_INTERRUPTED';
  return null;
}

/**
 * Resolves a clear, actionable localized diagnostic message explaining WHY no videos
 * are displayed, replacing vague generic fallback copy.
 */
export function resolveEmptyFeedDiagnostic(
  input: ResolveEmptyFeedDiagnosticInput,
): EmptyFeedDiagnosticMessage {
  const isAr = input.locale === 'ar';
  const concept = input.selectedConcept?.trim() || null;
  const rejectedCount = Math.max(0, Math.floor(input.rejectedCount ?? 0));

  if (concept) {
    return {
      code: 'VIDEO_CONCEPT_FILTER_EMPTY',
      severity: 'info',
      title: isAr ? 'لا توجد مقاطع لهذا المفهوم' : 'No clips match this concept',
      description: isAr
        ? `لم تطابق أي مقاطع مفهوم «${concept}» في هذه الجلسة.`
        : `No ranked clips in this session matched the selected concept "${concept}".`,
      actionHint: isAr
        ? 'أزل تصفية المفهوم لعرض جميع المقاطع المتاحة للمصدر.'
        : 'Clear the concept filter to view all clips discovered for this source.',
      canClearConceptFilter: true,
      canRetry: false,
    };
  }

  let code =
    normalizeDiscoveryDiagnosticCode(input.emptyReason) ??
    normalizeDiscoveryDiagnosticCode(input.degradedReason) ??
    null;

  if (!code) {
    if (input.quotaMode === 'PROVIDER_UNCONFIGURED') {
      code = 'VIDEO_PROVIDER_NOT_CONFIGURED';
    } else if (input.quotaMode === 'CACHE_ONLY') {
      code = 'VIDEO_QUOTA_EXCEEDED';
    } else if (input.failoverReason) {
      code = normalizeDiscoveryDiagnosticCode(input.failoverReason);
    }
  }

  if (!code && rejectedCount > 0) {
    code = 'VIDEO_FILTERED_OUT';
  }

  if (!code) {
    code = 'VIDEO_NO_MATCHING_RESULTS';
  }

  switch (code) {
    case 'VIDEO_PROVIDER_NOT_CONFIGURED':
      return {
        code,
        severity: 'error',
        title: isAr ? 'مفتاح YouTube API غير مضبوط' : 'YouTube API key is not configured',
        description: isAr
          ? 'لم يعثر الخادم على مفتاح YOUTUBE_API_KEY، ولم تُرجع المزودات البديلة مقاطع مطابقة لهذا المصدر.'
          : 'No YOUTUBE_API_KEY was found on the server, and fallback providers returned no matching clips for this source.',
        actionHint: isAr
          ? 'أضف مفتاح YouTube Data API v3 في إعدادات الأسرار (Secrets) ثم أعد تشغيل الخادم.'
          : 'Add YOUTUBE_API_KEY in server Secrets, restart the server, and retry.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_QUOTA_EXCEEDED':
      return {
        code,
        severity: 'warning',
        title: isAr ? 'انتهت الحصة اليومية لمفتاح YouTube API' : 'YouTube API daily quota exhausted',
        description: isAr
          ? 'استنفد مفتاح YouTube API الحالي حده اليومي (10,000 وحدة)، ولم تجد المزودات البديلة مقاطع قصيرة مطابقة لمفاهيم هذا المصدر.'
          : 'Your current YouTube API key reached its daily quota (10,000 units), and fallback providers found no matching short clips for these concepts.',
        actionHint: isAr
          ? 'أضف مفتاح YouTube API جديداً من مشروع Google Cloud آخر (أو عبر YOUTUBE_API_KEY_2)، أو انتظر تجديد الحصة اليومية.'
          : 'Add a fresh YouTube API key from another Google Cloud project (or set YOUTUBE_API_KEY_2), or retry after the daily quota resets.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_API_NOT_ENABLED':
      return {
        code,
        severity: 'error',
        title: isAr ? 'خدمة YouTube Data API v3 غير مفعّلة' : 'YouTube Data API v3 is not enabled',
        description: isAr
          ? 'المفتاح موجود، لكن خدمة YouTube Data API v3 غير مفعّلة في مشروع Google Cloud المرتبط بهذا المفتاح.'
          : 'Your API key is set, but YouTube Data API v3 is disabled in the Google Cloud project that owns this key.',
        actionHint: isAr
          ? 'افتح Google Cloud Console > APIs & Services > Library ثم فعّل YouTube Data API v3 وأعد المحاولة.'
          : 'Enable "YouTube Data API v3" in Google Cloud Console > APIs & Services > Library, then retry.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_KEY_INVALID':
      return {
        code,
        severity: 'error',
        title: isAr ? 'مفتاح YouTube API غير صالح' : 'YouTube API key is invalid',
        description: isAr
          ? 'رفضت خوادم YouTube المفتاح المُعدّ حالياً لأنه غير صحيح أو منتهي الصلاحية أو تم حذفه.'
          : 'YouTube rejected the configured API key because it is invalid, expired, or deleted.',
        actionHint: isAr
          ? 'تأكد من نسخ المفتاح كاملاً بدون مسافات إضافية في YOUTUBE_API_KEY ثم أعد المحاولة.'
          : 'Double-check YOUTUBE_API_KEY for typos or extra spaces, or generate a new key in Google Cloud Console.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_KEY_RESTRICTED':
      return {
        code,
        severity: 'error',
        title: isAr ? 'مفتاح YouTube API مقيّد بالصلاحيات' : 'YouTube API key is blocked by restrictions',
        description: isAr
          ? 'رفض YouTube الطلبات لأن المفتاح يحتوي على قيود HTTP Referrer أو IP أو قيود تطبيق تمنع طلبات الخادم.'
          : 'YouTube blocked server-side requests because this API key has HTTP Referrer, IP, or API restrictions.',
        actionHint: isAr
          ? 'من إعدادات المفتاح في Google Cloud، أزل قيود HTTP Referrer واسمح بخدمة YouTube Data API v3.'
          : 'In Google Cloud Credentials, remove HTTP Referrer restrictions and allow YouTube Data API v3.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_NETWORK_ERROR':
      return {
        code,
        severity: 'warning',
        title: isAr ? 'تعذّر الاتصال بخوادم الفيديو مؤقتاً' : 'Could not reach video providers',
        description: isAr
          ? 'انقطع الاتصال أو انتهت المهلة أثناء البحث عن المقاطع التعليمية في YouTube والمزودات البديلة.'
          : 'Network connection timed out or dropped while searching YouTube and fallback video providers.',
        actionHint: isAr
          ? 'تحقق من الاتصال ثم اضغط «إعادة المحاولة» بعد لحظات.'
          : 'Retry in a moment to fetch study clips again.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_SEARCH_INTERRUPTED':
      return {
        code,
        severity: 'warning',
        title: isAr ? 'توقّف البحث عن المقاطع بسبب خطأ مؤقت' : 'Video discovery was interrupted',
        description: isAr
          ? 'تم تحليل المصدر واستخراج المفاهيم بنجاح، لكن مزود البحث عن الفيديو أعاد خطأً مؤقتاً أثناء جلب المقاطع.'
          : 'Your study concepts were extracted, but the video search provider returned a temporary error.',
        actionHint: isAr
          ? 'اضغط «إعادة المحاولة» لإعادة البحث عن المقاطع دون إعادة رفع الملف.'
          : 'Click Retry to re-run video discovery without re-uploading your source.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_FILTERED_OUT':
      return {
        code,
        severity: 'info',
        title: isAr
          ? 'استُبعدت المقاطع لعدم مطابقتها شروط الدقة'
          : 'Found clips did not pass strict relevance filters',
        description: isAr
          ? rejectedCount > 0
            ? `عثر البحث على ${rejectedCount} مقطعاً، لكنها استُبعدت لأنها لا تطابق سياق المصدر أو لغة الشرح المختارة أو الحد الأقصى للمدة القصيرة.`
            : 'عثر البحث على مقاطع لكنها استُبعدت لعدم مطابقتها السياق الدراسي أو اللغة أو المدة القصيرة.'
          : rejectedCount > 0
            ? `Search found ${rejectedCount} candidate clips, but all were rejected for context drift, language mismatch, or duration limits.`
            : 'Candidate clips were found, but none met the strict context, language, and short-duration filters.',
        actionHint: isAr
          ? 'جرّب اختيار الإنجليزية كلغة شرح للمصطلحات التقنية، أو أعد المحاولة.'
          : 'Try switching explanation language (e.g., English for technical terms) or retry discovery.',
        canClearConceptFilter: false,
        canRetry: true,
      };

    case 'VIDEO_NO_MATCHING_RESULTS':
    default:
      return {
        code: 'VIDEO_NO_MATCHING_RESULTS',
        severity: 'info',
        title: isAr ? 'لم نجد مقاطع قصيرة مطابقة لهذا الموضوع' : 'No matching short clips found yet',
        description: isAr
          ? 'تم تحليل المصدر واستخراج ملخص الدراسة والمفاهيم بنجاح، لكن البحث لم يعثر على مقاطع قصيرة قابلة للتضمين تطابق هذه المفاهيم حالياً.'
          : 'Your study summary and concepts are ready, but search returned no embeddable short videos matching these topics yet.',
        actionHint: isAr
          ? 'جرّب تغيير لغة الشرح أو إعادة المحاولة أو رفع جزء أكثر تحديداً من المادة.'
          : 'Try a different target language, retry discovery, or upload a more focused section.',
        canClearConceptFilter: false,
        canRetry: true,
      };
  }
}
