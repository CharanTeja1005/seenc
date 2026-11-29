# Vault sync: one Obsidian plugin over Tailscale

Replaces the Syncthing design. No extra sync service or cloud.
Status: basic tests passed in real Obsidian (laptop + Android phone, test
vaults only). Checked in the laptop's files: pairing, first sync, edits both
ways, phone delete, auto-merge, same-line conflict, resolve with "Use the
copy", restoring a deleted note, catching up after either app was closed, and
one 169 KB photo from the phone. The phone side was not inspected directly.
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
`.obsidian`, `.trash`, `.git`, `.FilesByGallery`, `.DS_Store`, plugin backups and base.

## Linked files and folders
A link can lead outside the vault, for example to work files.
- On a computer, linked files and folders are skipped and reported.
- Skipped is never treated as deleted: copies already on other devices stay.
- Reads, writes and deletes through a link are refused, even for a new file.
- A folder with the same name on another device is skipped too.
- Hidden folders such as `.obsidian` never sync, so links there do not matter.
- Phones are not checked: there is no way to ask from a mobile plugin.
- Tested with real links on Linux and a stand-in for Obsidian. Not yet run in
  real Obsidian, or with Mac or Windows links.

## Names
Names with `? : * " < > \|` can fail on Android. The plugin reports and skips them,
never as deletions.

## Onboarding
1. Tailscale on both devices, same network. Back up the vault.
2. Install the plugin on both from GitHub (BRAT).
3. Laptop: "Add device" shows a pairing code (address + one-time secret).
   It works once and expires after 10 minutes.
4. New device, empty vault: paste the code. It sends its name.
5. Laptop: approve that name. It issues the device's token and lists the device.
6. Confirm the file count and size. First sync. Keep Obsidian open.

- To remove a device, delete it from the laptop's list. Its notes stay on it.
- `.obsidian` is skipped: set up other plugins and settings on each device.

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
- Files over 1 MB (sent in several chunks) to and from Android.
- App killed while writing a new or non-Markdown file: it may be left partial.
  Notes being updated use Obsidian's one-step update.
- The largest file the phone can handle.
- Linked-folder protection in real Obsidian.
