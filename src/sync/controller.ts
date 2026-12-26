import type { Library } from '../library/library.ts';
import type { Attachment, Note } from '../library/types.ts';
import { Downloads } from './downloads.ts';
import {
  type Account,
  DriveClient,
  DriveError,
  OfflineError,
  type Revision,
  SignedOutError,
  type TokenSource,
} from './drive.ts';
import {
  type DriveState,
  type Opened,
  type Picked,
  RootMissingError,
  SyncEngine,
  type SyncIssue,
  type SyncProgress,
  type SyncReport,
} from './engine.ts';
import {
  endSession,
  fetchSession,
  ServerTokens,
  type Session,
  startPicking,
  startSignIn,
} from './session.ts';

/** Pause after the last edit before it is uploaded, and the longest steady typing can defer that. */
const AFTER_EDIT = 2_500;
const LONGEST_DEFERRAL = 15_000;
/** How often to look for changes made elsewhere while the app is visible. */
const POLL = 30_000;
/** Without a connection the first retry comes soon, because most gaps are short. */
const FIRST_OFFLINE_RETRY = 4_000;
const LONGEST_RETRY = 5 * 60_000;
/** Installed apps stay open for weeks. After this time, the server may have something new to say. */
const ASK_SERVER_EVERY = 24 * 60 * 60_000;
/** Held by the window that syncs. */
const LOCK = 'notesync:sync';
/** Held by the window that downloads files in the background. */
const DOWNLOAD_LOCK = 'notesync:downloads';
const LONGEST_WAIT_FOR_LOCK = 10_000;

export type SyncPhase =
  /** For the demo, which has nothing to sync. */
  | 'demo'
  | 'starting'
  /** The server has no Google credentials. */
  | 'unavailable'
  | 'disconnected'
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'signed-out'
  | 'root-missing'
  /** Signed in with a different Google account than the notes here belong to. */
  | 'other-account'
  | 'error';

export interface SyncStatus {
  phase: SyncPhase;
  email: string | null;
  /** Set in `other-account`: where the notes on this device came from. */
  previousEmail: string | null;
  rootId: string | null;
  lastSyncedAt: number | null;
  progress: SyncProgress | null;
  message: string | null;
  issues: readonly SyncIssue[];
  redirectUri: string;
  /** The server has a privacy policy and terms, because it is there for the public. */
  hasSite: boolean;
  /** What whoever runs the server wants everyone to know. */
  announcement: string | null;
}

/** Signed in, and no question is open. */
export const RUNNING_PHASES: readonly SyncPhase[] = ['idle', 'syncing', 'offline', 'error'];
/** Nothing leaves this device. */
export const LOCAL_PHASES: readonly SyncPhase[] = ['demo', 'unavailable', 'disconnected'];
/** Only the server can say when one of these is over. */
const SESSION_PHASES: readonly SyncPhase[] = ['unavailable', 'disconnected', 'signed-out'];

/** The token was renewed. Nobody has checked yet that the new one is for the same account. */
class UncheckedTokenError extends Error {}

export interface ControllerOptions {
  library: Library;
  onConflicts: (titles: string[]) => void;
  /** Hears what has become of the files that `start` was told about. */
  onOpened?: (opened: Opened) => void;
  tokens?: TokenSource;
  fetcher?: typeof fetch;
  getSession?: () => Promise<Session>;
  /** Never started, it does not sync anything. */
  isDemo?: boolean;
}

