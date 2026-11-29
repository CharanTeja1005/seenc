# Vault sync: one Obsidian plugin over Tailscale

Replaces the Syncthing design. No extra sync service or cloud.
Status: basic tests passed in real Obsidian (laptop + Android phone, test
vaults only). Checked in the laptop's files: pairing, first sync, edits both
ways, phone delete, auto-merge, same-line conflict, resolve with "Use the
copy", restoring a deleted note, catching up after either app was closed, and
one 169 KB photo from the phone. The phone side was not inspected directly.
A later run also passed the bulk delete check: after "Not now" the laptop kept
all 12 dummy notes; after "Delete them" all 12 were in its trash and backups
with their original text.
An earlier throwaway test showed that plain HTTP works over Tailscale.

## Roles
- **Main (laptop):** the plugin listens while Obsidian is open.
- **Others (phone, more computers):** the plugin connects to the main.
- Obsidian mobile plugins cannot listen, so a phone cannot be the main.
- Sync needs Obsidian open on the main and on one other device.
- Tailscale must be connected on both.

## When it syncs
- On opening Obsidian (on a non-main device).
- On returning to the app on the phone.
- On "Sync now".
- A few seconds after typing stops (while both apps are connected).
- Laptop edits: while open, the phone asks the laptop every few seconds
  whether anything changed. The laptop cannot call the phone.
- This also covers the laptop opening after the phone.
- Never change a note while it is being typed in. Wait for a pause.
- Conflicts do not pop up while typing. Show a badge; resolve when ready.
- Until resolved: the note holds the laptop's text, and the phone's text is
  saved as a conflict copy. Both files sync to both devices, once.
- Main unreachable: show "Not synced", keep working.

## How
1. Each side lists files: path + hash. Rehash only if size or time changed.
2. The client compares both with its **base** (state at last sync).
3. Only changed files transfer.
4. Update the base file by file, after each success.

The client makes all decisions. The main handles one sync at a time.

## Conflicts
| Since last sync | Action |
|---|---|
| One side changed | Copy it over |
| Both changed, same result | Nothing |
| Markdown, different lines | Auto-merge (3-way) |
| Markdown, same lines | Keep both. Ask: mine / theirs / both |
| Other files, both changed | Keep both |
| Deleted on one, unchanged on other | Delete (to `.trash`) |
| Deleted on one, edited on other | Keep the edit |
| Rename | Treated as delete + add |

- Unanswered question: both copies stay. Sync never blocks.
- Excalidraw files are never line-merged.
- The base stores text of Markdown files, for 3-way merge.

## How deletes are detected
The base lists every file at the last sync, so a deleted file is still known.
- In base, missing on one side, unchanged on the other: it was deleted.
- Not in base, present on one side: it is new.
- Missing on both: drop it from the base.
- Each device keeps its own base, so later devices learn of the delete too.
- No base (new or reset device): old copies come back instead of being deleted.

## Safety
- First sync (no base): never delete. Different contents: keep both.
- Missing or damaged base: same as first sync.
- Before any write, check the file has not changed since listing. If it has, skip.
- Verify the hash of every transfer. No partial files.
- Dropped connection or app closed: the next sync finishes the job.
- After a failed or partial sync, the client retries by itself: after 4 seconds,
  then doubling, up to every 5 minutes. (Before this, a short drop could leave a
  change waiting until another change or a restart.)
- Many deletes at once (over 10): ask first.
- Empty file list from one side: stop and ask.
- Back up a file before overwriting it (keep 10 days).
- The syncing device also saves the previous synced text of each note that is
  replaced or deleted, including by its own edits. "Restore a backup" brings
  one back, and the restore then syncs like any edit.
- Versions between two syncs are not captured. The main does not save versions
  from its own edits or deletes; the syncing device does, once it syncs them.

## Security
- Listen on the Tailscale IP only.
- Require a pairing token, one per device, so a lost device can be blocked alone.
- Reject paths outside the vault.
- Tailscale admin: disable key expiry on these devices.

## Skipped
Hidden files and folders: `.trash`, `.git`, `.FilesByGallery`, `.DS_Store`, plugin
backups and records. `.obsidian` is not part of two-way sync; see below.

## Settings, styles and plugins
Copied **one way, main to others** (`src/core/settings.ts`).
- Why one way: plugins are code, so a paired device must not be able to add or
  change them on the main. It also stops a new device's defaults replacing the
  main's. The protocol has no way to write settings on the main, and only files
  offered in the session's settings list can be read.
- Shared: top-level `*.json` (not `workspace*` or `sync.json`), `themes/`,
  `snippets/`, `icons/` and `plugins/<id>/`.
- Never: `plugins/seenc` (role, tokens, backups, records), other sync plugins,
  hidden names, `node_modules`, sync-conflict copies, linked items.
- A device's own change stays until the main changes that file. No conflict
  copies. Replaced and removed files are backed up and can be restored.
- Removal follows only for unchanged files that came from the main. An empty
  list from the main removes nothing. `seenc` is kept in the enabled plugins.
- Obsidian may save its old settings over new files, so the first copy asks to
  reload. Later copies show a notice once per run.
- The main's version number does not rise for settings changes: they arrive with
  the next sync (opening or returning to the app, an edit, or "Sync now").
