import { useState } from 'react';
import { ArrowRight, FileText, Globe, Plus, Trash2 } from 'lucide-react';
import type { Locale, StudySessionSummaryDTO } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';

interface SessionListProps {
  sessions: StudySessionSummaryDTO[];
  locale: Locale;
  t: Translations;
  onOpenSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onNewSession: () => void;
}

export function SessionList({
  sessions,
  locale,
  t,
  onOpenSession,
  onDeleteSession,
  onNewSession,
}: SessionListProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#14181F]">{t.sessionsTitle}</h1>
          <p className="text-sm text-[#4E5968]">{t.sessionsSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={onNewSession}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D7377] px-4 py-2 text-sm font-semibold text-white hover:bg-[#09585B]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{t.sessionsNewCta}</span>
        </button>
      </div>

      {sessions.length === 0 ? (
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-10 text-center space-y-3">
          <h2 className="text-base font-bold text-[#14181F]">{t.sessionsEmptyTitle}</h2>
          <p className="mx-auto max-w-md text-sm text-[#4E5968]">{t.sessionsEmptyDesc}</p>
          <button
            type="button"
            onClick={onNewSession}
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#0D7377] px-4 py-2 text-sm font-semibold text-white hover:bg-[#09585B]"
          >
            <Plus className="h-4 w-4" />
            <span>{t.sessionsNewCta}</span>
          </button>
        </div>
      ) : (
        <div className="divide-y divide-[#EEF1EC] overflow-hidden rounded-xl border border-[#DCE2DA] bg-white">
          {sessions.map((item) => {
            const formattedDate = new Date(item.createdAt).toLocaleDateString(
              locale === 'ar' ? 'ar-EG' : 'en-US',
              { month: 'short', day: 'numeric' },
            );
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center sm:px-5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#4E5968]">
                    {item.sourceType === 'PDF' ? (
                      <FileText className="h-3.5 w-3.5 text-[#0D7377]" />
                    ) : (
                      <Globe className="h-3.5 w-3.5 text-[#0D7377]" />
                    )}
                    <span>{t.statusLabels[item.status]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t.languageLabels[item.language]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {item.recommendationCount} {t.sessionsClipsCount}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formattedDate}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenSession(item.id)}
                    dir={item.language === 'ar' ? 'rtl' : 'ltr'}
                    className="block truncate text-start text-base font-bold text-[#14181F] hover:text-[#0D7377]"
                  >
                    {item.topic ?? item.sourceTitle}
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {confirmId === item.id ? (
                    <div className="flex items-center gap-2 rounded-lg border border-[#B91C1C]/30 bg-[#FEF2F2] px-2.5 py-1 text-xs">
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteSession(item.id);
                          setConfirmId(null);
                        }}
                        className="font-semibold text-[#B91C1C] hover:underline"
                      >
                        {t.sessionsConfirmDeleteBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmId(null)}
                        className="text-[#4E5968] hover:text-[#14181F]"
                      >
                        {t.sessionsCancelBtn}
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenSession(item.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCE2DA] px-3 py-1.5 text-xs font-semibold text-[#14181F] hover:border-[#0D7377] hover:text-[#0D7377]"
                      >
                        <span>{t.sessionsOpen}</span>
                        <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmId(item.id)}
                        aria-label={t.sessionsDelete}
                        className="rounded-lg p-1.5 text-[#4E5968] hover:bg-[#FEF2F2] hover:text-[#B91C1C]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