/** Decides when to sync, and turns what happens into a status the interface can show. */
export class SyncController {
  readonly #library: Library;
  readonly #tokens: TokenSource;
  /** Only for finding out whose Drive it is. */
  readonly #anyDrive: DriveClient;
  /** Refuses to do anything until that is known. */
  readonly #drive: DriveClient;
  readonly #engine: SyncEngine;
  readonly #downloads: Downloads;
  readonly #onConflicts: (titles: string[]) => void;
  readonly #getSession: () => Promise<Session>;
  readonly #listeners = new Set<() => void>();
  readonly #cleanups: (() => void)[] = [];
  #status: SyncStatus = {
    phase: 'starting',
    email: null,
    previousEmail: null,
    rootId: null,
    lastSyncedAt: null,
    progress: null,
    message: null,
    issues: [],
    redirectUri: '',
    hasSite: false,
    announcement: null,
  };
  #isLinked = false;
  /** The account that the notes here belong to, and the token that was found to be for it. */
  #checked: { accountId: string; token: string } | null = null;
  #newAccount: Account | null = null;
  /** Waits until there is a connection, and until all questions are answered. */
  #picked: Picked | null = null;
  #current: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #firstEditAt = 0;
  #lastRunAt = 0;
  /** When the server has told what it knows. */
  #toldAt = 0;
  #failures = 0;

  constructor(options: ControllerOptions) {
    const { library, fetcher } = options;
    this.#library = library;
    this.#onConflicts = options.onConflicts;
    this.#getSession = options.getSession ?? fetchSession;
    this.#tokens = options.tokens ?? new ServerTokens();
    this.#anyDrive = new DriveClient({ tokens: this.#tokens, fetcher });
    const checkedTokens: TokenSource = {
      get: async () => {
        const token = await this.#tokens.get();
        if (token !== this.#checked?.token) throw new UncheckedTokenError();
        return token;
      },
      invalidate: (token) => this.#tokens.invalidate(token),
    };
    this.#drive = new DriveClient({ tokens: checkedTokens, fetcher });
    this.#engine = new SyncEngine(library, this.#drive, {
      onProgress: (progress) => this.#set({ phase: 'syncing', progress }),
      onOpened: (opened) => {
        this.#picked = null;
        options.onOpened?.(opened);
      },
    });
    this.#downloads = new Downloads(library, this.#drive);
    if (options.isDemo) this.#set({ phase: 'demo' });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): SyncStatus => this.#status;

  /** `picked` is what someone has brought along from Google. */
  async start(picked: Picked | null = null): Promise<void> {
    this.#picked = picked;
    const listen = (target: EventTarget, type: string, handler: () => void) => {
      target.addEventListener(type, handler);
      this.#cleanups.push(() => target.removeEventListener(type, handler));
    };
    listen(window, 'online', () => {
      this.#failures = 0;
      void this.#resume();
    });
    listen(document, 'visibilitychange', () => {
      const isVisible = document.visibilityState === 'visible';
      if (isVisible) void this.#resume();
      // Last chance on a phone: the system may freeze the page any moment.
      else if (this.#isRunning && this.#engine.hasPendingChanges()) void this.#run();
    });
    this.#cleanups.push(this.#library.subscribe(() => this.#onLibraryChange()));

    const state = await this.#engine.readState();
    this.#isLinked = state?.isActive ?? false;
    this.#set({
      email: this.#isLinked ? (state?.email ?? null) : null,
      lastSyncedAt: state?.lastSyncedAt ?? null,
      rootId: state?.rootId ?? null,
    });
    await this.#begin();
  }

  stop(): void {
    clearTimeout(this.#timer);
    for (const cleanup of this.#cleanups.splice(0)) cleanup();
  }

  /** Goes to Google and comes back to the app with a session. Rejects without a connection. */
  async connect(): Promise<void> {
    await this.#prepareToLeave();
    startSignIn();
  }

  /** Goes to Google, where someone can pick files that NoteSync has not created. */
  async pickFiles(): Promise<void> {
    await this.#prepareToLeave();
    startPicking(this.#status.email);
  }

  async #prepareToLeave(): Promise<void> {
    await this.#library.flush();
    // Installed on a phone, the app has no button that leads back from an error page.
    await this.#getSession();
  }

  /** Signs out in this browser. Other devices and the files in Drive are not affected. */
  async disconnect({ removeNotes = false } = {}): Promise<void> {
    clearTimeout(this.#timer);
    await endSession();
    await this.#current;
    clearTimeout(this.#timer);
    await this.#alone(async () => {
      if (removeNotes) return this.#library.clear();
      const state = await this.#engine.readState();
      if (state) await this.#engine.writeState({ ...state, isActive: false });
    });
    this.#becomeDisconnected();
  }

  /** Compares everything, not just what the change log mentions. */
  async syncNow(): Promise<void> {
    if (!this.#isRunning) return;
    await this.#current;
    this.#set({ phase: 'syncing', progress: null });
    await this.#run({ full: true });
  }

  /** What is in a file. Gets it from Drive if this device does not have it. */
  loadFile(file: Attachment): Promise<ArrayBuffer> {
    return this.#ask(() => this.#downloads.load(file));
  }

  /** What Drive remembers about a note. Rejects when Drive can't be asked right now. */
  async revisions({ synced }: Note): Promise<Revision[]> {
    if (!synced || LOCAL_PHASES.includes(this.#status.phase)) return [];
    return this.#ask(() => this.#drive.revisions(synced.fileId));
  }

  /** What a note said at that time. */
  async readRevision({ synced }: Note, revisionId: string): Promise<string> {
    if (!synced) throw new Error('The note is not in Drive');
    return this.#ask(() => this.#drive.downloadRevision(synced.fileId, revisionId));
  }

  /** For requests that someone is waiting for. Tokens are only checked while syncing. */
  async #ask<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof UncheckedTokenError) || !this.#isRunning) throw error;
      await this.#run();
      return request();
    }
  }

  /** After the NoteSync folder was deleted in Drive: makes a new one from the notes here. */
  async recreateFolder(): Promise<void> {
    await this.#alone(async () => {
      const state = await this.#engine.readState();
      if (!state) return;
      await this.#engine.unlink({ isSameAccount: true });
      await this.#engine.writeState({ ...state, rootId: null, pageToken: null });
    });
    await this.#run();
  }

  /** Answers the question raised by `other-account`. */
  async acceptAccount(notesHere: 'upload' | 'remove'): Promise<void> {
    const account = this.#newAccount;
    if (!account) return;
    await this.#alone(async () => {
      if (notesHere === 'remove') await this.#library.clear();
      else await this.#engine.unlink();
      await this.#link(account);
    });
    this.#set({ phase: 'syncing', previousEmail: null });
    await this.#run();
  }

  get #isRunning(): boolean {
    return RUNNING_PHASES.includes(this.#status.phase);
  }

  #set(patch: Partial<SyncStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** Finds out from the server whether there is a session to work with. */
  async #begin(): Promise<void> {
    let session: Session;
    try {
      session = await this.#getSession();
    } catch {
      // Out of reach, the server has nothing new to say to someone who doesn't sync.
      if (SESSION_PHASES.includes(this.#status.phase)) return;
      // The sync only needs it for a new token, once an hour.
      if (this.#toldAt) return this.#run();
      this.#set({ phase: 'offline' });
      this.#arm(this.#offlineDelay());
      return;
    }
    this.#toldAt = Date.now();
    this.#set({
      redirectUri: session.redirectUri,
      hasSite: session.hasSite ?? false,
      announcement: session.announcement ?? null,
    });
    if (!session.configured) this.#set({ phase: 'unavailable' });
    else if (!session.connected) {
      this.#set({ phase: this.#isLinked ? 'signed-out' : 'disconnected' });
    } else await this.#run();
  }

  /**
   * Looks for news when someone comes back. That includes what stopped the sync: they may have
   * signed in with another window, set up the server, or restored the folder in Drive.
   */
  async #resume(): Promise<void> {
    const { phase } = this.#status;
    if (phase === 'starting') return;
    // People switch between windows all the time. No need to ask Drive every time they do.
    if (phase === 'idle' && Date.now() - this.#lastRunAt < 3_000) return;
    await (SESSION_PHASES.includes(phase) ? this.#begin() : this.#continue());
  }

  /** Syncs, but asks the server first if it has said nothing yet, or not for a long time. */
  #continue(): Promise<void> {
    const isInformed = Date.now() - this.#toldAt < ASK_SERVER_EVERY;
    return isInformed ? this.#run() : this.#begin();
  }

  #onLibraryChange(): void {
    if (this.#current || !this.#isRunning || !this.#checked) return;
    if (!this.#engine.hasPendingChanges()) return;
    const now = Date.now();
    this.#firstEditAt ||= now;
    this.#arm(Math.min(AFTER_EDIT, this.#firstEditAt + LONGEST_DEFERRAL - now));
  }

  #arm(delay: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () => {
        // Hidden pages catch up when they become visible again.
        if (document.visibilityState === 'visible') void this.#continue();
      },
      Math.max(0, delay),
    );
  }

  #run(options: { full?: boolean } = {}): Promise<void> {
    this.#current ??= this.#runOnce(options).finally(() => {
      this.#current = null;
    });
    return this.#current;
  }

  async #runOnce(options: { full?: boolean }): Promise<void> {
    clearTimeout(this.#timer);
    this.#lastRunAt = Date.now();
    this.#firstEditAt = 0;
    if (this.#status.phase === 'starting') this.#set({ phase: 'syncing' });
    let delay: number | null;
    try {
      delay = await this.#withLock(options);
      this.#failures = 0;
    } catch (error) {
      delay = this.#fail(error);
    }
    if (delay !== null) this.#arm(delay);
  }

  /** Only one window syncs at a time. Returns the delay until the next run, or null to stop. */
  #withLock(options: { full?: boolean }): Promise<number | null> {
    const work = () => this.#syncOnce(options);
    if (!navigator.locks) return work();
    return navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
      if (lock) return work();
      if (this.#isRunning) this.#set({ phase: 'idle', progress: null });
      return AFTER_EDIT;
    });
  }

  /** For changes that no sync may get in the way of, whichever window it runs in. */
  async #alone(work: () => Promise<void>): Promise<void> {
    if (!navigator.locks) return work();
    let hasStarted = false;
    const start = () => {
      hasStarted = true;
      return work();
    };
    try {
      const signal = AbortSignal.timeout(LONGEST_WAIT_FOR_LOCK);
      await navigator.locks.request(LOCK, { signal }, start);
    } catch (error) {
      if (hasStarted) throw error;
      // The other window is stuck, or was put to sleep by the system.
      await work();
    }
  }

  async #syncOnce(options: { full?: boolean }): Promise<number | null> {
    if (!(await this.#isRightAccount())) return null;
    const report: SyncReport = await this.#engine.sync({ ...options, picked: this.#picked });
    const state = await this.#engine.readState();
    this.#set({
      phase: 'idle',
      progress: null,
      message: null,
      issues: report.issues,
      rootId: state?.rootId ?? null,
      lastSyncedAt: Date.now(),
    });
    if (report.conflicts.length > 0) this.#onConflicts(report.conflicts);
    void this.#downloadInBackground();
    if (report.hasMoreFiles) return 0;
    // Notes Drive refuses stay pending. Trying them again every few seconds would not help.
    const isWorthAnotherRun = report.issues.length === 0 && this.#engine.hasPendingChanges();
    return isWorthAnotherRun ? AFTER_EDIT : POLL;
  }

  /** One window is enough. The others hear about it when a file has arrived. */
  async #downloadInBackground(): Promise<void> {
    const work = () => this.#downloads.fill(() => this.#isRunning);
    try {
      if (!navigator.locks) await work();
      else {
        await navigator.locks.request(DOWNLOAD_LOCK, { ifAvailable: true }, async (lock) => {
          if (lock) await work();
        });
      }
    } catch {
      // The next sync finds out what is wrong, and starts this again after that.
    }
  }

  /**
   * Guards against mixing two people's notes. That is not settled once and for all, because all
   * windows share one session, and another one can sign in or out at any time.
   */
  async #isRightAccount(): Promise<boolean> {
    const state = await this.#engine.readState();
    if (this.#checked && !state?.isActive) {
      this.#becomeDisconnected();
      return false;
    }
    if (this.#checked && this.#checked.accountId !== state?.accountId) this.#tokens.invalidate();
    const token = await this.#tokens.get();
    return this.#checked?.token === token || this.#checkAccount(token);
  }

  async #checkAccount(token: string): Promise<boolean> {
    const account = await this.#anyDrive.account();
    const state = await this.#engine.readState();
    const belongsToOther = state !== null && state.accountId !== account.id;
    if (belongsToOther && this.#hasLinkedItems()) {
      this.#newAccount = account;
      this.#checked = null;
      this.#set({
        phase: 'other-account',
        progress: null,
        email: account.email,
        previousEmail: state.email,
      });
      return false;
    }
    if (state && !belongsToOther) {
      await this.#engine.writeState({ ...state, email: account.email, isActive: true });
    } else {
      await this.#engine.unlink();
      await this.#link(account);
    }
    this.#newAccount = null;
    this.#isLinked = true;
    this.#checked = { accountId: account.id, token };
    this.#set({ phase: 'syncing', email: account.email, previousEmail: null });
    return true;
  }

  #hasLinkedItems(): boolean {
    return this.#library.items().some(({ synced }) => synced !== null);
  }

  #link(account: Account): Promise<void> {
    const state: DriveState = {
      accountId: account.id,
      email: account.email,
      isActive: true,
      rootId: null,
      pageToken: null,
      lastSyncedAt: null,
    };
    return this.#engine.writeState(state);
  }

  #becomeDisconnected(): void {
    this.#isLinked = false;
    this.#checked = null;
    this.#picked = null;
    this.#tokens.invalidate();
    this.#set({
      phase: 'disconnected',
      email: null,
      previousEmail: null,
      lastSyncedAt: null,
      progress: null,
      message: null,
      issues: [],
    });
  }

  /** Returns the delay until the next attempt, or null when it takes a person to continue. */
  #fail(error: unknown): number | null {
    const stop = (phase: SyncPhase) => {
      this.#set({ phase, progress: null, message: null });
      return null;
    };
    if (error instanceof SignedOutError) {
      this.#checked = null;
      return stop('signed-out');
    }
    if (error instanceof RootMissingError) return stop('root-missing');
    if (error instanceof UncheckedTokenError) return AFTER_EDIT;

    if (error instanceof OfflineError) {
      this.#set({ phase: 'offline', progress: null, message: null });
      return this.#offlineDelay();
    }
    if (!(error instanceof DriveError)) console.error('Sync failed', error);
    this.#set({ phase: 'error', progress: null, message: describe(error) });
    return Math.min(LONGEST_RETRY, POLL * 2 ** this.#failures++);
  }

  #offlineDelay(): number {
    return Math.min(POLL, FIRST_OFFLINE_RETRY * 2 ** this.#failures++);
  }
}

function describe(error: unknown): string {
  if (!(error instanceof DriveError)) return 'Something went wrong while syncing.';
  if (error.reason === 'storageQuotaExceeded') return 'Your Google Drive is full.';
  if (error.isRateLimit) return 'Google Drive asked for a break. Trying again shortly.';
  return error.message;
}
