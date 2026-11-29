export const PORT = 27183;
export const CHUNK_BYTES = 1024 * 1024;
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

export interface WireRequest {
  /** Route and query, for example "/v1/read?path=a.md&offset=0". */
  url: string;
  token?: string;
  session?: string;
  body?: Uint8Array;
}

export interface WireResponse {
  status: number;
  body: Uint8Array;
}

export const STATUS = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  notFound: 404,
  changed: 409,
  tooLarge: 413,
  busy: 423,
  error: 500,
} as const;

export interface PairingCode {
  host: string;
  port: number;
  secret: string;
}

export function formatCode({ host, port, secret }: PairingCode): string {
  return `seenc:${host}:${port}:${secret}`;
}

export function parseCode(code: string): PairingCode {
  const match = /^seenc:([A-Za-z0-9.-]+):(\d{1,5}):([A-Z2-9]{4}-[A-Z2-9]{4})$/.exec(code.trim());
  if (!match) throw new Error("That is not a valid pairing code.");
  return { host: match[1], port: Number(match[2]), secret: match[3] };
}

/** Rejects anything that could reach outside the notes, or into hidden folders. */
export function isSafePath(path: string): boolean {
  if (!path || path.length > 1024 || /[\\\u0000]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && !part.startsWith("."));
}
