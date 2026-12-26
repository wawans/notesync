import { ArrowLeft, Download, Ellipsis, ExternalLink, PanelLeft, Trash2 } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { closeNote, deleteForever, downloadItem, renameFile, restoreItem } from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { canOpenInTab, readyUrlOf, urlOf } from '@/app/media.ts';
import { formatDate, formatFullDate, latestDate } from '@/app/notes.ts';
import { setPreferences, usePreferences } from '@/app/preferences.ts';
import { getServices, useLibrary } from '@/app/services.ts';
import { describeFile, formatSize, kindOf } from '@/library/media.ts';
import { cleanTitle, displayTitle, extensionOf } from '@/library/names.ts';
import { folderPath } from '@/library/places.ts';
import type { Attachment } from '@/library/types.ts';
import { LARGE } from '@/markdown/embeds.ts';
import { DrivePlace } from './DrivePlace.tsx';
import { deleteLabel, itemEntries } from './entries.ts';
import { LinkedFrom, useLinksTo } from './LinkedFrom.tsx';
import { ActionMenu, Button, buttonClass, IconButton } from './ui.tsx';

/** In bytes. Longer texts are for other programs. */
const LONGEST_TEXT = 500_000;

type Loading = { url: string } | { problem: 'large' | 'failed' } | null;

/** An address for what is in a file, as soon as it is here. */
function useFile(file: Attachment): [Loading, () => void] {
  const [state, setState] = useState<Loading>(null);
  const [tries, setTries] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the MD5 says when it is something else
  useEffect(() => {
    const url = readyUrlOf(file);
    setState(url ? { url } : null);
    if (url) return;
    if (tries === 0 && file.size > LARGE && !getServices().library.hasData(file)) {
      setState({ problem: 'large' });
      return;
    }
    let isCurrent = true;
    urlOf(file).then(
      (loaded) => isCurrent && setState({ url: loaded }),
      () => isCurrent && setState({ problem: 'failed' }),
    );
    return () => {
      isCurrent = false;
    };
  }, [file.md5, tries]);
  return [state, () => setTries((count) => count + 1)];
}

function TextContent({ file }: { file: Attachment }) {
  const [text, setText] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the MD5 says when it is something else
  useEffect(() => {
    let isCurrent = true;
    const show = (data: ArrayBuffer) => {
      const loaded = new TextDecoder().decode(data.slice(0, LONGEST_TEXT));
      if (isCurrent) setText(loaded);
    };
    getServices()
      .sync.loadFile(file)
      .then(show, () => {});
    return () => {
      isCurrent = false;
    };
  }, [file.md5]);
  return (
    <pre className="overflow-x-auto rounded-md bg-code px-4 py-3 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap">
      {text}
    </pre>
  );
}

function Content({ file, url }: { file: Attachment; url: string }) {
  const [isBroken, setIsBroken] = useState(false);
  const kind = kindOf(file);
  const name = displayTitle(file.title);
  const onError = () => setIsBroken(true);
  if (isBroken) return <p className="text-soft">This browser can’t show the file.</p>;
  if (kind === 'picture') {
    return (
      <button
        type="button"
        aria-label={`Show ${name} larger`}
        onClick={() => openDialog({ type: 'picture', id: file.id })}
        className="block max-w-full cursor-zoom-in"
      >
        <img
          src={url}
          alt={name}
          onError={onError}
          className="max-h-[70vh] max-w-full rounded object-contain"
        />
      </button>
    );
  }
  // biome-ignore lint/a11y/useMediaCaption: nobody has written any for what people add themselves
  if (kind === 'sound') return <audio src={url} controls onError={onError} className="w-full" />;
  if (kind === 'video') {
    return (
      // biome-ignore lint/a11y/useMediaCaption: nobody has written any for what people add themselves
      <video src={url} controls playsInline onError={onError} className="max-h-[70vh] max-w-full" />
    );
  }
  return kind === 'text' ? <TextContent file={file} /> : null;
}

