# dsh-session-magnifier · Session magnifier

English | [中文](README.zh.md)

A golden magnifier in DeepSeek Harness (DSH)'s left sidebar. Click it to full-text search **all local sessions**
(every workspace + subagent sessions); matches are highlighted and relevance-ranked. Clicking a result opens
that conversation and **jumps to the matching turn**.

It reads local session files only: no network requests, no data leaves the machine, no extra service or port.

## Features

- **Left-sidebar button**: mounted on the official `sidebar.footer.action` slot beside Settings; opens a
  full-screen search panel on `shell.overlay`.
- **Search as you type**: 260 ms debounce; space-separated terms are AND-ed by default (for example,
  `金色 放大镜` requires both terms; `金色放大镜` is matched as a single term).
- **Relevance ranking**: title match > user-message match > assistant-message match > workspace-only match;
  within a tier, by number of matched terms in the same message, then by recent activity.
- **Paged results**: the list shows 40 matches at a time; when more matches exist, a "Show more" button
  loads 40 more (up to 200). Beyond that a note asks for a narrower keyword.
- **Session and workspace titles**: indexes the latest session title, earlier session-title aliases,
  the workspace display name (from `$DSH_HOME/storages/workspace.json`) and the workspace path.
- **Match highlighting**: all terms and overlapping matches are highlighted in snippets, session titles
  and workspace display names.
- **Click a result = open the session at the matching turn**: calls the official `uiWorkspace.openSession`,
  then scrolls to the matching turn and briefly flashes it gold; long sessions load older history automatically
  (`loadThrough`).
- **Copy session id**: "⧉ Copy id" on the right of a row, or `Shift+Enter`.
- **Keyboard**: `↑`/`↓` move the cursor, `Enter` opens, `Shift+Enter` copies the id, `Esc` closes.
- **Follows the DSH UI language**: the plugin registers zh/en dictionaries; panel, buttons, hints, match
  badges (User/Assistant/Title/Workspace) and time formatting update live when DSH's language changes.
- **Search history**: when the input is empty, recent searches are shown (localStorage, up to 30 entries,
  de-duplicated with most recent first). Click a term to search it again. Click "Edit" to enter edit mode,
  where each term gets an × to remove it, with "Clear all" and "Done" buttons. Only meaningful terms are kept:
  a term is recorded after 1.5 s of typing pause with non-empty results, or immediately on Enter / clicking
  a result. Distinct entries are never auto-deleted: searching `金色` and later `金色放大镜` keeps both;
  identical terms are de-duplicated and moved to the top. History is not recorded while IME composition is active.
  Backspace-editing is treated as editing, not as new searches: while a query is being shortened with Backspace,
  intermediate prefixes are not recorded; the starting term stays, and the final term is committed on Enter,
  clicking a result, clearing the input, or closing the panel. A backspaced final term is auto-committed only when
  it has at least 2 characters, so backspacing to the first character (or clearing further) does not leave a
  single-character history entry; explicit Enter/click still records any term.
- **Zero-result guidance**: for multiple terms, offers "search only the first term" and suggests rebuilding
  the index.
- **Incremental index**:
  - The first build scans `$DSH_HOME/sessions` and decodes multi-frame zstd (using the host Node's built-in
    `node:zlib`).
  - The index plus each file's read offset, last seq and turn counter is persisted to
    `$DSH_HOME/cache/dsh-session-magnifier/index-v3.json.gz`.
  - Restart reconciliation: unchanged files are not read; grown files only read new tail frames; shrunken or
    new files are re-parsed in full.
  - Every **panel open runs an incremental reconcile** (3 s cooldown) and automatically re-runs the current
    search when it finishes.
  - The footer distinguishes "full build / incremental reconcile" and shows reused/updated counts.

## Installation

Requires **DSH 0.3.x (`engines.dsh: ^0.3.0-rc.2`)**; the host Node must provide `zlib.zstd*` (DSH's own
session persistence has used it since 0.2.x).

Repository: <https://github.com/wutscom/dsh-session-magnifier>

