import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Finding, Janitor, RotKind } from '../types'
import { liveFeed, setFeedRoot, writeFeed } from './feed'
import { say, senseLines, SILK_CODES } from './silk'
import { auditFindings, auditParts, auditVerdicts, loadAudit, PART_RUNS_JS, settleAudits } from './audit'
import { recordAudits, recordNominations, recordSwallows } from './ledger'
import { mineCorrections, mineOnce, traceBites } from './mine'
import { appList, gateRot, grepFor, HISTORY_MARK, INSTRUCTION_FILES, KNOB_PATTERN, knobFile, leadOwned, NOMINATE_ONLY, NOT_SCANNED, pluginOf, repeatWarnings, RETIRED_JSON, retiredRefs, RUN_LOGS_JS, SKILL_DIR, STALE_DAYS, SUITES_JSON, unmeasuredKnob } from './rot'
import type { Retired } from './rot'
import type { ServerStart, SuiteRun, Touch } from './rot'
import { edible, fileOf, learn, loadSpare, mainOf, onProbation, reader, swallowed, verdicts } from './spare'
import { CHECK_SUFFIX, landingsPath, landLane, landSummary, landSwallows } from './land'
import type { Landing } from './land'
import { tendRunning } from './tend'
import { toolPath } from './toolpath'
import { keptSaid, laneAgent, laneFound, laneLines, laneOf, laneSpec, triedKey } from './lane'
import type { LaneResult } from './lane'

// ─────────────────────────────────────────────────────────────────────────────
// THE CATERPILLAR: a real janitor of code.
//
// What code rot is: code that decays while the world around it moves on. It
// was fine once; now it's dead, stale, misleading or half-finished, and every
// day it stays it costs a reader a little. It is NOT "code I'd write
// differently" and NOT style. Rot is evidence-based, and here is the evidence
// the caterpillar looks for, most certain first:
//
//   dead code        the compiler/linter proves it: unused imports, variables,
//                    parameters, locals (tsc --noUnusedLocals, ruff F401/F841)
//   debug leftovers  console.log / debugger / pdb.set_trace / dbg! left behind
//   commented-out    code that was switched off instead of deleted (ruff ERA001,
//   code             or a comment line that parses like code)
//   stale markers    TODO/FIXME/HACK/XXX that git blame says nobody has touched
//                    in months: a promise that decayed into noise
//   skipped tests    tests switched off (.skip, xit, @pytest.mark.skip) that
//                    quietly stopped guarding anything
//
// Detection only nominates. Each bite, an agent first CONFIRMS the finding is
// real rot (truly unused, truly dead, truly stale), and only then eats it with
// the smallest safe change. He bites in his own git worktree on his own
// `caterpillar` branch, one commit per prey; land.ts lands each on your branch
// once the tests hold, never into a file you have dirty, and reverts damage.
// ─────────────────────────────────────────────────────────────────────────────

type On = Parameters<Register>[0]
type Engine = EngineInterface

const FIRST_BITE_MS = 3 * 60_000 // wait a bit after the session starts
// Every finding is eaten: a finished bite starts the next one at once (registerJanitor's agent.report).
// The timer only restarts the chain when new rot appears while he is resting.
const BITE_EVERY_MS = 5 * 60_000
const STUCK_MS = 30 * 60_000 // a bite that never reports is given up on
const GREP_CAP = 500 // lines per detector grep, before what Saprel spared is dropped
const BRANCH = 'caterpillar'
/** His name (user 2026-12-04). The /caterpillar command, branch and checkout keep their old names. */
export const NAME = 'Saprel'

type Kind = RotKind
const RANK: Kind[] = ['lane', 'dead code', 'debug leftover', 'commented-out code', 'stale marker', 'skipped test', 'gate rot', 'unmeasured knob', 'repeat warning', 'unrun part', 'retired reference']
/** testall's history per suite (hub-tools/testall/redruns.js): JSON { runs, touched }, run from the live repo (.work). */
const RED_RUNS_JS = 'hub-tools/testall/redruns.js'

export const EMPTY_JANITOR: Janitor = {
  mode: 'off',
  target: null,
  rot: [],
  finds: [],
  meals: [],
  eaten: 0,
  note: '',
  worktree: null,
  agentId: null,
  tried: [],
  portalSince: 0,
  shown: 0,
  held: false,
}
const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })
async function patch($: Engine, p: Partial<Janitor>) {
  let next: Janitor = EMPTY_JANITOR
  await update($, janitor, s => (next = { ...s, ...p }))
  setFeedRoot(next.worktree)
  await writeFeed($, 'live', liveFeed(next, Date.now()))
}

let repoTop: string | null = null
let isPaused = false
let biteStartedAt = 0
let findings: Finding[] = []
/** The rot counts he last said in Silk (SENSE), so he speaks only when they change. */
let sensed: Partial<Record<Kind, number>> = {}
/** The count of his last PASS, so he hands over again only when it changes. */
let passed = 0

async function run($: Engine, cwd: string, argv: string[], timeoutMs = 60_000) {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs })
    return { ok: r.exitCode === 0, code: r.exitCode, out: r.stdout.trim(), err: r.stderr.trim() }
  } catch (error) {
    return { ok: false, code: -1, out: '', err: String(error) }
  }
}
function git($: Engine, cwd: string, args: string[]) {
  return run($, cwd, ['git', ...args])
}

const label = (f: Finding) => `${f.kind} · ${f.where}: ${f.text}`.slice(0, 180)

