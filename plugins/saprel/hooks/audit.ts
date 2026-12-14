import type { EngineInterface } from 'claude-code'

import type { Finding } from '../types'
import { judged, mainOf, writeJson } from './spare'
import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// SAPREL AUDITS PARTS (spec docs/superpowers/specs/2026-12-08-saprel-sight.md, plan saprel-sight SS4).
// Each janitor cycle asks his sight (hub-tools/sight/part-runs.js) whether every plan part marked done since the last
// cycle ran in a session. A part with `runs 0` is prey of kind 'unrun part'; the bite's verdict decides what follows:
//   MISSED  no session worked on it: a line in the handoff's open items (SLEEP MISSED)
//   BLIND   a session did, and his own sight missed it: he fixes hub-tools/sight (bite, land, revert as for any rot)
//   NOISE   not a real part run (a plan record, a part done by hand): spared (SLEEP NOISE)
// One owner for the record: <repo>/.work/saprel/audit.json { since, parts: { "<plan>/<part>": Audited } }.
// Invariants (tests/audit.test.ts): a part is audited once; only an open part with runs 0 is a finding; a BLIND part is
// looked at again once HEAD moves, and leaves the findings when the sight counts it.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const PLANS_DIR = 'hub-tools/stage/plain'
export const PART_RUNS_JS = 'hub-tools/sight/part-runs.js'
export const HANDOFF_MD = 'docs/superpowers/stage/HANDOFF.md'
export type Verdict = 'MISSED' | 'BLIND' | 'NOISE'
export const AUDIT_VERDICTS: Verdict[] = ['MISSED', 'BLIND', 'NOISE']

/** One audited part: its runs as the sight counted them (null: the sight failed on it, `tries` times in a row), its row's
 * line in the plan file. */
export type Audited = { runs: number | null; line: number; done: string; at: string; verdict?: Verdict; head?: string; tries?: number }
/** Cycles that ask about a part the sight failed on; past them the part is prey `runs ?` (his own sight is broken on it). */
export const SIGHT_TRIES = 3
export type AuditStore = { since: string; parts: Record<string, Audited> }
/** A plan part marked done, with its row's line in the plan file (1-based). */
export type DonePart = { plan: string; part: string; done: string; line: number }

export const auditPath = (worktree: string) => `${mainOf(worktree)}/.work/saprel/audit.json`
export const keyOf = (plan: string, part: string) => `${plan}/${part}`

/** The done parts of one plan file, each with the line its row starts on; a file that will not parse has none. */
export function doneParts(plan: string, text: string): DonePart[] {
  let j: { parts?: { id?: unknown; status?: unknown; done?: unknown }[] }
  try {
    j = JSON.parse(text) as typeof j
  } catch {
    return []
  }
  const lines = text.split(/\r?\n/)
  return (Array.isArray(j.parts) ? j.parts : []).flatMap(p => {
    if (p.status !== 'done' || typeof p.id !== 'string' || typeof p.done !== 'string') return []
    const idRe = new RegExp(`"id"\\s*:\\s*"${p.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`)
    const i = lines.findIndex(l => idRe.test(l))
    return [{ plan, part: p.id, done: p.done, line: i + 1 || 1 }]
  })
}

/** The parts to ask the sight about this cycle: done since the audit began and never audited, then parts the sight failed
 * on (under SIGHT_TRIES tries), then BLIND parts not yet counted whose HEAD has moved since they were last looked at (his
 * fix may have landed). */
export function toAudit(store: AuditStore, done: DonePart[], head: string): DonePart[] {
  const since = Date.parse(store.since)
  const fresh = done.filter(d => !(keyOf(d.plan, d.part) in store.parts) && Date.parse(d.done) >= since)
  const again = done.filter(d => {
    const a = store.parts[keyOf(d.plan, d.part)]
    if (!a) return false
    if (a.verdict === 'BLIND') return (a.runs === 0 || a.runs === null) && a.head !== head
    return a.verdict === undefined && a.runs === null && (a.tries ?? 1) < SIGHT_TRIES
  })
  return [...fresh, ...again]
}

