import type { EngineInterface } from 'claude-code'

import type { Finding } from '../types'
import type { SuiteEntry } from './rot'
import { SUITES_JSON } from './rot'
// ─────────────────────────────────────────────────────────────────────────────
// LANE (plan lane-worms LW1, user 2026-12-14): a red test-lane run is rot Saprel eats. This module is the one adapter
// between hub-tools/testlane (which owns runs and results) and the janitor: it reads `testlane.py results`, never the
// queue. A run is named by its job (testlane job_name: <sha12>, or <sha12>-full for a --full run). The standing red
// is the newest unacked one no later green covers (a full green covers any red, a quick green only a quick red); it
// gives one finding per failed suite, at that suite's test file, its text the suite's log. A red is acked when its
// fix lands green: a later covering green of a commit that contains the red one (whoever fixed it, whatever suites
// it failed). Silk: LANE GREEN <job> / LANE RED <job> <n>, once per result.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

const PY = 'python'
export const TESTLANE_PY = 'hub-tools/testlane/testlane.py'
/** Where testall in a lane worktree (.work/testlane/wt/<job>) points its per-suite logs, and where they are. */
const WT_LOGS = '../../logs/'
const LOGS = '.work/testlane/logs/'
/** How much of a failed suite's log the bite brief carries. */
const TAIL_LINES = 12
const TAIL_CHARS = 1200

export type LaneResult = {
  commit: string
  label?: string
  status: 'pass' | 'fail' | 'error'
  full?: boolean
  failed?: string[]
  lines?: string[]
  summary?: string
  acked?: boolean
  finished?: string
}

export const shortSha = (commit: string) => commit.slice(0, 12)

/** A run's name, as testlane names its job: <sha12>, or <sha12>-full for a --full run of the same commit. */
export const jobKey = (r: LaneResult) => shortSha(r.commit) + (r.full ? '-full' : '')

/** What `testlane.py ack` takes to ack this run alone (a bare sha would ack the commit's quick and full runs). */
export const ackArg = (r: LaneResult) => (r.full ? jobKey(r) : `${jobKey(r)}-quick`)

/** A later green covers a red when it ran at least the red's suites: a full green any red, a quick one a quick red. */
export const covers = (green: LaneResult, red: LaneResult) => green.status === 'pass' && (green.full === true || !red.full)

/** The repo file a suite's command runs (the first relative path with an extension), else the test list itself. */
export function testFileOf(s: SuiteEntry | undefined): string {
  const f = s?.command.map(a => a.replace(/\\/g, '/')).find(a => /^[\w.-]+(\/[\w.-]+)+\.\w+$/.test(a) && !a.startsWith('../'))
  return f ?? SUITES_JSON
}

/** A failed suite's log, repo-relative, from its `FAIL <suite>: ..., log <path>` line; '' when the line has none. */
export function suiteLog(lines: string[], suite: string): string {
  const line = lines.find(l => l.startsWith(`FAIL ${suite}:`)) ?? ''
  const m = /, log (\S+)\s*$/.exec(line)
  if (!m) return ''
  const p = m[1]!.replace(/\\/g, '/')
  return p.startsWith(WT_LOGS) ? LOGS + p.slice(WT_LOGS.length) : p
}

/** The red that stands: the newest unacked one no later green covers (an error says nothing about the code). */
export function standing(results: LaneResult[]): LaneResult | null {
  for (let i = results.length - 1; i >= 0; i--) {
    const r = results[i]!
    if (r.status === 'fail' && !r.acked && !results.slice(i + 1).some(g => covers(g, r))) return r
  }
  return null
}

