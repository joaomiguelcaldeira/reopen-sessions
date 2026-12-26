import type { EngineInterface, Register } from 'claude-code'

import { byHand, commands, type Host, type Tab } from './launch'
import { readHead, readTail } from './transcripts'

/*
 * The store holds one record for each conversation that is open, or was never
 * closed on purpose. A record is written while the session runs and removed only
 * when the person leaves it (/exit, /clear, ...). A closed tab, a shutdown or a
 * power cut removes nothing, so nothing has to run at that moment.
 *
 * /restore also lists other saved conversations, read from Claude Code's files,
 * those left with /exit included. A session that starts with no other one open
 * asks with that same list.
 */

type Saved = { cwd: string; savedAt: number; hidden: boolean }
type Recorded = Saved & { id: string }
type Session = { id: string; cwd: string; title: string | null; usedAt: number }
type Transcript = { id: string; path: string; size: number; mtimeMs: number }

const PREFIX = 'session:'
const LEFT_ON_PURPOSE = ['prompt_input_exit', 'logout', 'clear', 'resume']
// Claude Code deletes transcripts after 30 days by default; older ones cannot be resumed.
const KEPT_FOR_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const OTHERS_SHOWN = 10
// How much of a transcript is read: usually enough, then the most one read returns.
const READS = [64 * 1024, 4 * 1024 * 1024]

/**
 * The sessions running now, as Claude Code itself lists them. Background ones
 * are included: they cannot be resumed while they run.
 */
async function running($: EngineInterface): Promise<Set<string>> {
  const { sysname } = await $.session.machine()
  // On Windows `claude` is a .cmd file, which only a command shell can start.
  const shell = sysname === 'Windows_NT' ? ['cmd', '/c'] : []
  const run = await $.process.run([...shell, 'claude', 'agents', '--json'])

  if (run.exitCode !== 0) {
    throw new Error(`claude agents --json failed: ${run.stderr}`)
  }

  const sessions = JSON.parse(run.stdout) as { sessionId?: string }[]

  return new Set(sessions.flatMap(one => one.sessionId ?? []))
}

async function remember($: EngineInterface) {
  await $.store.set(PREFIX + (await $.session.id()), {
    cwd: await $.session.root(),
    savedAt: await $.clock.now(),
    hidden: false,
  } satisfies Saved)
}

/** A session with no prompt yet has no transcript, so there is nothing to resume. */
async function rememberIfStarted($: EngineInterface) {
  if ((await $.session.turns()) > 0) {
    await remember($)
  }
}

async function hide($: EngineInterface, id: string, hidden: boolean) {
  const saved = (await $.store.get(PREFIX + id)) as Saved | undefined

  if (saved) await $.store.set(PREFIX + id, { ...saved, hidden })
}

/** Recorded sessions that are not running and still have their folder, newest first. */
async function openBefore($: EngineInterface, live: Set<string>, withHidden: boolean): Promise<Recorded[]> {
  const own = await $.session.id()
  const now = await $.clock.now()
  const found: Recorded[] = []

  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue

    const id = key.slice(PREFIX.length)
    const saved = (await $.store.get(key)) as Saved

    if (!SESSION_ID.test(id) || now - saved.savedAt > KEPT_FOR_MS) {
      await $.store.delete(key)
    } else if (id !== own && !live.has(id) && (withHidden || !saved.hidden)) {
      // Kept but not offered: the folder may be on a drive that is not attached.
      if (await $.fs.exists(saved.cwd)) found.push({ ...saved, id })
    }
  }

  return found.sort((a, b) => b.savedAt - a.savedAt)
}