/** The name without its ending, which says what kind of file it is and should stay. */
function NameField({ file }: { file: Attachment }) {
  const ending = extensionOf(file.title);
  const stem = ending ? file.title.slice(0, -ending.length - 1) : file.title;
  const [name, setName] = useState(stem);
  useEffect(() => setName(stem), [stem]);

  const finish = () => {
    const wanted = cleanTitle(name);
    setName(stem);
    if (wanted && wanted !== stem) {
      renameFile(file.id, wanted + (ending && file.title.slice(-ending.length - 1)));
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') {
      event.stopPropagation();
      setName(stem);
    }
  };
  return (
    <h1 className="flex items-baseline text-xl leading-9 font-semibold tracking-tight">
      <input
        aria-label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={finish}
        onKeyDown={onKeyDown}
        maxLength={200}
        size={1}
        className="field-sizing-content max-w-full min-w-12 bg-transparent outline-none not-supports-[field-sizing:content]:grow"
      />
      {ending && <span className="shrink-0 text-faint">.{ending}</span>}
    </h1>
  );
}

function Details({ file }: { file: Attachment }) {
  const { library } = getServices();
  const path = folderPath(library.folders, file.folderId).join(' / ');
  const at = latestDate(file);
  return (
    <p className="mt-1.5 mb-6 flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-faint">
      <button
        type="button"
        title="Move to another folder"
        onClick={() => openDialog({ type: 'move-item', id: file.id })}
        className="-mx-1 rounded px-1 hover:bg-wash hover:text-ink"
      >
        <span aria-hidden="true" className="mr-1 font-mono text-mark">
          /
        </span>
        {path || 'No folder'}
      </button>
      <span aria-hidden="true">·</span>
      <span>{describeFile(file)}</span>
      <span aria-hidden="true">·</span>
      <time dateTime={new Date(at).toISOString()} title={formatFullDate(at)}>
        {formatDate(at)}
      </time>
      <DrivePlace item={file} />
    </p>
  );
}

/** A picture or any other file that is not a note. */
export function FilePane({ file, isPhone }: { file: Attachment; isPhone: boolean }) {
  useLibrary();
  const { showPanels } = usePreferences();
  const [loading, load] = useFile(file);
  const links = useLinksTo(file.id);
  const pageRef = useRef<HTMLDivElement>(null);
  const isTrashed = file.trashedAt !== null;
  const url = loading && 'url' in loading ? loading.url : null;
  const problem = loading && 'problem' in loading ? loading.problem : null;
  return (
    <section aria-label="File" className="flex h-full min-w-0 flex-col bg-paper">
      <header className="flex min-h-13 shrink-0 items-center gap-1 border-b border-line px-2 max-sm:pt-[env(safe-area-inset-top)]">
        {isPhone ? (
          <IconButton label="Back to the list" icon={ArrowLeft} onClick={closeNote} />
        ) : (
          <IconButton
            label={showPanels ? 'Show only the file' : 'Show the lists'}
            icon={PanelLeft}
            shortcut="Mod-\\"
            onClick={() => setPreferences({ showPanels: !showPanels })}
          />
        )}
        {isTrashed ? (
          <>
            <p className="grow pl-2 text-soft">This file is in the trash.</p>
            <Button onClick={() => restoreItem(file.id)}>Restore</Button>
            <IconButton
              label={deleteLabel(file)}
              icon={Trash2}
              onClick={() => void deleteForever(file.id)}
              className="hover:bg-red-wash! hover:text-red!"
            />
          </>
        ) : (
          <>
            <span className="grow" />
            <IconButton label="Download" icon={Download} onClick={() => downloadItem(file)} />
            <ActionMenu
              trigger={<IconButton label="More" icon={Ellipsis} />}
              entries={itemEntries(file)}
            />
          </>
        )}
      </header>
      <div ref={pageRef} className="note-page min-h-0 grow overflow-y-auto">
        <div className="note-column">
          <NameField file={file} />
          <Details file={file} />
          {url && <Content key={url} file={file} url={url} />}
          {problem === 'large' && (
            <Button onClick={load}>Load it from Google Drive ({formatSize(file.size)})</Button>
          )}
          {problem === 'failed' && (
            <div className="space-y-3">
              <p className="text-soft">
                The file is not on this device, and it can’t be loaded right now.
              </p>
              <Button onClick={load}>Try again</Button>
            </div>
          )}
          {url && canOpenInTab(file) && (
            <a href={url} target="_blank" rel="noreferrer" className={`${buttonClass()} mt-4`}>
              <ExternalLink size={14} aria-hidden="true" />
              Open in a new tab
            </a>
          )}
          {links &&
            !isTrashed &&
            (links.length > 0 ? (
              <LinkedFrom title="Used in" notes={links} />
            ) : (
              <p className="mt-10 text-[0.8125rem] text-faint">No note uses this file.</p>
            ))}
        </div>
      </div>
    </section>
  );
}
