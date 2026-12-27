# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- Conversation search answers while the sessions are still being read, and shows "Reading conversations: X of Y" until it finishes. Results appear as they are read, and the search refreshes every second meanwhile.

### Fixed
- Conversation search no longer stops or misses sessions because of one file or folder it cannot read.
- Conversation search shows an error message when it fails, instead of "No conversation mentions this".
- Ctrl+Tab moves the keyboard along with the highlight. It used to highlight the next pane while typing kept going to the previous one.
- Ctrl+Tab skips the panes running in the background.
- Closing a pane focuses another one, instead of leaving none in focus.
- Panes in the background come back after a restart even when more than four were open.
- The settings panel closes with Esc and is announced as a dialog.

### Security

- Electron updated from 43.4.0 to 43.10.1, which closes published security flaws.

## [0.8.1]

### Added
- `hub open --name <name>` without a command opens a plain terminal, the same as the New terminal button.

### Changed
- A terminal opened by Claude shows up right next to the one that asked for it, not at the end of the grid. Opening it again with the same name keeps its place.

## [0.8.0]

### Added
- Claude can open terminals next to its own with the new `hub` command, available in every terminal the app opens. You both see the same terminal: Claude reads the output, waits for a text or for the process to end, types and closes it. It only reaches the terminals it opened. Turn it on in Settings, "Let Claude open terminals next to it".
- A bar above the terminals lists the ones running in the background and brings them back. Before, a hidden terminal without a session could not be reopened.

### Fixed
- "Close and keep running" ended the process and started another one when the terminal came back. It now keeps running.
- The last line of a terminal is no longer cut at the bottom.
- A small white mark no longer shows at the bottom right corner of the terminals.
- `package.json` in 0.7.0 was missing the scripts, the installer settings and the development dependencies, so the app could not be built from source.

## [0.7.0]

### Added
- harn board tab: shows the board of a local [Harnaissance](https://github.com/lucianodiisouza/harnaissance) server next to the terminals, with a retry button when it is not running.

### Changed
- Builds made locally no longer look for updates on GitHub. Only release builds do.

### Fixed
- Session titles no longer disappear from the list when the title is far from the end of the conversation file.

## [0.6.0]

### Added
- Full-text search across conversations, the same search as the standalone [Recall](https://github.com/obrenoalvim/recall) app: the sidebar search box now also searches what was said in every session (prompts, replies and tool calls), with prefix, typo and accent tolerant matching and highlighted snippets. Matching sessions are listed under "In conversations" and resume with one click.
- Unit tests (`npm test`) for the search index.

## [0.5.4]

### Fixed
- Right Ctrl shortcut never fired while a terminal pane had focus (xterm's hidden input textarea was misread as a typing target, blocking it exactly where it's needed).

## [0.5.3]

### Added
- Right Ctrl shortcut: tap it while a terminal pane is focused to type and run `claude` (adds `--dangerously-skip-permissions` when that setting is on).
