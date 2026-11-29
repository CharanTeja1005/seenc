import { FileSystemAdapter, Notice, Platform, Plugin, requestUrl } from "obsidian";
import type { Server } from "node:http";
import { isConflictPath } from "../core/paths.ts";
import { resolveConflict, restoreVersion } from "../core/resolve.ts";
import { retryDelay } from "../core/retry.ts";
import { mirrorSettings, type MirrorReport } from "../core/settings.ts";
import { sync, type SyncReport } from "../core/sync.ts";
import { RemoteVault, mainVersion, pairingStatus, requestPairing, type Send } from "../net/client.ts";
import { listen, tailscaleIp } from "../net/http.ts";
import { PORT, formatCode, parseCode } from "../net/protocol.ts";
import { SyncServer, randomText, type MainState } from "../net/server.ts";
import { JournalBaseStore } from "./base-store.ts";
import { ICON, registerIcon } from "./brand.ts";
import { nodeLinks } from "./links.ts";
import { BackupModal, ConflictModal, ask } from "./modals.ts";
import { SettingsTab } from "./settings.ts";
import { SettingsReplica } from "./settings-replica.ts";
import { VaultReplica } from "./vault-replica.ts";

const TYPING_PAUSE_MS = 3000;
const AFTER_EDIT_MS = 4000;
const POLL_MS = 5000;
const PAIR_POLL_MS = 2000;
const PAIR_TIMEOUT_MS = 10 * 60 * 1000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const PREVIEW_CHARS = 4000;

export interface Connection {
  host: string;
  port: number;
  token: string;
  mainId: string;
  deviceName: string;
}

export interface Data {
  role: "main" | "client";
  mainState?: MainState;
  connection?: Connection;
  /** On unless switched off: take settings, styles and plugins from the main. */
  copySettings?: boolean;
}

function sendTo(host: string, port: number): Send {
  return async (request) => {
    const headers: Record<string, string> = {};
    if (request.token) headers["Authorization"] = `Bearer ${request.token}`;
    if (request.session) headers["X-Seenc-Session"] = request.session;
    const response = await requestUrl({
      url: `http://${host}:${port}${request.url}`,
      method: "POST",
      contentType: "application/octet-stream",
      headers,
      body: request.body ? (request.body.slice().buffer as ArrayBuffer) : undefined,
      throw: false,
    });
    return { status: response.status, body: new Uint8Array(response.arrayBuffer) };
  };
}

