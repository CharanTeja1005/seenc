import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { HEADER } from "./brand.ts";
import type SeencPlugin from "./main.ts";

export class SettingsTab extends PluginSettingTab {
  private plugin: SeencPlugin;
  private code = "";
  private deviceName = Platform.isMobile ? "Phone" : "Computer";

  constructor(app: App, plugin: SeencPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  private fail(e: unknown) {
    new Notice(`Seenc: ${e instanceof Error ? e.message : e}`, 10000);
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    containerEl.createEl("img", {
      attr: {
        src: HEADER,
        alt: "Seenc Sync",
        style: "display: block; width: 100%; max-width: 320px; margin: 0 auto 16px",
      },
    });
    new Setting(containerEl)
      .setName("Status")
      .setDesc(plugin.status)
      .addButton((b) => b.setButtonText("Refresh").onClick(() => this.display()));

    if (Platform.isDesktopApp) {
      new Setting(containerEl).setName("This computer").addDropdown((d) =>
        d
          .addOption("main", "Is the main device")
          .addOption("client", "Connects to a main device")
          .setValue(plugin.data.role)
          .onChange(async (role) => {
            plugin.data.role = role as "main" | "client";
            await plugin.save();
            plugin.stopMain();
            if (role === "main") await plugin.startMain();
            else plugin.status = plugin.data.connection ? "Ready." : "Not paired.";
            this.display();
          }),
      );
    }
    if (plugin.data.role === "main") this.mainSettings();
    else this.clientSettings();

    new Setting(containerEl)
      .setName("Backups")
      .setDesc("Old versions saved on this device by sync. Kept for 10 days.")
      .addButton((b) => b.setButtonText("Restore").onClick(() => plugin.openBackups()));

    new Setting(containerEl)
      .setName("Conflicts")
      .addButton((b) => b.setButtonText("Resolve").onClick(() => plugin.openConflicts()));
  }

  private mainSettings() {
    const { containerEl, plugin } = this;
    const add = new Setting(containerEl)
      .setName("Add device")
      .setDesc("Makes a code that works once, for 10 minutes.")
      .addButton((b) =>
        b.setButtonText("Show code").setCta().onClick(() => {
          try {
            const code = plugin.newPairingCode();
            add.setDesc(code);
            add.descEl.setAttr("style", "user-select: all");
          } catch (e) {
            this.fail(e);
          }
        }),
      );
    for (const device of plugin.data.mainState?.devices ?? []) {
      new Setting(containerEl)
        .setName(device.name)
        .setDesc(`Added ${new Date(device.addedAt).toLocaleDateString()}`)
        .addButton((b) =>
          b.setButtonText("Remove").onClick(async () => {
            await plugin.server?.removeDevice(device.id);
            this.display();
          }),
        );
    }
  }

  private clientSettings() {
    const { containerEl, plugin } = this;
    const connection = plugin.data.connection;
    new Setting(containerEl)
      .setName("Copy settings and styles")
      .setDesc(
        "Themes, CSS, plugins and their settings, from the main device to this one only. " +
          "A change made here stays until the main device changes the same file.",
      )
      .addToggle((t) =>
        t.setValue(plugin.data.copySettings !== false).onChange(async (on) => {
          plugin.data.copySettings = on;
          await plugin.save();
        }),
      );
    if (connection) {
      new Setting(containerEl)
        .setName(`Paired as "${connection.deviceName}"`)
        .setDesc(`Main device: ${connection.host}`)
        .addButton((b) => b.setButtonText("Sync now").setCta().onClick(() => plugin.syncNow(true)))
        .addButton((b) =>
          b.setButtonText("Unpair").onClick(async () => {
            await plugin.unpair();
            this.display();
          }),
        );
      return;
    }
    new Setting(containerEl)
      .setName("Device name")
      .addText((t) => t.setValue(this.deviceName).onChange((v) => (this.deviceName = v)));
    new Setting(containerEl)
      .setName("Pairing code")
      .setDesc("From the main device: Add device > Show code.")
      .addText((t) => t.setPlaceholder("seenc:...").onChange((v) => (this.code = v)));
    new Setting(containerEl).addButton((b) =>
      b.setButtonText("Pair").setCta().onClick(async () => {
        b.setDisabled(true);
        try {
          await plugin.pair(this.code, this.deviceName.trim() || "Device");
        } catch (e) {
          this.fail(e);
        }
        this.display();
      }),
    );
  }
}
