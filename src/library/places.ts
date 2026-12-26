import { exactKey, fileNameOf, nameKey, titleFromFileName } from './names.ts';
import { type Folder, type Id, type Item, isAttachment } from './types.ts';

type Folders = ReadonlyMap<Id, Folder>;
/** Makes names equal that mean the same. */
type KeyOf = (name: string) => string;

/** The names from the top level down, like "Work / Clients". Empty at the top level. */
export function folderPath(folders: Folders, id: Id | null): string[] {
  const names: string[] = [];
  const seen = new Set<Id>();
  for (let at = id; at !== null && !seen.has(at); ) {
    seen.add(at);
    const folder = folders.get(at);
    if (!folder || folder.deletedAt !== null) break;
    names.unshift(folder.name);
    at = folder.parentId;
  }
  return names;
}

interface Entry {
  item: Item;
  /** Keys of the names of all folders around it, with a slash behind each. */
  folder: string;
  /** Key of the file name. */
  name: string;
}

export interface Place {
  /** Of a note or file. What is in it may have changed since, so nobody gets the item itself. */
  id: Id;
  /** Whether the path is exactly right, seen from the folder it was used in. */
  isExact: boolean;
  /** Whether only the name is right, but not the folder. Other apps would find nothing. */
  isGuess: boolean;
}

const NOTE_ENDING = '.md';

const depthOf = (folder: string): number => folder.split('/').length;

const isSameFolder = (a: Folder, b: Folder | undefined): boolean =>
  b?.name === a.name && b.parentId === a.parentId && b.deletedAt === a.deletedAt;

/**
 * Knows where all notes and files are and finds them by what links call them. It never changes.
 * Whenever something gets another name or place, the library makes a new one.
 */
export class Places {
  readonly #folders: Folders;
  readonly #keyOf: KeyOf;
  readonly #entries = new Map<Id, Entry>();
  /** Notes are in here twice, with and without ".md". */
  readonly #byName = new Map<string, Entry[]>();
  readonly #folderKeys = new Map<Id | null, string>();

  private constructor(
    folders: Folders,
    items: readonly Item[],
    known: Places | null = null,
    keyOf: KeyOf = nameKey,
  ) {
    this.#folders = new Map(folders);
    this.#keyOf = keyOf;
    for (const item of items) {
      if (item.trashedAt !== null || item.purged) continue;
      const old = known ? known.#entries.get(item.id) : undefined;
      const ending = isAttachment(item) ? '' : NOTE_ENDING;
      const name = old?.item.title === item.title ? old.name : keyOf(item.title) + ending;
      const entry = { item, folder: this.folderKey(item.folderId), name };
      this.#entries.set(item.id, entry);
      this.#add(name, entry);
      if (ending) this.#add(name.slice(0, -ending.length), entry);
    }
  }

  /** Returns `known` as long as nothing in it has changed. */
  static of(folders: Folders, items: readonly Item[], known: Places | null = null): Places {
    const isRight = known ? known.#isRight(folders, items) : false;
    return known && isRight ? known : new Places(folders, items, known);
  }

  /** Finds only what other apps would find as well. They don't forgive a wrong character. */
  static forOthers(folders: Folders, items: readonly Item[]): Places {
    return new Places(folders, items, null, exactKey);
  }

  #isRight(folders: Folders, items: readonly Item[]): boolean {
    if (folders.size !== this.#folders.size) return false;
    for (const folder of folders.values()) {
      const known = this.#folders.get(folder.id);
      if (folder !== known && !isSameFolder(folder, known)) return false;
    }
    let count = 0;
    for (const item of items) {
      if (item.trashedAt !== null || item.purged) continue;
      count++;
      const entry = this.#entries.get(item.id);
      if (!entry) return false;
      if (entry.item === item) continue;
      if (entry.item.title !== item.title || entry.item.folderId !== item.folderId) return false;
    }
    return count === this.#entries.size;
  }