/** Finds (or makes) the caterpillar's own checkout of the repo the session is in. */
async function findBurrow($: Engine, cwd: string): Promise<string | null> {
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || top.out === '' || top.out.endsWith('-caterpillar') || top.out.endsWith(CHECK_SUFFIX)) return null
  repoTop = top.out
  const wt = `${top.out}-caterpillar`

  const there = await git($, wt, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (there.ok && there.out === BRANCH) return wt

  const hasBranch = await git($, top.out, ['rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`])
  const made = hasBranch.ok
    ? await git($, top.out, ['worktree', 'add', wt, BRANCH])
    : await git($, top.out, ['worktree', 'add', '-b', BRANCH, wt, 'HEAD'])
  if (!made.ok) {
    $.ui.log(`caterpillar: could not make its worktree: ${made.err}`, { to: 'debug' })
    return null
  }
  return wt
}

/**
 * Brings his checkout up to the user's HEAD before a scan, so he reads today's code, not the commit the burrow was made
 * at (it sat 25 commits behind, the same 82 findings forever, each tried once). Never while one of his own commits is
 * unsettled (not on HEAD and not landed, refused or reverted in landings.json) or his checkout is dirty.
 */
export async function freshen(
  $: Engine,
  wt: string,
  live: string,
  branch: string = BRANCH,
  landings: string = landingsPath(wt),
): Promise<'same' | 'moved' | 'pending' | 'dirty' | 'failed'> {
  const head = await git($, live, ['rev-parse', 'HEAD'])
  const own = await git($, wt, ['rev-parse', 'HEAD'])
  if (!head.ok || !own.ok || head.out === '') return 'failed'
  if (head.out === own.out) return 'same'
  const cherry = await git($, live, ['cherry', head.out, branch])
  if (!cherry.ok) return 'failed'
  let settled: string[] = []
  try {
    const j = JSON.parse(String(await $.fs.read(landings))) as { rows?: Landing[] }
    settled = (j.rows ?? []).filter(r => r.state !== 'waiting').map(r => r.sha)
  } catch {
    // no landings yet: every own commit off HEAD is unsettled
  }
  const offHead = cherry.out
    .split('\n')
    .map(l => /^\s*\+\s*([0-9a-f]+)/.exec(l)?.[1])
    .filter((s): s is string => s !== undefined)
  if (offHead.some(sha => !settled.some(s => s !== '' && sha.startsWith(s)))) return 'pending'
  if ((await git($, wt, ['status', '--porcelain'])).out !== '') return 'dirty'
  return (await git($, wt, ['reset', '-q', '--hard', head.out])).ok ? 'moved' : 'failed'
}

/** After the checkout moved, line-keyed tries point at old lines: only the PROTECTED files stay tried, and the lane
 * runs tried (lane.ts triedKey `<file>:1@<sha>`), which name a run, not a line. */
export const keptTries = (tried: string[]) => tried.filter(t => t.startsWith('FILE:') || /@[0-9a-f]{4,40}$/.test(t))

/** Freshens the burrow; when it moved, forgets the line-keyed tries. */
async function freshBurrow($: Engine, j: Janitor): Promise<string[]> {
  if (!j.worktree || !repoTop) return j.tried
  const r = await freshen($, j.worktree, repoTop)
  if (r !== 'moved') return j.tried
  const tried = keptTries(j.tried)
  await patch($, { tried })
  return tried
}

/** `git grep` lines as findings. */
async function grep($: Engine, wt: string, kind: Kind, why: string, pattern: string, paths: string[] = ['.']) {
  const r = await git($, wt, ['grep', '-n', '-I', '-E', '-e', pattern, '--', ...paths, ...NOT_SCANNED])
  if (!r.ok) return []
  return r.out
    .split('\n')
    .filter(Boolean)
    // Spared lines are dropped after the scan (spare.ts edible), so the cap is wide: 60 spared lines must not hide real rot.
    .slice(0, GREP_CAP)
    .flatMap((line): Finding[] => {
      const m = /^([^:]+):(\d+):(.*)$/.exec(line)
      return m ? [{ kind, where: `${m[1]}:${m[2]}`, text: (m[3] ?? '').trim().slice(0, 120), why }] : []
    })
}

/** One kind's line-text rot, by its pattern in rot.ts. */
async function grepKind($: Engine, wt: string, kind: Kind) {
  const g = grepFor(kind)
  return grep($, wt, kind, g.why, g.pattern)
}

/**
 * A compiler's message names a category ("Found commented-out code"), not a line, so a spare keyed on it would hide
 * the whole category: the finding carries its source line as text (forward slashes), and the message moves to why.
 */
async function atSource($: Engine, wt: string, found: Finding[]): Promise<Finding[]> {
  const read = reader($, wt)
  return Promise.all(
    found.map(async (f): Promise<Finding> => {
      const where = f.where.replace(/\\/g, '/')
      const n = Number(where.slice(where.lastIndexOf(':') + 1))
      const line = (await read(fileOf(where)))?.split(/\r?\n/)[n - 1]?.trim()
      return line ? { ...f, where, text: line.slice(0, 120), why: `${f.why}: ${f.text}` } : { ...f, where }
    }),
  )
}

/** Dead code the TypeScript compiler can prove, using the project's own tsc. */
async function deadTypeScript($: Engine, wt: string): Promise<Finding[]> {
  if (!repoTop) return []
  const tsc = `${repoTop}/node_modules/typescript/bin/tsc`
  const hasTs = (await git($, wt, ['ls-files', 'tsconfig.json'])).out !== ''
  if (!hasTs) return []
  try {
    await $.fs.stat(tsc)
  } catch {
    return []
  }
  const r = await run(
    $,
    wt,
    ['node', tsc, '--noEmit', '--pretty', 'false', '--noUnusedLocals', '--noUnusedParameters'],
    5 * 60_000,
  )
  // Only the "never used" family: anything else (missing modules in the
  // worktree, real type errors) is not this janitor's business.
  const found = `${r.out}\n${r.err}`
    .split('\n')
    .flatMap((line): Finding[] => {
      const m = /^(.+?)\((\d+),\d+\): error (TS6133|TS6192|TS6196|TS6198|TS6138|TS6205): (.*)$/.exec(line.trim())
      return m
        ? [{ kind: 'dead code', where: `${m[1]}:${m[2]}`, text: m[4] ?? '', why: `the TypeScript compiler (${m[3]}) proves it is never used` }]
        : []
    })
    .slice(0, 60)
  return atSource($, wt, found)
}

/** Dead Python and commented-out code, if ruff is installed. */
async function deadPython($: Engine, wt: string): Promise<Finding[]> {
  const hasPy = (await git($, wt, ['ls-files', '*.py'])).out !== ''
  if (!hasPy || !(await run($, wt, ['ruff', '--version'])).ok) return []
  const r = await run($, wt, ['ruff', 'check', '--select', 'F401,F841,ERA001', '--output-format', 'concise', '--no-cache', '.'], 120_000)
  const found = r.out
    .split('\n')
    .flatMap((line): Finding[] => {
      const m = /^(.+?):(\d+):\d+: (F401|F841|ERA001)\S* (.*)$/.exec(line.trim())
      if (!m) return []
      const isCommented = m[3] === 'ERA001'
      return [
        {
          kind: isCommented ? 'commented-out code' : 'dead code',
          where: `${m[1]}:${m[2]}`,
          text: m[4] ?? '',
          why: `ruff ${m[3]} flags it`,
        },
      ]
    })
    .slice(0, 60)
  return atSource($, wt, found)
}

/** Markers git blame says nobody has touched in STALE_DAYS: the rotted ones. */
async function staleMarkers($: Engine, wt: string): Promise<Finding[]> {
  const marks = await grepKind($, wt, 'stale marker')
  const now = Date.now() / 1000
  const out: Finding[] = []
  for (const f of marks.slice(0, 30)) {
    const [file, line] = [f.where.slice(0, f.where.lastIndexOf(':')), f.where.slice(f.where.lastIndexOf(':') + 1)]
    const b = await git($, wt, ['blame', '--porcelain', '-L', `${line},${line}`, '--', file])
    const t = /^author-time (\d+)$/m.exec(b.out)
    const days = t ? Math.floor((now - Number(t[1])) / 86_400) : 0
    if (days >= STALE_DAYS) out.push({ ...f, why: `untouched for ${days} days (git blame)` })
  }
  return out
}

/** Spend settings with no measurement cited (rot.ts unmeasuredKnob): nominated for the inchworm, never eaten. */
async function knobs($: Engine, wt: string): Promise<Finding[]> {
  const hits = await grep($, wt, 'unmeasured knob', KNOB_WHY, KNOB_PATTERN)
  const read = reader($, wt)
  const out: Finding[] = []
  for (const f of hits) {
    if (!knobFile(fileOf(f.where))) continue
    const text = await read(fileOf(f.where))
    const n = Number(f.where.slice(f.where.lastIndexOf(':') + 1))
    if (text !== null && unmeasuredKnob(text.split(/\r?\n/), n - 1)) out.push(f)
  }
  return out
}
const KNOB_WHY = 'sets how much work is spent, with no measurement cited: size it from a replay of stored runs, never by a guess'

/** Test-list entries red RED_RUNS runs running with no commit to their code since (rot.ts gateRot). */
async function gateRotFound($: Engine, wt: string): Promise<Finding[]> {
  if (!repoTop) return []
  const manifest = await reader($, wt)(SUITES_JSON)
  if (manifest === null) return []
  const r = await run($, repoTop, ['node', toolPath($, '', RED_RUNS_JS), repoTop], 120_000)
  if (!r.ok) return []
  try {
    const h = JSON.parse(r.out) as { runs: Record<string, SuiteRun[]>; touched: Record<string, number> }
    return gateRot(manifest, h.runs, h.touched)
  } catch {
    return []
  }
}

/** The plugin commits the last repeat-warning scan saw: a nomination's ledger origin. */
let lastTouched: Record<string, Touch> = {}

/** Warnings that come back start after start in the server's logs (rot.ts repeatWarnings): nominated, never eaten. */
async function repeatFound($: Engine): Promise<Finding[]> {
  if (!repoTop) return []
  const r = await run($, repoTop, ['node', toolPath($, '', RUN_LOGS_JS), repoTop], 120_000)
  if (!r.ok) return []
  try {
    const h = JSON.parse(r.out) as { starts: ServerStart[]; touched: Record<string, Touch> }
    lastTouched = h.touched
    return repeatWarnings(h.starts, h.touched)
  } catch {
    return []
  }
}
const originOfRepeat = (f: Finding) => {
  const p = pluginOf(f.where)
  return (p && lastTouched[p]?.commit) || 'unknown'
}

/**
 * Plan parts marked done that no session ran (audit.ts): the record's open audits now. This cycle's sight checks of
 * newly done parts run on their own, so a long check never holds a scan, and show at the next scan.
 */
async function partRunsFound($: Engine, wt: string): Promise<Finding[]> {
  if (!repoTop) return []
  void auditParts($, wt, repoTop).catch(error => $.ui.log(`caterpillar: audit: ${String(error)}`, { to: 'debug' }))
  return auditFindings(await loadAudit($, wt))
}

/** Instruction lines that still name a retired tool (rot.ts retiredRefs; the list in hub-tools/sight/RETIRED.json). */
async function retiredFound($: Engine, wt: string): Promise<Finding[]> {
  const readIn = reader($, wt)
  let list: string | null = null
  try {
    list = String(await $.fs.read(toolPath($, wt, RETIRED_JSON)))
  } catch {
    return []
  }
  let retired: Retired[]
  try {
    retired = (JSON.parse(list) as { retired?: Retired[] }).retired ?? []
  } catch {
    return []
  }
  const skills = await git($, wt, ['ls-files', '--', SKILL_DIR])
  const paths = [...INSTRUCTION_FILES, ...(skills.ok ? skills.out.split('\n').filter(Boolean) : [])]
  const files: Record<string, string> = {}
  for (const p of paths) {
    const text = await readIn(p)
    if (text !== null) files[p] = text
  }
  return retiredRefs(files, retired)
}

/** The lane's last answer (lane.ts), for its Silk lines after the scan. */
let laneResults: LaneResult[] = []

/** A red test-lane run: one finding per failed suite (lane.ts, the one adapter; it reads results, never the queue). */
async function laneRot($: Engine, wt: string): Promise<Finding[]> {
  if (!repoTop) return []
  const { found, results } = await laneFound($, repoTop, await reader($, wt)(SUITES_JSON))
  laneResults = results
  // A lane bite's fix waiting on its lane run lands (or is dropped) at the scan after that run (land.ts landLane).
  void landLane($, wt).catch(error => $.ui.log(`caterpillar: lane land: ${String(error)}`, { to: 'debug' }))
  return found
}

/** All the evidence, most certain rot first. */
async function detect($: Engine, wt: string): Promise<Finding[]> {
  const found = (
    await Promise.all([
      laneRot($, wt),
      deadTypeScript($, wt),
      deadPython($, wt),
      grepKind($, wt, 'debug leftover'),
      grepKind($, wt, 'commented-out code'),
      staleMarkers($, wt),
      grepKind($, wt, 'skipped test'),
      gateRotFound($, wt),
      knobs($, wt),
      repeatFound($),
      partRunsFound($, wt),
      retiredFound($, wt),
    ])
  ).flat()
  const seen = new Set<string>()
  return found
    // Two lane suites can share a test file: a lane finding is one by its suite and run (its text).
    .filter(f => (k => !seen.has(k) && (seen.add(k), true))(laneOf(f) ? f.text : f.where))
    .sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind))
}

