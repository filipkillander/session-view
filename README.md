# SessionView

![SessionView cover: a marble bust in glitch bands behind a yellow title](assets/cover.png)

Flat session list for the Hermes Desktop sidebar: one row per session across
every gateway profile, agent and messaging platform — needs-you first, then
pinned, then everything else by last activity. Branches are drawn under the
chat they were forked from, like threads under a channel.

The Hermes sidebar splits conversations by project, by messaging platform and
by gateway profile. SessionView removes the split. It is one pane, one list,
with a live word for what each row is doing (`Needs you`, `Working`,
`Quiet 12m`), counts for open kanban cards and running subagents, a colour per
platform, and a right-click menu for pin, move-to-project, filter and archive.
The pane UI ships in English and Swedish and follows the app's language.

## Open it

- **⌘⇧E** toggles between the chat list and SessionView (rebindable in
  Settings → Keyboard).
- **⌘K → SessionView** opens the pane and shows the shortcut.
- Right-click the pane header or a section heading for the view menu.

The tab is `hideOnly`: no close button, and the command always brings it back.
Its visibility is stored per machine.

## What it does

- **Needs you first.** Sessions waiting for your answer or decision, or holding
  a kanban card that sits on you, take over the row — a row is shown once, even
  if it is also pinned. Then pinned sessions (including ones outside the
  sidebar's own window), then everything else, newest activity first.
- **A word, not just a colour.** Each row leads with the app's own status dot
  and says what the session is doing: `Needs you` (filled, warm — the only one
  that requires you), `Working` with a spinner, or `Quiet 12m` once a turn has
  been still for five minutes.
- **The third line counts** what is in flight: `4 cards` (amber when one of them
  waits on a decision) and `2 agents` for subagents working for the session.
  Nothing to count, no extra line.
- **Meta line** under the title: `Agent · Platform · Age` (`Lumi · Discord ·
  2h`). It is the row's only time reference.
- **Click** opens the session and soft-swaps to its profile when needed.
  Cmd/Ctrl-click opens a new tab. The row menu has **Open in new tab** and
  **Open in its own window**.
- **The session open in this window is marked**: tinted accent bottom, a fixed
  left edge, heavier title and `aria-current`. The list scrolls a focused row
  into view when focus moves to a session outside the visible field.
- **Hover** shows a pin button; pinned rows always show it.
- **Right-click** gives the row menu: **Branch chat**, **Rename…**,
  pin/unpin, move to project, **Show only \<platform\>**, archive. An archived
  row leaves the list immediately; a failed archive puts it back.
- **Branch chat** forks the chat through the app's own `session.branch_stored`
  RPC (the same call "Branch from here" makes) and opens the branch directly.
  A branch is always drawn under its parent, indented with a small elbow, at
  any depth: a pinned parent carries its branches in **Pinned**, and a branch
  waiting for an answer lifts the whole tree to **Needs you**. The tree sorts
  by its freshest member, pinning a branch pins the parent conversation, and
  `/new` or the daily rotation is never shown as a branch.
- **Rename…** turns the row into a text field in place (Enter or clicking away
  saves, Escape cancels) and writes through the app's fenced `session.mutate`
  with operation `rename` — the same call the tab's own rename makes. The write
  carries the row's revision, so a stale list gets a clean `revision_conflict`
  and one retry at the owner's current revision instead of overwriting someone
  else's edit. A title that did not change sends nothing.

### Filters and sorting

The view menu (right-click the pane header or the **Pinned** / **Recent**
headings) holds:

- **Unread only**, **Today only**, **Show cron runs** (off by default).
- **Platforms**: one checkbox per source family present in the list, with row
  counts. `cli`/`tui`/`local` count as **Terminal**, `gui` as **Desktop**, so a
  family is one checkbox instead of three. A platform that does not occur is
  never offered.
- **Sort**: newest first (default), oldest first, unread first.
- **Clear filter**.

Cron runs are never fetched in the same window as conversations — they are
hundreds per day and would push every real thread out of the 500-row window.
The cron checkbox turns on a separate, smaller fetch (200 rows, `sources=cron`)
that is merged into the list and sorted by last activity; then **Cron** also
becomes a platform in the filter.

The view is stored per machine (`hermes.desktop.session-view.view.v1` in
localStorage). An active filter shows as a chip in the pane header, the counter
reads `shown/total`, and clicking the chip clears it. The filter works on the
rows already fetched; it does not change the backend, the fetch window or the
poll interval — the one exception being the cron checkbox, which decides
whether the cron window is fetched at all.

### Bulk archive

The view menu offers:

- **Archive cron from today**, **… 7 days**, **… 30 days**: cron runs with at
  least one message, filtered by last activity. "Today" counts from local
  midnight, not 24 hours back.
- **Archive empty sessions**: sessions started but never given a message
  (`message_count = 0`), across profiles and sources, cron included.
- **Archive a category**: one source family at a time (cron, desktop, terminal,
  discord, photon, api, webhook …) or **Kanban** for sessions holding cards,
  with the row count next to each entry.

A click **counts first**: the pane sweeps the whole list in 500-row pages with
`fresh=1` (not only what is on screen), at most 12 pages, and shows a
confirmation row above the list with the exact number. Nothing is archived
until you press **Archive** in that row. Progress is shown per row, **Cancel**
stops between two rows, and the receipt reports how many were archived and how
many failed, then closes itself after six seconds.

Two things to know:

- Sessions working right now are always left out, and so are sessions with a
  live turn lease (even one that has been quiet for more than five minutes) and
  pinned sessions. Archiving a running session hides it from under its own feet,
  and a pinned session is the user's own choice to keep. The sweep never unpins
  a row it archives.
- Archiving is **not** deleting. The messages stay; the row only leaves the list
  and can be found again through the archive. Archiving goes through the app's
  own `session.archive`, one row at a time, so a series of hundreds of rows does
  not lock the profile's `state.db`.

Counting empty sessions sweeps everything and therefore takes about ten
seconds in a profile with a few thousand sessions. That is a deliberate trade:
a quick count of only what is visible would report the wrong number in the
confirmation.

## Screenshots

![The pane: needs-you, pinned, recent](assets/screenshots/01-session-list.png)

![Needs you with a card waiting](assets/screenshots/02-needs-you.png)

![Recent rows: status word, platform and age](assets/screenshots/03-recent-rows.png)

![A branch drawn under its pinned parent, indented with an elbow](assets/screenshots/04-branch-under-parent.png)

![The view menu: filters, sort, clear filter and the archive sweeps](assets/screenshots/05-view-menu.png)

## Architecture

- **Desktop source**: `desktop/plugin.js` — one pane,
  registered with `placement: 'left'` and docked as a tab in the app's own
  sessions group, so `⌘⇧E` switches tabs instead of stacking a second left
  column. The tab is `hideOnly`.
- **Backend source**: `dashboard/` (a hidden Dashboard plugin) with two routes,
  `/health` and `/sessions`.
- **Layout**: this is a unified package — `plugin.yaml` and the agent half at the
  repository root, the Desktop half in `desktop/`, the routes in `dashboard/`.
  Hermes publishes `desktop/` into the app-level `desktop-plugins/<name>/` on
  install, which is what makes the pane show up after
  `hermes plugins install`; the installer script below does the same copy by
  hand for a source checkout.
- `/sessions` reads the same cross-profile list the sidebar uses
  (`GET /api/profiles/sessions` with `order=recent`, `profile=all`) and projects
  the rows to the fields the pane renders. The backend writes nothing.
  `sources=<id[,id]>` narrows the answer to those sources; the pane uses it for
  its own cron window. `min_messages=0` also includes sessions without messages,
  which the cleanup needs to count empty threads.
- Each row is enriched with `turn` (`working`/`stalled`/`null`), `subagents` and
  `kanban` (`open`/`running`/`waiting`) in `dashboard/enrich.py`: the turn lease
  and the subagent tree are read from the profile's `state.db`, the cards from
  all kanban boards. 500 rows cost about 25 ms. The sources are optional — a
  missing one gives the row a defined empty shape, never half a field.
- The pane writes pins through `host.sessions.pin` (the same store as the row's
  ⇧-click), and archiving, branching, renaming and project moves through the
  gateway RPCs `session.archive`, `session.branch_stored`, `session.mutate`
  (`rename`) and `session.workspace.move` — the same calls the app's own row
  menu makes. A branch copies the source chat's history into a new session; the
  source is untouched.

The Desktop half and the gateway half can live on different machines; resolve
each target separately.

### When the tab disappears

The tab has no close button. If it is hidden: open the command palette (⌘K) and
run the tab's own show/hide row (the app registers one for every `hideOnly`
tab), or use the zone menu. The tab never opens itself, not after an update
either; only an explicit command brings it back. If the plugin's Desktop half is
disabled in Settings → Plugins, enable it again and run `Reload desktop plugins`
in the palette (⌘K).

