import { App, Modal, Setting } from "obsidian";
import { originalPath } from "../core/paths.ts";
import type { Choice } from "../core/resolve.ts";
import type { Backup } from "./vault-replica.ts";

const PREVIEW_CHARS = 600;

class Question extends Modal {
  private title: string;
  private text: string;
  private yes: string;
  private no: string;
  private answer = false;
  private done: (answer: boolean) => void;

  constructor(app: App, title: string, text: string, yes: string, no: string, done: (a: boolean) => void) {
    super(app);
    this.title = title;
    this.text = text;
    this.yes = yes;
    this.no = no;
    this.done = done;
  }

  onOpen() {
    this.titleEl.setText(this.title);
    this.contentEl.createEl("p", { text: this.text });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText(this.no).onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText(this.yes).setCta().onClick(() => {
          this.answer = true;
          this.close();
        }),
      );
  }

  onClose() {
    this.done(this.answer);
  }
}

/** Closing the window without choosing counts as no. */
export function ask(app: App, title: string, text: string, yes: string, no = "Cancel"): Promise<boolean> {
  return new Promise((resolve) => new Question(app, title, text, yes, no, resolve).open());
}

export interface ConflictActions {
  list(): Promise<string[]>;
  preview(path: string): Promise<string>;
  resolve(note: string, copy: string, choice: Choice): Promise<void>;
}

export class ConflictModal extends Modal {
  private actions: ConflictActions;

  constructor(app: App, actions: ConflictActions) {
    super(app);
    this.actions = actions;
  }

  onOpen() {
    void this.render();
  }

  private async render() {
    const copies = await this.actions.list();
    this.titleEl.setText("Sync conflicts");
    this.contentEl.empty();
    if (!copies.length) {
      this.contentEl.createEl("p", { text: "No conflicts." });
      return;
    }
    const copy = copies[0];
    const note = originalPath(copy);
    this.contentEl.createEl("p", { text: `${copies.length} left. Skip to keep both files.` });
    for (const [label, path] of [["Note", note], ["Conflict copy", copy]]) {
      this.contentEl.createEl("h4", { text: `${label}: ${path}` });
      const text = (await this.actions.preview(path)).slice(0, PREVIEW_CHARS);
      this.contentEl.createEl("pre", { text }).setAttr("style", "white-space: pre-wrap");
    }
    const row = new Setting(this.contentEl);
    for (const [label, choice] of [
      ["Keep the note", "note"],
      ["Use the copy", "copy"],
      ["Keep both", "both"],
    ] as const) {
      row.addButton((b) =>
        b.setButtonText(label).onClick(async () => {
          await this.actions.resolve(note, copy, choice);
          await this.render();
        }),
      );
    }
  }
}

const SHOWN_BACKUPS = 30;

export interface BackupActions {
  list(): Promise<Backup[]>;
  preview(backup: Backup): Promise<string>;
  restore(backup: Backup): Promise<boolean>;
}

export class BackupModal extends Modal {
  private actions: BackupActions;
  private backups: Backup[] = [];
  private search = "";

  constructor(app: App, actions: BackupActions) {
    super(app);
    this.actions = actions;
  }

  onOpen() {
    this.titleEl.setText("Restore a backup");
    void this.actions.list().then((backups) => {
      this.backups = backups;
      this.showList();
    });
  }

  private showList() {
    this.contentEl.empty();
    new Setting(this.contentEl).setName("Search by name").addText((t) =>
      t.setValue(this.search).onChange((value) => {
        this.search = value;
        this.showRows(rows);
      }),
    );
    const rows = this.contentEl.createDiv();
    this.showRows(rows);
  }

  private showRows(rows: HTMLElement) {
    rows.empty();
    const wanted = this.search.toLowerCase();
    const found = this.backups.filter((b) => b.path.toLowerCase().includes(wanted));
    if (!found.length) rows.createEl("p", { text: "No backups found." });
    for (const backup of found.slice(0, SHOWN_BACKUPS)) {
      new Setting(rows)
        .setName(backup.path)
        .setDesc(new Date(backup.time).toLocaleString())
        .addButton((b) => b.setButtonText("View").onClick(() => this.showOne(backup)));
    }
    if (found.length > SHOWN_BACKUPS) {
      rows.createEl("p", { text: "Search to see older backups." });
    }
  }

  private async showOne(backup: Backup) {
    const text = await this.actions.preview(backup);
    this.contentEl.empty();
    this.contentEl.createEl("h4", { text: backup.path });
    this.contentEl.createEl("p", { text: `Saved ${new Date(backup.time).toLocaleString()}` });
    this.contentEl.createEl("pre", { text }).setAttr("style", "white-space: pre-wrap");
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Back").onClick(() => this.showList()))
      .addButton((b) =>
        b.setButtonText("Restore this version").setCta().onClick(async () => {
          if (await this.actions.restore(backup)) this.close();
        }),
      );
  }
}