/** The one scan both the wormhole and a bite see: the detectors' findings minus what Saprel spared and the free check clears. */
async function scan($: Engine, wt: string): Promise<Finding[]> {
  const found = await detect($, wt)
  const spare = await loadSpare($, wt)
  onTrial = onProbation(found, spare)
  return edible(found, spare, reader($, wt))
}
/** What only a probation rule hid at the last scan: with nothing else to eat, one of these is re-judged. */
let onTrial: Finding[] = []

async function countEaten($: Engine): Promise<number> {
  if (!repoTop) return 0
  const r = await git($, repoTop, ['rev-list', '--count', `HEAD..${BRANCH}`])
  return r.ok ? Number(r.out) || 0 : 0
}

async function refresh($: Engine, note?: string) {
  const j = await read($, janitor)
  if (!j.worktree) return
  if (j.mode !== 'eating') await freshBurrow($, j)
  findings = await scan($, j.worktree)
  await recordNominations($, j.worktree, findings.filter(f => f.kind === 'repeat warning'), originOfRepeat)
  const rot = findings.map(label)
  const eaten = await countEaten($)
  const meals = note !== undefined ? [...j.meals, note].slice(-8) : j.meals
  // News to show you (more rot than you've seen, or a finished meal):
  // it opens a wormhole and calls you over.
  const hasNews = (findings.length > j.shown || note !== undefined) && findings.length + meals.length > 0
  await patch($, {
    rot,
    finds: findings.slice(0, 40),
    eaten,
    meals,
    ...(note !== undefined ? { note } : {}),
    ...(hasNews && j.portalSince === 0 ? { portalSince: Date.now() } : {}),
  })
  showStatus($, { ...j, rot, eaten })

  // He tells the inchworm, in Silk, each kind whose count changed.
  const counts: Partial<Record<Kind, number>> = {}
  for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1
  for (const line of senseLines(sensed, counts)) await say($, 'saprel', line)
  sensed = counts
  await sayLane($)
}