/** The standing red's findings, one per failed suite; none when no red stands. */
export function laneFindings(results: LaneResult[], manifestText: string | null, tails: Record<string, string> = {}): Finding[] {
  const r = standing(results)
  if (!r) return []
  let suites: SuiteEntry[] = []
  try {
    suites = manifestText ? (JSON.parse(manifestText).suites ?? []) : []
  } catch {
    suites = []
  }
  const sha = jobKey(r)
  return (r.failed ?? []).map(suite => {
    const log = suiteLog(r.lines ?? [], suite)
    const tail = tails[suite] ? `; log tail: ${tails[suite]}` : ''
    return {
      kind: 'lane',
      where: `${testFileOf(suites.find(s => s.name === suite))}:1`,
      text: `${suite} red at ${sha}: log ${log || '(none)'}`,
      why: `the test lane ran commit ${shortSha(r.commit)}${r.full ? ' (full run)' : ''}${r.label ? ` (${r.label})` : ''} and suite ${suite} failed${tail}`.slice(0, TAIL_CHARS + 200),
    }
  })
}

const LANE_TEXT = /^(\S+) red at ([0-9a-f]{4,40}(?:-full)?):/

/** The lane run (job name) and suite a lane finding answers, or null for any other finding. */
export function laneOf(f: Finding): { lane: string; suite: string } | null {
  if (f.kind !== 'lane') return null
  const m = LANE_TEXT.exec(f.text)
  return m ? { suite: m[1]!, lane: m[2]! } : null
}

/** What a tried finding is remembered by: its place, and for a lane finding the run too (a later red there is new). */
export function triedKey(f: Finding): string {
  const l = laneOf(f)
  return l ? `${f.where}@${l.lane}` : f.where
}

/** The Silk lines for unacked results not yet said: LANE GREEN <job> / LANE RED <job> <n>. */
export function laneLines(results: LaneResult[], said: string[]): string[] {
  return results
    .filter(r => !r.acked && (r.status === 'pass' || r.status === 'fail') && !said.includes(jobKey(r)))
    .map(r => (r.status === 'pass' ? `LANE GREEN ${jobKey(r)}` : `LANE RED ${jobKey(r)} ${(r.failed ?? []).length}`))
}

/**
 * The said list after saying `lines`: only runs still in the lane's answer (it holds every unacked one, so a run
 * dropped from it is acked and never said again); bounded by the lane, never by a count that forgets a waiting red.
 */
export function keptSaid(said: string[], lines: string[], results: LaneResult[]): string[] {
  const live = new Set(results.map(jobKey))
  return [...new Set([...said, ...lines.map(l => l.split(' ')[2]!)])].filter(k => live.has(k))
}

// ─── LW2: the bite at the part's model and effort ────────────────────────────────────────────────────────────────
/** What a lane bite runs at: the plan part that made the red commit, else this session's default (opus, medium). */
export type BiteSpec = { model: string; effort: 'low' | 'medium' | 'high'; from: string }
export const LANE_DEFAULT: BiteSpec = { model: 'opus', effort: 'medium', from: 'session default' }
const EFFORTS = ['low', 'medium', 'high'] as const
const MODELS = ['opus', 'sonnet', 'haiku']
/** A lane label names its part as "<plan> <part>" (the skill's `testlane.py enqueue --label "<plan> <part>"`). */
const PART_LABEL = /^([\w.-]+) ([A-Z]+\d+)\b/

/** The plan file a lane label names, repo-relative, and its part id; null when the label names none. */
export function partOfLabel(label: string | undefined): { plan: string; part: string; file: string } | null {
  const m = PART_LABEL.exec(label ?? '')
  return m ? { plan: m[1]!, part: m[2]!, file: `hub-tools/stage/plain/${m[1]}.json` } : null
}

/**
 * The spec of a bite on a red run: its part's `model` and `effort` from the plan text, each kept only when it is one
 * a bite may take (xhigh and max are the user's word, so they fall back to the default), else the session default.
 */
export function biteSpec(label: string | undefined, planText: string | null): BiteSpec {
  const at = partOfLabel(label)
  if (!at || !planText) return LANE_DEFAULT
  let part: { model?: unknown; effort?: unknown } | undefined
  try {
    part = ((JSON.parse(planText) as { parts?: { id?: string }[] }).parts ?? []).find(p => p.id === at.part)
  } catch {
    return LANE_DEFAULT
  }
  if (!part) return LANE_DEFAULT
  const model = typeof part.model === 'string' && MODELS.includes(part.model) ? part.model : LANE_DEFAULT.model
  const effort = EFFORTS.find(e => e === part!.effort) ?? LANE_DEFAULT.effort
  return { model, effort, from: `${at.plan} ${at.part}` }
}

