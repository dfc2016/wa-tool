# wa-tool

A personal, local, on-demand tool for two things:

1. **Backup** — export your WhatsApp chats, contacts, and media to a local folder.
2. **Cleanup** — delete old messages/media from your WhatsApp account to free up storage, after archiving them locally first.

It runs entirely on your own machine, on demand (you decide when it runs — nothing runs in the background). It connects to WhatsApp the same way WhatsApp Web/Desktop does, using the open-source [Baileys](https://github.com/WhiskeySockets/Baileys) library.

## Important things to know before using this

- **This is not an official WhatsApp tool.** It uses WhatsApp's Multi-Device protocol (the same one WhatsApp Web uses) via a reverse-engineered library, not an API WhatsApp provides for this purpose. WhatsApp's Terms of Service don't sanction third-party automation like this. In practice, personal, low-frequency, on-demand use like this tool is designed for is low risk — but there's no guarantee, and it's outside what WhatsApp officially supports.
- **"Delete" here means "delete for me,"** not "delete for everyone." This tool only removes messages from your own account/linked devices (freeing up your storage) — it never removes messages from the other person's phone. That's intentional: it matches "storage management," not moderating someone else's chat.
- **Full chat history depends on your phone.** WhatsApp's Multi-Device history sync sends what your phone has and is willing to sync — it isn't a guaranteed complete export of everything, especially very old messages already cleared on your phone. See "Troubleshooting" below for what to expect on large accounts (hundreds/thousands of chats).
- **Everything is local.** Auth credentials live in `auth_info/`, backups live in `backups/`. Nothing is sent anywhere except to WhatsApp itself. Both folders are gitignored by default — treat `auth_info/` like a password, since anyone with those files can access your WhatsApp account.

## Setup

```bash
npm install
npm run login
```

`login` will print a QR code in your terminal. On your phone: **WhatsApp → Settings → Linked Devices → Link a Device**, then scan it. After this, your session is saved and you won't need to scan again unless you log out or unlink the device from your phone.

## Usage

### 0. Finding the right chat name (if `--chats` doesn't match)

If `--chats` matches nothing, don't guess — list what the tool actually knows about:

```bash
npm run list
npm run list -- "moro"    # optional: filter to names/JIDs containing "moro"
```

This prints every known chat/contact with its exact name and JID, e.g.:

```
[group]    Morokita Family   120363012345678@g.us
[contact]  Morokita Diego    51987654321@s.whatsapp.net
```

Common reasons a name doesn't match: it's actually a saved contact name your phone knows but WhatsApp hasn't synced a name for yet (shows as "(no name known)" — use the JID or phone number instead), a typo, or the chat has very few/no recent messages so it hasn't synced far enough. `npm run list` reads the same chat/contact data `--chats` matches against, gathered from every channel WhatsApp sends it through (initial sync, live updates, and contact-identity aliasing) — and this data **persists and accumulates across runs** in `chats.json`/`contacts.json`, so a chat missing today may show up after running `npm run list` again later (see Troubleshooting below for why this happens on large accounts).

### 1. Backup

```bash
npm run backup
```

Restrict it to specific chats or groups with `--chats` (comma-separated names, phone numbers, or JIDs — names match case-insensitively as a substring, so "family" matches "Family Group"):

```bash
npm run backup -- --chats "Family Group,+51987654321"
```

(Note the `--` before the flags — that's how `npm run` passes arguments through to the script.)

**About history depth:** WhatsApp only sends a thin slice of recent messages across *all* your chats when you first connect — not full history for any one chat. When `--chats` narrows things down to a specific chat or two, this tool automatically requests older messages for *just those chats*, the same way WhatsApp Web does when you scroll up — in a few rounds, stopping once no more come back (meaning it's reached the start of the chat) or your phone stops responding. This only happens when `--chats` is used; running a full, unfiltered backup across hundreds of chats does not attempt this (it would be far too slow), and only gets that same thin recent slice. If you want deep history, back up specific chats with `--chats`.

Connects, pulls your chat/contact/message history plus new messages that arrive while it runs, and writes it to `backups/`:

```
backups/
  chats.json              # jid -> { name, isGroup }
  contacts.json           # jid -> { name, notify }
  <chat-jid>/
    messages.jsonl         # one JSON object per line, per message
    media/                 # downloaded images/video/audio/documents
```

Run this regularly (whenever you want) — it's safe to re-run; it just keeps appending anything new.

### 2. Cleanup

```bash
npm run cleanup
```

**Run `npm run backup` first** — cleanup reads from the local backup to know which messages are old, so make sure it's up to date before deleting anything.

For each chat, it finds eligible messages, and:
1. Copies those specific messages (and their media) into `backups/_deleted-archive/` — a permanent local archive.
2. Deletes them from WhatsApp using "delete for me," with a small delay between each action (`cleanup.actionDelayMs`) so it doesn't behave like a bot hammering the API.

It caps itself at `cleanup.maxActionsPerRun` per run — if you have a large backlog, just run it a few times.

#### Restricting to specific chats: `--chats`

Same syntax as backup — comma-separated names, phone numbers, or JIDs:

```bash
npm run cleanup -- --chats "Family Group,+51987654321"
```

Only chats you've already backed up can be targeted (cleanup reads chat/contact names from `chats.json` / `contacts.json`, written by `npm run backup`).

#### Removing messages by content: `--keywords`

```bash
npm run cleanup -- --keywords "promo code,unsubscribe"
```

A message is eligible for cleanup if it's **older than `cleanup.retentionDays` OR contains one of your keywords** (this is the default, `"or"`, matching mode) — so keyword matches get removed regardless of age, on top of normal age-based cleanup. If you'd rather only remove keyword matches that are *also* old, set `"cleanup.keywordMatchMode": "and"` in `config.json`. Keyword matching is case-insensitive and checks message text/captions.

Combine both flags to target keyword cleanup at a specific chat only:

```bash
npm run cleanup -- --chats "Family Group" --keywords "promo code"
```

#### Removing messages by author: `--from`

```bash
npm run cleanup -- --chats "Family Group" --from "Bob"
```

Restricts cleanup to messages sent by a specific person — matched by name, phone number, or JID, same as `--chats`. This works in both groups (matches the sender) and 1:1 chats. Two special values are also accepted:

- `--from me` — only your own sent messages
- `--from others` — any message you didn't send, from anyone

`--from` is a **scope filter**, applied before age/keyword rules — so by default it still only removes messages from that person that are old (or keyword-matched), not their entire history. To clear everything from someone regardless of age (e.g. "keep only my own messages in this group"), combine it with `--days 0`:

```bash
npm run cleanup -- --chats "Family Group" --from others --days 0
```

`--days N` overrides `cleanup.retentionDays` for a single run without editing `config.json`.

Does the person need to be a saved contact? Only if you match by **name** — the tool only knows a name if it came from WhatsApp's contact sync. Matching by **phone number** works regardless of whether the number is saved anywhere, since it matches directly against the JID's digits. If a name-based `--from` isn't finding someone, check `npm run list -- "name"` first, or just use their phone number instead.

Run `npm run cleanup -- --help` (or `npm run backup -- --help`) any time for a quick reminder of the syntax.

### 3. Looking up messages: `npm run lookup`

A fully offline, read-only command — no connection to WhatsApp, nothing deleted or modified. It searches whatever you've already backed up.

```bash
npm run lookup -- --chats "Family Group" --from "Bob"
```

Finds every message from Bob in "Family Group" and prints them chronologically with sender and timestamp. Combine with `--keywords` to narrow further:

```bash
npm run lookup -- --chats "Family Group" --from "Bob" --keywords "invoice"
```

`--chats`, `--from`, and `--keywords` all work exactly like they do for cleanup (see above) — same name/phone/JID matching, same `me`/`others` special values for `--from`. At least one of the three is required. Output is capped at `--limit` messages per chat (default 50, most recent shown first) to avoid flooding your terminal on a chat with a long history — pass a higher `--limit` to see more.

### 4. Listing group members: `npm run members`

```bash
npm run members -- --chats "Family Group"
```

Fetches the current member list for a group directly from WhatsApp (via Baileys' `groupMetadata`) — a lightweight, one-off query, not history sync, so it's quick. Shows each member's name (resolved the same way as everywhere else: `contacts.json`, falling back to their WhatsApp-set display name, falling back to their JID) and role (`admin`, `superadmin`, or plain member), admins listed first.

Only works on groups (`--chats` must resolve to at least one known `@g.us` chat — 1:1 chats don't have a member list). Also saves the result to `<chat folder>/members.json` for offline reference. This is a one-shot snapshot, not a live-updating record — membership can change at any time, so re-run the command to refresh it rather than assuming last run's list is still current.

### 5. Forcing a fresh sync attempt: `--resync`

```bash
npm run backup -- --chats "Family Group" --resync
npm run list -- --resync
```

Baileys only waits for (and the server only pushes) a big bulk chat/contact/message sync on the **very first connection after pairing** — tracked locally via a counter in your saved credentials (`auth_info/`). Every connection after that skips waiting for a sync notification entirely, because the server assumes your device already has what it needs (confirmed directly in Baileys' source: *"On reconnection ... the server does not push history sync notifications — the device already has its data"*).

`--resync` resets that local counter back to zero before connecting, so the tool *tries* to wait for a fresh sync notification again — the same state it's in right after a brand-new pairing. **This is a best-effort nudge, not a guarantee**: the decision to actually send a fresh sync is the server's, and it may or may not cooperate just because the local counter was reset. If it doesn't help, the more reliable (but heavier-handed) option is still: unlink the device on your phone and run `npm run login` again, which forces a genuinely new pairing.

Don't reach for `--resync` reflexively on every run — it's meant for the specific situation where a chat keeps coming back empty ("no anchor message yet") across several normal attempts.

### 6. Usage stats

Every `npm run backup` and `npm run list` run automatically counts your local chats, groups, contacts, and total saved messages before and after it runs, prints the before/after/change, and appends the result to `backups/stats.json` — a running history you can look back through over time. This is purely a local count of what's already on disk; no extra WhatsApp queries are made for it.

```
2026-08-01T00:00:00.000Z - Stats before: chats: 40, groups: 12, contacts: 512, messages: 8213
2026-08-01T00:00:00.000Z - Stats after:  chats: 41, groups: 12, contacts: 515, messages: 8402
2026-08-01T00:00:00.000Z - Stats change: chats: +1, groups: 0, contacts: +3, messages: +189
```

`npm run cleanup`, `npm run lookup`, and `npm run members` don't record stats — cleanup already prints its own before/after counts (deletions), and lookup/members are read-only queries that don't change what's backed up.

### 7. Logging out: `npm run logout`

```bash
npm run logout -- --yes
```

Revokes your session on WhatsApp's servers (`sock.logout()`) and then permanently deletes your local `auth_info/` credentials. **This is irreversible** — you'll need to run `npm run login` and scan a fresh QR code afterward to use the tool again. Because of that, running it without `--yes` (or `-y`) just explains what it would do and exits without touching anything — you have to explicitly confirm.

If there's no valid session to revoke (e.g. `auth_info/` is empty or missing), it just cleans up and exits — nothing destructive happens in that case since there's nothing to invalidate.

## Configuration (`config.json`)

| Key | Meaning |
|---|---|
| `backup.downloadMedia` | Whether to download media files during backup (turn off to save disk space / go faster) |
| `backup.historySyncWaitMs` | How long to wait for WhatsApp's initial history slice before moving on |
| `backup.backfillTargetedChats` | Whether to request deeper history for chats named in `--chats` (see above) |
| `backup.backfillRounds` | Max number of "request more" rounds per targeted chat |
| `backup.backfillBatchSize` | Messages requested per round |
| `backup.backfillRoundWaitMs` | How long to wait for each round's response before requesting the next |
| `cleanup.retentionDays` | Messages older than this are eligible for cleanup |
| `cleanup.deleteMedia` | Whether deleting a message also asks WhatsApp to remove its media from your devices |
| `cleanup.actionDelayMs` | Delay between each delete action (keep this reasonably high, e.g. 500ms+) |
| `cleanup.maxActionsPerRun` | Safety cap on deletions per run |
| `cleanup.archiveBeforeDelete` | Always keep this `true` unless you have another backup strategy |
| `cleanup.excludeJids` | List of chat JIDs (e.g. `"1234567890@s.whatsapp.net"`) to never clean up, even if they'd otherwise match `--chats` |
| `cleanup.keywordMatchMode` | `"or"` (default): keyword matches are removed regardless of age. `"and"`: keyword matches must also be old to be removed |
| `filters.chats` | Default value for `--chats` when the flag isn't passed on the command line |
| `filters.keywords` | Default value for `--keywords` when the flag isn't passed on the command line |
| `filters.from` | Default value for `--from` when the flag isn't passed on the command line |

## Troubleshooting

- **"Logged out from the phone"** — your phone unlinked the device. Delete `auth_info/` and run `npm run login` again.
- **QR code expires** — just re-run `npm run login`; it generates a fresh one.
- **Group messages from others aren't deleting** — deleting other people's messages in a group for yourself still requires the correct `participant` field; if this fails, check the error message printed for that message ID.
- **A chat you know exists doesn't show up in `npm run list`, or the count of "known chats" varies wildly between runs.** This is expected on large accounts (hundreds or thousands of chats): WhatsApp only streams a partial, best-effort slice of your chat/contact list per connection session, and which slice arrives varies by run. `chats.json`/`contacts.json` accumulate across runs rather than resetting each time, so:
  - Run `npm run list` a few times — ideally a minute or two apart, not back-to-back, since rapid repeated reconnects can make WhatsApp throttle how much it sends. Each run adds anything new to what's already known.
  - Once a chat shows up in `npm run list`, it stays known for all future `backup`/`cleanup` runs, even if a later session's sync doesn't happen to include it again.
  - If it still doesn't show up after several tries, increase `backup.historySyncWaitMs` in `config.json` (e.g. to `60000` or more) to give each session longer to sync before it gives up, or try `--resync` (see above).
- **`Chat known in total: N (1 matched this run's filter)` but `Messages saved: 0`, with a log line like `No anchor message yet for X — can't request older history without one.`** This means the chat itself was correctly identified (its name/JID is known), but this particular session's message-sync stream happened to receive zero actual messages for it — Baileys' on-demand history API (used for the `--chats` backfill step) requires at least one existing message as an anchor to ask "give me more before this one," and can't bootstrap a chat with literally none. The tool also pulls a chat's embedded "last message" preview as a fallback anchor, but if even that isn't available yet for a given chat in this session, backfill can't start until a future run happens to pick one up. Re-running usually resolves it — try `--resync` first, or as a last resort, log out on your phone and run `npm run login` again to force a fresh pairing (see `--resync` section above for why that works).
- **You see raw, un-timestamped lines in the terminal like `Closing open session in favor of incoming prekey bundle`** — this is normal Signal Protocol housekeeping from the underlying encryption library (`libsignal`), not an error and not from this tool. It happens when decrypting a burst of historical messages and a contact's encrypted session needs to be re-established. Safe to ignore.
- **`--from`/`--chats` by name or phone number finds nothing, even though the person/chat clearly has messages.** Sender identity for a group message can arrive in one of several places depending on how it synced — `key.participant`, `WebMessageInfo`'s own top-level `participant` field, or just a `pushName`. All three are captured now; if you backed up before this fix, re-run `npm run backup` for that chat so the corrected data gets appended (older, incomplete records for the same message are automatically superseded — no need to delete anything first). Separately, WhatsApp's `@lid` privacy layer means a phone-number filter needs to be bridged to a person's `@lid` form to match — this is handled via `backups/lid-pn-map.json`, built up the same way `chats.json`/`contacts.json` are (accumulates across backup runs). If a specific person still isn't matching by phone number, `npm run list -- "partial name"` and use their name or exact JID instead.
