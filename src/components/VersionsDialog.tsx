import { ArrowLeft } from 'lucide-react';
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { compareTexts } from '@/app/compare.ts';
import { closeDialog } from '@/app/dialogs.ts';
import { surroundingsOf } from '@/app/media.ts';
import { formatDay, formatFullDate, formatTime } from '@/app/notes.ts';
import { getServices, useLibrary } from '@/app/services.ts';
import {
  copyVersion,
  type EarlierVersion,
  listVersions,
  readVersion,
  restoreVersion,
} from '@/app/versions.ts';
import { displayTitle } from '@/library/names.ts';
import type { Id, Note } from '@/library/types.ts';
import type { Version } from '@/library/versions.ts';
import { PreviewDom } from '@/markdown/preview-dom.ts';
import type { Revision } from '@/sync/drive.ts';
import { followClick } from './NoteText.tsx';
import { Button, cx, iconButtonClass, Modal } from './ui.tsx';

/** Someone who goes down the list with the arrow keys does not want to see every version. */
const DOWNLOAD_DELAY = 150;

/** First what this device knows, then what Drive adds to it. */
function useVersions(note: Note): { versions: EarlierVersion[]; drive: 'asked' | 'here' | 'away' } {
  const [here, setHere] = useState<Version[]>([]);
  const [inDrive, setInDrive] = useState<Revision[]>([]);
  const [drive, setDrive] = useState<'asked' | 'here' | 'away'>('asked');
  const load = useEffectEvent(async () => {
    const { library, sync } = getServices();
    await library
      .versions(note.id)
      .then(setHere)
      .catch(() => {});
    try {
      setInDrive(await sync.revisions(note));
      setDrive('here');
    } catch {
      setDrive('away');
    }
  });
  useEffect(() => void load(), []);
  const { content, updatedAt } = note;
  const versions = useMemo(
    () => listVersions({ content, updatedAt }, here, inDrive),
    [content, updatedAt, here, inDrive],
  );
  return { versions, drive };
}

/** The text of the version that is shown. Null while it is on its way. */
function useText(note: Note, version: EarlierVersion | undefined) {
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const key = version?.key ?? null;
  const text = version?.content ?? (key === null ? null : (texts[key] ?? null));
  const hasFailed = key !== null && failed === key;
  const load = useEffectEvent(async () => {
    if (!version || key === null) return;
    try {
      const found = await readVersion(note, version);
      setTexts((known) => ({ ...known, [key]: found }));
    } catch {
      setFailed(key);
    }
  });
  const isMissing = key !== null && text === null && !hasFailed;
  // biome-ignore lint/correctness/useExhaustiveDependencies: every version is loaded for itself
  useEffect(() => {
    if (!isMissing) return;
    const timer = setTimeout(() => void load(), DOWNLOAD_DELAY);
    return () => clearTimeout(timer);
  }, [key, isMissing]);
  return { text, hasFailed, retry: () => setFailed(null) };
}

/* ------------------------------------------------------------------ list */

/** Versions by the day they are from. */
function byDay(versions: readonly EarlierVersion[]): [string, EarlierVersion[]][] {
  const days = new Map<string, EarlierVersion[]>();
  for (const version of versions) {
    const day = formatDay(version.at);
    days.set(day, [...(days.get(day) ?? []), version]);
  }
  return [...days];
}