/** He tells the inchworm each lane verdict he has not said yet (LANE GREEN / LANE RED), once per result. */
async function sayLane($: Engine) {
  const said = (await read($, janitor)).laneSaid ?? []
  const lines = laneLines(laneResults, said)
  if (lines.length === 0) return
  for (const line of lines) await say($, 'saprel', line)
  await patch($, { laneSaid: keptSaid(said, lines, laneResults) })
}

/** You called it: it tears its little wormhole open in the window, and its head pushes through. */
export async function openWormhole($: Engine) {
  await patch($, { portalSince: Date.now() })
}

/** You stepped through: the wormhole closes and what you saw counts as seen. */
export async function enterWormhole($: Engine) {
  const j = await read($, janitor)
  await patch($, { portalSince: 0, shown: j.finds.length })
}

function showStatus($: Engine, j: Janitor) {
  if (j.mode === 'off') return $.ui.status(undefined)
  const doing =
    j.mode === 'eating' ? `eating ${(j.target ?? '').split(': ')[0]}` : j.held ? 'held' : isPaused ? 'paused' : 'digesting'
  $.ui.status(`${NAME} · ${doing} · ${j.eaten} eaten · ${rotCounter(j.rot)}`)
}

/** The rot counter, split: what Saprel eats and what he only nominates for the inchworm (labels start "<kind> · "). */
export function rotCounter(rot: string[]): string {
  const worm = rot.filter(r => NOMINATE_ONLY.includes((r.split(' · ')[0] ?? '') as Kind)).length
  return `${rot.length} rot found (${rot.length - worm} Saprel's, ${worm} the inchworm's)`
}