/** Every saved conversation on this machine, most recently used first. */
async function transcripts($: EngineInterface): Promise<Transcript[]> {
  const { sysname } = await $.session.machine()
  const home = sysname === 'Windows_NT' ? await $.env.get('USERPROFILE') : await $.env.get('HOME')
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
  const projects = `${config}/projects`
  const found: Transcript[] = []

  for (const folder of await $.fs.list(projects)) {
    if (folder.kind !== 'dir') continue

    for (const file of await $.fs.list(`${projects}/${folder.name}`)) {
      const id = file.name.replace(/\.jsonl$/, '')

      if (file.kind === 'file' && id !== file.name && SESSION_ID.test(id)) {
        const path = `${projects}/${folder.name}/${file.name}`
        found.push({ id, path, size: file.size, mtimeMs: file.mtimeMs })
      }
    }
  }

  return found.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** Reads one end of a transcript, and further in only when that is not enough. */
async function scan<T>(
  $: EngineInterface,
  file: Transcript,
  end: 'start' | 'end',
  read: (text: string) => T | null,
): Promise<T | null> {
  for (const length of READS) {
    const offset = end === 'start' ? 0 : Math.max(0, file.size - length)
    const found = read(await $.fs.read(file.path, { offset, length }))

    if (found !== null || length >= file.size) return found
  }

  return null
}

/** The conversation's title, or its last prompt; null if it has no prompt. */
async function titleOf($: EngineInterface, file: Transcript): Promise<string | null> {
  const tail = await scan($, file, 'end', readTail)

  if (tail === null) return null

  const text = (tail.title ?? tail.lastPrompt).replace(/\s+/g, ' ').trim()

  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

/** A saved conversation that can be resumed from a terminal, or null. */
async function resumable($: EngineInterface, file: Transcript): Promise<Session | null> {
  const head = await scan($, file, 'start', readHead)

  // 'cli' is a terminal session; `claude -p`, the SDK and the apps write other values.
  if (head?.entrypoint !== 'cli') return null

  const title = await titleOf($, file)

  if (title === null || !(await $.fs.exists(head.cwd))) return null

  return { id: file.id, cwd: head.cwd, title, usedAt: file.mtimeMs }
}

/** A recorded session is listed even when its title cannot be read. */
async function withTitles($: EngineInterface, sessions: Recorded[], files: Transcript[]): Promise<Session[]> {
  const named: Session[] = []

  for (const { id, cwd, savedAt } of sessions) {
    const file = files.find(one => one.id === id)
    const title = file ? await titleOf($, file).catch(() => null) : null

    named.push({ id, cwd, title, usedAt: savedAt })
  }

  return named
}

async function otherSessions($: EngineInterface, files: Transcript[], taken: Set<string>, most: number) {
  const found: Session[] = []

  for (const file of files) {
    if (found.length >= most) break
    if (taken.has(file.id)) continue

    // One unreadable file must not hide the rest.
    const session = await resumable($, file).catch(() => null)

    if (session) found.push(session)
  }

  return found
}

function age(ms: number) {
  const hours = Math.floor(ms / (60 * 60 * 1000))

  if (hours < 1) return 'just now'

  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

function question(earlier: Session[], others: Session[], now: number) {
  const line = (one: Session, number: number) => {
    const folder = one.cwd.split(/[\\/]/).filter(Boolean).pop() ?? one.cwd

    return `${number}. ${folder}${one.title ? `: ${one.title}` : ''}`
  }
  const before = earlier.map((one, index) => line(one, index + 1))

  if (others.length === 0) {
    const count = earlier.length === 1 ? '1 session was' : `${earlier.length} sessions were`

    return `${count} open before:\n${before.join('\n')}\nRestore? (To pick some, type their numbers, e.g. 1,3)`
  }

  const rest = others.map((one, index) => `${line(one, earlier.length + index + 1)} (${age(now - one.usedAt)})`)
  const sections = [
    ...(before.length > 0 ? ['Open before:', ...before] : []),
    'Other recent sessions:',
    ...rest,
    'Type numbers to pick, e.g. 1,3. Which do you want to open?',
  ]

  return sections.join('\n')
}

/** The sessions behind the first option, or the numbers typed; else nothing. */
function picked(sessions: Session[], answer: string | null, first: string, behindFirst: Session[]): Session[] {
  if (answer === first) return behindFirst
  if (answer === null || !/^\s*\d+(\s*,\s*\d+)*\s*$/.test(answer)) return []

  const numbers = new Set(answer.split(',').map(Number))

  return sessions.filter((_, index) => numbers.has(index + 1))
}

async function host($: EngineInterface): Promise<Host> {
  return {
    system: (await $.session.machine()).sysname,
    wslDistro: await $.env.get('WSL_DISTRO_NAME'),
    isInTmux: Boolean(await $.env.get('TMUX')),
    isInGnomeTerminal: Boolean(await $.env.get('GNOME_TERMINAL_SCREEN')),
    termProgram: await $.env.get('TERM_PROGRAM'),
    configDir: await $.env.get('CLAUDE_CONFIG_DIR'),
  }
}

/** Opens a tab for each session. Returns the ones that could not be opened. */
async function openTabs($: EngineInterface, on: Host, sessions: Session[]): Promise<Tab[]> {
  const planned = commands(on, sessions)

  if (planned === null) return sessions

  const failed: Tab[] = []

  for (const { argv, stdin, tabs } of planned) {
    const run = await $.process.run(argv, { stdin }).catch(() => null)

    if (run?.exitCode !== 0) failed.push(...tabs)
  }

  return failed
}

/**
 * Asks which sessions to open and opens them. `earlier` are the recorded ones,
 * `others` the rest of what /restore lists. Returns how many tabs opened, and
 * the commands for any that did not.
 */
async function offer($: EngineInterface, earlier: Session[], others: Session[], withHidden: boolean) {
  const sessions = [...earlier, ...others]
  const behindFirst = earlier.length > 0 ? earlier : others.slice(0, 1)
  const first =
    earlier.length === 0 ? 'Open the most recent' : others.length === 0 ? 'Restore all' : 'Restore all open before'
  let answer: string | null

  try {
    answer = await $.ui.ask(question(earlier, others, await $.clock.now()), {
      header: 'Restore',
      options: [first, 'Not now'],
    })
  } catch {
    answer = null // dismissed with Esc
  }

  // While the question was up, another session may have restored or declined some.
  const live = await running($)
  const still = new Set((await openBefore($, live, withHidden)).map(one => one.id))
  const recorded = new Set(earlier.map(one => one.id))
  const chosen = picked(sessions, answer, first, behindFirst).filter(one =>
    recorded.has(one.id) ? still.has(one.id) : !live.has(one.id),
  )

  // Hidden before the tabs open, so a restored session does not ask about its neighbours.
  for (const id of still) {
    if (recorded.has(id)) await hide($, id, true)
  }

  if (chosen.length === 0) return { opened: 0, instructions: '' }

  const on = await host($)
  const failed = await openTabs($, on, chosen)

  for (const one of failed) await hide($, one.id, false)

  const instructions =
    failed.length === 0
      ? ''
      : `Could not open a tab here. Run these in a new terminal:\n\n${byHand(on.system, failed)}`

  return { opened: chosen.length - failed.length, instructions }
}

/** What /restore lists: recorded sessions first, then other saved ones. */
async function listing($: EngineInterface, live: Set<string>, most: number) {
  const files = await transcripts($).catch(() => null)
  const earlier = await withTitles($, await openBefore($, live, true), files ?? [])
  const taken = new Set([await $.session.id(), ...live, ...earlier.map(one => one.id)])
  const others = await otherSessions($, files ?? [], taken, most)

  return { earlier, others, isReadable: files !== null }
}

/**
 * The question asked when a session starts. With no other session open the
 * person is starting over, as after a restart, so it lists what /restore does.
 * Beside open ones it only brings up sessions that closed and were not asked
 * about yet.
 */
async function askAtStart($: EngineInterface) {
  const live = await running($)
  const own = await $.session.id()

  if ([...live].every(id => id === own)) {
    const { earlier, others } = await listing($, live, OTHERS_SHOWN)

    if (earlier.length + others.length > 0) await explain($, offer($, earlier, others, true))

    return
  }

  const earlier = await openBefore($, live, false)

  if (earlier.length === 0) return

  const files = await transcripts($).catch(() => [])
  await explain($, offer($, await withTitles($, earlier, files), [], false))
}

/** After the startup question there is no command output to put instructions in. */
async function explain($: EngineInterface, offered: ReturnType<typeof offer>) {
  const { instructions } = await offered

  if (instructions) $.ui.log(instructions)
}

function report($: EngineInterface, error: unknown) {
  $.ui.toast(`Could not restore sessions: ${error instanceof Error ? error.message : String(error)}`)
}

export const register: Register = (on, options) => {
  // False under `claude -p` and the SDK: those sessions are not ones to bring back.
  let isInteractive = false

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    isInteractive = e.isInteractive

    if (!isInteractive) return started

    await $.command.register({
      name: 'restore',
      description: 'Open earlier Claude sessions in new tabs',
      argumentHint: '[all]',
    })
    await rememberIfStarted($)

    // Not awaited: the first prompt must not wait for the question.
    if (options.askAtStart !== false) void askAtStart($).catch(error => report($, error))

    return started
  })

  // /resume and /clear change the conversation without a new session.start.
  on('classic.SessionStart', async ($, e, next) => {
    if (isInteractive && e.source !== 'startup') await rememberIfStarted($)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (isInteractive) await remember($)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (LEFT_ON_PURPOSE.includes(e.reason)) await $.store.delete(PREFIX + e.sessionId)

    return next(e)
  })

  on('command.run', { command: 'restore' }, async ($, e) => {
    try {
      const most = e.args.trim() === 'all' ? Infinity : OTHERS_SHOWN
      const { earlier, others, isReadable } = await listing($, await running($), most)
      const warning = isReadable ? '' : ' Saved conversations could not be read, so only recorded sessions are listed.'

      if (earlier.length + others.length === 0) return { text: `No sessions to restore.${warning}` }

      const { opened, instructions } = await offer($, earlier, others, true)
      const summary = opened > 0 ? `Opened ${opened} in new tabs.` : instructions ? '' : 'Nothing opened.'

      return { text: [summary, instructions].filter(Boolean).join('\n') + warning }
    } catch (error) {
      return { text: `Could not restore sessions: ${error instanceof Error ? error.message : String(error)}` }
    }
  })
}
