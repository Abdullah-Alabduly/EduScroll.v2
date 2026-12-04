import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';

interface GradientButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  fullWidth?: boolean;
  size?: 'md' | 'lg';
}

/** Signature Orange -> Pink -> Purple primary CTA button matching the reference sheets. */
export function GradientButton({
  children,
  fullWidth = true,
  size = 'lg',
  className = '',
  ...rest
}: GradientButtonProps) {
  const sizeClass =
    size === 'lg' ? 'min-h-[48px] px-5 py-3 text-sm' : 'min-h-[40px] px-4 py-2 text-xs';
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-brand-gradient font-semibold text-white shadow-md shadow-[#EC4899]/20 transition-all duration-150 hover:opacity-95 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none ${
        fullWidth ? 'w-full' : ''
      } ${sizeClass} ${className}`}
    >
      {children}
    </button>
  );
}

interface OutlineButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  fullWidth?: boolean;
  tone?: 'default' | 'danger' | 'accent';
}

export function OutlineButton({
  children,
  fullWidth = false,
  tone = 'default',
  className = '',
  ...rest
}: OutlineButtonProps) {
  const toneClass =
    tone === 'danger'
      ? 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)] hover:border-[var(--danger-text)] hover:bg-[var(--danger-text)] hover:text-white'
      : tone === 'accent'
        ? 'border-[var(--accent-primary)]/40 bg-[var(--bg-sage-soft)] text-[var(--accent-text)] hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary)] hover:text-white'
        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-muted)]';

  return (
    <button
      {...rest}
      className={`inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-2xl border px-4 py-2.5 text-sm font-semibold transition-colors duration-150 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 ${
        fullWidth ? 'w-full' : ''
      } ${toneClass} ${className}`}
    >
      {children}
    </button>
  );
}

interface IconInputProps extends InputHTMLAttributes<HTMLInputElement> {
  leadingIcon?: ReactNode;
  trailingSlot?: ReactNode;
  containerClassName?: string;
}

/** Soft neutral rounded input with visible purple focus ring matching the reference sheets. */
export function IconInput({
  leadingIcon,
  trailingSlot,
  containerClassName = '',
  className = '',
  ...rest
}: IconInputProps) {
  return (
    <div
      className={`flex min-h-[48px] items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 transition-colors focus-within:border-[var(--accent-primary)] focus-within:bg-[var(--bg-surface)] focus-within:ring-2 focus-within:ring-[var(--accent-primary)]/20 ${containerClassName}`}
    >
      {leadingIcon && <span className="shrink-0 text-[var(--text-secondary)]">{leadingIcon}</span>}
      <input
        {...rest}
        className={`w-full min-w-0 bg-transparent py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${className}`}
      />
      {trailingSlot && <span className="shrink-0">{trailingSlot}</span>}
    </div>
  );
}

interface CategoryChipProps {
  label: string;
  active?: boolean;
  onClick: () => void;
  dir?: 'ltr' | 'rtl';
}

/** Pill category filter button matching Explore, Notifications, and Home topic strips. */
export function CategoryChip({ label, active = false, onClick, dir }: CategoryChipProps) {
  return (
    <button
      type="button"
      dir={dir}
      onClick={onClick}
      className={`shrink-0 min-h-[36px] whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-semibold transition-colors duration-150 ${
        active
          ? 'bg-[var(--text-primary)] text-[var(--bg-surface)] dark:bg-[#7C3AED] dark:text-white'
          : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      }`}
    >
      {label}
    </button>
  );
}

interface StoryCircleProps {
  label: string;
  imageUrl?: string;
  icon?: ReactNode;
  active?: boolean;
  isCreate?: boolean;
  onClick: () => void;
  testId?: string;
}

/** Circular subject story avatar with signature Orange -> Pink -> Purple gradient ring. */
export function StoryCircle({
  label,
  imageUrl,
  icon,
  active = false,
  isCreate = false,
  onClick,
  testId,
}: StoryCircleProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="group flex w-[74px] shrink-0 flex-col items-center gap-1.5 py-0.5 transition-transform active:scale-95"
    >
      <span
        className={`relative flex h-[60px] w-[60px] items-center justify-center rounded-full p-[2.5px] transition-all duration-150 ${
          isCreate
            ? 'border border-dashed border-[var(--border-strong)] bg-[var(--bg-muted)] text-[var(--text-primary)] group-hover:border-[var(--accent-primary)] group-hover:text-[var(--accent-primary)]'
            : active
              ? 'ring-brand-gradient scale-[1.03] shadow-sm shadow-[#EC4899]/25'
              : 'ring-brand-gradient opacity-90 group-hover:opacity-100'
        }`}
      >
        <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-[var(--bg-canvas)] p-[2px]">
          {imageUrl?.trim() ? (
            <img
              src={imageUrl}
              alt={label}
              referrerPolicy="no-referrer"
              className="h-full w-full rounded-full object-cover"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-muted)] text-current">
              {icon}
            </span>
          )}
        </span>
      </span>
      <span
        className={`w-full truncate text-center text-[11px] leading-tight ${
          active
            ? 'font-bold text-[var(--accent-pink)]'
            : 'font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]'
        }`}
      >
        {label}
      </span>
    </button>
  );
}

interface ErrorAlertProps {
  message: string;
  className?: string;
}

export function ErrorAlert({ message, className = '' }: ErrorAlertProps) {
  return (
    <div
      role="alert"
      className={`rounded-2xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)] ${className}`}
    >
      {message}
    </div>
  );
}

interface EmptyStateCardProps {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyStateCard({ icon, title, description, action }: EmptyStateCardProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center space-y-3">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]">
        {icon}
      </div>
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-[var(--text-primary)]">{title}</h3>
        <p className="mx-auto max-w-sm text-sm leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      </div>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

interface BottomSheetModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
}

export function BottomSheetModal({
  open,
  title,
  onClose,
  closeLabel,
  children,
}: BottomSheetModalProps) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-t-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xl sm:rounded-3xl animate-fade-subtle"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center pt-2.5 sm:hidden">
          <span className="h-1.5 w-10 rounded-full bg-[var(--border-subtle)]" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