// ── SILK: the caterpillar's own language ────────────────────────────────────
// It works and reports ONLY in Silk: fixed verbs, fixed reason codes, one
// line each, no narration. Cheap to write, impossible to misread, and the
// mod acts on it directly, so nobody has to interpret it.
//
//   SNIFF   <kind> <path:line>       took the target
//   TASTE   ROT | NOROT <CODE>       verdict after reading the code
//   BITE    <path:line> -<n> +<n>    the change: lines removed / added
//   CHECK   PASS | FAIL | NONE       the project's own quick check, if any
//   SPIT    <CODE>                   undid its change
//   SWALLOW <sha>                    committed (a meal)
//   SLEEP   <CODE>                   left it alone
//
// Codes: USED  PROTECTED  DESIGN  INTENDED  DOC  FAILS  UNSURE  GONE

// The codes and the whole grammar (both speakers) live in silk.ts.

/** agentfit.py pick --role fix --task saprel-bite: sonnet at medium effort, budget 150k/200k.
 * $.agent.spawn takes no effort (AgentSpawnArgs has none, so an `effort` key is dropped), so the bite spawns the project
 * agent type `.claude/agents/saprel.md`, which pins sonnet + medium; agentfit's guard reads the pair from that file. */
export const BITE_AGENT = 'saprel:saprel'
export const BITE_MODEL = 'sonnet'
export const BITE_FIT =
  'Fit: role=fix task=saprel-bite budget=150k/200k. Land at 150k and stop at 200k of your own context: return what is proven plus LEFT: lines for the rest.'

/** Findings one agent eats: one file's, at most this many. */
export const PER_BITE = 10

/** The next file's untried findings (at most PER_BITE, most certain rot first); empty when nothing is left.
 * A nominate-only kind (an unmeasured knob) is never prey: the inchworm sizes it. */
export function nextMeal(found: Finding[], tried: string[]): Finding[] {
  const open = found.filter(
    f =>
      !NOMINATE_ONLY.includes(f.kind) &&
      !(f.kind === 'retired reference' && leadOwned(f.where)) &&
      !tried.includes(triedKey(f)) &&
      !tried.includes(`FILE:${fileOf(f.where)}`),
  )
  const first = open[0]
  if (!first) return []
  return open.filter(f => fileOf(f.where) === fileOf(first.where)).slice(0, PER_BITE)
}

/** Why each finding nextMeal skips is not prey, as counts: "2 already tried, 63 for the inchworm (unmeasured knob)". */
export function uneatable(found: Finding[], tried: string[]): string {
  const n = new Map<string, number>()
  const add = (k: string) => n.set(k, (n.get(k) ?? 0) + 1)
  for (const f of found) {
    if (tried.includes(triedKey(f)) || tried.includes(`FILE:${fileOf(f.where)}`)) add('already tried')
    else if (NOMINATE_ONLY.includes(f.kind)) add(`for the inchworm (${f.kind})`)
    else if (f.kind === 'retired reference' && leadOwned(f.where)) add("in the user's files")
  }
  return [...n].map(([k, c]) => `${c} ${k}`).join(', ')
}

/** The findings he only nominates, every one of them (finds keeps 40, knobs first, so warnings never reach it). */
export const handedOver = (found: Finding[]) => found.filter(f => NOMINATE_ONLY.includes(f.kind))

/** `PASS <n>` when his meal is empty and the nominate-only count differs from the last he said; '' otherwise. */
export function passLine(found: Finding[], lastSaid: number): string {
  const n = handedOver(found).length
  return n > 0 && n !== lastSaid ? `PASS ${n}` : ''
}

/** The nominate-only findings of his last scan, for the inchworm's nextTend (tend.ts). */
export const lastHandedOver = (): Finding[] => handedOver(findings)

/** Saprel's side of the turn (tend.ts mayTend): is a bite running, and how much of his last scan he can still eat. */
export async function saprelTurn($: Engine): Promise<{ biting: boolean; edible: number; held: boolean }> {
  const j = await read($, janitor)
  const biting = j.mode === 'eating' && Date.now() - biteStartedAt < STUCK_MS
  return { biting, edible: nextMeal(findings, j.tried).length, held: j.held === true }
}

