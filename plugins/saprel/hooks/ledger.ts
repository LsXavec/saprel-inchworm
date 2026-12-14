import type { EngineInterface } from 'claude-code'

import type { Finding, RotKind } from '../types'
import type { Verdict as AuditVerdict } from './audit'
import { laneOf } from './lane'
import { fileOf, readForWrite, sparePath, swallowed, writeJson } from './spare'

// ─────────────────────────────────────────────────────────────────────────────
// THE ROT LEDGER (spec docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, Seams): the one record of every
// line Saprel swallowed, and the commit that first added it. The inchworm judges its flags by these rows.
// One plain file, <repo>/.work/saprel/ledger.json: { rows: LedgerRow[] }. recordSwallows is its one writer.
// Invariant: every swallowed prey, every nominated finding (recordNominations) and every (user correction, session)
// (recordCorrections) has exactly one row, with its origin commit or `unknown`.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/**
 * `eaten`: the commit that removed the line; `origin`: the one that added it. A row mined from history (`from:
 * 'history'`) also names the session that made its origin commit and that session's Forge flags, when a transcript exists.
 */
export type LedgerRow = {
  file: string
  text: string
  /** A rot kind, 'saprel damage' (a landed bite that broke a test and was reverted, land.ts), or 'lead correction'
   * (a dated LESSONS.md line, mine.ts mineCorrections). */
  kind: RotKind | 'saprel damage' | 'lead correction'
  eaten: string
  origin: string
  at: string
  /** 'nomination': a nominate-only finding (a repeat warning), never eaten: `eaten` is 'none', `origin` the commit in
   * its own repo that last touched what it names, or 'unknown'. */
  from?: 'bite' | 'history' | 'nomination' | 'correction' | 'audit'
  session?: string | null
  flags?: string[]
  /** An unrun part's verdict (audit.ts): BLIND on its swallow's row, MISSED / NOISE on a row of its own (`from: 'audit'`). */
  verdict?: AuditVerdict
}

export const ledgerPath = (worktree: string) => sparePath(worktree).replace(/spared\.json$/, 'ledger.json')

const rowsOf = (j: Record<string, unknown>): LedgerRow[] => (Array.isArray(j.rows) ? (j.rows as LedgerRow[]) : [])

/** The ledger's rows, or none when it is missing or broken (never throws). */
export async function loadLedger($: Engine, worktree: string): Promise<LedgerRow[]> {
  try {
    return rowsOf(JSON.parse(String(await $.fs.read(ledgerPath(worktree)))) as Record<string, unknown>)
  } catch {
    return []
  }
}

/** The commit that first added `text` to `file` (git's pickaxe, fixed string, oldest first), or `unknown`. */
export async function originCommit($: Engine, worktree: string, file: string, text: string): Promise<string> {
  try {
    const r = await $.process.run(['git', 'log', '--reverse', '--format=%h', `-S${text}`, '--', file], { cwd: worktree, timeoutMs: 60_000 })
    const first = r.exitCode === 0 ? r.stdout.split('\n')[0]?.trim() : ''
    return first && /^[0-9a-f]{7,40}$/.test(first) ? first : 'unknown'
  } catch {
    return 'unknown'
  }
}

const sameRow = (a: LedgerRow, b: LedgerRow) => a.eaten === b.eaten && a.file === b.file && a.text === b.text && a.kind === b.kind

