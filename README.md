# reopen-sessions

**Restore your Claude Code sessions after a restart.** Type `claude` and it asks which of your sessions to bring back, each in its own terminal tab, in its own folder, with its conversation.

![Typing claude after a restart asks which sessions to restore, then opens each in its own tab](assets/demo.svg)

- **Nothing to remember.** It asks by itself. No new command, no script to run after rebooting.
- **Does not rely on a clean shutdown.** Sessions are noted while they run.
- **Works on sessions you had before installing it.** `/restore` lists saved sessions from every folder.

## Install

    claude plugin marketplace add joaomiguelcaldeira/reopen-sessions
    claude plugin install reopen-sessions@joaomiguelcaldeira

Run `/reload-plugins` in any session that is already open.

Needs Claude Code 2.1.287 or later, the first version with [mods](https://code.claude.com/docs/en/plugins/mods/overview) on by default. Developed on 2.1.356.

## Use

| You do | You get |
|---|---|
| Type `claude` with no other session open, as after a restart | The sessions that were open, then your 10 most recent others |
| Type `claude` beside open sessions | Only sessions that closed without `/exit` and were not asked about yet |
| `/restore` | The same list, whenever you like |
| `/restore all` | Every saved session |

- **Enter** takes the first option, **Esc** dismisses.
- **To pick some**, choose "Type something else" and enter their numbers, e.g. `1,3`.
- **Prefer not to be asked?** Turn off "Ask when Claude starts" in `/config` and use `/restore`.

## Platforms

| Where you run Claude | Sessions open in | How it has been tested |
|---|---|---|
| Windows | Windows Terminal tabs | Real sessions, including a real shutdown |
| Inside `tmux` | New `tmux` windows | Tab commands run on Ubuntu with a stand-in for `claude` |
| WSL | Windows Terminal tabs | Tab commands run on Ubuntu with a stand-in for `claude` |
| macOS | Terminal windows or iTerm2 tabs | **Not tested yet** |
| GNOME Terminal | Tabs | **Not tested yet** |
| Anything else | The commands to type are printed | Automated tests |

If something does not work on your system, please [open an issue](https://github.com/joaomiguelcaldeira/reopen-sessions/issues).

## What it reads and runs

Mods are not sandboxed, so here is everything this one touches. It makes no network requests.

- **Reads** your saved conversations under `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`): the folder, the title and the last prompt, to list them.
- **Stores** the ID and folder of each open session, in Claude Code's plugin store.
- **Runs** `claude agents --json`, to leave out sessions already running, and the command that opens your terminal tabs.

The code is three small files in [`hooks/`](hooks).

## Limits

- It restores conversations, not processes: background commands, your editor and other tabs are not restarted.
- Flags you started a session with, such as `--add-dir`, are not applied again.
- Claude Code deletes conversations after 30 days by default.
- The list of saved sessions comes from Claude Code's transcript files, whose format is not a public interface. A Claude Code update could break it; sessions noted while running would still be offered.

## Uninstall

    claude plugin uninstall reopen-sessions@joaomiguelcaldeira
    claude plugin marketplace remove joaomiguelcaldeira

## Develop

    claude plugin test .
    claude plugin validate .
    claude --plugin-dir .

## License

[MIT](LICENSE)
