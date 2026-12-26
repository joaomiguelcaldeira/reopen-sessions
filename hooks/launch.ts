/*
 * The commands that open a terminal tab for each session, per platform.
 *
 * Whatever opens the tab must start Claude as if it were typed into a new
 * terminal. Claude Code marks its children with CLAUDE* variables, and a new tab
 * can inherit them, so each command removes them first. CLAUDE_CONFIG_DIR is
 * kept: it says where the session being resumed is saved.
 */

export type Tab = { id: string; cwd: string }

export type Host = {
  /** As `uname -s` says it: Windows_NT, Darwin or Linux. */
  system: string
  wslDistro?: string
  isInTmux: boolean
  isInGnomeTerminal: boolean
  termProgram?: string
  configDir?: string
}

/** One command to run, and the tabs it opens. */
export type Command = { argv: string[]; stdin?: string; tabs: Tab[] }

const WINDOWS = `
$ErrorActionPreference = 'Stop'
$tabs = [Console]::In.ReadToEnd() | ConvertFrom-Json | ForEach-Object { $_ }
$own = @('CLAUDE_CONFIG_DIR') + @([Environment]::GetEnvironmentVariables('User').Keys) + @([Environment]::GetEnvironmentVariables('Machine').Keys)
Get-ChildItem env:CLAUDE* | Where-Object { $own -notcontains $_.Name } | ForEach-Object { Remove-Item ('env:' + $_.Name) }
$arguments = @('-w', '0')
foreach ($tab in $tabs) {
  if ($arguments.Count -gt 2) { $arguments += ';' }
  $arguments += @('new-tab', '-d', $tab.cwd.Replace(';', '\\;'), 'cmd', '/k', 'claude', '--resume', $tab.id)
}
& wt.exe @arguments
`

/** One word for a POSIX shell (and fish), whatever it contains. */
export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * What a new tab runs on macOS and Linux. The login shell reads the person's own
 * startup files again, and stays open after Claude exits.
 */
function shellScript(tab: Tab, configDir?: string) {
  const keep = configDir ? `export CLAUDE_CONFIG_DIR=${quote(configDir)}; ` : ''

  return (
    `unset $(env | sed -n 's/^\\(CLAUDE[A-Za-z0-9_]*\\)=.*/\\1/p'); ${keep}` +
    `exec "\${SHELL:-/bin/sh}" -lic 'claude --resume ${tab.id}; exec "$SHELL"'`
  )
}

const appleScript = (lines: string[], argument: string) => [
  'osascript',
  ...['on run argv', ...lines, 'end run'].flatMap(line => ['-e', line]),
  argument,
]

const TERMINAL_APP = ['tell application "Terminal" to do script (item 1 of argv)']

const ITERM = [
  'tell application "iTerm"',
  'if (count of windows) is 0 then',
  'create window with default profile',
  'else',
  'tell current window to create tab with default profile',
  'end if',
  'tell current session of current window to write text (item 1 of argv)',
  'end tell',
]

function windowsTerminalFromWindows(tabs: Tab[]): Command {
  // \u escapes keep non-ASCII folder names intact whatever the console code page is.
  const stdin = JSON.stringify(tabs.map(({ id, cwd }) => ({ id, cwd }))).replace(
    /[\u007f-\uffff]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  )

  return { argv: ['powershell', '-NoProfile', '-NonInteractive', '-Command', WINDOWS], stdin, tabs }
}

function windowsTerminalFromWsl(tabs: Tab[], distro: string, configDir?: string): Command {
  const argv = tabs.flatMap((tab, index) => [
    ...(index > 0 ? [';'] : []),
    // wt reads ';' as the next command, so one inside an argument is escaped.
    ...['new-tab', 'wsl.exe', '-d', distro, '--cd', tab.cwd, '--exec', 'sh', '-c', shellScript(tab, configDir)].map(
      argument => argument.replaceAll(';', '\\;'),
    ),
  ])

  return { argv: ['wt.exe', '-w', '0', ...argv], tabs }
}

/** The commands that open these tabs, or null if this terminal cannot be driven. */
export function commands(host: Host, tabs: Tab[]): Command[] | null {
  const each = (argv: (tab: Tab) => string[]) => tabs.map(tab => ({ argv: argv(tab), tabs: [tab] }))
  const { system, configDir } = host

  if (host.isInTmux) {
    // tmux expands '#' in the folder as a format.
    return each(tab => ['tmux', 'new-window', '-c', tab.cwd.replaceAll('#', '##'), 'sh', '-c', shellScript(tab, configDir)])
  }

  if (system === 'Windows_NT') return [windowsTerminalFromWindows(tabs)]

  if (system === 'Darwin') {
    const script = host.termProgram === 'iTerm.app' ? ITERM : TERMINAL_APP

    return each(tab => appleScript(script, `cd ${quote(tab.cwd)} && sh -c ${quote(shellScript(tab, configDir))}`))
  }

  if (system === 'Linux' && host.wslDistro) return [windowsTerminalFromWsl(tabs, host.wslDistro, configDir)]

  if (system === 'Linux' && host.isInGnomeTerminal) {
    return each(tab => [
      'gnome-terminal',
      '--tab',
      `--working-directory=${tab.cwd}`,
      '--',
      'sh',
      '-c',
      shellScript(tab, configDir),
    ])
  }

  return null
}

/** What to type when no tab could be opened. */
export function byHand(system: string, tabs: Tab[]) {
  const folder = system === 'Windows_NT' ? (cwd: string) => `"${cwd}"` : quote

  return tabs.map(tab => `cd ${folder(tab.cwd)}\nclaude --resume ${tab.id}`).join('\n\n')
}
