# Seenc Sync

An Obsidian plugin that syncs a vault between your own devices over Tailscale.
No cloud service. It is early software: **back up your vault first.**

## You need
- Tailscale connected on every device.
- One computer as the **main device**. Obsidian must be open on it to sync.

## Install (each device)
1. In Obsidian, install and enable the community plugin **BRAT**.
2. In BRAT, add a beta plugin: `CharanTeja1005/seenc`
3. Enable **Seenc Sync**.

## Pair
1. On the phone or second device, start with an **empty vault**.
2. On a second computer, set **This computer** to "Connects to a main device".
3. Main: Seenc Sync settings > **Add device** > **Show code**.
4. New device: enter the code and tap **Pair**.
5. Main: **Approve**. New device: **Start**.

## Good to know
- Hidden folders, such as `.obsidian`, do not sync.
- Linked files and folders are skipped (checked on computers only).
- Names containing `? : * " < > |` or a backslash are skipped and reported.
- Old versions saved by sync are kept for 10 days. This is not a full backup.

See [DESIGN.md](DESIGN.md) for how it works and what is not tested yet.
