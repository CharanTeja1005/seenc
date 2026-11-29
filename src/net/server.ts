import { encode, hashOf } from "../core/content.ts";
import { safeRemove, safeWrite } from "../core/files.ts";
import type { Replica } from "../core/types.ts";
import {
  CHUNK_BYTES,
  MAX_FILE_BYTES,
  STATUS,
  isSafePath,
  type WireRequest,
  type WireResponse,
} from "./protocol.ts";

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_BAD_CODES = 5;
const SESSION_IDLE_MS = 60 * 1000;
/** Letters and digits that are hard to confuse when typed. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export interface PairedDevice {
  id: string;
  name: string;
  tokenHash: string;
  addedAt: number;
}

export interface MainState {
  /** Identifies this main, so a device never reuses another main's record. */
  mainId: string;
  devices: PairedDevice[];
}

export interface ServerOptions {
  vault: Replica;
  /** Settings, styles and plugins. Other devices can only read them. */
  settings?: Replica;
  state: MainState;
  saveState: () => Promise<void>;
  /** A new device is waiting. The user must call approve() or reject(). */
  onPairRequest: (request: { id: string; name: string }) => void;
  /** Increases whenever a file changes on the main. */
  version: () => number;
  now?: () => number;
}

interface Pending {
  name: string;
  expiresAt: number;
  status: "waiting" | "approved" | "rejected";
  token?: string;
}

interface Session {
  id: string;
  deviceId: string;
  lastUsed: number;
  read?: { path: string; data: Uint8Array };
  /** The settings files offered in this session. Nothing else can be read. */
  settings?: Set<string>;
  upload?: { chunks: Uint8Array[]; size: number };
}

export function randomText(length: number): string {
  // Reject bytes that would make some characters more likely than others.
  const limit = 256 - (256 % ALPHABET.length);
  let out = "";
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
      if (byte < limit && out.length < length) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}

const json = (value: unknown, status: number = STATUS.ok): WireResponse => ({
  status,
  body: encode(JSON.stringify(value)),
});
const fail = (status: number, error: string) => json({ error }, status);

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** The main device's side of the protocol. Knows nothing about HTTP. */
export class SyncServer {
  private options: ServerOptions;
  private code: { secret: string; expiresAt: number; bad: number } | null = null;
  private pending = new Map<string, Pending>();
  private session: Session | null = null;

  constructor(options: ServerOptions) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Starts adding a device. The returned secret works once, for 10 minutes. */
  newSecret(): string {
    const secret = `${randomText(4)}-${randomText(4)}`;
    this.code = { secret, expiresAt: this.now() + CODE_TTL_MS, bad: 0 };
    return secret;
  }

  async approve(requestId: string): Promise<void> {
    const request = this.pending.get(requestId);
    if (!request || request.status !== "waiting" || this.now() > request.expiresAt) {
      throw new Error("That request has expired.");
    }
    const token = randomText(40);
    this.options.state.devices.push({
      id: requestId,
      name: request.name,
      tokenHash: await hashOf(encode(token)),
      addedAt: this.now(),
    });
    await this.options.saveState();
    request.status = "approved";
    request.token = token;
  }

  reject(requestId: string): void {
    const request = this.pending.get(requestId);
    if (request) request.status = "rejected";
  }

  async removeDevice(deviceId: string): Promise<void> {
    const { state } = this.options;
    state.devices = state.devices.filter((d) => d.id !== deviceId);
    this.pending.delete(deviceId);
    if (this.session?.deviceId === deviceId) this.session = null;
    await this.options.saveState();
  }

  async handle(request: WireRequest): Promise<WireResponse> {
    try {
      const url = new URL(request.url, "http://main");
      if (url.pathname === "/v1/ping") return json({ app: "seenc" });
      if (url.pathname === "/v1/pair/request") return this.pairRequest(request);
      if (url.pathname === "/v1/pair/status") return this.pairStatus(url);

      const device = await this.authenticate(request.token);
      if (!device) return fail(STATUS.unauthorized, "This device is not paired.");
      if (url.pathname === "/v1/version") return json({ version: this.options.version() });
      if (url.pathname === "/v1/session/begin") return this.begin(device.id);

      const session = this.session;
      if (!session || session.id !== request.session || session.deviceId !== device.id) {
        return fail(STATUS.busy, "The sync session ended. Sync again.");
      }
      session.lastUsed = this.now();
      return await this.inSession(session, url, request.body ?? new Uint8Array());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const changed = e instanceof Error && (e.name === "ChangedError" || / changed/.test(message));
      return fail(changed ? STATUS.changed : STATUS.error, message);
    }
  }

