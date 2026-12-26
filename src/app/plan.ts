import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { RUNNING_PHASES, type SyncPhase } from '@/sync/controller.ts';
import { createCheckout, createPortal, fetchPlan, leaveFor, RequestError } from '@/sync/session.ts';
import type { OfferName, PlanAnswer } from '../../server/offers.ts';
import { openDialog } from './dialogs.ts';
import { getServices } from './services.ts';

/* Where NoteSync is sold, only a number of notes is free. Copies that people run themselves have no limit. */

const KEY = 'notesync:plan';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Someone who comes back from paying waits for up to a minute, with longer and longer breaks. */
const WAITS = [0, 1, 2, 3, 5, 8, 12, 15, 15];
const TOAST = 'plan';
/** With so many notes left, people hear about the limit for the first time. */
const EARLY = 5;

interface Known extends PlanAnswer {
  /** The account that the answer is about. */
  email: string | null;
  askedAt: number;
}

const NOTHING: Known = { offers: null, plan: null, isAdmin: false, email: null, askedAt: 0 };

/** The last answer is kept, because it has to be there without a connection as well. */
function read(stored: string | null): Known {
  try {
    return { ...NOTHING, ...(JSON.parse(stored ?? '{}') as Partial<Known>) };
  } catch {
    return NOTHING;
  }
}

function load(): Known {
  try {
    return read(window.localStorage.getItem(KEY));
  } catch {
    return NOTHING;
  }
}

let current = load();
/** The last question, whether there was an answer or not. */
let asked: { email: string | null; at: number } = { email: null, at: 0 };
const listeners = new Set<() => void>();

function emit(next: Known): void {
  current = next;
  for (const listener of listeners) listener();
}

window.addEventListener('storage', (event) => {
  if (event.key === KEY) emit(read(event.newValue));
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePlan = (): PlanAnswer => useSyncExternalStore(subscribe, () => current);

/** Asks the server. Rejects if it has no answer, and then the last one stays. */
export async function askForPlan(): Promise<PlanAnswer> {
  const { sync } = getServices();
  asked = { email: sync.getSnapshot().email, at: Date.now() };
  const answer = await fetchPlan();
  emit({ ...answer, email: sync.getSnapshot().email, askedAt: Date.now() });
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Private windows may refuse. Then the server is asked again next time.
  }
  return answer;
}

/** The states in which the server knows better than the last answer. */
const CLEAR_PHASES: readonly SyncPhase[] = ['idle', 'syncing', 'disconnected', 'other-account'];

/** Asks once a day, and as soon as another account is connected. */
export function followPlan(): void {
  const { sync } = getServices();
  const check = () => {
    const { phase, email } = sync.getSnapshot();
    // At first, nobody knows yet whose Drive it is.
    if (!CLEAR_PHASES.includes(phase) || (email === null && phase !== 'disconnected')) return;
    if (email === current.email && Date.now() - current.askedAt < DAY) return;
    if (email === asked.email && Date.now() - asked.at < MINUTE) return;
    askForPlan().catch(() => {});
  };
  sync.subscribe(check);
  check();
}

/* ----------------------------------------------------------------- limit */

/** As many as the sidebar shows next to "All notes". */
export const countNotes = (): number =>
  [...getServices().library.notes.values()].filter(({ trashedAt }) => trashedAt === null).length;

export const isPaid = ({ plan }: PlanAnswer): boolean => plan !== null && plan.type !== 'free';

function hasRoom(): boolean {
  const { offers } = current;
  if (!offers || isPaid(current)) return true;
  // Nobody can buy anything without a connection, and ideas don't wait for one.
  return !navigator.onLine || countNotes() < offers.freeNotes;
}

/**
 * Everything that adds a single note asks here first. Reading, changing, syncing, importing and
 * exporting always work, however many notes there are.
 */
export function mayAddNote(): boolean {
  const { offers } = current;
  if (!hasRoom()) {
    openDialog({ type: 'plans' });
    return false;
  }
  if (offers && !isPaid(current) && offers.freeNotes - countNotes() === EARLY + 1) {
    toast(`${EARLY} more notes fit into the free plan`, {
      action: { label: 'Show the plans', onClick: () => openDialog({ type: 'plans' }) },
      duration: 10_000,
    });
  }
  return true;
}

/* ------------------------------------------------------------------- buy */

async function goTo(getAddress: () => Promise<string>): Promise<void> {
  try {
    await getServices().library.flush();
    leaveFor(await getAddress());
  } catch (error) {
    const reason = error instanceof RequestError ? error.reason : '';
    // What is shown here seems to be out of date.
    if (reason) await askForPlan().catch(() => {});
    if (reason === 'has_plan') toast.success('You have a plan already.');
    else if (reason === 'signed_out') toast.error('Please sign in to Google again first.');
    else if (reason === 'not_for_sale') toast.error('This plan is no longer for sale.');
    else if (navigator.onLine) toast.error('That did not work. Please try again in a few minutes.');
    else toast.error('This needs a connection. Try again when you are online.');
  }
}

/** Plans belong to a Google account, so one has to be connected. */
export const canBuy = (phase: SyncPhase): boolean => RUNNING_PHASES.includes(phase);

/** Goes to the page where people pay. It brings them back to "/app?plan=bought". */
export const buy = (offer: OfferName): Promise<void> =>
  goTo(async () => {
    const address = new URL(await createCheckout(offer));
    address.searchParams.set('theme', document.documentElement.dataset.theme ?? 'light');
    return address.href;
  });

/** Goes to the page with the invoices, where people can also cancel. */
export const managePlan = (): Promise<void> => goTo(createPortal);

/** For people who come back from paying. That is usually faster than the message about it. */
export async function awaitPlan(): Promise<void> {
  toast.loading('Waiting for the payment…', { id: TOAST });
  for (const seconds of WAITS) {
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    const answer = await askForPlan().catch(() => null);
    if (answer && isPaid(answer)) {
      toast.success('Thank you! There is room for as many notes as you like now.', {
        id: TOAST,
        duration: 10_000,
      });
      return;
    }
  }
  toast('The payment has not arrived yet.', {
    id: TOAST,
    description: 'Some take a while. The settings show your plan as soon as it is there.',
    duration: 20_000,
  });
}
