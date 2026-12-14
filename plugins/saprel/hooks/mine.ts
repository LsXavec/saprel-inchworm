import type { EngineInterface } from 'claude-code'

import type { RotKind } from '../types'
import type { Correction, LedgerRow, Trace } from './ledger'
import { hasCorrection, loadLedger, recordCorrections, recordMined, recordTraces, wasMined } from './ledger'
import { commitSessions, commitTimes, sessionFlags, sessionOf, timeOf } from './origin'
import { NOT_SCANNED, ROT_GREPS, rotKindOf, STALE_DAYS } from './rot'
import { mainOf } from './spare'
import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY MINING (spec docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, WS2): the rot this repo's history
// already ate. A line whose text shows rot (rot.ts), added in one commit and removed in a later one, in the same
// file, is a ledger row: origin = the adding commit, eaten = the removing one; then the origin's session and that
// session's Forge flags (origin.ts). A marker counts only if it lived STALE_DAYS (sooner, it was finished, not rotted).
// The ledger owns the write (ledger.ts recordMined).
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/** One line added and later removed: its commits and their times (epoch seconds). */
export type Mined = { file: string; text: string; kind: RotKind; origin: string; eaten: string; bornAt: number; diedAt: number }

/** The start of each commit in the miner's `git log` output: `@@C <sha> <committer time>`. */
const HEAD = /^@@C ([0-9a-f]{7,40}) (\d+)$/
/** git's header path without its quotes, and, for a `---`/`+++` line, its `a/` or `b/` prefix (rename lines have none). */
const unquote = (p: string) => p.replace(/^"(.*)"$/, '$1')
const pathOf = (p: string) => unquote(p).replace(/^[ab]\//, '')

/** The git log the miner reads: oldest first, zero context, only file diffs a rot pattern touches. */
export const mineArgs = (): string[] => [
  'log', '--all', '--reverse', '-p', '--unified=0', '--no-color', '--format=@@C %H %ct',
  `-G${ROT_GREPS.map(g => g.pattern).join('|')}`, '--', '.', ...NOT_SCANNED,
]

/** Reads the miner's git log: every rot line added in one commit and removed in a later one (same file, renames followed). */
export function parseHistory(log: string): Mined[] {
  const open = new Map<string, { origin: string; bornAt: number }>()
  const key = (file: string, text: string) => `${file}\0${text}`
  const out: Mined[] = []
  let sha = ''
  let at = 0
  let file = ''
  let inHeader = false
  let added: string[] = []
  let removed: string[] = []

  const flush = () => {
    if (!file) return
    const stays = (t: string, other: string[]) => other.includes(t) // moved or re-indented within the commit: not added, not removed
    for (const t of removed)
      if (!stays(t, added)) {
        const born = open.get(key(file, t))
        if (!born) continue
        open.delete(key(file, t))
        const kind = rotKindOf(t)!
        if (kind === 'stale marker' && at - born.bornAt < STALE_DAYS * 86_400) continue
        out.push({ file, text: t, kind, origin: born.origin, eaten: sha, bornAt: born.bornAt, diedAt: at })
      }
    for (const t of added) if (!stays(t, removed) && !open.has(key(file, t))) open.set(key(file, t), { origin: sha, bornAt: at })
    added = []
    removed = []
  }

  for (const line of log.split(/\r?\n/)) {
    const h = HEAD.exec(line)
    if (h) {
      flush()
      file = ''
      ;[sha, at] = [h[1]!, Number(h[2])]
      continue
    }
    if (line.startsWith('diff --git ')) {
      flush()
      file = ''
      inHeader = true
      continue
    }
    if (inHeader) {
      if (line.startsWith('rename from ')) file = unquote(line.slice(12))
      else if (line.startsWith('rename to ')) {
        const to = unquote(line.slice(10))
        for (const [k, v] of [...open]) if (k.startsWith(`${file}\0`)) (open.delete(k), open.set(key(to, k.slice(file.length + 1)), v))
        file = to
      } else if (line.startsWith('--- ') && line !== '--- /dev/null') file = pathOf(line.slice(4))
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null') file = pathOf(line.slice(4))
      else if (line.startsWith('@@ ')) inHeader = false
      continue
    }
    if (line.startsWith('@@ ')) continue
    const body = line.slice(1)
    if (!rotKindOf(body)) continue
    const text = body.trim().slice(0, 120)
    if (line.startsWith('+')) added.push(text)
    else if (line.startsWith('-')) removed.push(text)
  }
  flush()
  return out
}

/** History's eaten rot as ledger rows, each with its origin's session and that session's flags (one flag-now per session). */
export async function mineHistory($: Engine, worktree: string): Promise<LedgerRow[]> {
  let log = ''
  try {
    const r = await $.process.run(['git', ...mineArgs()], { cwd: worktree, timeoutMs: 5 * 60_000 })
    if (r.exitCode !== 0) return []
    log = r.stdout
  } catch {
    return []
  }
  const mined = parseHistory(log)
  if (mined.length === 0) return []
  const bornAt = new Map(mined.map(m => [m.origin, m.bornAt]))
  const traces = await traceOrigins($, worktree, [...bornAt.keys()], bornAt)
  return mined.map(m => {
    const t = traces[m.origin]
    return {
      file: m.file,
      text: m.text,
      kind: m.kind,
      eaten: m.eaten.slice(0, 7),
      origin: m.origin.slice(0, 7),
      at: new Date(m.diedAt * 1000).toISOString(),
      from: 'history' as const,
      // A failed lookup leaves the row untraced (no `session`): traceBites tries it again at the next settle.
      ...(t ? { session: t.session, flags: t.flags } : {}),
    }
  })
}

/**
 * Origin commits -> the session that made each and that session's flags, asked of the main repo (Saprel's worktree
 * has no transcripts). One transcript scan and one flag-now per session. An origin whose lookup failed (scan, git or
 * flag-now) gets no entry, so its rows stay untraced and are retried; `session: null` only when a lookup that worked
 * found no session, or the origin is `unknown`. `when` gives an origin's time when git has none.
 */
async function traceOrigins($: Engine, worktree: string, origins: string[], when: Map<string, number> = new Map()): Promise<Record<string, Trace>> {
  const traces: Record<string, Trace> = {}
  const known = origins.filter(o => o !== 'unknown')
  if (known.length < origins.length) traces.unknown = { session: null, flags: [] }
  if (known.length === 0) return traces
  const main = mainOf(worktree)
  const [sessions, times] = await Promise.all([commitSessions($, main), commitTimes($, main)])
  if (sessions === null || times === null) return traces
  const flagsOf = new Map<string, string[] | null>()
  for (const o of known) {
    const session = sessionOf(o, sessions, timeOf(o, times) ?? when.get(o))
    if (session === null) {
      traces[o] = { session: null, flags: [] }
      continue
    }
    if (!flagsOf.has(session)) {
      const s = sessions.find(x => x.session === session)!
      flagsOf.set(session, await sessionFlags($, main, s.file ?? `${session}.jsonl`))
    }
    const flags = flagsOf.get(session)
    if (flags) traces[o] = { session, flags }
  }
  return traces
}

/**
 * Loop step 3 for a bite's rows: each row not yet traced (no `session`; never his own damage) gets the session that
 * made its origin commit and that session's flags, as history rows do (traceOrigins). The ledger owns the write
 * (recordTraces); a row whose lookup failed stays untraced for the next settle.
 */
export async function traceBites($: Engine, worktree: string): Promise<number> {
  // a nomination's origin is a commit in the repo its warning names (the server's), not this one
  const rows = (await loadLedger($, worktree)).filter(r => r.session === undefined && r.kind !== 'saprel damage' && r.from !== 'nomination')
  if (rows.length === 0) return 0
  return recordTraces($, worktree, await traceOrigins($, worktree, [...new Set(rows.map(r => r.origin))]))
}

// ─────────────────────────────────────────────────────────────────────────────
// LEAD CORRECTIONS (spec 2026-12-06-everydev-integrations.md S3b): each dated LESSONS.md line is a ledger row per
// session it is matched to (lead-corrections.js: the session that wrote it, else those naming its part that day),
// with that session's flags, so a flag can reach the inchworm's 2-session bar from corrections too.
// ─────────────────────────────────────────────────────────────────────────────

/** The script that matches each dated LESSONS.md line to sessions: [{ line, date, parts, sessions: [{ session, file }] }]. */
export const LEAD_CORRECTIONS = 'hub-tools/wormtrial/lead-corrections.js'
/** The git log that dates each LESSONS.md line: oldest first, zero context. */
export const lessonLogArgs = (): string[] => ['log', '--reverse', '--format=@@C %h', '-p', '--unified=0', '--no-color', '--', 'LESSONS.md']

/** Each added lesson line (trimmed) -> the commit that first added it, from lessonLogArgs' output. */
export function lessonOrigins(log: string): Map<string, string> {
  const out = new Map<string, string>()
  let sha = ''
  for (const line of log.split('\n')) {
    const head = /^@@C ([0-9a-f]{7,40})\s*$/.exec(line)
    if (head) sha = head[1]!
    else if (sha && line.startsWith('+- ') && !out.has(line.slice(1).trim())) out.set(line.slice(1).trim(), sha)
  }
  return out
}

type Matched = { line: string; sessions: { session: string; file?: string }[] }

/**
 * user corrections not yet in the ledger become rows (ledger.ts recordCorrections). A line whose session's flag-now
 * failed is left out, so the next start retries it; a line no session matched is one row with session null (final).
 * Answers the rows added. Run in the main repo: transcripts and LESSONS.md are there, not in Saprel's worktree.
 */
async function stdoutIn($: Engine, cwd: string, argv: string[]): Promise<string | null> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 10 * 60_000 })
    return r.exitCode === 0 ? r.stdout : null
  } catch {
    return null
  }
}

