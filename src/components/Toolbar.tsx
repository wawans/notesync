import { redo, undo } from '@codemirror/commands';
import type { Command } from '@codemirror/view';
import {
  AlignCenter,
  BetweenHorizontalEnd,
  BetweenVerticalEnd,
  Bold,
  Code,
  Columns2,
  Eye,
  FileText,
  FoldHorizontal,
  FoldVertical,
  Hash,
  Heading,
  Image,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  Minus,
  Paperclip,
  PenLine,
  Plus,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2,
} from 'lucide-react';
import type { ViewMode } from '@/app/preferences.ts';
import { toggleCodeBlock } from '@/editor/code.ts';
import type { EditorContext } from '@/editor/editor.ts';
import {
  type ActiveFormat,
  clearBlock,
  insertImage,
  insertLink,
  insertRule,
  insertTable,
  toggleBlock,
  toggleInline,
} from '@/editor/format.ts';
import { linkToNote } from '@/editor/suggest.ts';
import { addColumn, addRow, cycleAlign, deleteColumn, deleteRow } from '@/editor/table-commands.ts';
import { ActionMenu, cx, Hint, IconButton, iconButtonClass } from './ui.tsx';

interface FormatButton {
  label: string;
  icon: LucideIcon;
  format: ActiveFormat;
  command: Command;
  shortcut?: string;
}

const INLINE: FormatButton[] = [
  {
    label: 'Bold',
    icon: Bold,
    format: 'bold',
    command: toggleInline('bold'),
    shortcut: 'Mod-b',
  },
  {
    label: 'Italic',
    icon: Italic,
    format: 'italic',
    command: toggleInline('italic'),
    shortcut: 'Mod-i',
  },
  {
    label: 'Strikethrough',
    icon: Strikethrough,
    format: 'strike',
    command: toggleInline('strike'),
    shortcut: 'Mod-Shift-x',
  },
  {
    label: 'Code',
    icon: Code,
    format: 'code',
    command: toggleInline('code'),
    shortcut: 'Mod-Shift-e',
  },
  { label: 'Link', icon: Link, format: 'link', command: insertLink, shortcut: 'Mod-k' },
];

const BLOCKS: FormatButton[] = [
  {
    label: 'Bulleted list',
    icon: List,
    format: 'bullet',
    command: toggleBlock('bullet'),
    shortcut: 'Mod-Shift-8',
  },
  {
    label: 'Numbered list',
    icon: ListOrdered,
    format: 'ordered',
    command: toggleBlock('ordered'),
    shortcut: 'Mod-Shift-7',
  },
  {
    label: 'Task list',
    icon: ListChecks,
    format: 'task',
    command: toggleBlock('task'),
    shortcut: 'Mod-Shift-9',
  },
  { label: 'Quote', icon: TextQuote, format: 'quote', command: toggleBlock('quote') },
];

/** Clicks here must not take the cursor out of the text. */
const keepFocus = { onMouseDown: (event: React.MouseEvent) => event.preventDefault() };