  private pairRequest(request: WireRequest): WireResponse {
    let input: { secret?: unknown; name?: unknown };
    try {
      input = JSON.parse(new TextDecoder().decode(request.body));
    } catch {
      return fail(STATUS.badRequest, "Invalid request.");
    }
    const code = this.code;
    if (!code || this.now() > code.expiresAt) {
      return fail(STATUS.unauthorized, "The pairing code has expired. Make a new one.");
    }
    if (input.secret !== code.secret) {
      if (++code.bad >= MAX_BAD_CODES) this.code = null;
      return fail(STATUS.unauthorized, "Wrong pairing code.");
    }
    this.code = null; // single use

    const name = String(input.name ?? "").trim().slice(0, 40) || "New device";
    const id = randomText(32);
    this.pending.set(id, { name, expiresAt: this.now() + CODE_TTL_MS, status: "waiting" });
    this.options.onPairRequest({ id, name });
    return json({ requestId: id });
  }

  private pairStatus(url: URL): WireResponse {
    const id = url.searchParams.get("id") ?? "";
    const request = this.pending.get(id);
    if (!request || this.now() > request.expiresAt) {
      this.pending.delete(id);
      return json({ status: "expired" });
    }
    if (request.status === "waiting") return json({ status: "waiting" });
    this.pending.delete(id); // the token is handed out once
    return request.status === "approved"
      ? json({ status: "approved", token: request.token, mainId: this.options.state.mainId })
      : json({ status: "rejected" });
  }

  private async authenticate(token?: string): Promise<PairedDevice | undefined> {
    if (!token) return undefined;
    const hash = await hashOf(encode(token));
    return this.options.state.devices.find((d) => d.tokenHash === hash);
  }

  private begin(deviceId: string): WireResponse {
    const current = this.session;
    if (current && current.deviceId !== deviceId && this.now() - current.lastUsed < SESSION_IDLE_MS) {
      return fail(STATUS.busy, "The main device is syncing another device.");
    }
    this.session = { id: randomText(32), deviceId, lastUsed: this.now() };
    return json({ session: this.session.id, version: this.options.version() });
  }

  private async sendFile(
    session: Session,
    from: Replica,
    kind: string,
    path: string,
    url: URL,
  ): Promise<WireResponse> {
    const offset = Number(url.searchParams.get("offset"));
    if (!Number.isSafeInteger(offset) || offset < 0) return fail(STATUS.badRequest, "Bad offset.");
    // Read the file once per transfer, not once per chunk.
    const key = `${kind}/${path}`;
    if (offset === 0 || session.read?.path !== key) {
      session.read = { path: key, data: await from.read(path) };
    }
    const chunk = session.read.data.slice(offset, offset + CHUNK_BYTES);
    if (offset + chunk.length >= session.read.data.length) session.read = undefined;
    return { status: STATUS.ok, body: chunk };
  }

  private async inSession(session: Session, url: URL, body: Uint8Array): Promise<WireResponse> {
    const { vault } = this.options;
    const route = url.pathname;
    if (route === "/v1/session/end") {
      this.session = null;
      return json({});
    }
    if (route === "/v1/list") {
      const files = [...(await vault.list())];
      return json({ files, links: (await vault.links?.()) ?? [] });
    }

    // There is deliberately no way to write or remove settings from outside.
    if (route === "/v1/settings/list" && this.options.settings) {
      const files = [...(await this.options.settings.list())];
      session.settings = new Set(files.map(([path]) => path));
      return json({ files, links: (await this.options.settings.links?.()) ?? [] });
    }
    if (route === "/v1/settings/read" && this.options.settings) {
      const path = url.searchParams.get("path") ?? "";
      if (!session.settings?.has(path)) return fail(STATUS.badRequest, "Not a shared setting.");
      return this.sendFile(session, this.options.settings, "settings", path, url);
    }

    if (route === "/v1/upload") {
      const offset = Number(url.searchParams.get("offset"));
      if (offset === 0) session.upload = { chunks: [], size: 0 };
      const upload = session.upload;
      if (!upload || upload.size !== offset) return fail(STATUS.badRequest, "Upload out of order.");
      if (body.length > CHUNK_BYTES || upload.size + body.length > MAX_FILE_BYTES) {
        session.upload = undefined;
        return fail(STATUS.tooLarge, "That file is too large to sync.");
      }
      upload.chunks.push(body.slice());
      upload.size += body.length;
      return json({});
    }

    const path = url.searchParams.get("path") ?? "";
    if (!isSafePath(path)) return fail(STATUS.badRequest, "Unsafe path.");

    if (route === "/v1/read") return this.sendFile(session, vault, "notes", path, url);

    const expected = url.searchParams.get("expected");
    if (route === "/v1/commit") {
      const upload = session.upload;
      session.upload = undefined;
      if (!upload) return fail(STATUS.badRequest, "Nothing was uploaded.");
      const data = concat(upload.chunks, upload.size);
      if ((await hashOf(data)) !== url.searchParams.get("hash")) {
        return fail(STATUS.error, "The upload arrived damaged.");
      }
      await safeWrite(vault, path, data, expected);
      return json({});
    }
    if (route === "/v1/remove" && expected !== null) {
      await safeRemove(vault, path, expected);
      return json({});
    }
    return fail(STATUS.notFound, "Unknown request.");
  }
}