- Tested in real Obsidian 1.15.1 on Linux as the receiving device, from a copy of
  a real vault served by a test main: 316 notes and attachments and 87 settings
  files arrived identical; theme and CSS snippet were active after reload; 15 of
  17 plugins loaded (the other 2 raised a class error in their own code on these
  identical files); a later snippet change arrived; nothing was written to the
  main. Not yet run on a phone.

## Linked files and folders
A link can lead outside the vault, for example to work files.
- On a computer, linked files and folders are skipped and reported.
- Skipped is never treated as deleted: copies already on other devices stay.
- Reads, writes and deletes through a link are refused, even for a new file.
- A folder with the same name on another device is skipped too.
- Hidden folders such as `.obsidian` never sync, so links there do not matter.
- Phones are not checked: there is no way to ask from a mobile plugin.
- Tested with real links on Linux, with a stand-in for Obsidian and in real
  Obsidian (laptop main, Android phone, dummy files). The linked folder's note
  was not seen on the phone, and the skip warning appeared (user's report). A phone note moved into a
  same-named folder did not reach the outside folder. Not tested with Mac or
  Windows links. Phone edits to previously synced linked files were only tested
  with the stand-in.

## Names
Names with `? : * " < > \|` can fail on Android. The plugin reports and skips them,
never as deletions.

A rename or move is a delete plus an add. If a file is moved to a skipped place
(a skipped name, or a linked folder name), the other copy is **kept** and a
warning names both paths.
- Passed with 0.1.1 on the laptop and Android phone: a phone note moved into a
  linked folder name stayed on the laptop through a later sync, and the phone
  showed "1 old copies kept" (user's report). The user did not notice a pop-up
  when it happened, only after "Sync now" or in the status; cause not checked.
  A later screenshot showed the kept-copy pop-up after "Sync now".
- Recognised when the moved file is unchanged. Once recognised, it stays kept
  even if the moved file is edited.
- Give the file a supported name to finish the rename. Deleting the skipped file
  lets the delete go through.
- Not recognised, so the old copy is deleted (with a backup): a file edited
  before the first sync after the move, an empty file, or a file moved into a
  linked folder on the main (sync never reads through a link).
- If an identical copy appears in a skipped place when a file is deleted, the
  delete is held too. This errs on the side of keeping.

## Onboarding
1. Tailscale on both devices, same network. Back up the vault.
2. Install the plugin on both from GitHub (BRAT). Worked on the laptop and phone.
3. Laptop: "Add device" shows a pairing code (address + one-time secret).
   It works once and expires after 10 minutes.
4. New device, empty vault: paste the code. It sends its name.
5. Laptop: approve that name. It issues the device's token and lists the device.
6. Confirm the file count and size. First sync. Keep Obsidian open.

- To remove a device, delete it from the laptop's list. Its notes stay on it.
- Settings, styles and plugins arrive from the main with the first sync.

## Large data
- After the first sync, only new or changed files transfer (whole files).
- Transfer file by file. Resume after interruption. Show progress.
- Send large files in chunks. Test the phone's memory limit before choosing
  a maximum file size. Report skipped files; never treat them as deleted.
- Offer "skip files over N MB" for mobile data.
- Check free space before the first sync.
- Cap backups by total size as well as age.

## Required tests
1. A phone delete reaches the laptop.
2. Laptop delete + phone edit keeps the edit.
3. A new note reusing a deleted name survives.
4. Both sides editing a laptop-made note keeps both versions.
5. Repeated syncs with an open conflict make no extra copies.
6. A resolved conflict stays resolved.
7. Every overwrite or delete from sync leaves a recoverable copy.

## Build order
1. **Proof:** passed, including the server inside desktop Obsidian.
2. Decision logic: built in `src/core/`, tested with fake in-memory devices
   (`npm test`).
   - Known limit: a rename that only changes capitals is skipped and reported.
   - For the Obsidian adapter: writes must replace a file in one step, and check
     it has not changed. Backups are removed after 10 days.
3. Transfer, pairing and the Obsidian plugin: built (`src/net/`,
   `src/obsidian/`). `npm test` covers a real local connection, and runs the
   built plugin against a stand-in for Obsidian.
4. Real Obsidian with test vaults: basic tests passed.
5. Trial on a copy of a real vault (315 files, about 50 MB): first sync to an
   empty phone vault took about 2 minutes (as timed by the user). The laptop
   copy and the original were unchanged afterwards. 6 files with `?` in their
   path were expected to be skipped. The phone's files were not checked here.
6. Real notes.

## Not built yet
- "Skip files over N MB", sizes in the first-sync prompt, free-space check.
  (Uploads over 200 MB are refused.)
- A size limit on backups (they are removed after 10 days).
- A lasting conflict badge (a notice and a "Resolve conflicts" command exist).

## To verify on real devices
- Automatic retry on a phone. One try (a dummy note made unreadable for 20 s)
  was inconclusive: the note reached the phone with the right text, but no
  failed sync was seen, and it is not known which sync delivered it.
- A transfer interrupted partway through, on Android. (A 30 MB file went to the
  phone and, after a rename there, came back with the same SHA-256.)
- App killed while writing a new or non-Markdown file: it may be left partial.
  Notes being updated use Obsidian's one-step update.
- The largest file the phone can handle (30 MB worked once).
- Linked-folder protection with Mac and Windows links.