/** The run count on part-runs.js's first line (`<plan>/<part>: window .., runs N`), or null when it has none. */
export function runsOf(out: string): number | null {
  const m = /^\S+: window .*, runs (\d+)\s*$/m.exec(out)
  return m ? Number(m[1]) : null
}

/** The open audits as prey: a part at runs 0 (or failed by the sight SIGHT_TRIES times) with no verdict, or BLIND and
 * still unseen by the sight. */
export function auditFindings(store: AuditStore): Finding[] {
  return Object.entries(store.parts).flatMap(([key, a]): Finding[] => {
    if (a.verdict !== undefined && a.verdict !== 'BLIND') return []
    const failed = a.runs === null && (a.verdict === 'BLIND' || (a.tries ?? 1) >= SIGHT_TRIES)
    if (a.runs !== 0 && !failed) return []
    const plan = key.slice(0, key.lastIndexOf('/'))
    return [
      {
        kind: 'unrun part',
        where: `${PLANS_DIR}/${plan}.json:${a.line}`,
        text: `${key} runs ${failed ? '?' : '0'}`,
        why: failed
          ? `marked done ${a.done}, and the sight (${PART_RUNS_JS}) failed on it ${a.tries ?? 1} times`
          : `marked done ${a.done}, but the sight (${PART_RUNS_JS}) finds no session in its window that worked on it or ran its gate`,
      },
    ]
  })
}

/** The part an unrun-part prey names (its text without ` runs 0` / ` runs ?`). */
export const preyKey = (text: string) => text.replace(/ runs [0?]$/, '')

/** The record; `ok` false when it is missing or will not parse, with a fresh record that starts now (never throws). */
export async function readAudit($: Engine, worktree: string): Promise<{ store: AuditStore; ok: boolean }> {
  try {
    const j = JSON.parse(String(await $.fs.read(auditPath(worktree)))) as Partial<AuditStore>
    if (typeof j.since === 'string' && j.parts && typeof j.parts === 'object') return { store: { since: j.since, parts: j.parts }, ok: true }
  } catch {
    // first cycle, or a record cut short: start a fresh one
  }
  return { store: { since: new Date().toISOString(), parts: {} }, ok: false }
}

/** The record, or a fresh one that starts now when it is missing or broken (never throws). */
export async function loadAudit($: Engine, worktree: string): Promise<AuditStore> {
  return (await readAudit($, worktree)).store
}

let auditing = false

/**
 * One audit cycle over the live repo: asks the sight about each part toAudit names and records the answer. Answers the
 * record. One cycle at a time; a cycle already going answers the record as it stands.
 */