## Disclosure

What SessionView reads, writes and sends, in the terms a plugin reviewer asks
for:

- **Reads.** The session list through Hermes's own profile aggregation route
  for every profile on the gateway, showing each session's title, or its message
  preview when it has no title, in one list. Per profile, read-only: the run
  lease in `state.db` and the kanban board databases for card counts. Nothing
  outside the Hermes home is read.
- **Writes.** Only through the app's own surfaces: the pin store,
  `session.archive`, `session.branch_stored`, `session.mutate` (`rename`) and
  `session.workspace.move`, and they act on sessions in any profile. Renaming
  sends the row's revision as its fence. Branching copies the chat's history
  into a new session and leaves the original untouched. Archived sessions keep
  their messages. The bulk archive leaves pinned sessions and sessions with a
  live turn out, and never unpins a row it archives.
- **No self-opening UI.** The pane is opened only by ⌘⇧E, the command palette or
  the zone menu; an update does not open it.
- **Network.** None. No telemetry, no analytics, no third-party host, no remote
  asset. The pane talks only to the gateway it is already connected to.
- **Credentials.** None required; no environment variables, tokens or OAuth.
- **Compatibility risk, stated plainly.** The backend imports
  `get_profiles_sessions` from `hermes_cli.web_routers.profiles` and the kanban
  database reader from `hermes_cli.kanban_db`, lazily, inside the route. If a
  future Hermes release moves or renames those functions, only that data fails,
  with a readable error; the pane still loads and shows the rest.

