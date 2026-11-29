import { hashOf } from "./content.ts";
import type { Replica } from "./types.ts";

export class ChangedError extends Error {
  constructor(path: string) {
    super(`${path} changed during sync`);
    this.name = "ChangedError";
  }
}

/** Reads a file and checks that it is still the version we decided about. */
export async function readExpected(
  replica: Replica,
  path: string,
  hash: string,
): Promise<Uint8Array> {
  const data = await replica.read(path);
  if ((await hashOf(data)) !== hash) throw new ChangedError(path);
  return data;
}

/** The only way sync writes: anything overwritten is backed up first. */
export async function safeWrite(
  replica: Replica,
  path: string,
  data: Uint8Array,
  expected: string | null,
): Promise<void> {
  if (expected !== null && !replica.backsUpItself) {
    await replica.backup(path, await readExpected(replica, path, expected));
  }
  await replica.write(path, data, expected);
}

/** The only way sync deletes: the content is backed up first. */
export async function safeRemove(replica: Replica, path: string, expected: string): Promise<void> {
  if (!replica.backsUpItself) {
    await replica.backup(path, await readExpected(replica, path, expected));
  }
  await replica.remove(path, expected);
}
