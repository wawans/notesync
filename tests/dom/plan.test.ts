import { IDBFactory } from 'fake-indexeddb';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDialog, useDialog } from '@/app/dialogs.ts';
import { awaitPlan, followPlan, mayAddNote, usePlan } from '@/app/plan.ts';
import { provideServices } from '@/app/services.ts';
import { Library } from '@/library/library.ts';
import type { SyncController, SyncStatus } from '@/sync/controller.ts';
import type { Plan, PlanAnswer } from '../../server/offers.ts';

const { act, createElement, useEffect } = await import('react');
const { createRoot } = await import('react-dom/client');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'notesync:plan';
const DAY = 24 * 60 * 60_000;
const SOLD: PlanAnswer = {
  offers: { currency: 'usd', freeNotes: 8, yearly: 19, once: 39 },
  plan: { type: 'free' },
  isAdmin: false,
};

let library: Library;
let status: Pick<SyncStatus, 'phase' | 'email'>;
const watchers = new Set<() => void>();
const setStatus = (next: typeof status) => {
  status = next;
  for (const watcher of watchers) watcher();
};

/** What the server says about the plan. Null if it does not say anything. */
let answer: PlanAnswer | null;
const fetcher = vi.fn(async () => {
  if (!answer) throw new TypeError('Failed to fetch');
  return Response.json(answer);
});

/** What the interface gets to see. */
const seen: { dialog: string | null; plan: PlanAnswer | null } = { dialog: null, plan: null };
function Watch() {
  const dialog = useDialog();
  const plan = usePlan();
  useEffect(() => {
    seen.dialog = dialog?.type ?? null;
    seen.plan = plan;
  });
  return null;
}

/** As if another tab had asked the server. */
const know = (known: object | null) =>
  act(() => {
    const newValue = known && JSON.stringify({ email: 'ada@example.com', askedAt: 1, ...known });
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue }));
  });
const mayAdd = () => act(() => mayAddNote());
const fill = (count: number) => {
  for (let i = 0; i < count; i++) library.createNote({ title: `Note ${i}` });
};

const root = createRoot(document.createElement('div'));

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  library = await Library.open();
  status = { phase: 'idle', email: 'ada@example.com' };
  const sync = {
    getSnapshot: () => status,
    subscribe: (watcher: () => void) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
  provideServices({ library, sync: sync as unknown as SyncController });
  vi.stubGlobal('fetch', fetcher);
  answer = SOLD;
  await act(() => root.render(createElement(Watch)));
});

afterEach(async () => {
  watchers.clear();
  fetcher.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await act(() => closeDialog());
  await know(null);
});

describe('the limit', () => {
  it('does not exist where nothing is for sale', async () => {
    await know({ offers: null });
    fill(1000);
    expect(await mayAdd()).toBe(true);
    expect(seen.dialog).toBeNull();
  });

  it('counts what is not in the trash', async () => {
    await know(SOLD);
    fill(7);
    expect(await mayAdd()).toBe(true);
    const { id } = library.createNote({ title: 'One more' });
    expect(await mayAdd()).toBe(false);
    expect(seen.dialog).toBe('plans');
    library.trash(id);
    expect(await mayAdd()).toBe(true);
  });

  it.each<Plan>([
    { type: 'once' },
    { type: 'yearly', until: '2027-12-26', isEnding: true, isPastDue: true },
  ])('does not exist for people with a plan: $type', async (plan) => {
    await know({ ...SOLD, plan });
    fill(20);
    expect(await mayAdd()).toBe(true);
  });

  it('waits for a connection, because nobody can buy anything without one', async () => {
    await know(SOLD);
    fill(20);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await mayAdd()).toBe(true);
  });

  it('is announced once, a few notes before', async () => {
    const shown = () =>
      toast
        .getHistory()
        .filter((each) => 'title' in each && /more notes fit/.test(`${each.title}`));
    const before = shown().length;
    await know(SOLD);
    for (let i = 0; i < 8; i++) {
      expect(await mayAdd()).toBe(true);
      fill(1);
    }
    expect(shown().length - before).toBe(1);
    expect(shown().at(-1)).toMatchObject({ title: '5 more notes fit into the free plan' });
  });

  it('is not made up from something broken in the storage', async () => {
    await act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: '{"offers":' }));
    });
    expect(seen.plan).toMatchObject({ offers: null, plan: null });
    expect(await mayAdd()).toBe(true);
  });
});

describe('the plan of an account', () => {
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

  // A question of the test before must not look as if it had just been asked.
  let today = new Date('2026-12-26T12:00:00Z').getTime();
  beforeEach(() => {
    vi.useFakeTimers();
    today += 7 * DAY;
    vi.setSystemTime(today);
  });

  it('is asked for once a day, and kept for the time in between', async () => {
    followPlan();
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(seen.plan).toMatchObject(SOLD);
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '')).toMatchObject(SOLD);
    for (const hours of [1, 5, 12]) {
      vi.advanceTimersByTime(hours * 60 * 60_000);
      setStatus({ ...status, phase: 'syncing' });
      setStatus({ ...status, phase: 'idle' });
    }
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DAY / 2);
    setStatus({ ...status, phase: 'syncing' });
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('is asked for again when another account is connected, or none', async () => {
    status = { phase: 'starting', email: null };
    followPlan();
    setStatus({ phase: 'syncing', email: null });
    await settle();
    // Nobody knows yet whose Drive it is.
    expect(fetcher).not.toHaveBeenCalled();
    setStatus({ phase: 'idle', email: 'ada@example.com' });
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
    answer = { ...SOLD, plan: null };
    setStatus({ phase: 'disconnected', email: null });
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(seen.plan?.plan).toBeNull();
    setStatus({ phase: 'idle', email: 'bob@example.com' });
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('stays what it was while the server does not answer, which is not asked all the time', async () => {
    const paid: PlanAnswer = { ...SOLD, plan: { type: 'once' } };
    await know(paid);
    answer = null;
    followPlan();
    for (let i = 0; i < 10; i++) {
      setStatus({ ...status, phase: i % 2 ? 'idle' : 'syncing' });
      await settle();
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(seen.plan?.plan).toEqual({ type: 'once' });
    vi.advanceTimersByTime(61_000);
    answer = paid;
    setStatus({ ...status, phase: 'syncing' });
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('is waited for after paying', async () => {
    const waiting = awaitPlan();
    await act(async () => void (await vi.advanceTimersByTimeAsync(4000)));
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
    expect(seen.plan?.plan).toEqual({ type: 'free' });
    answer = { ...SOLD, plan: { type: 'once' } };
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    await waiting;
    expect(seen.plan?.plan).toEqual({ type: 'once' });
    const asked = fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(DAY);
    expect(fetcher).toHaveBeenCalledTimes(asked);
  });

  it('is not waited for forever', async () => {
    const waiting = awaitPlan();
    await act(async () => void (await vi.advanceTimersByTimeAsync(90_000)));
    await waiting;
    expect(fetcher.mock.calls.length).toBeLessThan(12);
    expect(toast.getHistory().at(-1)).toMatchObject({
      title: 'The payment has not arrived yet.',
    });
  });
});