  #add(name: string, entry: Entry): void {
    const others = this.#byName.get(name);
    if (others) others.push(entry);
    else this.#byName.set(name, [entry]);
  }

  /** The same for two folders if links can't tell one from the other. */
  folderKey(id: Id | null): string {
    let key = this.#folderKeys.get(id);
    if (key === undefined) {
      key = folderPath(this.#folders, id)
        .map((name) => `${this.#keyOf(name)}/`)
        .join('');
      this.#folderKeys.set(id, key);
    }
    return key;
  }

  /** What something was called when this was made, and where it was. */
  get(id: Id): Pick<Item, 'title' | 'folderId'> | undefined {
    return this.#entries.get(id)?.item;
  }

  /**
   * Finds what a path such as "../Work/Plan.md" or just "Plan" leads to, seen from a folder. Apps
   * have different ideas about where a path starts, so it may start in that folder, at the top, or
   * anywhere. A name alone leads to the closest item that has it.
   */
  locate(path: string, from: Id | null): Place | null {
    const parts = path.split('/').filter((part) => part !== '' && part !== '.');
    const last = parts.pop();
    if (!last || last === '..' || path.endsWith('/')) return null;
    const named = (name: string) => this.#byName.get(this.#keyOf(name));
    const candidates = named(last) ?? named(titleFromFileName(last)) ?? [];
    if (candidates.length === 0) {
      // The slash can be a part of the name.
      const [entry] = (parts.length > 0 && named(path)) || [];
      return entry ? { id: entry.item.id, isExact: false, isGuess: true } : null;
    }

    const own = this.folderKey(from);
    const choose = (entries: Entry[], how: Partial<Place> = {}): Place | null => {
      const [best] = entries.length > 1 ? this.#sort(entries, last, own) : entries;
      return best ? { id: best.item.id, isExact: false, isGuess: false, ...how } : null;
    };
    const relative = path.startsWith('/') ? null : this.#follow(own, parts);
    const fromTop = this.#follow('', parts);
    const isAt = (folder: string | null) => candidates.filter((entry) => entry.folder === folder);
    const exact = choose(isAt(relative), { isExact: true }) ?? choose(isAt(fromTop));
    if (exact) return exact;
    if (parts.length === 0) return choose(candidates);
    // The folder may have been moved, or this is only the last part of the path.
    const end = fromTop && `/${fromTop}`;
    const similar = end ? candidates.filter(({ folder }) => `/${folder}`.endsWith(end)) : [];
    return choose(similar) ?? choose(candidates.length === 1 ? candidates : [], { isGuess: true });
  }

  #sort(entries: Entry[], name: string, own: string): Entry[] {
    const written = this.#keyOf(name);
    const rank = ({ item, folder, name: key }: Entry): (number | string)[] => [
      key === written ? 0 : 1,
      folder.startsWith(own) ? 0 : 1,
      depthOf(folder),
      folder,
      // Drive allows two files with the same name in one folder.
      item.title === titleFromFileName(name) || item.title === name ? 0 : 1,
      item.createdAt,
    ];
    return entries
      .map((entry) => ({ entry, rank: rank(entry) }))
      .sort((a, b) => {
        const at = a.rank.findIndex((value, i) => value !== b.rank[i]);
        return at < 0 ? 0 : (a.rank[at] ?? 0) < (b.rank[at] ?? 0) ? -1 : 1;
      })
      .map(({ entry }) => entry);
  }

  /** Walks from a folder along the parts of a path. Null if that leads out of the library. */
  #follow(start: string, parts: readonly string[]): string | null {
    const names = start.split('/').slice(0, -1);
    for (const part of parts) {
      if (part !== '..') names.push(this.#keyOf(part));
      else if (names.pop() === undefined) return null;
    }
    return names.map((name) => `${name}/`).join('');
  }

  /** The folders and the name of the file, starting at the top. */
  pathOf(item: Item): string {
    return [...folderPath(this.#folders, item.folderId), fileNameOf(item)].map(asPart).join('/');
  }

  /** The same, starting in a folder. This is what every other app understands as well. */
  relativePath(item: Item, from: Id | null): string {
    const start = folderPath(this.#folders, from).map(asPart);
    const path = this.pathOf(item).split('/');
    let shared = 0;
    while (shared < path.length - 1 && start[shared] === path[shared]) shared++;
    return [...start.slice(shared).map(() => '..'), ...path.slice(shared)].join('/');
  }
}

/** A slash in a name would divide it. */
const asPart = (name: string): string => name.replaceAll('/', '-');
