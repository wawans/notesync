import { toast } from 'sonner';
import { displayTitle } from '@/library/names.ts';
import { isOutside } from '@/library/types.ts';
import { RUNNING_PHASES } from '@/sync/controller.ts';
import type { Opened, Picked } from '@/sync/engine.ts';
import { countItems, nameFiles, plural } from './actions.ts';
import { isInView } from './notes.ts';
import { currentRoute, navigate, type Route, type View } from './route.ts';
import { getServices, useSync } from './services.ts';

/* Files that are somewhere else in Google Drive, and that stay there. */

const TOAST = 'picked';

async function leaveForGoogle(leave: () => Promise<void>): Promise<void> {
  try {
    await leave();
  } catch {
    toast.error('The server is out of reach. Try again when you are online.');
  }
}

export const connectDrive = (): Promise<void> => leaveForGoogle(() => getServices().sync.connect());

/** Google lists what is in the Drive. The server brings people back with what they have picked. */
export const pickFiles = (): Promise<void> => leaveForGoogle(() => getServices().sync.pickFiles());

export const useCanPick = (): boolean => RUNNING_PHASES.includes(useSync().phase);

/** Where Google Drive shows a file. */
export const driveAddress = (fileId: string): string =>
  `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;

/** Where people were when they came back. Whoever has gone on since should not be disturbed. */
let arrival: Route | null = null;

/** Says where to show what was picked: in the folder that was open. */
export function receivePicked(fileIds: readonly string[]): Picked {
  const { library } = getServices();
  arrival = currentRoute();
  const { view } = arrival;
  const isFolder = view.type === 'folder' && library.folders.get(view.id)?.deletedAt === null;
  // The toaster has to be on the page first.
  setTimeout(() => {
    toast(`Opening ${plural(fileIds.length, 'file')} from Google Drive…`, {
      id: TOAST,
      duration: 10_000,
    });
  });
  return { fileIds, folderId: isFolder ? view.id : null };
}

/** What someone should know, apart from how many files there are. */
function remarksOn(opened: Opened): string[] {
  const { ids, known, copied, documents, tooLarge, unsupported, failed } = opened;
  const remarks: string[] = [];
  if (known > 0 && known < ids.length) {
    remarks.push(`${known} of them ${known === 1 ? 'was' : 'were'} here already.`);
  }
  if (copied.length > 0) {
    const { subject, names } = nameFiles(copied);
    const what = copied.length === 1 ? 'this is a copy' : 'these are copies';
    remarks.push(`You are not allowed to change ${subject} in Drive, so ${what}${names}.`);
  }
  if (documents.length > 0) {
    const { subject, names } = nameFiles(documents);
    const what =
      documents.length === 1
        ? 'is a copy of a Google document, which stays as it is'
        : 'are copies of Google documents, which stay as they are';
    remarks.push(`${subject} ${what}${names}.`);
  }
  if (tooLarge.length > 0) {
    const { subject, names } = nameFiles(tooLarge);
    remarks.push(`${subject} ${tooLarge.length === 1 ? 'is' : 'are'} too large${names}.`);
  }
  if (unsupported.length > 0) {
    const { subject, names } = nameFiles(unsupported);
    remarks.push(`NoteSync opens ordinary files and Google documents, but not ${subject}${names}.`);
  }
  if (failed > 0) {
    const { email } = getServices().sync.getSnapshot();
    const account = email ? ` Did you pick ${failed === 1 ? 'it' : 'them'} as ${email}?` : '';
    remarks.push(`Google Drive did not hand out ${plural(failed, 'file')}.${account}`);
  }
  return remarks;
}

/** Tells what has become of the files that were picked, and shows them. */
export function showOpened(opened: Opened): void {
  const { library } = getServices();
  const items = opened.ids.flatMap((id) => library.item(id) ?? []);
  const remarks = remarksOn(opened);
  const [first] = items;
  const hasProblem = opened.tooLarge.length + opened.unsupported.length + opened.failed > 0;
  const options = { id: TOAST, duration: remarks.length > 0 ? 20_000 : 10_000 };
  if (!first) {
    toast.error('Nothing was opened', { ...options, description: remarks.join(' ') });
    return;
  }

  const isOne = items.length === 1;
  const name = isOne ? `“${displayTitle(first.title)}”` : countItems(items);
  if (items.some(isOutside)) {
    remarks.unshift(
      isOne
        ? 'It stays where it is in Drive, and your changes are saved there.'
        : 'The files stay where they are in Drive, and your changes are saved there.',
    );
  }
  const isNew = opened.known < items.length;
  const show = hasProblem ? toast.warning : toast.success;
  show(isNew ? `Opened ${name}` : `${name} ${isOne ? 'is' : 'are'} here already`, {
    ...options,
    description: remarks.join(' '),
  });

  const route = currentRoute();
  if (route !== arrival) return;
  const views: View[] = [route.view, { type: 'outside' }, { type: 'all' }];
  const view = views.find((each) => items.every((item) => isInView(item, each)));
  navigate({ view: view ?? { type: 'all' }, itemId: isOne ? first.id : null });
}