This package is **not published to npm**. Download the tarball from
[GitHub Releases](https://github.com/wutscom/dsh-session-magnifier/releases), or clone the repository and
install from the local directory.

### Option 1: GitHub Release tarball (recommended)

1. Download the release asset `dsh-session-magnifier-0.7.15.tgz`.
2. **Fully quit** DSH Desktop (not just its window; quit the tray icon too), then run:

```powershell
dsh plugin --profile desktop add D:\path\to\dsh-session-magnifier-0.7.15.tgz
```

3. Start DSH again.

(The command is refused while DSH is running; it will tell you to quit first. If `dsh` is not on your PATH,
use the `resources/runtime/cli/bin/dsh.cmd` bundled with DSH.)

### Option 2: Clone the repository and install from the directory

```powershell
git clone https://github.com/wutscom/dsh-session-magnifier.git
dsh plugin --profile desktop add D:\path\to\dsh-session-magnifier
```

Again, fully quit DSH first. Inside DSH, the equivalent form (needs the session's plugin_manager tool) is:

```
plugin_manager(action: install_bundle, target: "D:\\path\\to\\dsh-session-magnifier")
```

### Option 3: npm (after publication)

Once the package is published to npm:

```powershell
dsh plugin --profile desktop add dsh-session-magnifier
```

Restart DSH after installing (the host half is Node code; the routes load after a restart).

## Usage

1. Click the golden magnifier at the bottom of the left sidebar and type a keyword.
2. Click any result (or select with `↑`/`↓` and press `Enter`) to open that conversation at the matching turn.
3. Use "⧉ Copy id" on the right of a row when you need the session id.
4. Content written while the panel stays open does not appear automatically: reopen the panel or click
   "Rebuild index".

Uninstall:

```
plugin_manager(action: remove_bundle, target: "dsh-session-magnifier")
```

Then restart DSH to remove the host-half routes.

## Privacy and security

- **Reads local data only**: only session logs under `$DSH_HOME/sessions`; no network requests, no uploads.
- **Local cache only**: `$DSH_HOME/cache/dsh-session-magnifier/index-v3.json.gz`; deleting it does not touch
  the original sessions.
- **Same-origin routes with a trust fence**: the host half registers `/dsh-session-magnifier/api/*` on DSH's
  existing `webServer`; every request goes through `connection.requestRejection(req)`. The browser half has
  host credentials and may call it; direct calls from scripts/other processes get **401** by design, not a bug.
- **No new listening port, no child processes, no iframe, no host-config changes** (only one loader entry
  for this package is inserted).

## How it works

| Half | Files | Responsibility |
|---|---|---|
| Host | `index.js` + `lib/core.mjs` | Scans `$DSH_HOME/sessions/**/session[.vN].jsonl[.zstd]`; picks only the **highest format version** per session directory (newest mtime within the same version), dedupes by id; decodes multi-frame zstd frame by frame; in-memory full-text index + persistent cache + tail increments; registers same-origin routes `stats / search / refresh / reindex` |
| Client | `client.js` | Registers `sidebar.footer.action` (golden button) and `shell.overlay` (native React panel); fetches the same-origin routes and renders |

There are only two runtime files (`index.js`, `client.js`) plus a shared core (`lib/core.mjs`); no third-party
runtime dependencies (only Node built-ins and the host-provided React).

## Known limits

- **Snapshot semantics**: each panel open runs one incremental reconcile (3 s cooldown) and re-searches after
  it completes; content written while the panel stays open needs reopening the panel or "Rebuild index".
- **Full message text by default**: since 0.7.15 every user/assistant message is indexed without the old
  4000-character cutoff. A configurable limit is deferred until there is user demand; index/cache/memory
  grow linearly with indexed text.
- **Result cap**: at most 200 sessions are displayed per query; refine the query to reach the rest. Quoted
  phrases, `-` exclusion and workspace/role/time filters are not implemented; space-separated terms are AND-ed.
- **Indexed text**: user messages (source.kind=user) and assistant message text only. Tool results, reasoning
  chunks and image attachments are not indexed. Sessions with no indexed message are not listed.
- **Multi-format log copies**: a session directory may contain both `session.jsonl.zstd` and
  `session.v3/v4.jsonl.zstd` (format-migration leftovers with the same id). Only the highest version is used;
  index/results/rendering all dedupe by id.
- **Fixed route prefix**: `/dsh-session-magnifier`; direct calls from non-browser processes get 401 (above).
- **No global hotkey**: Esc only closes this panel.
- **No standalone HTTP service**: early versions used 127.0.0.1:7901 + iframe; it is now fully built in and
  needs no separate service.

## Optional environment variables

| Variable | Purpose |
|---|---|
| `DSH_MAGNIFIER_SESSIONS_ROOT` | Override the sessions root (default `$DSH_HOME/sessions`) |
| `DSH_MAGNIFIER_CACHE_DIR` | Override the cache directory (default `$DSH_HOME/cache/dsh-session-magnifier`) |

Force a full rebuild: delete the cache file, or visit `/dsh-session-magnifier/api/reindex?force=1`.

## License

[MIT](LICENSE)