/** Adds one row per prey this bite swallowed (once, however often the report comes); answers the whole ledger. */
export async function recordSwallows($: Engine, worktree: string, meal: Finding[], silkLines: string[]): Promise<LedgerRow[]> {
  const eaten = swallowed(meal, silkLines)
  const path = ledgerPath(worktree)
  if (eaten.length === 0) return loadLedger($, worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const at = new Date().toISOString()
  let added = 0
  for (const { prey, commit } of eaten) {
    const file = fileOf(prey.where)
    const fresh: LedgerRow = { file, text: prey.text, kind: prey.kind, eaten: commit, origin: 'unknown', at }
    if (rows.some(r => sameRow(r, fresh))) continue
    // a lane red's text is a suite's failure, in no file: its origin is the commit the lane ran (LW3)
    const lane = laneOf(prey)
    fresh.origin = lane ? lane.lane.replace(/-full$/, '') : await originCommit($, worktree, file, prey.text)
    rows.push(fresh)
    added++
  }
  if (added > 0) await writeJson($, path, { ...j, rows })
  return rows
}

/**
 * One row per nominated finding (the kinds Saprel only names, today repeat warnings), once however often a scan sees
 * it: the inchworm counts them as causes like any rot row. `originOf` answers the finding's origin, or 'unknown'.
 */
export async function recordNominations($: Engine, worktree: string, found: Finding[], originOf: (f: Finding) => string): Promise<LedgerRow[]> {
  const path = ledgerPath(worktree)
  if (found.length === 0) return loadLedger($, worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const at = new Date().toISOString()
  let added = 0
  for (const f of found) {
    const fresh: LedgerRow = { file: fileOf(f.where), text: f.text, kind: f.kind, eaten: 'none', origin: originOf(f) || 'unknown', at, from: 'nomination' }
    if (rows.some(r => sameRow(r, fresh))) continue
    rows.push(fresh)
    added++
  }
  if (added > 0) await writeJson($, path, { ...j, rows })
  return rows
}

/**
 * Each audited part a bite judged (audit.ts auditVerdicts), once per part and verdict: a BLIND swallow already has its
 * row from recordSwallows, which gains the verdict; MISSED and NOISE get a row of their own, eaten 'none'.
 */
export async function recordAudits(
  $: Engine,
  worktree: string,
  judged: { prey: Finding; verdict: AuditVerdict; commit: string }[],
): Promise<LedgerRow[]> {
  const path = ledgerPath(worktree)
  if (judged.length === 0) return loadLedger($, worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const at = new Date().toISOString()
  let changed = 0
  for (const { prey, verdict, commit } of judged) {
    const fresh: LedgerRow = { file: fileOf(prey.where), text: prey.text, kind: prey.kind, eaten: commit, origin: 'unknown', at, from: 'audit', verdict }
    const had = rows.find(r => sameRow(r, fresh))
    if (had?.verdict === verdict) continue
    if (had) had.verdict = verdict
    else rows.push(fresh)
    changed++
  }
  if (changed > 0) await writeJson($, path, { ...j, rows })
  return rows
}

/** One user correction matched to one session (null: none matched), with that session's flags and the line's origin commit. */
export type Correction = { text: string; origin: string; session: string | null; flags: string[] }

/** Whether a LESSONS.md line already has its correction rows (one per matched session, or one with session null). */
export const hasCorrection = (rows: LedgerRow[], text: string) => rows.some(r => r.kind === 'lead correction' && r.text === text)

/**
 * One row per (user correction, session), once each: `file` LESSONS.md, `eaten` 'none', `origin` the commit that added
 * the line or 'unknown'. Traced when written (`session`, `flags`), so the inchworm counts it like any rot row.
 */
export async function recordCorrections($: Engine, worktree: string, found: Correction[]): Promise<LedgerRow[]> {
  const path = ledgerPath(worktree)
  if (found.length === 0) return loadLedger($, worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const at = new Date().toISOString()
  let added = 0
  for (const c of found) {
    if (rows.some(r => r.kind === 'lead correction' && r.text === c.text && r.session === c.session)) continue
    rows.push({ file: 'LESSONS.md', text: c.text, kind: 'lead correction', eaten: 'none', origin: c.origin || 'unknown', at, from: 'correction', session: c.session, flags: c.flags })
    added++
  }
  if (added > 0) await writeJson($, path, { ...j, rows })
  return rows
}

/**
 * Damage his own bite caused (land.ts): a landed commit that turned a suite red, reverted. `eaten` is the revert,
 * `origin` the landed commit, so the row is his like any rot row. Once per revert.
 */
export async function recordDamage($: Engine, worktree: string, d: { file: string; text: string; eaten: string; origin: string }): Promise<LedgerRow[]> {
  const path = ledgerPath(worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const fresh: LedgerRow = { ...d, kind: 'saprel damage', at: new Date().toISOString(), from: 'bite' }
  if (rows.some(r => sameRow(r, fresh))) return rows
  rows.push(fresh)
  await writeJson($, path, { ...j, rows })
  return rows
}

/** A bite row's origin traced: the session that made its origin commit (null: none known) and that session's flags. */
export type Trace = { session: string | null; flags: string[] }

/**
 * Writes traces onto the rows not yet traced (`session` absent), keyed by their origin commit; a traced row is left
 * as it is. Read and written back at once, so a row a bite added meanwhile is kept. Answers how many rows it traced.
 */
export async function recordTraces($: Engine, worktree: string, traces: Record<string, Trace>): Promise<number> {
  const path = ledgerPath(worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  let traced = 0
  for (const r of rows) {
    const t = r.session === undefined ? traces[r.origin] : undefined
    if (!t) continue
    r.session = t.session
    r.flags = t.flags
    traced++
  }
  if (traced > 0) await writeJson($, path, { ...j, rows })
  return traced
}

/** Whether history was ever mined into this ledger (a broken or missing ledger: no). */
export async function wasMined($: Engine, worktree: string): Promise<boolean> {
  try {
    return typeof (JSON.parse(String(await $.fs.read(ledgerPath(worktree)))) as { mined?: unknown }).mined === 'string'
  } catch {
    return false
  }
}

/** Adds the rows history mining found (once each, the same rule as a bite's) and stamps the ledger as mined. */
export async function recordMined($: Engine, worktree: string, mined: LedgerRow[]): Promise<LedgerRow[]> {
  const path = ledgerPath(worktree)
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  for (const m of mined) if (!rows.some(r => sameRow(r, m))) rows.push({ ...m, from: 'history' })
  await writeJson($, path, { ...j, rows, mined: new Date().toISOString() })
  return rows
}