export function FormatBar({
  context: { formats, inTable },
  run,
  onAddFile,
  className,
}: {
  context: EditorContext;
  run: (command: Command) => void;
  onAddFile: () => void;
  className?: string;
}) {
  const button = ({ label, icon, format, command, shortcut }: FormatButton) => (
    <IconButton
      key={label}
      label={label}
      icon={icon}
      shortcut={shortcut}
      isPressed={formats.has(format)}
      onClick={() => run(command)}
      {...keepFocus}
    />
  );
  const heading = (['h1', 'h2', 'h3', 'h4'] as const).find((format) => formats.has(format));
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className={cx('flex items-center gap-px', className)}
    >
      <ActionMenu
        align="start"
        finalFocus={false}
        trigger={<IconButton label="Insert" icon={Plus} {...keepFocus} />}
        entries={[
          { label: 'Picture or file…', icon: Paperclip, onSelect: onAddFile },
          { label: 'Picture from the web', icon: Image, onSelect: () => run(insertImage) },
          { label: 'Link to a note', icon: FileText, onSelect: () => run(linkToNote) },
          null,
          { label: 'Table', icon: Table, onSelect: () => run(insertTable) },
          { label: 'Code block', icon: SquareCode, onSelect: () => run(toggleCodeBlock) },
          { label: 'Divider', icon: Minus, onSelect: () => run(insertRule) },
        ]}
      />
      <span className="hidden gap-px pointer-coarse:flex">
        <IconButton label="Undo" icon={Undo2} onClick={() => run(undo)} {...keepFocus} />
        <IconButton label="Redo" icon={Redo2} onClick={() => run(redo)} {...keepFocus} />
      </span>
      {/* There are no headings in tables. */}
      {inTable ? (
        <ActionMenu
          align="start"
          finalFocus={false}
          trigger={<IconButton label="Table" icon={Table} isPressed {...keepFocus} />}
          entries={[
            { label: 'Add row', icon: BetweenVerticalEnd, onSelect: () => run(addRow) },
            { label: 'Add column', icon: BetweenHorizontalEnd, onSelect: () => run(addColumn) },
            { label: 'Change alignment', icon: AlignCenter, onSelect: () => run(cycleAlign) },
            null,
            { label: 'Delete row', icon: FoldVertical, onSelect: () => run(deleteRow) },
            { label: 'Delete column', icon: FoldHorizontal, onSelect: () => run(deleteColumn) },
          ]}
        />
      ) : (
        <ActionMenu
          align="start"
          finalFocus={false}
          trigger={
            <IconButton
              label="Heading"
              icon={Heading}
              isPressed={heading !== undefined}
              {...keepFocus}
            />
          }
          entries={[
            {
              label: 'Text',
              shortcut: 'Mod-Alt-0',
              isChecked: heading === undefined,
              onSelect: () => run(clearBlock),
            },
            ...([1, 2, 3, 4] as const).map((level) => ({
              label: `Heading ${level}`,
              shortcut: level < 4 ? `Mod-Alt-${level}` : undefined,
              isChecked: heading === `h${level}`,
              onSelect: () => run(toggleBlock(`h${level}`)),
            })),
          ]}
        />
      )}
      {INLINE.map(button)}
      <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
      {BLOCKS.map(button)}
    </div>
  );
}

const MODES: { mode: ViewMode; label: string; icon: LucideIcon; hint: string }[] = [
  { mode: 'visual', label: 'Visual', icon: PenLine, hint: 'Write with formatting' },
  { mode: 'markdown', label: 'Markdown', icon: Hash, hint: 'Write plain Markdown' },
  { mode: 'split', label: 'Split', icon: Columns2, hint: 'Markdown and preview side by side' },
  { mode: 'preview', label: 'Preview', icon: Eye, hint: 'Read the finished note' },
];

/** The four ways to look at a note. On a phone two of them side by side would not fit. */
export function ModeSwitch({
  mode,
  onChange,
  isPhone,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  isPhone: boolean;
}) {
  if (isPhone) {
    const current = MODES.find((entry) => entry.mode === mode) ?? MODES[0];
    return (
      <ActionMenu
        trigger={
          <button type="button" className={cx(iconButtonClass(), 'w-auto! gap-1.5 px-2.5')}>
            {current && <current.icon size={17} strokeWidth={1.9} aria-hidden="true" />}
            <span className="text-[0.8125rem] font-medium">{current?.label}</span>
          </button>
        }
        entries={MODES.filter((entry) => entry.mode !== 'split').map((entry) => ({
          label: entry.label,
          icon: entry.icon,
          isChecked: entry.mode === mode,
          onSelect: () => onChange(entry.mode),
        }))}
      />
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend
    <div role="group" aria-label="View" className="flex shrink-0 rounded-lg bg-desk p-0.5">
      {MODES.map(({ mode: value, label, icon: Icon, hint }) => (
        <Hint
          key={value}
          text={hint}
          shortcut={value === 'preview' && mode !== 'preview' ? 'Mod-e' : undefined}
        >
          <button
            type="button"
            aria-label={label}
            aria-pressed={mode === value}
            onClick={() => onChange(value)}
            className={cx(
              'flex h-7 items-center gap-1.5 rounded-md px-2 text-[0.8125rem] font-medium select-none pointer-coarse:h-9',
              mode === value
                ? 'bg-paper text-pencil shadow-[0_0_0_1px_var(--line-strong)]'
                : 'text-soft hover:text-ink',
            )}
          >
            <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
            {/* All of them would push the formatting buttons out of a narrower window. */}
            <span className={mode === value ? '' : 'hidden @[54rem]:inline'}>{label}</span>
          </button>
        </Hint>
      ))}
    </div>
  );
}
