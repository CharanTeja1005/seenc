/** Vault-relative path -> content hash. */
export type Listing = Map<string, string>;

/** What one file looked like at the last successful sync. */
export interface BaseEntry {
  hash: string;
  /** Kept for mergeable notes only, as the ancestor for a 3-way merge. */
  text?: string;
  /**
   * Set while the other copy is being kept because this file moved where it does
   * not sync. Remembered, so that editing the moved file does not lose track.
   */
  moved?: { to: string; hash: string };
}

/** One side of a sync: this device, or the main device. */
export interface Replica {
  /** True if write() and remove() make the backup themselves (the network side). */
  readonly backsUpItself?: boolean;
  list(): Promise<Listing>;
  /**
   * Linked files and folders found by the last list(). They, and everything
   * under them, are left alone on both sides.
   */
  links?(): Promise<string[]>;
  read(path: string): Promise<Uint8Array>;
  /**
   * Must replace the file in one step, and throw if its current hash is not
   * `expected` (null means the file must not exist).
   */
  write(path: string, data: Uint8Array, expected: string | null): Promise<void>;
  /** Must throw if the file's current hash is not `expected`. */
  remove(path: string, expected: string): Promise<void>;
  /** Keep a recoverable copy of content that sync is about to destroy. */
  backup(path: string, data: Uint8Array): Promise<void>;
}

/** The last-sync record. Saved one file at a time. */
export interface BaseStore {
  load(): Promise<Map<string, BaseEntry>>;
  set(path: string, entry: BaseEntry): Promise<void>;
  delete(path: string): Promise<void>;
}

export type Side = "local" | "remote";

export type Action =
  | { type: "same"; path: string; hash: string }
  | { type: "forget"; path: string }
  | { type: "copy"; path: string; from: Side; hash: string; expected: string | null }
  | { type: "delete"; path: string; on: Side; expected: string }
  | { type: "merge"; path: string; local: string; remote: string }
  | { type: "conflict"; path: string; local: string; remote: string };

export interface Skipped {
  path: string;
  reason: "unsupported-name" | "case-collision" | "linked";
}

/** A copy left in place: the other side moved the file where it does not sync. */
export interface Kept {
  path: string;
  movedTo: string;
}
