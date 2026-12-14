import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Finding, Tend } from '../types'
import { leadOwned, NOMINATE_ONLY } from './rot'

// ─────────────────────────────────────────────────────────────────────────────
// THE INCHWORM TENDS (spec docs/superpowers/specs/2026-12-08-inchworm-tends.md, Seams).
// Saprel eats deletable rot; what he only nominates (NOMINATE_ONLY: unmeasured knobs, repeat warnings) the inchworm
// measures and fixes, one item at a time, only while Saprel rests with nothing edible, never while a bite runs.
// This file holds the seams: who works when, what may be tended next, and the user's hold.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/** An UNSIZED item waits this long before it is tended again, unless the data it needs appears sooner (spec "Verdicts"). */
export const UNSIZED_RETRY_DAYS = 7
const DAY_MS = 86_400_000

/**
 * One UNSIZED verdict: the finding's tendKey, the file whose data would size it (repo-relative or `.work/...`), when,
 * and the need's length then (-1: missing). It "appears" once it is non-empty and its length changed (wormtend.ts).
 */
export type Unsized = { key: string; need: string; at: number; size?: number }

/**
 * A finding's name across scans: its file and its text, not its line (a knob moves when code above it changes) nor a
 * warning's `logs/<plugin>:<n>` (n renumbers when another warning of that plugin goes).
 */
export function tendKey(f: Finding): string {
  const cut = f.where.lastIndexOf(':')
  return `${cut > 0 ? f.where.slice(0, cut) : f.where}|${f.text.trim()}`
}

/** What the inchworm does with the next item: tend it (an agent measures), or queue it (a user-owned file). */
export type TendPick = { action: 'tend' | 'queue'; finding: Finding }

/** Hook code, hook wiring and settings: the user's, like CLAUDE.md and the skill (lsx-workflow section 1). */
export const HOOKS_DIR = 'hub-tools/hooks/'
const SETTINGS_RE = /^\.claude\/settings[^/]*\.json$/

/** A tended knob in one of the user's files becomes a queue row (QUEUED), never a landed edit. */
export function tendLeadOwned(where: string): boolean {
  const p = where.slice(0, where.lastIndexOf(':') > 0 ? where.lastIndexOf(':') : where.length).replace(/\\/g, '/')
  return leadOwned(`${p}:0`) || p.startsWith(HOOKS_DIR) || SETTINGS_RE.test(p)
}

/**
 * The next item to tend, or null: only nominate-only kinds, in the scan's order, one at a time; an item already
 * tended (its tendKey in `tried`) is skipped; an UNSIZED one waits until `exists(need)` or UNSIZED_RETRY_DAYS pass.
 */
export function nextTend(
  found: Finding[],
  tried: string[],
  unsized: Unsized[],
  now: number = Date.now(),
  exists: (path: string) => boolean = () => false,
): TendPick | null {
  const parked = new Map(unsized.map(u => [u.key, u]))
  for (const f of found) {
    const key = tendKey(f)
    if (!NOMINATE_ONLY.includes(f.kind) || tried.includes(key)) continue
    const u = parked.get(key)
    if (u && now - u.at < UNSIZED_RETRY_DAYS * DAY_MS && !exists(u.need)) continue
    return { action: tendLeadOwned(f.where) ? 'queue' : 'tend', finding: f }
  }
  return null
}

/** What both workers look at before starting: the user's holds, what runs now, and how much Saprel can still eat. */
export type Turn = { tendHeld: boolean; biting: boolean; tending: boolean; edible: number }

/** '' when the inchworm may start a tend now, else why not. Saprel always goes first: new edible rot wins the turn. */
export function mayTend(t: Turn): string {
  if (t.tendHeld) return 'the user holds the inchworm'
  if (t.tending) return 'a tend already runs'
  if (t.biting) return 'Saprel is biting'
  if (t.edible > 0) return `Saprel has ${t.edible} rot to eat first`
  return ''
}

/** '' when Saprel may start a bite now (as far as the inchworm is concerned), else why not. */
export function mayBite(t: Pick<Turn, 'tending'>): string {
  return t.tending ? 'the inchworm is tending' : ''
}

/** A tend that never reports is given up on after this long (Saprel's STUCK_MS). */
export const TEND_STUCK_MS = 30 * 60_000

export const EMPTY_TEND: Tend = { held: false, agentId: null, where: null, startedAt: 0 }
const tend = atom({ plugin: 'saprel', key: 'tend' } as const, EMPTY_TEND, { shape: 'tend-1' })

export async function readTend($: Engine): Promise<Tend> {
  return read($, tend)
}

export async function patchTend($: Engine, p: Partial<Tend>): Promise<void> {
  await update($, tend, s => ({ ...s, ...p }))
}

/** True while a tend runs (and is not stuck): Saprel's bite() waits for it. */
export async function tendRunning($: Engine, now: number = Date.now()): Promise<boolean> {
  const t = await read($, tend)
  return t.agentId !== null && now - t.startedAt < TEND_STUCK_MS
}

/** `/inchworm hold` and `/inchworm release`: the user's switch over tending (drafting and measuring go on). */
export async function setTendHeld($: Engine, held: boolean): Promise<string> {
  await patchTend($, { held })
  return held
    ? 'The inchworm is held: it tends nothing (no agent starts). It still measures, listens and drafts.'
    : "The inchworm is released: when Saprel has nothing left to eat, it tends what he only nominates, one item at a time."
}

export { tend as tendAtom }