export async function mineCorrections($: Engine, worktree: string): Promise<number> {
  const main = mainOf(worktree)
  const out = await stdoutIn($, main, ['node', toolPath($, main, LEAD_CORRECTIONS), main])
  if (out === null) return 0
  let matched: Matched[]
  try {
    matched = JSON.parse(out) as Matched[]
    if (!Array.isArray(matched)) return 0
  } catch {
    return 0
  }
  const have = await loadLedger($, worktree)
  const fresh = matched.filter(m => !hasCorrection(have, m.line))
  if (fresh.length === 0) return 0
  const origins = lessonOrigins((await stdoutIn($, main, ['git', ...lessonLogArgs()])) ?? '')
  const flagsOf = new Map<string, string[] | null>()
  const found: Correction[] = []
  for (const m of fresh) {
    const origin = origins.get(m.line) ?? 'unknown'
    if (m.sessions.length === 0) {
      found.push({ text: m.line, origin, session: null, flags: [] })
      continue
    }
    const rows: Correction[] = []
    for (const s of m.sessions) {
      if (!flagsOf.has(s.session)) flagsOf.set(s.session, await sessionFlags($, main, s.file ?? `${s.session}.jsonl`))
      const flags = flagsOf.get(s.session)
      if (!flags) break
      rows.push({ text: m.line, origin, session: s.session, flags })
    }
    if (rows.length === m.sessions.length) found.push(...rows)
  }
  const before = (await loadLedger($, worktree)).length
  return (await recordCorrections($, worktree, found)).length - before
}

/** Mines history into the ledger once (a ledger stamped `mined` is left alone); answers the rows it added. */
export async function mineOnce($: Engine, worktree: string): Promise<LedgerRow[]> {
  try {
    if (await wasMined($, worktree)) return []
    const rows = await mineHistory($, worktree)
    await recordMined($, worktree, rows)
    return rows
  } catch (error) {
    $.ui.log(`caterpillar: history mining failed: ${String(error)}`, { to: 'debug' })
    return []
  }
}