`requires_hermes: ">=1.0.3"` — the pane uses the Desktop pane API that exposes
`revealPane` and `paneVisibility` and honours a `dock` placement.

## Requirements

Hermes Agent 1.0.3 or newer with Hermes Desktop (`requires_hermes: ">=1.0.3"`
in `plugin.yaml`).

## Verify

```bash
scripts/verify.sh
```

The verifier is isolated: it checks plugin syntax, the backend contract
(projection, sorting, error paths) and the Desktop rendering against stubs —
including that the age is rendered only once, that both language bundles exist,
and that archive/move go through the right RPC. No network or runtime calls.

## Install

```bash
hermes plugins install filipkillander/session-view --ref <40-char sha> --enable
```

That is the whole install. This repository is a unified package: Hermes installs
`plugin.yaml`, the agent half and the routes, and publishes `desktop/` into the
app-level `desktop-plugins/session-view/` on the same host, which is where
Desktop loads the pane from. Reload Desktop with ⌘R and the pane is there.

If Desktop runs on a different machine than the gateway, run the same command on
the gateway and copy the published `desktop-plugins/session-view/` folder to the
client's own `~/.hermes/desktop-plugins/` — or use the guarded installer below,
which does that copy from a checkout. Do not copy the backend by hand or edit
profile configuration.

### Maintainer installer

From a clean committed checkout on the exact Desktop host:

```bash
scripts/install-desktop.sh \
  --expect-host "$(hostname)" \
  --expect-user "$(id -un)" \
  --profile <profile> \
  --expect-revision "$(git rev-parse HEAD)" \
  --expect-remote "OWNER/REPOSITORY"
```

It resolves the active local Desktop profile, preserves one `.previous`
rollback, reruns source verification and verifies the installed hash. The target
root is `$HERMES_DESKTOP_PLUGINS_ROOT`, else `$HERMES_HOME/desktop-plugins`, else
`~/.hermes/desktop-plugins`. Pass the secret-free GitHub `OWNER/REPOSITORY`
identity, never a remote URL containing credentials. Restarting Hermes Desktop
is a separate runtime action (⌘R reloads desktop plugins).

A client machine (Desktop against a gateway on another host) has no local
profile home for that profile. Desktop still always reads plugins from the
app-level root, so install with `--client`, which skips only the profile-home
check; host, user, clean `main` at the exact revision, remote identity,
`scripts/verify.sh` and hash read-back all still apply.

## License

MIT — see [LICENSE](LICENSE).
