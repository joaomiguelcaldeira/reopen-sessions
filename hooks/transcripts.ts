/*
 * Reads what /restore needs from a saved conversation. Claude Code's transcript
 * format is not a public interface: everything that depends on it is here.
 *
 * A transcript is one JSON record per line. The folder and the program that
 * started it are on the first message; the titles and the last prompt are
 * written again as the conversation goes, so the latest are near the end.
 * Either function accepts a piece of a file: a line cut at an edge is skipped.
 */

export type Head = { cwd: string; entrypoint: unknown }
export type Tail = { title: string | null; lastPrompt: string }

type Line = Record<string, unknown>

function records(text: string): Line[] {
  return text.split('\n').flatMap(line => {
    try {
      const record: unknown = JSON.parse(line)

      return typeof record === 'object' && record !== null ? [record as Line] : []
    } catch {
      return []
    }
  })
}

export function readHead(text: string): Head | null {
  for (const { cwd, entrypoint, isSidechain } of records(text)) {
    if (typeof cwd === 'string' && !isSidechain) return { cwd, entrypoint }
  }

  return null
}

/** Null when there is no prompt in this piece: an empty conversation has none. */
export function readTail(text: string): Tail | null {
  const latest: Record<string, string> = {}

  for (const record of records(text)) {
    for (const [type, field] of [
      ['custom-title', 'customTitle'],
      ['ai-title', 'aiTitle'],
      ['last-prompt', 'lastPrompt'],
    ] as const) {
      const value = record[field]

      if (record.type === type && typeof value === 'string' && value) latest[type] = value
    }
  }

  const lastPrompt = latest['last-prompt']

  if (lastPrompt === undefined) return null

  // A title the person chose wins over the generated one.
  return { title: latest['custom-title'] ?? latest['ai-title'] ?? null, lastPrompt }
}
