import { encode, hashOf } from "../core/content.ts";
import { ChangedError } from "../core/files.ts";
import type { Listing, Replica } from "../core/types.ts";
import { CHUNK_BYTES, STATUS, type PairingCode, type WireRequest, type WireResponse } from "./protocol.ts";

const TIMEOUT_MS = 30 * 1000;

/** Sends one request to the main. Each platform supplies its own. */
export type Send = (request: WireRequest) => Promise<WireResponse>;

export class MainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "MainError";
    this.status = status;
  }
}

const decodeJson = (body: Uint8Array) => JSON.parse(new TextDecoder().decode(body));

async function call(send: Send, request: WireRequest, path = ""): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      send(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The main device did not reply.")), TIMEOUT_MS);
      }),
    ]);
    if (response.status === STATUS.ok) return response.body;
    if (response.status === STATUS.changed) throw new ChangedError(path);
    let message = `The main device replied ${response.status}.`;
    try {
      message = decodeJson(response.body).error ?? message;
    } catch {
      // Not JSON: keep the status message.
    }
    throw new MainError(response.status, message);
  } finally {
    clearTimeout(timer);
  }
}

export type PairStatus =
  | { status: "waiting" | "rejected" | "expired" }
  | { status: "approved"; token: string; mainId: string };

export async function requestPairing(send: Send, code: PairingCode, name: string): Promise<string> {
  const body = encode(JSON.stringify({ secret: code.secret, name }));
  return decodeJson(await call(send, { url: "/v1/pair/request", body })).requestId;
}

export async function pairingStatus(send: Send, requestId: string): Promise<PairStatus> {
  const url = `/v1/pair/status?id=${encodeURIComponent(requestId)}`;
  return decodeJson(await call(send, { url }));
}

export async function mainVersion(send: Send, token: string): Promise<number> {
  return decodeJson(await call(send, { url: "/v1/version", token })).version;
}

/** The main device, seen from the device that is syncing. */
export class RemoteVault implements Replica {
  readonly backsUpItself = true;
  /** The main's change counter when this session began. */
  version = 0;
  private send: Send;
  private token: string;
  private session = "";
  private linked: string[] = [];

  private constructor(send: Send, token: string) {
    this.send = send;
    this.token = token;
  }

  static async open(send: Send, token: string): Promise<RemoteVault> {
    const vault = new RemoteVault(send, token);
    const reply = decodeJson(await call(send, { url: "/v1/session/begin", token }));
    vault.session = reply.session;
    vault.version = reply.version;
    return vault;
  }

  private request(
    route: string,
    query: Record<string, string | null> = {},
    body?: Uint8Array,
  ): Promise<Uint8Array> {
    const search = Object.entries(query)
      .filter((entry): entry is [string, string] => entry[1] !== null)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
    return call(
      this.send,
      { url: `/v1/${route}?${search}`, token: this.token, session: this.session, body },
      query.path ?? "",
    );
  }

  async close(): Promise<void> {
    await this.request("session/end");
  }

  async list(): Promise<Listing> {
    const reply = decodeJson(await this.request("list"));
    this.linked = reply.links;
    return new Map(reply.files);
  }

  async links(): Promise<string[]> {
    return this.linked;
  }

  async read(path: string): Promise<Uint8Array> {
    return this.download("read", path);
  }

  /** The main's settings, which can only be read. */
  settings(): Pick<Replica, "list" | "read" | "links"> {
    let linked: string[] = [];
    return {
      list: async () => {
        const reply = decodeJson(await this.request("settings/list"));
        linked = reply.links;
        return new Map(reply.files);
      },
      links: async () => linked,
      read: (path) => this.download("settings/read", path),
    };
  }

  private async download(route: string, path: string): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let chunk: Uint8Array;
    do {
      chunk = await this.request(route, { path, offset: String(size) });
      chunks.push(chunk);
      size += chunk.length;
    } while (chunk.length === CHUNK_BYTES);

    const data = new Uint8Array(size);
    let offset = 0;
    for (const part of chunks) {
      data.set(part, offset);
      offset += part.length;
    }
    return data;
  }

  async write(path: string, data: Uint8Array, expected: string | null): Promise<void> {
    let offset = 0;
    do {
      const chunk = data.subarray(offset, offset + CHUNK_BYTES);
      await this.request("upload", { offset: String(offset) }, chunk);
      offset += chunk.length;
    } while (offset < data.length);
    await this.request("commit", { path, expected, hash: await hashOf(data) });
  }

  async remove(path: string, expected: string): Promise<void> {
    await this.request("remove", { path, expected });
  }

  async backup(): Promise<void> {
    // The main backs up its own files when it writes or removes them.
  }
}
