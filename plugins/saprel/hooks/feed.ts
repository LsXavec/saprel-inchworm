import type { EngineInterface } from 'claude-code'

import type { Janitor, SilkLine } from '../types'

// ─────────────────────────────────────────────────────────────────────────────
// THE FEED (plan opsroom-worms W2): Saprel and the inchworm, readable outside the mod. The Operators Room
// reads two plain files under <repo>/.work/saprel/ to show them as NPCs:
//   silk.json  { lines: [{ who, line, english, at }] }  the last FEED_KEEP Silk lines, oldest first (silk.ts say())
//   live.json  { mode, target, eaten, rot, rotLabels, held, at }  Saprel now (janitor.ts patch())
// The repo root is learned from Saprel's worktree (`<repo>-caterpillar`); before it is known nothing is written.
// A write that fails is swallowed: the feed never breaks the mod. Writes of one file run in order, newest wins.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const FEED_KEEP = 40
export const FEED_LABELS = 12

export type FeedLine = { who: string; line: string; english: string; at: number }
export type LiveFeed = { mode: string; target: string | null; eaten: number; rot: number; rotLabels: string[]; held: boolean; at: number }

let root: string | null = null

/** The repo the feed lives in, from Saprel's worktree path; null clears it. */
export function setFeedRoot(worktree: string | null) {
  root = worktree ? worktree.replace(/\\/g, '/').replace(/-caterpillar$/, '') : null
}
export const feedRoot = () => root
export const feedPath = (top: string, name: 'silk' | 'live') => `${top}/.work/saprel/${name}.json`

/** The silk.json body: the last FEED_KEEP lines, each with its English. */
export function silkFeed(lines: SilkLine[], translate: (line: string) => string): { lines: FeedLine[] } {
  return { lines: lines.slice(-FEED_KEEP).map(l => ({ who: l.who, line: l.line, english: translate(l.line), at: l.at })) }
}

/** The live.json body: what Saprel is doing, the rot count and the first FEED_LABELS rot labels. */
export function liveFeed(j: Janitor, now: number): LiveFeed {
  return {
    mode: j.mode,
    target: j.target,
    eaten: j.eaten,
    rot: j.rot.length,
    rotLabels: j.rot.slice(0, FEED_LABELS),
    held: j.held === true,
    at: now,
  }
}

const latest: Record<'silk' | 'live', string | null> = { silk: null, live: null }
const chain: Record<'silk' | 'live', Promise<void>> = { silk: Promise.resolve(), live: Promise.resolve() }

/** Writes one feed file (newest body wins, writes in order); every failure is swallowed. */
export function writeFeed($: Engine, name: 'silk' | 'live', value: unknown): Promise<void> {
  const top = root
  if (!top) return Promise.resolve()
  latest[name] = `${JSON.stringify(value)}\n`
  chain[name] = chain[name].then(async () => {
    const body = latest[name]
    if (body === null) return
    latest[name] = null
    try {
      await $.fs.write(feedPath(top, name), body)
    } catch {
      // the room just reads an older feed
    }
  })
  return chain[name]
}