/** The agent a lane bite spawns: the per-effort Saprel (.claude/agents/saprel-<effort>.md pins it; spawn drops effort). */
export const laneAgent = (s: BiteSpec) => ({ subagentType: `saprel-${s.effort}`, model: s.model })

/** The spec for a bite on lane run `lane` (a job name): its result's label, its plan file read from `root`. */
export async function laneSpec($: Engine, root: string, results: LaneResult[], lane: string): Promise<BiteSpec> {
  const label = results.find(r => jobKey(r) === lane)?.label
  const at = partOfLabel(label)
  let text: string | null = null
  if (at) {
    try {
      text = String(await $.fs.read(`${root}/${at.file}`))
    } catch {
      text = null
    }
  }
  return biteSpec(label, text)
}

async function sh($: Engine, cwd: string, argv: string[]) {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 60_000 })
    return { ok: r.exitCode === 0, out: r.stdout.trim() }
  } catch {
    return { ok: false, out: '' }
  }
}

/** The lane's recent results (testlane.py results), oldest first; [] when the lane has none or cannot answer. */
export async function readLane($: Engine, root: string): Promise<LaneResult[]> {
  const r = await sh($, root, [PY, '-I', `${root}/${TESTLANE_PY}`, '--root', root, 'results'])
  if (!r.ok) return []
  try {
    const list = JSON.parse(r.out) as unknown
    return Array.isArray(list) ? (list as LaneResult[]) : []
  } catch {
    return []
  }
}

/** The last lines of each failed suite's log of the standing red, one line each (newlines as ' | '). */
export async function readTails($: Engine, root: string, results: LaneResult[]): Promise<Record<string, string>> {
  const r = standing(results)
  const out: Record<string, string> = {}
  if (!r) return out
  for (const suite of r.failed ?? []) {
    const log = suiteLog(r.lines ?? [], suite)
    if (!log) continue
    try {
      const lines = String(await $.fs.read(`${root}/${log}`)).split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      out[suite] = lines.slice(-TAIL_LINES).join(' | ').slice(-TAIL_CHARS)
    } catch {
      // a log the lane already pruned: the finding keeps its path only
    }
  }
  return out
}

/** Whether commit `a` is `b` or one of its ancestors (git merge-base --is-ancestor); false when git cannot say. */
async function contains($: Engine, root: string, b: string, a: string): Promise<boolean> {
  return (await sh($, root, ['git', 'merge-base', '--is-ancestor', a, b])).ok
}

/**
 * Acks every unacked red whose fix landed green: a later covering green of a commit that contains it. Marks them
 * acked in `results` too, and answers their job names.
 */
export async function ackFixed($: Engine, root: string, results: LaneResult[]): Promise<string[]> {
  const acked: string[] = []
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!
    if (r.status !== 'fail' || r.acked) continue
    let fixed = false
    for (const g of results.slice(i + 1)) if (covers(g, r) && (fixed = await contains($, root, g.commit, r.commit))) break
    if (!fixed) continue
    if ((await sh($, root, [PY, '-I', `${root}/${TESTLANE_PY}`, '--root', root, 'ack', ackArg(r)])).ok) {
      r.acked = true
      acked.push(jobKey(r))
    }
  }
  return acked
}

/** The lane's findings for a scan: its results (reds fixed green acked first), the standing red's log tails. */
export async function laneFound($: Engine, root: string, manifestText: string | null): Promise<{ found: Finding[]; results: LaneResult[] }> {
  const results = await readLane($, root)
  await ackFixed($, root, results)
  return { found: laneFindings(results, manifestText, await readTails($, root, results)), results }
}

