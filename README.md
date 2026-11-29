<p align="center">
  <img src="assets/seenc-logo.png" alt="Seenc" width="600">
</p>

<p align="center">
  <strong>Sync your Obsidian vault between your own devices over Tailscale.</strong><br>
  No cloud storage. No separate sync server.
</p>

> [!WARNING]
> Seenc is early software. **Back up your vault first**, and try it on a test vault.

## How it works

One computer is the **main device**. Your phone and other devices connect to it.

```mermaid
flowchart TD
    A["New device: empty vault"] --> B["Install Seenc with BRAT"]
    B --> C["Pair with a code and approve on the main"]
    C --> D["First sync, over Tailscale"]
    D --> E["Reload Obsidian"]
    E --> F["Everyday sync"]
    F --> G["Notes and attachments<br/>Main &lt;--&gt; New device"]
    F --> H["Settings, styles, plugins<br/>Main --&gt; New device"]
```

Sync runs when you open or return to Obsidian on a connected device, a few
seconds after you edit there, and when you choose **Sync now**. While that app is
on screen, it also checks the main device for changes every few seconds.

## Features

| Feature | What it does |
|---|---|
| **Two-way sync** | Carries new files, edits and deletes in both directions |
| **Auto-merge** | Combines edits to different lines of a Markdown note |
| **Your look and plugins** | Copies themes, CSS, plugins and settings from the main device to the others |
| **Conflict copies** | Keeps both versions when edits clash, for you to resolve later |
| **Bulk-delete check** | Asks before one sync deletes more than 10 files |
| **10-day backups** | Saves old versions replaced or removed by sync, ready to restore |
| **Move protection** | Keeps the old copy when it detects a move to a place that does not sync |
| **Linked-folder protection** | Skips links on computers, so sync does not follow them |
| **Automatic retry** | Tries again after a failed or incomplete sync |

## Requirements

- [Tailscale](https://tailscale.com/), connected on every device
- Obsidian 1.7.2 or later
- A computer to be the main device. A phone or tablet cannot be the main
- Obsidian open on **both** the main device and the device that is syncing

## Installation

Do this on each device. Seenc is installed from GitHub with
[BRAT](https://github.com/TfTHacker/obsidian42-brat).

1. In **Settings → Community plugins**, install and enable **BRAT**.
2. In BRAT, choose **Add beta plugin** and enter `CharanTeja1005/seenc`.
3. Enable **Seenc Sync**.

## Pair a device

Start with an **empty vault** on the device you are adding.

> [!IMPORTANT]
> A computer starts out as a main device. On a **second computer**, first set
> **This computer** to **Connects to a main device**.

| Step | Where | Action |
|---|---|---|
| 1 | Main | **Seenc Sync** settings → **Add device** → **Show code** |
| 2 | New device | Enter the code and tap **Pair** |
| 3 | Main | **Approve** the device |
| 4 | New device | Tap **Start** to run the first sync |

The code works once and expires after 10 minutes. The first sync never deletes
files. If a file differs between the two devices, both versions are kept.
Settings are different: the new device takes the main device's, and the ones it
replaces are backed up. When Seenc asks, tap **Reload now** to use them.

## Settings, styles and plugins

These travel **one way: from the main device to the others**.

- Included: themes, CSS snippets, icons, community plugins and their settings,
  and Obsidian's settings.
- A change made on another device stays there until the main device changes the
  same file. It is never sent back, so another device cannot add plugin code to
  the main.
- Not included: open tabs and layout, Seenc's own data, Obsidian Sync's settings,
  and other sync tools: any plugin with `sync` in its ID, Remotely Save and Git.
- Reload Obsidian after an update, if Seenc asks.
- To keep a device's own setup, turn off **Copy settings and styles** on it
  **before pairing**.
- Update Seenc on the main device too. An older main cannot send settings.

## Everyday use

- **Resolve a conflict:** run **Resolve conflicts**, then choose **Keep the note**,
  **Use the copy** or **Keep both**. Until then, the note holds the main device's
  version, and the other version is in the conflict copy.
- **Restore a backup:** run **Restore a backup**, choose **View**, then
  **Restore this version**.
- **Remove a device:** remove it in the main device's Seenc settings. Its notes
  stay on that device.

## What does not sync

- Hidden files and folders, such as `.trash`. Parts of `.obsidian` are copied one
  way, as described above
- Linked files and folders. Only computers can check for links
- Paths containing `? : * " < > |` or a backslash
- Paths that differ only in capital letters

Seenc lists the linked items and unsupported paths that it skips. Hidden files
are left out without a message.

## Safety and limitations

> [!CAUTION]
> Seenc's backups are **not a full backup** of your vault. Keep your own.

- Backups cover changes handled by sync. They do not capture every version
  between syncs. The main device does not save versions from its own edits.
- Backups live in the plugin's folder, so uninstalling Seenc removes them.
- A rename counts as a delete plus an add. Move protection cannot recognise a
  file that was moved **and** edited before the next sync, an empty file, or a
  file moved into a linked folder on the main device. In those cases the old copy
  on the other device is deleted, with a backup.
- Changed files are sent whole. A file over 200 MB cannot be uploaded to the main device.

## Privacy and security

- Seenc has no cloud service. It connects to the main device address in your pairing code.
- The main device listens only on its Tailscale address, on port `27183`.
- Seenc uses plain HTTP **inside** Tailscale's encrypted connection.
- Every device needs your approval and gets its own access token. The main device
  stores only a fingerprint (hash) of it. The paired device keeps the token in the
  Seenc plugin folder.
- A paired device can read and change all synced notes and attachments. It can
  read the shared settings but cannot change them on the main.
- **Plugin settings can contain API keys or passwords.** They are copied to your
  paired devices. Pair only devices you trust. Remove any device you lose.

## Testing status

| Setup | Status |
|---|---|
| Linux main + Android phone, with test files | Core sync, conflicts, restore, bulk-delete check, linked-folder skip and a 30 MB file in both directions |
| Automated tests with simulated devices | Included in `test/`, with injected failures |
| Move protection | On the phone: one move into a linked folder name. Other cases: automated tests only |
| Automatic retry | Automated tests only, so far |
| Settings, styles and plugins | Linux desktop test with a copy of a real vault. Not yet checked on a phone |
| Transfer interrupted on a phone | Not yet confirmed |
| macOS, Windows, iOS | Not tested |

How it works in detail, and what is still unverified: [DESIGN.md](DESIGN.md).

## Development

Needs Node.js 24.

```bash
npm install
npm test          # builds the plugin, then runs the tests
npm run check     # type check
npm run build     # writes dist/main.js
```

The test that runs two copies of the built plugin needs Tailscale. It is skipped
without it.

## About the logo

The lettering of the Seenc logo is inspired by the title font of **SCENE**, a 2026
Tamil film. I loved the movie, and it resonates a lot with what we are trying to
do with Seenc.

Seenc is an independent project. It is not affiliated with or endorsed by the
makers of the film, Obsidian or Tailscale.

## Licence

A licence for Seenc's own code has not been chosen yet. Licence notices for
included libraries are in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
