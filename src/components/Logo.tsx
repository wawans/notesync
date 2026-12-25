import { cx } from './ui.tsx';

/** A number sign whose two level strokes are arrows, one going out and one coming in. */
export function Logo({ size = 20, isSyncing = false }: { size?: number; isSyncing?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cx('shrink-0', isSyncing && 'logo-syncing')}
    >
      <path d="M9.6 3.5 7.4 20.5M16.6 3.5l-2.2 17" />
      <path className="logo-out" d="M3.5 9h17.5M18.4 6.2 21.2 9l-2.8 2.8" />
      <path className="logo-in" d="M20.5 15.5H3M5.6 12.7 2.8 15.5l2.8 2.8" />
    </svg>
  );
}
