import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import { Tooltip } from '@base-ui/react/tooltip';
import { Check, type LucideIcon, X } from 'lucide-react';
import type { ComponentProps, ReactElement, ReactNode, RefObject } from 'react';
import { keyLabel } from '@/app/platform.ts';

export const cx = (...names: (string | false | null | undefined)[]): string =>
  names.filter(Boolean).join(' ');

/* --------------------------------------------------------------- buttons */

type ButtonProps = ComponentProps<'button'> & { look?: 'primary' | 'plain' | 'danger' };

const BUTTON = {
  primary: 'bg-pencil text-paper hover:bg-pencil/88',
  plain: 'border border-line-strong bg-paper text-ink hover:bg-wash',
  danger: 'border border-red/45 bg-paper text-red hover:bg-red-wash',
};

export const buttonClass = (look: keyof typeof BUTTON = 'plain'): string =>
  cx(
    'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-[0.8125rem] font-medium whitespace-nowrap select-none disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-10 pointer-coarse:px-4',
    BUTTON[look],
  );

export function Button({ look = 'plain', className, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cx(buttonClass(look), className)} {...props} />;
}

interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  label: string;
  icon: LucideIcon;
  /** Written like "Mod-Shift-f". */
  shortcut?: string;
  isPressed?: boolean;
  isSmall?: boolean;
}

export const iconButtonClass = (isPressed = false, isSmall = false): string =>
  cx(
    'inline-flex shrink-0 items-center justify-center rounded-md select-none disabled:pointer-events-none disabled:opacity-40',
    isSmall ? 'size-6 pointer-coarse:size-9' : 'size-8 pointer-coarse:size-10',
    isPressed ? 'bg-wash-strong text-pencil' : 'text-soft hover:bg-wash hover:text-ink',
  );

export function IconButton({
  label,
  icon: Icon,
  shortcut,
  isPressed,
  isSmall,
  className,
  type = 'button',
  ...props
}: IconButtonProps) {
  return (
    <Hint text={label} shortcut={shortcut}>
      <button
        type={type}
        aria-label={label}
        aria-pressed={isPressed}
        className={cx(iconButtonClass(isPressed, isSmall), className)}
        {...props}
      >
        <Icon size={isSmall ? 15 : 17} strokeWidth={1.9} aria-hidden="true" />
      </button>
    </Hint>
  );
}

/** The name of an icon button, for people who see it. */
export function Hint({
  text,
  shortcut,
  children,
}: {
  text: string;
  shortcut?: string;
  children: ReactElement<Record<string, unknown>>;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="flex items-center gap-2 rounded bg-ink px-2 py-1 text-xs text-paper transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0">
            {text}
            {shortcut && <span className="opacity-65">{keyLabel(shortcut)}</span>}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/* ----------------------------------------------------------------- menus */

export interface MenuAction {
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  isDanger?: boolean;
  isDisabled?: boolean;
  /** Shows a check mark, for choices. */
  isChecked?: boolean;
  onSelect: () => void;
}

/** Null draws a line. */
export type MenuEntry = MenuAction | null;

export const menuPopupClass =
  'min-w-44 origin-(--transform-origin) rounded-lg border border-line-strong bg-paper p-1 text-[0.8125rem] text-ink shadow-popup outline-none transition-[scale,opacity] duration-100 data-ending-style:scale-97 data-ending-style:opacity-0 data-starting-style:scale-97 data-starting-style:opacity-0';

const menuItemClass =
  'flex min-h-7.5 items-center gap-2.5 rounded-[0.3rem] py-1 pr-2 pl-2 outline-none select-none data-disabled:opacity-45 pointer-coarse:min-h-10';

export function MenuEntries({ entries }: { entries: readonly MenuEntry[] }) {
  const hasChecks = entries.some((entry) => entry?.isChecked !== undefined);
  return entries.map((entry, index) =>
    entry ? (
      <Menu.Item
        key={entry.label}
        disabled={entry.isDisabled}
        onClick={entry.onSelect}
        aria-current={entry.isChecked || undefined}
        className={cx(
          menuItemClass,
          entry.isDanger
            ? 'text-red data-highlighted:bg-red-wash'
            : 'data-highlighted:bg-wash-strong',
        )}
      >
        {hasChecks && (
          <Check
            size={15}
            aria-hidden="true"
            className={cx('text-pencil', !entry.isChecked && 'invisible')}
          />
        )}
        {entry.icon && (
          <entry.icon
            size={15}
            strokeWidth={1.9}
            aria-hidden="true"
            className={cx('shrink-0', !entry.isDanger && 'text-faint')}
          />
        )}
        <span className="grow">{entry.label}</span>
        {entry.shortcut && (
          <span className="pl-4 text-xs text-faint">{keyLabel(entry.shortcut)}</span>
        )}
      </Menu.Item>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity of their own
      <Menu.Separator key={index} className="mx-1 my-1 h-px bg-line" />
    ),
  );
}

export function ActionMenu({
  trigger,
  entries,
  align = 'end',
  finalFocus,
}: {
  trigger: ReactElement<Record<string, unknown>>;
  entries: readonly MenuEntry[];
  align?: 'start' | 'center' | 'end';
  /** False leaves the focus where the chosen action put it. */
  finalFocus?: boolean;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger render={trigger} />
      <Menu.Portal>
        <Menu.Positioner align={align} sideOffset={4} className="z-40 outline-none">
          <Menu.Popup className={menuPopupClass} finalFocus={finalFocus}>
            <MenuEntries entries={entries} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/* --------------------------------------------------------------- dialogs */

const backdropClass =
  'fixed inset-0 z-30 bg-(--veil) transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0';

const popupClass =
  'fixed top-1/2 left-1/2 z-30 flex max-h-[min(44rem,calc(100dvh-2rem))] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-paper text-ink shadow-popup outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0';

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  className = 'max-w-lg',
  initialFocus,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
  /** Otherwise the first button gets the focus, which is the one that closes the dialog. */
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={backdropClass} />
        <Dialog.Popup className={cx(popupClass, className)} initialFocus={initialFocus}>
          <header className="flex shrink-0 items-center justify-between py-3 pr-3 pl-5">
            <Dialog.Title className="min-w-0 truncate text-[0.9375rem] font-semibold">
              {title}
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className={iconButtonClass()}>
              <X size={17} aria-hidden="true" />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** For questions that need an answer. A click beside it does not close it. */
export function Question({
  isOpen,
  onDismiss,
  title,
  text,
  children,
}: {
  isOpen: boolean;
  onDismiss: () => void;
  title: string;
  text: ReactNode;
  children?: ReactNode;
}) {
  return (
    <AlertDialog.Root open={isOpen} onOpenChange={(open) => !open && onDismiss()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={backdropClass} />
        <AlertDialog.Popup className={cx(popupClass, 'max-w-sm p-5')}>
          <AlertDialog.Title className="text-[0.9375rem] font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description render={<div />} className="mt-1.5 text-soft">
            {text}
          </AlertDialog.Description>
          {children}
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