export function bitePrompt(wt: string, meal: Finding[], partRuns = PART_RUNS_JS): string {
  const file = fileOf(meal[0]!.where)
  return [
    `You are ${NAME}, the caterpillar: an autonomous code-rot janitor.` +
      ' You speak only SILK. No prose. No narration.',
    '',
    // agentfit's pick for one file's bite (role fix: sonnet, medium, 150k/200k); the project's agent guard needs it.
    BITE_FIT,
    '',
    `REALM ${wt}  (branch ${BRANCH}; never leave it, never switch branch, never push)`,
    'LAW   read CLAUDE.md / AGENTS.md / CONTRIBUTING.md first; anything frozen/baseline/keep-unchanged => SLEEP PROTECTED',
    `FILE  ${file}  (${meal.length} prey; judge and eat each one on its own, in this order)`,
    ...meal.map((f, i) => `PREY ${i + 1}  ${f.kind} ${f.where} | ${f.text} | evidence: ${f.why}`),
    '',
    'ROT = decayed code: unused, debug leftover, commented-out dead code, stale TODO/FIXME, switched-off test.',
    'NOT ROT = still used, intended output/logging, docs/examples, needs a design decision.',
    'skipped test: re-enable only if it passes; never delete tests. stale marker: finish only if small+obvious, else drop if done.',
    `gate rot: move that entry out of ${SUITES_JSON} into ${appList('<app>')} (same {"suites": [...]} shape; create it if missing); the test is kept, never deleted.`,
    'Line numbers move as you eat: find each prey by its text, not only its line.',
    ...(meal.some(f => f.kind === 'unrun part') ? unrunRules(wt, partRuns) : []),
    ...(meal.some(f => f.kind === 'lane') ? laneRules() : []),
    ...(meal.some(f => f.kind === 'retired reference')
      ? [`retired reference: repoint the line at the successor its evidence names when the instruction still holds; append ${HISTORY_MARK} when it only records what the old tool did. Never delete a lesson or a handoff item.`]
      : []),
    '',
    'Each prey: verify -> smallest safe change -> run the project quick check if one exists -> on FAIL revert that prey only.',
    `Each prey eaten is its own commit: git -C "${wt}" -c user.name=${NAME} -c user.email=${NAME.toLowerCase()}@localhost commit -qam "silk: SWALLOW <kind> <path:line>"`,
    '',
    'Your final message is ONLY Silk lines, from this grammar, nothing else; one block per prey, in order:',
    '  SNIFF <kind> <path:line>',
    '  TASTE ROT | TASTE NOROT <CODE>',
    '  BITE <path:line> -<n> +<n>',
    '  CHECK PASS|FAIL|NONE',
    '  SPIT <CODE>',
    '  SWALLOW <short-sha>   |   SLEEP <CODE>',
    `CODE: ${Object.keys(SILK_CODES).join(' ')}`,
    'Every block ends with SWALLOW or SLEEP.',
  ].join('\n')
}

/** How he eats a red lane suite (lane.ts): the code is fixed, the test is the judge and is never loosened. */
export function laneRules(): string[] {
  return [
    `lane (text "<suite> red at <sha>: log <path>"): the test lane ran that commit and the suite failed; its evidence ends with the log tail. Run the suite's command from ${SUITES_JSON} (name <suite>) to reproduce it.`,
    '  red here too: find the root cause, fix the code it tests (the test only when the test itself is wrong, never by loosening a check or a threshold), CHECK with that suite, SWALLOW',
    '  green here (already fixed, or it needs data this checkout lacks): TASTE NOROT INTENDED when it needs data, GONE when fixed; SLEEP with that code',
  ]
}

/** How he judges an unrun part (audit.ts): his own sight's answer, checked against the session transcripts. */
export function unrunRules(wt: string, partRuns = PART_RUNS_JS): string[] {
  return [
    `unrun part (text "<plan>/<part> runs 0", or "runs ?" when the sight failed on it): run node ${partRuns} "${mainOf(wt)}" <plan> <part>, then read the sessions in its window. Never edit the plan file.`,
    '  "runs ?" and the sight fails again: TASTE BLIND; fix hub-tools/sight so it answers, CHECK, SWALLOW',
    '  no session worked on the part or ran its gate: TASTE MISSED, SLEEP MISSED (no change; it goes to the open items)',
    `  a session did and the sight missed it: TASTE BLIND; fix hub-tools/sight with a test that fails today, CHECK, SWALLOW`,
    '  not a real part run (a plan record, a part done by hand): TASTE NOISE, SLEEP NOISE',
  ]
}

type Silk = { verdict: 'SWALLOW' | 'SLEEP' | 'MUTE'; code: string; lines: string[] }

/** Reads a report in Silk. Anything that isn't Silk is ignored. */
function readSilk(text: string): Silk {
  const lines = text
    .split('\n')
    .map(l => l.trim().replace(/^[`*\-\s]+|[`*\s]+$/g, ''))
    .filter(l => /^(SNIFF|TASTE|BITE|CHECK|SPIT|SWALLOW|SLEEP)\b/.test(l))
  const last = lines[lines.length - 1] ?? ''
  const [verb, code = ''] = last.split(/\s+/)
  if (verb === 'SWALLOW') return { verdict: 'SWALLOW', code, lines }
  if (verb === 'SLEEP') return { verdict: 'SLEEP', code, lines }
  return { verdict: 'MUTE', code: '', lines }
}

