import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { commands, quote, type Host } from './launch'

const OWN = '00000000-0000-0000-0000-000000000000'
const ONE = '11111111-1111-1111-1111-111111111111'
const TWO = '22222222-2222-2222-2222-222222222222'
const NOW = 1_000_000_000_000
const DAY = 24 * 60 * 60 * 1000
const RESTORE = {
  command: 'restore',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 120 },
} as const

/** The id of the nth saved conversation. */
const id = (n: number) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(n).padStart(12, '0')}`
const saved = (cwd: string, age = 0, hidden = false) => ({ cwd, savedAt: NOW - age, hidden })

type Conversation = {
  cwd: string
  title?: string
  chosenTitle?: string
  prompt?: string | null
  entrypoint?: string
  age?: number
  /** Records written after the titles, to push them away from the end. */
  padding?: number
}

/** A transcript as Claude Code lays one out. */
function transcript({ cwd, title, chosenTitle, prompt = 'do it', entrypoint = 'cli', padding = 0 }: Conversation) {
  const lines: object[] = [{ type: 'mode' }, { type: 'user', cwd, entrypoint, isSidechain: false }]

  if (title) lines.push({ type: 'ai-title', aiTitle: title })
  if (chosenTitle) lines.push({ type: 'custom-title', customTitle: chosenTitle })
  if (prompt) lines.push({ type: 'last-prompt', lastPrompt: prompt })
  if (padding) lines.push({ type: 'assistant', text: 'x'.repeat(padding) })

  return lines.map(line => JSON.stringify(line)).join('\n')
}

type World = {
  stored?: Record<string, unknown>
  saved?: Record<string, Conversation>
  running?: string[]
  answer?: string
  tabsFail?: boolean
  system?: string
  env?: Record<string, string>
  unreadable?: boolean
  gone?: string[]
}

/** Stands for the engine and the machine; records what the mod asked and opened. */
function world(on: On, options: World) {
  const { stored = {}, running = [], answer, tabsFail, unreadable, gone = [] } = options
  const { system = 'Windows_NT', env = { USERPROFILE: 'C:\\Users\\me' } } = options
  const conversations = options.saved ?? {}
  const seen = {
    questions: [] as string[],
    opened: [] as { id: string; cwd: string }[],
    ran: [] as (readonly string[])[],
    logged: [] as string[],
  }
  const store = new Map(Object.entries(stored))
  let asked = () => {}
  const firstQuestion = new Promise<void>(resolve => (asked = resolve))

  mock.clock(on, { now: NOW })
  mock.env(on, env)
  on('session.machine', () => ({ value: { sysname: system, release: '1', machine: 'x86_64', packageManagers: [], runtimes: [] } }))
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)
    return { value: undefined }
  })
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))

  on('fs.list', (_, e) => {
    if (unreadable) return { deny: 'not allowed' }

    const entry = { size: 0, mtimeMs: 0, isLink: false }

    if (e.path.endsWith('projects')) return { value: [{ ...entry, name: 'folder', kind: 'dir' as const }] }

    return {
      value: Object.entries(conversations).map(([name, one]) => ({
        ...entry,
        name: `${name}.jsonl`,
        kind: 'file' as const,
        size: transcript(one).length,
        mtimeMs: NOW - (one.age ?? 0),
      })),
    }
  })
  on('fs.read', (_, e) => {
    const one = conversations[e.path.slice(-42, -6)]!
    const from = e.offset ?? 0

    return { value: transcript(one).slice(from, from + e.length!) }
  })
  on('fs.exists', (_, e) => ({ value: !gone.includes(e.path) }))

  on('session.id', () => ({ value: OWN }))
  on('session.root', () => ({ value: 'C:\\work\\own' }))
  on('session.turns', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('process.run', (_, e) => {
    const isList = e.argv.includes('agents')

    seen.ran.push(e.argv)

    if (!isList && !tabsFail) seen.opened.push(...JSON.parse(e.init?.stdin ?? '[]'))

    return {
      value: {
        exitCode: !isList && tabsFail ? 1 : 0,
        stdout: isList ? JSON.stringify(running.map(sessionId => ({ sessionId }))) : '',
        stderr: !isList && tabsFail ? 'wt.exe not found' : '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const text = e.questions[0]!.question
    seen.questions.push(text)
    asked()

    if (answer === undefined) return { deny: 'dismissed' }

    return { result: { questions: e.questions, answers: { [text]: answer } } }
  })
  on('command.register', () => ({ value: { command: 'restore' } }))

  return { ...seen, store, firstQuestion }
}

const TWO_CLOSED = { [`session:${ONE}`]: saved('C:\\work\\one'), [`session:${TWO}`]: saved('C:\\work\\two', 1000) }

const start = { cwd: 'C:\\work\\own', surface: 'terminal', isInteractive: true } as const

test('at startup with nothing else open, the question lists what /restore does', async ($, on) => {
  const seen = world(on, {
    stored: { [`session:${ONE}`]: saved('C:\\work\\one', 0, true) },
    saved: {
      [ONE]: { cwd: 'C:\\work\\one', title: 'Declined earlier' },
      [id(1)]: { cwd: 'C:\\work\\left', title: 'Left with exit', age: DAY },
    },
    running: [OWN],
    answer: '2',
  })

  await $.session.start(start)
  await seen.firstQuestion

  expect(seen.questions[0]).toContain(
    'Open before:\n1. one: Declined earlier\nOther recent sessions:\n2. left: Left with exit (1d ago)',
  )
})

test('at startup beside an open session, only closed ones not yet asked about', async ($, on) => {
  const seen = world(on, {
    running: [id(9)],
    stored: TWO_CLOSED,
    saved: {
      [ONE]: { cwd: 'C:\\work\\one', title: 'Fix the parser' },
      [id(1)]: { cwd: 'C:\\work\\old', title: 'Old work' },
    },
    answer: 'Restore all',
  })

  await $.session.start(start)
  await seen.firstQuestion

  expect(seen.questions[0]).toContain('2 sessions were open before')
  expect(seen.questions[0]).toContain('1. one: Fix the parser')
  expect(seen.questions[0]).not.toContain('Old work')
})

test('Restore all opens every recorded session, each in its folder', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED, answer: 'Restore all' })

  const result = await $.command.run(RESTORE)

  expect(seen.opened).toEqual([
    { id: ONE, cwd: 'C:\\work\\one' },
    { id: TWO, cwd: 'C:\\work\\two' },
  ])
  expect(result.text).toBe('Opened 2 in new tabs.')
})

test('/restore lists recorded sessions first, then other saved ones', async ($, on) => {
  const seen = world(on, {
    stored: { [`session:${ONE}`]: saved('C:\\work\\one') },
    saved: {
      [ONE]: { cwd: 'C:\\work\\one', title: 'Recorded' },
      [id(1)]: { cwd: 'C:\\work\\alpha', title: 'Generated', chosenTitle: 'My name for it', age: 2 * DAY },
      [id(2)]: { cwd: 'C:\\work\\beta', prompt: 'untitled so the prompt\nshows', age: DAY },
    },
    answer: '2,3',
  })

  await $.command.run(RESTORE)

  expect(seen.questions[0]).toContain(
    'Open before:\n1. one: Recorded\nOther recent sessions:\n' +
      '2. beta: untitled so the prompt shows (1d ago)\n3. alpha: My name for it (2d ago)',
  )
  expect(seen.opened).toEqual([
    { id: id(2), cwd: 'C:\\work\\beta' },
    { id: id(1), cwd: 'C:\\work\\alpha' },
  ])
})

test('what cannot or need not be resumed is left out', async ($, on) => {
  const seen = world(on, {
    saved: {
      [OWN]: { cwd: 'C:\\work\\own', title: 'This one' },
      [id(1)]: { cwd: 'C:\\work\\a', title: 'Running' },
      [id(2)]: { cwd: 'C:\\work\\b', title: 'Never prompted', prompt: null },
      [id(3)]: { cwd: 'C:\\work\\c', title: 'From a script', entrypoint: 'sdk-cli' },
      [id(4)]: { cwd: 'C:\\work\\deleted', title: 'Folder gone' },
    },
    running: [id(1)],
    gone: ['C:\\work\\deleted'],
  })

  const result = await $.command.run(RESTORE)

  expect(result.text).toBe('No sessions to restore.')
  expect(seen.questions).toEqual([])
})

const TWELVE = Object.fromEntries(
  Array.from({ length: 12 }, (_, n) => [id(n), { cwd: `C:\\work\\p${n}`, title: `T${n}`, age: n * DAY }]),
)

test('/restore shows the ten most recent', async ($, on) => {
  const seen = world(on, { saved: TWELVE, answer: 'Open the most recent' })

  await $.command.run(RESTORE)

  expect(seen.questions[0]).toContain('10. p9')
  expect(seen.questions[0]).not.toContain('11. ')
  expect(seen.opened).toEqual([{ id: id(0), cwd: 'C:\\work\\p0' }])
})

test('/restore all shows every one', async ($, on) => {
  const seen = world(on, { saved: TWELVE })

  await $.command.run({ ...RESTORE, args: 'all' })

  expect(seen.questions[0]).toContain('12. p11')
})

test('a title far from the end of a long transcript is still found', async ($, on) => {
  const seen = world(on, { saved: { [id(1)]: { cwd: 'C:\\work\\a', title: 'Deep', padding: 200_000 } } })

  await $.command.run(RESTORE)

  expect(seen.questions[0]).toContain('1. a: Deep')
})

test('recorded sessions are still offered when saved conversations cannot be read', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED, unreadable: true, answer: 'Restore all' })

  const result = await $.command.run(RESTORE)

  expect(seen.opened.map(one => one.id)).toEqual([ONE, TWO])
  expect(result.text).toContain('could not be read')
})

test('typed numbers restore only those', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED, answer: '2' })

  await $.command.run(RESTORE)

  expect(seen.opened.map(one => one.id)).toEqual([TWO])
})

test('a dismissed question opens nothing and stops asking', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED })

  const result = await $.command.run(RESTORE)

  expect(seen.opened).toEqual([])
  expect(result.text).toBe('Nothing opened.')
  expect(seen.store.get(`session:${ONE}`)).toMatchObject({ hidden: true })
})

test('a declined session is still listed by /restore', async ($, on) => {
  const seen = world(on, { stored: { [`session:${ONE}`]: saved('C:\\work\\one', 0, true) }, answer: 'Restore all' })

  await $.command.run(RESTORE)

  expect(seen.opened.map(one => one.id)).toEqual([ONE])
})

test('running sessions, this one and expired records are not offered', async ($, on) => {
  const seen = world(on, {
    stored: {
      [`session:${OWN}`]: saved('C:\\work\\own'),
      [`session:${ONE}`]: saved('C:\\work\\one'),
      [`session:${TWO}`]: saved('C:\\work\\two', 31 * DAY),
    },
    running: [ONE],
  })

  const result = await $.command.run(RESTORE)

  expect(result.text).toBe('No sessions to restore.')
  expect(seen.questions).toEqual([])
})

test('a recorded session whose folder is missing is kept but not offered', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED, gone: ['C:\\work\\one'], answer: 'Restore all' })

  await $.command.run(RESTORE)

  expect(seen.opened.map(one => one.id)).toEqual([TWO])
  expect(seen.store.has(`session:${ONE}`)).toBe(true)
})

test('a failure to open tabs gives the commands and keeps the sessions offered', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED, answer: 'Restore all', tabsFail: true })

  const result = await $.command.run(RESTORE)

  expect(result.text).toContain('Could not open a tab here. Run these in a new terminal:')
  expect(result.text).toContain(`cd "C:\\work\\one"\nclaude --resume ${ONE}`)
  expect(seen.store.get(`session:${ONE}`)).toMatchObject({ hidden: false })
})

test('leaving on purpose removes the record; anything else keeps it', async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED })
  const resume = { id: ONE } as never

  await $.session.end({ reason: 'prompt_input_exit', sessionId: ONE, resume })
  await $.session.end({ reason: 'other', sessionId: TWO, resume })

  expect([...seen.store.keys()]).toEqual([`session:${TWO}`])
})

const LINUX = { system: 'Linux', env: { HOME: '/home/me', TMUX: '/tmp/tmux,1,0' } }
const host = (more: Partial<Host>): Host => ({ system: 'Linux', isInTmux: false, isInGnomeTerminal: false, ...more })
const TAB = { id: ONE, cwd: "/home/me/it's here; #1" }

test('under tmux each session opens in its own window, without the shell variables of this one', async ($, on) => {
  const seen = world(on, { ...LINUX, stored: { [`session:${ONE}`]: saved('/home/me/one') }, answer: 'Restore all' })

  await $.command.run(RESTORE)

  const opened = seen.ran.find(argv => argv[0] === 'tmux')!
  expect(opened.slice(0, 6)).toEqual(['tmux', 'new-window', '-c', '/home/me/one', 'sh', '-c'])
  expect(opened[6]).toContain('unset $(env')
  expect(opened[6]).toContain(`claude --resume ${ONE}`)
})

test('a terminal that cannot be driven gets the commands to type', async ($, on) => {
  const seen = world(on, {
    system: 'Linux',
    env: { HOME: '/home/me' },
    stored: { [`session:${ONE}`]: saved('/home/me/one') },
    answer: 'Restore all',
  })

  const result = await $.command.run(RESTORE)

  expect(result.text).toContain(`cd '/home/me/one'\nclaude --resume ${ONE}`)
  expect(seen.ran.every(argv => argv.includes('agents'))).toBe(true)
  expect(seen.store.get(`session:${ONE}`)).toMatchObject({ hidden: false })
})

test('each platform has its command, and none otherwise', () => {
  const program = (more: Partial<Host>) => commands(host(more), [TAB])?.[0]?.argv[0]

  expect(program({ isInTmux: true })).toBe('tmux')
  expect(program({ system: 'Windows_NT' })).toBe('powershell')
  expect(program({ system: 'Darwin' })).toBe('osascript')
  expect(program({ wslDistro: 'Ubuntu' })).toBe('wt.exe')
  expect(program({ isInGnomeTerminal: true })).toBe('gnome-terminal')
  expect(program({})).toBe(undefined)
})

test('a folder name with quotes, spaces or separators stays one argument', () => {
  expect(quote(TAB.cwd)).toBe(`'/home/me/it'\\''s here; #1'`)

  const wsl = commands(host({ wslDistro: 'Ubuntu' }), [TAB, TAB])![0]!.argv
  expect(wsl.filter(argument => argument === ';')).toHaveLength(1)
  expect(wsl).toContain("/home/me/it's here\\; #1")

  const tmux = commands(host({ isInTmux: true }), [TAB])![0]!.argv
  expect(tmux[3]).toBe("/home/me/it's here; ##1")
})

test('with the question turned off, starting Claude asks nothing', { options: { askAtStart: false } }, async ($, on) => {
  const seen = world(on, { stored: TWO_CLOSED })

  await $.session.start(start)

  expect(seen.ran).toEqual([])
  expect(seen.questions).toEqual([])
})