export async function auditParts($: Engine, worktree: string, live: string): Promise<AuditStore> {
  const { store, ok } = await readAudit($, worktree)
  if (auditing) return store
  auditing = true
  try {
    const listed = await $.process.run(['git', 'ls-files', '-co', '--exclude-standard', '--', `${PLANS_DIR}/*.json`], { cwd: live, timeoutMs: 60_000 })
    const files = listed.exitCode === 0 ? listed.stdout.split('\n').map(s => s.trim()).filter(Boolean) : []
    const done: DonePart[] = []
    for (const f of files) {
      try {
        done.push(...doneParts(f.replace(/^.*\//, '').replace(/\.json$/, ''), String(await $.fs.read(`${live}/${f}`))))
      } catch {
        // a plan file that vanished between the listing and the read
      }
    }
    const headRun = await $.process.run(['git', 'rev-parse', 'HEAD'], { cwd: live, timeoutMs: 60_000 })
    const head = headRun.exitCode === 0 ? headRun.stdout.trim() : ''
    const asks = toAudit(store, done, head)
    if (asks.length === 0) {
      if (!ok) await writeJson($, auditPath(worktree), store)
      return store
    }
    const at = new Date().toISOString()
    const answers: [string, number | null, DonePart][] = []
    for (const d of asks) {
      const r = await $.process
        .run(['node', toolPath($, '', PART_RUNS_JS), live, d.plan, d.part], { cwd: live, timeoutMs: 120_000 })
        .catch(() => ({ exitCode: -1, stdout: '', stderr: '' }))
      answers.push([keyOf(d.plan, d.part), r.exitCode === 0 ? runsOf(r.stdout) : null, d])
    }
    // Into the record as it is now: a bite may have settled a verdict while the sight ran, and that verdict stays.
    const now = await readAudit($, worktree)
    const out = now.ok ? now.store : store
    for (const [key, runs, d] of answers) {
      const had = out.parts[key] ?? store.parts[key]
      if (runs === null && typeof had?.runs === 'number') {
        // a failed re-ask of a BLIND part: it keeps its count, and is asked again when HEAD next moves
        out.parts[key] = { ...had, at, head }
        continue
      }
      const tries = runs === null ? (had?.tries ?? 0) + 1 : undefined
      out.parts[key] = { ...had, runs, line: d.line, done: d.done, at, head, ...(tries ? { tries } : {}) }
      if (!tries) delete out.parts[key]!.tries
    }
    await writeJson($, auditPath(worktree), out)
    return out
  } finally {
    auditing = false
  }
}

/** Each audited prey this bite judged, with its verdict: SWALLOW is BLIND (he fixed his sight), SLEEP MISSED / NOISE. */
export function auditVerdicts(meal: Finding[], silkLines: string[]): { prey: Finding; verdict: Verdict; commit: string }[] {
  return judged(meal, silkLines).flatMap(({ prey, end, code, word }) => {
    if (prey.kind !== 'unrun part') return []
    if (end === 'SWALLOW') return [{ prey, verdict: 'BLIND' as const, commit: word }]
    return code === 'MISSED' || code === 'NOISE' ? [{ prey, verdict: code, commit: 'none' }] : []
  })
}

/** The handoff's open-item line for a MISSED part. */
export const missedLine = (key: string) => `- Saprel MISSED: ${key} is marked done with no run in its window (rerun its gate or say why).`

/** The handoff with a MISSED part's line under "## Still open" (the section made when missing); unchanged when the
 * part is already named there. */
export function withMissed(handoff: string, key: string): string {
  if (handoff.includes(`MISSED: ${key} `)) return handoff
  const eol = handoff.includes('\r\n') ? '\r\n' : '\n'
  const lines = handoff.split(/\r?\n/)
  const at = lines.findIndex(l => /^##\s+Still open\b/.test(l))
  if (at < 0) return `${handoff.replace(/\s*$/, '')}${eol}${eol}## Still open${eol}${missedLine(key)}${eol}`
  let end = at + 1
  while (end < lines.length && !/^#/.test(lines[end]!) && lines[end]!.trim() !== '') end++
  lines.splice(end, 0, missedLine(key))
  return lines.join(eol)
}

/** A bite's audit verdicts into the record (each part's verdict), and every MISSED part into the live handoff's open items. */
export async function settleAudits($: Engine, worktree: string, live: string, meal: Finding[], silkLines: string[]): Promise<number> {
  const judgedNow = auditVerdicts(meal, silkLines)
  if (judgedNow.length === 0) return 0
  // A record that will not parse is replaced by a fresh one here: a throw would skip the ledger and learn after this.
  const disk = (await readAudit($, worktree)).store
  const parts = disk.parts
  for (const { prey, verdict } of judgedNow) {
    const key = preyKey(prey.text)
    const a = parts[key]
    if (a) parts[key] = { ...a, verdict }
    if (verdict !== 'MISSED') continue
    const path = `${live}/${HANDOFF_MD}`
    try {
      const before = String(await $.fs.read(path))
      const after = withMissed(before, key)
      if (after !== before) await $.fs.write(path, after)
    } catch {
      // no handoff in this repo: the record and the ledger still carry the verdict
    }
  }
  await writeJson($, auditPath(worktree), { ...disk, parts })
  return judgedNow.length
}