/** Every bite path (the timer, `/caterpillar now`) comes through here; the user's hold refuses first. */
export async function bite($: Engine, force = false): Promise<string> {
  const j = await read($, janitor)
  if (j.held === true) {
    await say($, 'saprel', 'HELD')
    return `${NAME} is held: the user holds him, so he takes no bites. He still scans and speaks in the wormhole.`
  }
  if (j.mode === 'off' || !j.worktree) return 'No git repo here, so there is no real code to eat.'
  if (j.mode === 'eating') {
    if (Date.now() - biteStartedAt < STUCK_MS) return `Already eating ${j.target}.`
    await patch($, { mode: 'resting', agentId: null, target: null, note: 'gave up on a stuck bite' })
  }
  if (isPaused && !force) return 'Paused.'
  // One worker at a time (spec 2026-12-08-inchworm-tends, Seams): a forced bite (settle's chain) waits for a tend too.
  if (await tendRunning($)) return 'Waiting: the inchworm is tending.'
  if (!force) {
    const info = await $.session.info()
    if (info.state?.status !== 'idle') return 'Waiting for the session to be idle.'
  }

  const tried = await freshBurrow($, j)
  findings = await scan($, j.worktree)
  const rot = findings.map(label)
  // A bite already going to a file re-judges one line there a probation rule hides (spare.ts probate kills or
  // promotes the rule): the sample rides along, never costs a bite of its own (the replay's wasted-bite count).
  const meal = nextMeal(findings, tried)
  const sample = meal.length > 0 && meal.length < PER_BITE ? nextMeal(onTrial, tried).filter(f => fileOf(f.where) === fileOf(meal[0]!.where)) : []
  if (sample[0]) meal.push(sample[0])
  const next = meal[0]
  if (!next) {
    if (findings.length === 0) {
      await patch($, { rot, finds: [], note: 'no rot left it can find: spotless' })
      return 'No code rot found.'
    }
    // Rot is there but none of it is his to eat: say how much and why, never "no rot" (the counter shows it).
    const why = uneatable(findings, tried)
    // He hands what he only nominates to the inchworm (Silk PASS), said only when the count changes.
    const pass = passLine(findings, passed)
    if (pass) {
      await say($, 'saprel', pass)
      passed = handedOver(findings).length
    }
    await patch($, { rot, finds: findings.slice(0, 40), note: `nothing to eat: ${why}` })
    return `Nothing to eat: ${findings.length} rot found, ${why}.`
  }
  // One agent per file: its label is the first prey's, with how many it eats.
  const target = meal.length > 1 ? `${label(next)}`.replace(/^[^·]+·/, `${meal.length} rot ·`) : label(next)

  // A red lane run is bitten at the model and effort of the part that made it (lane.ts laneSpec, LW2).
  const lane = laneOf(next)
  const agent = lane ? laneAgent(await laneSpec($, repoTop ?? mainOf(j.worktree), laneResults, lane.lane)) : { subagentType: BITE_AGENT, model: BITE_MODEL }
  const started = await $.agent.spawn({
    prompt: bitePrompt(j.worktree, meal, toolPath($, '', PART_RUNS_JS)),
    description: `${NAME}: ${fileOf(next.where)} (${meal.length})`,
    ...agent,
    cwd: j.worktree,
  })
  if (started.deny !== undefined || !started.agentId) {
    await patch($, { note: `could not bite: ${started.deny ?? 'no agent'}` })
    return `Could not start a bite: ${started.deny ?? 'no agent started'}`
  }

  biteStartedAt = Date.now()
  await patch($, {
    rot,
    finds: findings.slice(0, 40),
    mode: 'eating',
    target,
    agentId: started.agentId,
    meal,
    tried: [...tried, ...meal.map(triedKey)].slice(-500),
  })
  showStatus($, { ...j, rot, mode: 'eating', target })
  return `Biting ${fileOf(next.where)}: ${meal.length} rot\n${meal.map(f => `  ${f.where} ${f.kind}: ${f.why}`).join('\n')}`
}

/** Called from the mod's session.start: finds the repo, scans, starts the bite timer. */
export async function startJanitor($: Engine, cwd: string) {
  await $.command.register({
    name: 'caterpillar',
    description: `${NAME}, the code-rot caterpillar: /caterpillar [rot | now | pause | resume | hold | release]`,
  })

  const wt = await findBurrow($, cwd)
  if (!wt) {
    await patch($, { mode: 'off', worktree: null })
    showStatus($, await read($, janitor))
    return
  }
  const j = await read($, janitor)
  await patch($, { mode: j.mode === 'eating' ? 'eating' : 'resting', worktree: wt })
  await refresh($)
  void mineOnce($, wt) // the rot this repo's history already ate, once per ledger
  // the user's corrections (dated LESSONS.md lines) not yet in the ledger, each with its session's flags
  void mineCorrections($, wt).catch(error => $.ui.log(`caterpillar: corrections: ${String(error)}`, { to: 'debug' }))

  $.clock.after(FIRST_BITE_MS, () => void bite($))
  $.clock.every(BITE_EVERY_MS, () => void bite($))
}

/** One finished bite in the waste tally: its Silk `MEAL <swallowed> <prey>` and the new counts (0 swallowed is wasted). */
export function tallyMeal(j: Janitor, silkLines: string[]): { line: string; bites: number; wasted: number } {
  const swallowed = verdicts(silkLines).filter(v => v.end === 'SWALLOW').length
  const prey = Math.max(j.meal?.length ?? 0, verdicts(silkLines).length)
  return { line: `MEAL ${swallowed} ${prey}`, bites: (j.bites ?? 0) + 1, wasted: (j.wasted ?? 0) + (swallowed === 0 ? 1 : 0) }
}

