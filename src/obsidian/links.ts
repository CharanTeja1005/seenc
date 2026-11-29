// Finds linked files and folders. A link can lead outside the vault. Obsidian's
// adapter does not say what is a link, so this asks the file system (computers only).
type Fs = Pick<typeof import("node:fs/promises"), "lstat" | "readdir">;

export interface Links {
  /** Linked entries directly inside a folder ("" is the vault itself). */
  within(folder: string): Promise<string[]>;
  /** The first linked part of a path, if it has one. */
  through(path: string): Promise<string | undefined>;
}

/** Only "not there" is safe to ignore. Any other error must stop the sync. */
function missing(e: unknown): boolean {
  const code = (e as { code?: string }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function nodeLinks(root: string, fs: Fs = require("fs").promises): Links {
  return {
    async within(folder) {
      try {
        const entries = await fs.readdir(folder ? `${root}/${folder}` : root, {
          withFileTypes: true,
        });
        return entries
          .filter((e) => e.isSymbolicLink())
          .map((e) => (folder ? `${folder}/${e.name}` : e.name));
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    },
    async through(path) {
      const parts = path.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const part = parts.slice(0, i).join("/");
        try {
          if ((await fs.lstat(`${root}/${part}`)).isSymbolicLink()) return part;
        } catch (e) {
          if (missing(e)) return undefined;
          throw e;
        }
      }
      return undefined;
    },
  };
}