function VersionList({
  versions,
  selected,
  onSelect,
}: {
  versions: readonly EarlierVersion[];
  selected: EarlierVersion | undefined;
  onSelect: (key: string) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + step];
    next?.focus();
    next?.click();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys go from button to button
    <div onKeyDown={onKeyDown}>
      {byDay(versions).map(([day, ofDay]) => (
        <section key={day} aria-label={day} className="mb-3">
          <h3 className="px-3 py-1 text-xs font-medium text-faint">{day}</h3>
          <ul>
            {ofDay.map((version) => {
              const isSelected = version === selected;
              return (
                <li key={version.key}>
                  <button
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => onSelect(version.key)}
                    className={cx(
                      'flex h-8 w-full items-center gap-2 rounded-md px-3 text-left pointer-coarse:h-11',
                      isSelected ? 'sm:bg-wash-strong sm:text-pencil' : 'hover:bg-wash',
                    )}
                  >
                    <time dateTime={new Date(version.at).toISOString()} className="shrink-0">
                      {formatTime(version.at)}
                    </time>
                    <span className="truncate text-xs text-faint">{version.author}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------- version */

/** What would be different if the version were restored. */
function Changes({ note, text }: { note: Note; text: string }) {
  const parts = useMemo(() => compareTexts(note.content, text), [note.content, text]);
  if (parts.length === 0) {
    return <p className="text-soft">The note says exactly the same now.</p>;
  }
  return (
    <>
      <p className="mb-4 text-[0.8125rem] text-soft">
        If you restore this version, <ins className="change">this comes back</ins> and{' '}
        <del className="change">this goes away</del>.
      </p>
      <div className="comparison">
        {parts.map((part, index) => {
          // biome-ignore-start lint/suspicious/noArrayIndexKey: the parts never change places
          switch (part.type) {
            case 'gap':
              return (
                <p key={index} className="comparison-gap">
                  {part.lines} lines without changes
                </p>
              );
            case 'same':
              return <span key={index}>{part.text}</span>;
            case 'added':
              return (
                <ins key={index} className="change">
                  {visible(part.text)}
                </ins>
              );
            default:
              return (
                <del key={index} className="change">
                  {visible(part.text)}
                </del>
              );
          }
          // biome-ignore-end lint/suspicious/noArrayIndexKey: the parts never change places
        })}
      </div>
    </>
  );
}

/** Shows line breaks where there is nothing else to see. */
const visible = (text: string): string => (text.trim() ? text : text.replaceAll('\n', '↵\n'));

function WholeText({ noteId, text }: { noteId: Id; text: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<PreviewDom | null>(null);
  useLayoutEffect(() => {
    if (!rootRef.current) return;
    previewRef.current ??= new PreviewDom(rootRef.current, surroundingsOf(noteId));
    previewRef.current.update(text);
    for (const box of rootRef.current.querySelectorAll<HTMLInputElement>('.task-box')) {
      box.disabled = true;
    }
  }, [noteId, text]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: handles clicks on the links inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: links and buttons turn keys into clicks
    <div
      ref={rootRef}
      className="prose"
      onClick={(event) => followClick(event, previewRef.current, noteId)}
    />
  );
}

const LOOKS = [
  { look: 'changes', label: 'Changes' },
  { look: 'preview', label: 'Preview' },
] as const;
type Look = (typeof LOOKS)[number]['look'];

function VersionView({
  note,
  version,
  onBack,
}: {
  note: Note;
  version: EarlierVersion;
  onBack: () => void;
}) {
  const [look, setLook] = useState<Look>('changes');
  const { text, hasFailed, retry } = useText(note, version);
  const { at, author, key } = version;
  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-5 pb-3 max-sm:pl-3">
        <button
          type="button"
          aria-label="Back to all versions"
          onClick={onBack}
          className={cx(iconButtonClass(), 'sm:hidden')}
        >
          <ArrowLeft size={17} aria-hidden="true" />
        </button>
        <p className="min-w-0 grow truncate text-[0.8125rem] text-soft">
          {formatFullDate(at)}
          {author && `, ${author}`}
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend */}
        <div role="group" aria-label="Show" className="flex rounded-lg bg-desk p-0.5 max-sm:ml-2">
          {LOOKS.map(({ look: value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={look === value}
              onClick={() => setLook(value)}
              className={cx(
                'h-7 rounded-md px-2.5 text-[0.8125rem] font-medium select-none pointer-coarse:h-9',
                look === value
                  ? 'bg-paper text-pencil shadow-[0_0_0_1px_var(--line-strong)]'
                  : 'text-soft hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      {/* A new one for every version, so that each of them starts at the top. */}
      <section
        key={key}
        aria-label="Version"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: so that the arrow keys scroll it
        tabIndex={0}
        className="min-h-0 grow overflow-y-auto px-5 py-4 outline-none"
      >
        {hasFailed && (
          <p className="text-soft">
            This version could not be loaded from Google Drive.{' '}
            <button type="button" onClick={retry} className="font-medium text-pencil underline">
              Try again
            </button>
          </p>
        )}
        {!hasFailed && text === null && <p className="text-faint">Loading…</p>}
        {text !== null && look === 'changes' && <Changes note={note} text={text} />}
        {text !== null && look === 'preview' && <WholeText noteId={note.id} text={text} />}
      </section>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
        <Button
          disabled={text === null}
          onClick={() => {
            closeDialog();
            copyVersion(note.id, at, text ?? '');
          }}
        >
          Copy as new note
        </Button>
        <Button
          look="primary"
          disabled={text === null || text === note.content}
          onClick={() => {
            closeDialog();
            restoreVersion(note.id, at, text ?? '');
          }}
        >
          Restore
        </Button>
      </footer>
    </>
  );
}

/* ---------------------------------------------------------------- dialog */

function Versions({ note }: { note: Note }) {
  const { versions, drive } = useVersions(note);
  const [chosen, setChosen] = useState<string | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const selected = versions.find(({ key }) => key === chosen) ?? versions[0];
  if (!selected) {
    return (
      <div className="flex min-h-0 grow flex-col items-center justify-center p-8 text-center">
        <p className="max-w-sm text-balance text-soft">
          {drive === 'asked'
            ? 'Looking for earlier versions…'
            : 'There are none yet. Whenever someone goes on with a note after a break, NoteSync keeps what was there before.'}
        </p>
        {drive === 'away' && <DriveIsAway />}
      </div>
    );
  }
  // On a phone there is only room for one of them.
  const isOpen = chosen !== null;
  return (
    <div className="flex min-h-0 grow border-line sm:border-t">
      <nav
        ref={listRef}
        aria-label="Versions"
        className={cx(
          'shrink-0 overflow-y-auto border-line px-2 py-3 sm:w-52 sm:border-r',
          isOpen ? 'max-sm:hidden' : 'max-sm:w-full',
        )}
      >
        <VersionList versions={versions} selected={selected} onSelect={setChosen} />
        {drive === 'asked' && <p className="px-3 text-xs text-faint">Looking in Google Drive…</p>}
        {drive === 'away' && <DriveIsAway />}
      </nav>
      <div className={cx('flex min-w-0 grow flex-col sm:pt-3', !isOpen && 'max-sm:hidden')}>
        <VersionView note={note} version={selected} onBack={() => setChosen(null)} />
      </div>
    </div>
  );
}

const DriveIsAway = () => (
  <p className="px-3 py-1 text-xs text-faint">
    Google Drive can’t be asked right now. It may know about more versions.
  </p>
);

/** What a note said before, to look at it or to get it back. */
export function VersionsDialog({ isOpen, id }: { isOpen: boolean; id: Id }) {
  const { notes } = useLibrary();
  const note = notes.find((each) => each.id === id);
  if (!note) return null;
  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title={`Earlier versions of “${displayTitle(note.title)}”`}
      className="h-[calc(100dvh-2rem)] max-w-4xl"
    >
      <Versions note={note} />
    </Modal>
  );
}