type Result = SyncReport & { settings?: MirrorReport & { first: boolean } };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default class SeencPlugin extends Plugin {
  data!: Data;
  status = "Starting...";
  replica!: VaultReplica;
  private settingsFiles!: SettingsReplica;
  private configDir = "";
  /** One reload reminder per run is enough after the first copy. */
  private remindedToReload = false;
  server?: SyncServer;
  private http?: Server;
  private typedAt = new Map<string, number>();
  private timer?: number;
  private running = false;
  private again = false;
  private unloaded = false;
  /** Syncs in a row that did not finish. */
  private failures = 0;
  private lastVersion = -1;
  /** Questions the user said no to. Not asked again until "Sync now". */
  private declinedFirstSync = false;
  private declinedDeletes = "";
  private lastSkipped = "";
  private lastKept = "";
  private pluginDir = "";
  /** Rises with every file change. Starting at the clock means a restart counts. */
  private version = Date.now();

  async onload() {
    // First: Obsidian draws an icon as soon as something asks for it.
    registerIcon();
    this.data = Object.assign(
      { role: Platform.isDesktopApp ? "main" : "client" },
      await this.loadData(),
    );
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const adapter = this.app.vault.adapter;
    const links = adapter instanceof FileSystemAdapter ? nodeLinks(adapter.getBasePath()) : undefined;
    this.replica = new VaultReplica(
      adapter,
      dir,
      (path) => Date.now() - (this.typedAt.get(path) ?? 0) < TYPING_PAUSE_MS,
      links,
    );
    this.configDir = this.app.vault.configDir;
    this.settingsFiles = new SettingsReplica(
      adapter,
      this.configDir,
      (path, data) => this.replica.backup(path, data),
      links,
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", (_editor, info) => {
        if (info.file) this.typedAt.set(info.file.path, Date.now());
      }),
    );
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon(ICON, "Seenc: sync now", () => void this.syncNow(true));
    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => void this.syncNow(true) });
    this.addCommand({
      id: "restore",
      name: "Restore a backup",
      callback: () => this.openBackups(),
    });
    this.addCommand({
      id: "conflicts",
      name: "Resolve conflicts",
      callback: () => this.openConflicts(),
    });

    this.pluginDir = dir;

    // Wait until Obsidian has loaded: before that it reports every file as new.
    this.app.workspace.onLayoutReady(() => void this.start());
  }

  private async start() {
    const prune = () => this.replica.pruneBackups().catch((e) => console.warn("seenc:", e));
    await prune();
    this.registerInterval(window.setInterval(() => void prune(), PRUNE_EVERY_MS));
    const changed = () => this.onVaultChange();
    this.registerEvent(this.app.vault.on("create", changed));
    this.registerEvent(this.app.vault.on("modify", changed));
    this.registerEvent(this.app.vault.on("delete", changed));
    this.registerEvent(this.app.vault.on("rename", changed));
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") this.syncSoon(0);
    });
    this.registerInterval(window.setInterval(() => void this.poll(), POLL_MS));
    if (this.data.role === "main") await this.startMain();
    else this.syncSoon(0);
  }

  onunload() {
    this.unloaded = true;
    window.clearTimeout(this.timer);
    this.stopMain();
  }

  save() {
    return this.saveData(this.data);
  }

  private onVaultChange() {
    this.version++;
    if (this.data.role === "client") this.syncSoon(AFTER_EDIT_MS);
  }

  // ---- main device ----

  async startMain() {
    if (!Platform.isDesktopApp) return;
    const host = tailscaleIp();
    if (!host) {
      this.status = "No Tailscale address. Connect Tailscale, then restart Obsidian.";
      new Notice(`Seenc: ${this.status}`);
      return;
    }
    this.data.mainState ??= { mainId: randomText(16), devices: [] };
    await this.save();
    this.server = new SyncServer({
      vault: this.replica,
      settings: this.settingsFiles,
      state: this.data.mainState,
      saveState: () => this.save(),
      version: () => this.version,
      onPairRequest: ({ id, name }) => void this.confirmDevice(id, name),
    });
    try {
      this.http = await listen(this.server, host, PORT);
      this.status = `Main device. Listening on ${host}:${PORT}`;
    } catch (e) {
      this.status = `Could not listen: ${message(e)}`;
      new Notice(`Seenc: ${this.status}`);
    }
  }

  stopMain() {
    this.http?.close();
    this.http = undefined;
    this.server = undefined;
  }

  newPairingCode(): string {
    const host = tailscaleIp();
    if (!this.server || !this.http || !host) throw new Error("The main device is not listening.");
    return formatCode({ host, port: PORT, secret: this.server.newSecret() });
  }

  private async confirmDevice(id: string, name: string) {
    const yes = await ask(
      this.app,
      "Add this device?",
      `"${name}" will get all notes in this vault, and its settings and plugins, ` +
        "which may include keys or passwords. Approve only if you are adding it now.",
      "Approve",
      "Reject",
    );
    try {
      if (yes) await this.server?.approve(id);
      else this.server?.reject(id);
    } catch (e) {
      new Notice(`Seenc: ${message(e)}`);
    }
  }

  // ---- other devices ----

  async pair(codeText: string, deviceName: string) {
    const code = parseCode(codeText);
    const send = sendTo(code.host, code.port);
    const requestId = await requestPairing(send, code, deviceName);
    this.status = "Waiting for approval on the main device...";
    new Notice(`Seenc: ${this.status}`);

    const deadline = Date.now() + PAIR_TIMEOUT_MS;
    while (!this.unloaded && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, PAIR_POLL_MS));
      const reply = await pairingStatus(send, requestId);
      if (reply.status === "waiting") continue;
      if (reply.status !== "approved") throw new Error(`Pairing was ${reply.status}.`);
      const { token, mainId } = reply;
      this.data.connection = { host: code.host, port: code.port, token, mainId, deviceName };
      // A new pairing starts fresh, so its first sync cannot delete anything.
      await this.baseStore(mainId).clear();
      await this.settingsStore(mainId).clear();
      await this.save();
      this.status = "Paired.";
      await this.syncNow(true);
      return;
    }
    throw new Error("Pairing timed out.");
  }

  async unpair() {
    delete this.data.connection;
    this.status = "Not paired.";
    await this.save();
  }

  private settingsStore(mainId: string) {
    return new JournalBaseStore(this.app.vault.adapter, `${this.pluginDir}/settings-${mainId}.jsonl`);
  }

  private baseStore(mainId: string) {
    return new JournalBaseStore(this.app.vault.adapter, `${this.pluginDir}/base-${mainId}.jsonl`);
  }

  private syncSoon(delay: number) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.syncNow(false), delay);
  }

  /** The main cannot call us, so ask it whether anything changed. */
  private async poll() {
    const connection = this.data.connection;
    if (this.data.role !== "client" || !connection || this.running) return;
    if (document.visibilityState !== "visible") return;
    try {
      const send = sendTo(connection.host, connection.port);
      if ((await mainVersion(send, connection.token)) !== this.lastVersion) this.syncSoon(0);
    } catch {
      this.lastVersion = -1; // sync as soon as the main is back
    }
  }

  async syncNow(manual: boolean) {
    if (this.data.role !== "client") {
      if (manual) new Notice("Seenc: this is the main device. Start the sync from another device.");
      return;
    }
    const connection = this.data.connection;
    if (!connection) {
      this.status = "Not paired.";
      if (manual) new Notice("Seenc: pair this device in the plugin settings first.");
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    if (manual) {
      this.failures = 0;
      this.declinedFirstSync = false;
      this.declinedDeletes = "";
    }
    try {
      const report = await this.runSync(connection);
      if (report) this.show(report, manual);
      if (report?.settings) void this.offerReload(report.settings);
    } catch (e) {
      this.status = `Not synced: ${message(e)}`;
      if (manual) new Notice(`Seenc: ${this.status}`);
      this.retryLater();
    } finally {
      this.running = false;
      if (this.again && !this.unloaded) {
        this.again = false;
        this.syncSoon(AFTER_EDIT_MS);
      }
    }
  }

  /**
   * The main's version number may not change again, so waiting for it to change
   * is not enough after a failure.
   */
  private retryLater() {
    if (!this.unloaded) this.syncSoon(retryDelay(this.failures++));
  }

  private async runSync(connection: Connection): Promise<Result | null> {
    const send = sendTo(connection.host, connection.port);
    const base = this.baseStore(connection.mainId);
    const firstSync = (await base.load()).size === 0;
    if (firstSync && this.declinedFirstSync) return null;

    this.status = "Syncing...";
    let remote = await RemoteVault.open(send, connection.token);
    try {
      if (firstSync) {
        const mine = (await this.replica.list()).size;
        const theirs = (await remote.list()).size;
        await remote.close(); // don't hold up other devices while asking
        const yes = await ask(
          this.app,
          "First sync",
          `This device has ${mine} files and the main device has ${theirs}. ` +
            "Nothing will be deleted. Files that differ are kept as two copies. " +
            (this.data.copySettings === false
              ? ""
              : "Settings, styles and plugins here are replaced by the main device's. ") +
            "Keep Obsidian open until it finishes.",
          "Start",
        );
        if (!yes) {
          this.declinedFirstSync = true;
          this.status = "First sync not started. Tap Sync now when ready.";
          return null;
        }
        remote = await RemoteVault.open(send, connection.token);
        this.status = "Syncing...";
      }
      this.lastVersion = remote.version;
      const report: Result = await sync({
        local: this.replica,
        remote,
        base,
        deviceName: connection.deviceName,
        confirmDeletes: (paths) => this.confirmDeletes(paths),
      });
      // Notes first. A problem with settings never holds them back.
      if (this.data.copySettings !== false) await this.copySettings(connection, remote, report);
      return report;
    } finally {
      await remote.close().catch(() => {});
    }
  }

  private async copySettings(connection: Connection, remote: RemoteVault, report: Result) {
    const store = this.settingsStore(connection.mainId);
    const first = (await store.load()).size === 0;
    try {
      const mirrored = await mirrorSettings({
        source: remote.settings(),
        target: this.settingsFiles,
        base: store,
      });
      report.retry.push(...mirrored.retry);
      if (mirrored.updated.length + mirrored.removed.length) {
        report.settings = { ...mirrored, first };
      }
    } catch (e) {
      report.retry.push({ path: "settings", reason: message(e) });
    }
  }

  /** Obsidian reads settings when it starts, and may save its old ones over new files. */
  private async offerReload(settings: NonNullable<Result["settings"]>) {
    if (!settings.first) {
      if (!this.remindedToReload) {
        new Notice("Seenc updated settings from the main device. Reload Obsidian to apply them.", 15000);
      }
      this.remindedToReload = true;
      return;
    }
    const yes = await ask(
      this.app,
      "Reload to finish",
      `Copied ${settings.updated.length} settings, style and plugin files from the main device. ` +
        "Reload Obsidian now to use them.",
      "Reload now",
      "Later",
    );
    if (yes) window.location.reload();
  }

  private async confirmDeletes(paths: string[]): Promise<boolean> {
    const key = [...paths].sort().join("\n");
    if (key === this.declinedDeletes) return false;
    const yes = await ask(
      this.app,
      `Delete ${paths.length} files?`,
      `This sync would delete: ${paths.slice(0, 8).join(", ")}${paths.length > 8 ? ", ..." : ""}`,
      "Delete them",
      "Not now",
    );
    if (!yes) this.declinedDeletes = key;
    return yes;
  }

  private show(report: Result, manual: boolean) {
    const changed =
      report.copied.length +
      report.deleted.length +
      report.merged.length +
      (report.settings ? report.settings.updated.length + report.settings.removed.length : 0);
    this.status = report.retry.length
      ? `${report.retry.length} files not synced yet: ${report.retry[0].reason}`
      : `Synced at ${new Date().toLocaleTimeString()} (${changed} changed)`;
    if (report.heldDeletes.length) this.status += `. ${report.heldDeletes.length} deletes waiting.`;
    if (report.kept.length) this.status += `. ${report.kept.length} old copies kept.`;
    if (manual) new Notice(`Seenc: ${this.status}`);

    if (report.conflicts.length) {
      new Notice(
        `Seenc: ${report.conflicts.length} conflict(s). Both versions are kept. ` +
          'Run "Resolve conflicts" when ready.',
        15000,
      );
    }
    const skipped = report.skipped.map((s) => `${s.path} (${s.reason})`).join("\n");
    if (skipped && (manual || skipped !== this.lastSkipped)) {
      new Notice(`Seenc skipped:\n${skipped}`, 15000);
    }
    this.lastSkipped = skipped;

    const kept = report.kept.map((k) => `${k.path} -> ${k.movedTo}`).join("\n");
    if (kept && (manual || kept !== this.lastKept)) {
      new Notice(`Seenc kept old copies, because the new place does not sync:\n${kept}`, 20000);
    }
    this.lastKept = kept;

    // A file that changed mid-sync, or a dropped link, usually clears up soon.
    if (report.retry.length) this.retryLater();
    else this.failures = 0;
  }

  // ---- backups ----

  openBackups() {
    new BackupModal(this.app, {
      list: () => this.replica.listBackups(),
      preview: async (backup) =>
        /\.(md|txt|canvas|json|csv)$/i.test(backup.path)
          ? (await this.app.vault.adapter.read(backup.file)).slice(0, PREVIEW_CHARS)
          : "(not a text file)",
      restore: async (backup) => {
        try {
          const data = await this.replica.read(backup.file);
          const folder = `${this.configDir}/`;
          if (backup.path.startsWith(folder)) {
            await restoreVersion(this.settingsFiles, backup.path.slice(folder.length), data);
          } else {
            await restoreVersion(this.replica, backup.path, data);
          }
          new Notice(`Seenc: restored ${backup.path}`);
          if (this.data.role === "client") this.syncSoon(0);
          return true;
        } catch (e) {
          new Notice(`Seenc: ${message(e)}`);
          return false;
        }
      },
    }).open();
  }

  // ---- conflicts ----

  async conflictCopies(): Promise<string[]> {
    return [...(await this.replica.list()).keys()].filter(isConflictPath).sort();
  }

  openConflicts() {
    new ConflictModal(this.app, {
      list: () => this.conflictCopies(),
      preview: async (path) => {
        if (!(await this.app.vault.adapter.exists(path))) return "(deleted)";
        return path.toLowerCase().endsWith(".md")
          ? this.app.vault.adapter.read(path)
          : "(not a text note)";
      },
      resolve: async (note, copy, choice) => {
        try {
          await resolveConflict(this.replica, note, copy, choice);
          this.syncSoon(0);
        } catch (e) {
          new Notice(`Seenc: ${message(e)}`);
        }
      },
    }).open();
  }
}
