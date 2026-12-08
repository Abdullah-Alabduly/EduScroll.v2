import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import type { Locale } from '../shared/contracts.js';

interface ErrorBoundaryProps {
  children: ReactNode;
  locale?: Locale;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

function resolveDisplayLocale(explicitLocale?: Locale): Locale {
  if (explicitLocale) return explicitLocale;
  if (typeof document !== 'undefined' && document.documentElement.lang === 'ar') {
    return 'ar';
  }
  return 'en';
}

/**
 * Fault-tolerant React ErrorBoundary with bilingual Arabic/English recovery UI.
 * Prevents unexpected runtime rendering errors from causing a blank white screen.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Intentionally omit stack traces or sensitive payloads from UI rendering.
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = resolveDisplayLocale(this.props.locale);
    const isAr = locale === 'ar';
    const title = isAr ? 'حدث خطأ غير متوقع' : 'Something went wrong';
    const subtitle = isAr
      ? 'توقف هذا العرض مؤقتاً بسبب خطأ تقني، لكن جلساتك وتقدمك الدراسي محفوظ بأمان.'
      : 'This view encountered a display error, but your study sessions and progress are safe.';
    const retryLabel = isAr ? 'إعادة المحاولة' : 'Retry';
    const reloadLabel = isAr ? 'تحديث الصفحة' : 'Reload';

    return (
      <div
        role="alert"
        dir={isAr ? 'rtl' : 'ltr'}
        data-testid="error-boundary-fallback"
        className={
          this.props.compact
            ? 'flex h-full min-h-[280px] w-full items-center justify-center p-4'
            : 'flex min-h-screen w-full items-center justify-center bg-[var(--bg-canvas,#0A0A0F)] p-6 text-[var(--text-primary,#F8FAFC)]'
        }
      >
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-[#14141B] p-6 text-center text-white shadow-2xl space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-red-500/15 text-red-400">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold tracking-tight text-white">{title}</h2>
            <p className="text-xs leading-relaxed text-white/75">{subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#7C3AED] to-[#EC4899] px-5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-95"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{retryLabel}</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white/90 transition-colors hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{reloadLabel}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