/** A bite finished: learn its "not rot" verdicts, rest, rescan, and go on to the next file. */
export async function settle($: Engine, e: { agentId: string; text: string; status: string }) {
  const j = await read($, janitor)
  const silk = readSilk(e.text)
  // What he judged not rot is never nominated again (spare.ts); a failed write only loses the lesson.
  // Every swallow goes to the rot ledger first (ledger.ts), so a rule whose shape was eaten dies in the same learn.
  if (j.worktree) {
    const wt = j.worktree
    const audits = auditVerdicts(j.meal ?? [], silk.lines)
    await recordSwallows($, wt, j.meal ?? [], silk.lines)
      // An unrun part's verdict on its ledger row (after its swallow's row), in the audit record, MISSED in the handoff.
      .then(async ledger => {
        if (audits.length === 0) return ledger
        await settleAudits($, wt, repoTop ?? mainOf(wt), j.meal ?? [], silk.lines)
        return recordAudits($, wt, audits)
      })
      .then(ledger => learn($, wt, j.meal ?? [], silk.lines, ledger))
      .catch(error => $.ui.log(`caterpillar: ${String(error)}`, { to: 'debug' }))
    // Each new row's origin session and its flags (mine.ts), which the inchworm judges its flags by; a long scan.
    void traceBites($, wt).catch(error => $.ui.log(`caterpillar: trace: ${String(error)}`, { to: 'debug' }))
    // His swallows land on the live branch when the tests hold (land.ts); long test runs, so it runs on its own.
    const shas = swallowed(j.meal ?? [], silk.lines).map(s => s.commit)
    // A red lane run he fixed is acked at the scan after its fix runs green in the lane (lane.ts ackFixed).
    // A lane bite's fix lands only on its own lane run's GREEN (land.ts landByLane, LW2).
    void landSwallows($, wt, shas, { lane: (j.meal ?? []).some(f => f.kind === 'lane') })
      .catch(error => $.ui.log(`caterpillar: land: ${String(error)}`, { to: 'debug' }))
  }
  const where = (j.target ?? '').split(' · ')[1]?.split(': ')[0] ?? ''
  const file = where.slice(0, where.lastIndexOf(':'))
  // It acts on its own verdicts: a protected file is never sniffed again.
  // One agent eats a whole file, so any of its prey slept PROTECTED marks the file.
  const isProtected = silk.lines.some(l => /^SLEEP PROTECTED\b/.test(l))
  const tried = isProtected && file ? [...j.tried, `FILE:${file}`] : j.tried
  const said = silk.lines.length > 0 ? silk.lines.join(' · ') : `MUTE ${e.status}`
  const meal = tallyMeal(j, silk.lines)
  await say($, 'saprel', meal.line)
  await patch($, { mode: 'resting', agentId: null, target: null, meal: [], tried, bites: meal.bites, wasted: meal.wasted })
  await refresh($, `${where} :: ${said}`.slice(0, 300))
  $.ui.toast(`${NAME}: ${silk.lines[silk.lines.length - 1] ?? `MUTE ${e.status}`}`)
  // On to the next finding right away (bite() still refuses when held, and every finding is tried once).
  if (!isPaused) void bite($, true).catch(error => $.ui.log(`caterpillar: ${String(error)}`, { to: 'debug' }))
}

/**
 * A finished agent's report, if it is his running bite's: settled, and its consumed note; else null. The mod allows one
 * agent.report hook (register.tsx), which asks him first, then the inchworm's tendReport.
 */
export async function biteReport($: Engine, e: { agentId: string; text: string; status: string }): Promise<{ consumed: string } | null> {
  const j = await read($, janitor)
  if (!j.agentId || e.agentId !== j.agentId) return null
  await settle($, e)
  return { consumed: 'caterpillar bite: spoken in Silk, shown in its status and wormhole' }
}

export function registerJanitor(on: On) {

  on('command.run', { command: 'caterpillar' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'pause') {
      isPaused = true
      showStatus($, await read($, janitor))
      return { text: `${NAME} paused. He will finish a bite in progress.` }
    }
    if (arg === 'resume') {
      isPaused = false
      showStatus($, await read($, janitor))
      return { text: `${NAME} resumed.` }
    }
    if (arg === 'hold' || arg === 'release') {
      await patch($, { held: arg === 'hold' })
      showStatus($, await read($, janitor))
      return {
        text:
          arg === 'hold'
            ? `${NAME} is held: he scans and speaks, but takes no bites until you release him.`
            : `${NAME} is released: he bites again when the session is idle.`,
      }
    }
    if (arg === 'now') return { text: await bite($, true) }

    const j = await read($, janitor)
    if (j.mode === 'off') return { text: `${NAME}: no git repo in this folder, so he has nothing real to eat.` }

    if (arg === 'rot') {
      await refresh($)
      if (findings.length === 0) return { text: `${NAME} found no code rot.` }
      const byKind = RANK.map(k => [k, findings.filter(f => f.kind === k)] as const).filter(([, l]) => l.length > 0)
      return {
        text: byKind
          .map(([k, l]) => `${k} (${l.length})\n${l.slice(0, 8).map(f => `  ${f.where}  ${f.text}\n    ↳ ${f.why}`).join('\n')}`)
          .join('\n\n'),
      }
    }

    return {
      text: [
        `${NAME}: ${j.mode}${j.held ? ' (held by the user: no bites)' : isPaused ? ' (paused)' : ''}.${j.eaten} bites committed, ${rotCounter(j.rot)}.`,
        j.target ? `Eating: ${j.target}` : '',
        `Wasted bites: ${j.wasted ?? 0} of ${j.bites ?? 0} (a bite that swallowed nothing). What he spared: .work/saprel/spared.json`,
        j.note ? `Last: ${j.note}` : '',
        `Its checkout: ${j.worktree}  (branch "${BRANCH}")`,
        j.worktree ? await landSummary($, j.worktree) : '',
        '/caterpillar rot     what it found, with the evidence',
        '/caterpillar now     take a bite right away',
        '/caterpillar hold    no bites until release (release: bite again)',
        `Review:  git log ${BRANCH}   /   git diff HEAD...${BRANCH}`,
        `Keep:    git merge ${BRANCH}       Throw away: git worktree remove "${j.worktree}"; git branch -D ${BRANCH}`,
      ]
        .filter(Boolean)
        .join('\n'),
    }
  })
}
