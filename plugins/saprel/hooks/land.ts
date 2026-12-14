import type { EngineInterface } from 'claude-code'

import { TESTLANE_PY } from './lane'
import { recordDamage } from './ledger'
import { readForWrite, sparePath, writeJson } from './spare'

// ─────────────────────────────────────────────────────────────────────────────
// LANDING (plan worm-saprel-loop WS6, user yes 2026-12-05 "real results, not scared of failure"): each SWALLOW
// commit leaves Saprel's burrow for the live branch once the project's tests hold with it. Every test runs in a third
// checkout, <repo>-caterpillar-check, at the live HEAD (committed code only); the user's tree is touched only by
// moving its branch (compare-and-swap from the tested HEAD) and writing that commit's own files, never when one of
// them is dirty there. Never `git commit -a` in the live tree. A landed commit that later turns a suite red, and
// whose revert makes it green again, is reverted the same way and written to the rot ledger as 'saprel damage'.
// One file, <repo>/.work/saprel/landings.json: { rows: Landing[] }; this module is its one writer.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const CHECK_SUFFIX = '-caterpillar-check'
/** testall --full passes 600 s here; one test run gets its own ceiling well above that. */
const TEST_MS = 40 * 60_000
const PY = 'python'
/** How far back a damage check looks for the landed commit to revert (newest first). */
const LOOK_BACK = 10
const WHO = ['-c', 'user.name=Saprel', '-c', 'user.email=saprel@localhost']

export type Landing = {
  /** The commit on the caterpillar branch. */
  sha: string
  /** waiting: retried after the next bite. refused: its tests failed (final). landed / reverted: on the live branch. */
  state: 'waiting' | 'refused' | 'landed' | 'reverted'
  why: string
  at: string
  /** The commit made on the live branch, the files it wrote, the suites already red when it landed. */
  live?: string
  files?: string[]
  red?: string[]
  revert?: string
  /** 'tend': the inchworm's commit (landTends), landed only past its citation check. */
  by?: 'tend'
  /** A lane bite's fix (LW2): tested by the test lane, not here; `pick` is its commit at the live HEAD `base`. */
  lane?: { pick?: string; base?: string }
}

/** A check run on a picked commit in the check checkout before its tests: '' lets it on, else why it is refused. */
export type PreLand = (check: string, sha: string) => Promise<string>

export const landingsPath = (worktree: string) => sparePath(worktree).replace(/spared\.json$/, 'landings.json')
/** The user's checkout: the burrow's path without its suffix. */
export const liveOf = (worktree: string) => sparePath(worktree).replace(/\/\.work\/saprel\/spared\.json$/, '')

const rowsOf = (j: Record<string, unknown>): Landing[] => (Array.isArray(j.rows) ? (j.rows as Landing[]) : [])

async function sh($: Engine, cwd: string, argv: string[], timeoutMs = 60_000) {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs })
    return { ok: r.exitCode === 0, code: r.exitCode, out: r.stdout.trim(), err: r.stderr.trim() }
  } catch (error) {
    return { ok: false, code: -1, out: '', err: String(error) }
  }
}

/** The command that proves the project: `.work/saprel/test.json` `{ "argv": [...] }`, else testall here, else none. */
export async function testCommand($: Engine, live: string): Promise<string[] | null> {
  try {
    const j = JSON.parse(String(await $.fs.read(`${live}/.work/saprel/test.json`))) as { argv?: unknown }
    if (Array.isArray(j.argv) && j.argv.length > 0) return j.argv.map(String)
  } catch {
    // no config: fall through
  }
  if (await $.fs.exists(`${live}/hub-tools/testall/testall.py`)) return [PY, '-I', 'hub-tools/testall/testall.py']
  return null
}

/** The red suites of one run: testall's names, else `tests` for any other failing command, none on a pass. */
export function redOf(code: number, out: string): string[] {
  if (code === 0) return []
  const m = /^TESTALL FAIL(?: \d+ of \d+)?: (.+)$/m.exec(out)
  const names = m ? m[1]!.split(',').map(s => s.trim()).filter(Boolean) : []
  return names.length > 0 ? names : ['tests']
}

async function testsAt($: Engine, check: string, cmd: string[]): Promise<string[]> {
  const r = await sh($, check, cmd, TEST_MS)
  return redOf(r.code, `${r.out}\n${r.err}`)
}

/** The check checkout, reset to `rev` with no leftovers (its .work keeps testall's cache). */
async function checkAt($: Engine, live: string, rev: string): Promise<string | null> {
  const check = `${live}${CHECK_SUFFIX}`
  if (!(await $.fs.exists(check))) {
    const made = await sh($, live, ['git', 'worktree', 'add', '--detach', check, rev])
    if (!made.ok) return null
  }
  const moved = await sh($, check, ['git', 'checkout', '-q', '-f', '--detach', rev])
  await sh($, check, ['git', 'clean', '-fdq', '-e', '.work'])
  return moved.ok ? check : null
}

/** `git status --porcelain` lines as file names (the output arrives trimmed, so the status is matched, not cut by column). */
const dirtyWhy = (out: string) => `dirty in your tree: ${out.split('\n').map(l => l.replace(/^\s*\S{1,2}\s+/, '')).join(', ')}`.slice(0, 200)

/**
 * Moves the live branch from `base` to `commit` (only if it still points at `base`) and writes `files` from it into
 * the user's tree. Answers '' when done, else why it waits. Refuses before any change when a file is dirty there.
 */
async function applyLive($: Engine, live: string, base: string, commit: string, files: string[]): Promise<string> {
  const dirty = await sh($, live, ['git', 'status', '--porcelain', '--', ...files])
  if (!dirty.ok) return `git status failed: ${dirty.err}`.slice(0, 200)
  if (dirty.out !== '') return dirtyWhy(dirty.out)
  const moved = await sh($, live, ['git', 'update-ref', '-m', 'Saprel: land', 'HEAD', commit, base])
  if (!moved.ok) return 'the live branch moved since the test'
  const kept: string[] = []
  const gone: string[] = []
  for (const f of files) ((await sh($, live, ['git', 'cat-file', '-e', `${commit}:${f}`])).ok ? kept : gone).push(f)
  if (kept.length > 0) await sh($, live, ['git', 'checkout', commit, '--', ...kept])
  if (gone.length > 0) await sh($, live, ['git', 'rm', '-q', '-f', '--ignore-unmatch', '--', ...gone])
  return ''
}

/** One waiting commit: cherry-picked at the live HEAD in the check checkout, tested, then landed or held back. */
async function landOne($: Engine, live: string, row: Landing, cmd: string[], pre?: PreLand): Promise<Landing> {
  const at = new Date().toISOString()
  const base = (await sh($, live, ['git', 'rev-parse', 'HEAD'])).out
  const shown = await sh($, live, ['git', 'show', '--name-only', '--format=', row.sha])
  const files = shown.out.split('\n').map(s => s.trim()).filter(Boolean)
  if (!base || !shown.ok || files.length === 0) return { ...row, why: 'cannot read the commit or the live HEAD', at }
  // The cheap refusal first: a file the user is editing waits, untested.
  const dirty = await sh($, live, ['git', 'status', '--porcelain', '--', ...files])
  if (dirty.out !== '') return { ...row, why: dirtyWhy(dirty.out), at }

  const check = await checkAt($, live, base)
  if (!check) return { ...row, why: 'no check checkout', at }
  const picked = await sh($, check, ['git', ...WHO, 'cherry-pick', '-x', row.sha])
  if (!picked.ok) {
    await sh($, check, ['git', 'cherry-pick', '--abort'])
    return { ...row, why: 'does not apply on the live branch', at }
  }
  const commit = (await sh($, check, ['git', 'rev-parse', 'HEAD'])).out
  // The cheap refusal before the long tests: a tend commit whose citation does not hold never lands (spec, Seams).
  const refused = pre ? await pre(check, row.sha) : ''
  if (refused !== '') return { ...row, state: 'refused', why: refused.slice(0, 200), at }
  const red = await testsAt($, check, cmd)
  if (red.length > 0) {
    // Already red without it: those suites are not his doing.
    await checkAt($, live, base)
    const before = await testsAt($, check, cmd)
    const broke = red.filter(s => !before.includes(s))
    if (broke.length > 0) return { ...row, state: 'refused', why: `turns red: ${broke.join(', ')}`.slice(0, 200), at }
  }
  const why = await applyLive($, live, base, commit, files)
  if (why !== '') return { ...row, why, at }
  return { ...row, state: 'landed', why: red.length > 0 ? `landed; already red: ${red.join(', ')}` : 'landed, tests green', at, live: commit, files, red }
}

/** Where the test lane keeps a run's result (testlane.py result_path: results/<sha12>.json for a quick run). */
export const laneResultPath = (live: string, commit: string) => `${live}/.work/testlane/results/${commit.slice(0, 12)}.json`

/**
 * A lane bite's fix (plan lane-worms LW2): picked at the live HEAD in the check checkout and enqueued in the test lane
 * (development never waits on tests); later calls read that run's result. GREEN lands it (compare-and-swap from the
 * HEAD it was picked on; a moved HEAD picks and enqueues it again). RED: never lands, its row is reverted (the fix is
 * dropped) and the ledger records it as saprel damage. An error run is picked again. Answers the row.
 */
async function landByLane($: Engine, ledgerRoot: string, live: string, row: Landing): Promise<Landing> {
  const at = new Date().toISOString()
  const base = (await sh($, live, ['git', 'rev-parse', 'HEAD'])).out
  const shown = await sh($, live, ['git', 'show', '--name-only', '--format=', row.sha])
  const files = shown.out.split('\n').map(s => s.trim()).filter(Boolean)
  if (!base || !shown.ok || files.length === 0) return { ...row, why: 'cannot read the commit or the live HEAD', at }
  const dirty = await sh($, live, ['git', 'status', '--porcelain', '--', ...files])
  if (dirty.out !== '') return { ...row, why: dirtyWhy(dirty.out), at }

  const pick = row.lane?.pick
  if (pick && row.lane?.base === base) {
    let result: { status?: string; failed?: string[] } | null = null
    try {
      result = JSON.parse(String(await $.fs.read(laneResultPath(live, pick)))) as { status?: string; failed?: string[] }
    } catch {
      result = null
    }
    if (!result) return { ...row, why: `in the lane: ${pick.slice(0, 12)}`, at }
    if (result.status === 'pass') {
      const why = await applyLive($, live, base, pick, files)
      if (why !== '') return { ...row, why, at }
      return { ...row, state: 'landed', why: 'landed, lane green', at, live: pick, files, red: [] }
    }
    if (result.status === 'fail') {
      const red = (result.failed ?? []).join(', ') || 'tests'
      await recordDamage($, ledgerRoot, { file: files.join(', '), text: `lane red: ${red}`, eaten: pick, origin: row.sha })
      return { ...row, state: 'reverted', why: `lane red, not landed: ${red}`.slice(0, 200), at, files }
    }
    // an error run says nothing about the fix: pick and enqueue it again below
  }
  const check = await checkAt($, live, base)
  if (!check) return { ...row, why: 'no check checkout', at }
  const picked = await sh($, check, ['git', ...WHO, 'cherry-pick', '-x', row.sha])
  if (!picked.ok) {
    await sh($, check, ['git', 'cherry-pick', '--abort'])
    return { ...row, why: 'does not apply on the live branch', at }
  }
  const commit = (await sh($, check, ['git', 'rev-parse', 'HEAD'])).out
  const queued = await sh($, live, [PY, '-I', `${live}/${TESTLANE_PY}`, '--root', live, 'enqueue', '--commit', commit, '--label', `saprel lane fix ${row.sha.slice(0, 7)}`])
  if (!queued.ok) return { ...row, why: `lane refused it: ${queued.out || queued.err}`.slice(0, 200), at }
  return { ...row, why: `in the lane: ${commit.slice(0, 12)}`, at, lane: { pick: commit, base } }
}

/**
 * After a landing, the live HEAD's tests: a suite red now that was green when the newest landing went in is pinned on
 * the landed commit whose revert alone turns it green again; that revert lands, and the ledger gets a damage row.
 */
async function checkDamage($: Engine, worktree: string, live: string, rows: Landing[], cmd: string[]): Promise<boolean> {
  const landed = rows.filter(r => r.state === 'landed' && r.live).reverse().slice(0, LOOK_BACK)
  if (landed.length === 0) return false
  const head = (await sh($, live, ['git', 'rev-parse', 'HEAD'])).out
  const check = head ? await checkAt($, live, head) : null
  if (!check) return false
  const known = landed[0]!.red ?? []
  const now = await testsAt($, check, cmd)
  const fresh = now.filter(s => !known.includes(s))
  if (fresh.length === 0) return false
  for (const l of landed) {
    await checkAt($, live, head)
    const undone = await sh($, check, ['git', ...WHO, 'revert', '--no-edit', l.live!])
    if (!undone.ok) {
      await sh($, check, ['git', 'revert', '--abort'])
      continue
    }
    const after = await testsAt($, check, cmd)
    if (fresh.some(s => after.includes(s))) continue
    const revert = (await sh($, check, ['git', 'rev-parse', 'HEAD'])).out
    const files = l.files ?? []
    const why = await applyLive($, live, head, revert, files)
    if (why !== '') {
      l.why = `damage found, revert waits: ${why}`.slice(0, 200)
      return true
    }
    l.state = 'reverted'
    l.revert = revert
    l.why = `reverted: turned red ${fresh.join(', ')}`.slice(0, 200)
    await recordDamage($, worktree, { file: files.join(', '), text: `turned red: ${fresh.join(', ')}`, eaten: revert, origin: l.live! })
    return true
  }
  return false
}

/** The run in progress (or the last one): runs go one at a time, Saprel's and the inchworm's alike. */
let tail: Promise<unknown> = Promise.resolve()
/** Per landings file, the run queued behind `tail`: calls that come meanwhile add their shas to it, never dropped. */
const queued = new Map<string, { shas: string[]; done: Promise<Landing[]> }>()

/**
 * Adds this bite's SWALLOW commits as waiting, then tries every waiting one (oldest first), then checks the landed
 * ones for damage when the live HEAD moved since the last check. One run at a time; a call while one runs waits
 * for it, and calls waiting on one file share one run. Answers the landings.
 */
export async function landSwallows($: Engine, worktree: string, shas: string[], o: { lane?: boolean } = {}): Promise<Landing[]> {
  return landRows($, worktree, liveOf(worktree), landingsPath(worktree), shas, undefined, undefined, o.lane === true)
}

/**
 * The scan's poll of lane-tested fixes (LW2): only rows waiting on the test lane move, no tests run here and no damage
 * check; nothing at all when none waits. Shares the one-run-at-a-time lock.
 */
export async function landLane($: Engine, worktree: string): Promise<Landing[]> {
  let rows: Landing[] = []
  try {
    rows = rowsOf(JSON.parse(String(await $.fs.read(landingsPath(worktree)))) as Record<string, unknown>)
  } catch {
    return []
  }
  if (!rows.some(r => r.state === 'waiting' && r.lane)) return rows
  const live = liveOf(worktree)
  const path = landingsPath(worktree)
  const run = tail.then(async () => {
    const j = await readForWrite($, path)
    const now = rowsOf(j)
    for (let i = 0; i < now.length; i++) if (now[i]!.state === 'waiting' && now[i]!.lane) now[i] = await landByLane($, worktree, live, now[i]!)
    await writeJson($, path, { ...j, rows: now })
    return now
  })
  tail = run.catch(() => undefined)
  return run
}

/** The inchworm's landings: its own file, rows marked by:'tend' (Saprel's landings.json stays his). */
export const tendLandingsPath = (live: string) => `${live}/.work/inchworm/landings.json`

/**
 * The inchworm's tend commits (spec 2026-12-08-inchworm-tends): landed like Saprel's swallows, but each passes `pre`
 * (the citation check) in the check checkout first. Shares Saprel's one-run-at-a-time lock.
 */
export async function landTends($: Engine, live: string, shas: string[], pre: PreLand): Promise<Landing[]> {
  return landRows($, live, live, tendLandingsPath(live), shas, pre, 'tend')
}

async function landRows(
  $: Engine,
  ledgerRoot: string,
  live: string,
  path: string,
  shas: string[],
  pre?: PreLand,
  by?: 'tend',
  lane = false,
): Promise<Landing[]> {
  const waiting = queued.get(path)
  if (waiting) {
    waiting.shas.push(...shas)
    if (lane) for (const s of shas) waiting.lane.add(s)
    return waiting.done
  }
  const q = { shas: [...shas], lane: new Set(lane ? shas : []), done: Promise.resolve<Landing[]>([]) }
  q.done = tail.then(() => {
    queued.delete(path) // from here a new call queues behind this run
    return landOnce($, ledgerRoot, live, path, q.shas, pre, by, q.lane)
  })
  queued.set(path, q)
  tail = q.done.catch(() => undefined)
  return q.done
}

async function landOnce(
  $: Engine,
  ledgerRoot: string,
  live: string,
  path: string,
  shas: string[],
  pre?: PreLand,
  by?: 'tend',
  lane: Set<string> = new Set(),
): Promise<Landing[]> {
  const j = await readForWrite($, path)
  const rows = rowsOf(j)
  const at = new Date().toISOString()
  for (const sha of shas)
    if (!rows.some(r => r.sha === sha)) rows.push({ sha, state: 'waiting', why: 'new', at, ...(by ? { by } : {}), ...(lane.has(sha) ? { lane: {} } : {}) })
  // A lane bite's fixes go to the test lane, not to the tests here (LW2).
  for (let i = 0; i < rows.length; i++) if (rows[i]!.state === 'waiting' && rows[i]!.lane) rows[i] = await landByLane($, ledgerRoot, live, rows[i]!)
  const cmd = await testCommand($, live)
  if (!cmd) {
    for (const r of rows) if (r.state === 'waiting' && !r.lane) r.why = 'no test command: add .work/saprel/test.json { "argv": [...] }'
    await writeJson($, path, { ...j, rows })
    return rows
  }
  for (let i = 0; i < rows.length; i++) if (rows[i]!.state === 'waiting' && !rows[i]!.lane) rows[i] = await landOne($, live, rows[i]!, cmd, pre)
  const head = (await sh($, live, ['git', 'rev-parse', 'HEAD'])).out
  if (head && head !== j.checkedHead) {
    await checkDamage($, ledgerRoot, live, rows, cmd)
    j.checkedHead = (await sh($, live, ['git', 'rev-parse', 'HEAD'])).out
  }
  await writeJson($, path, { ...j, rows })
  return rows
}

/** One line for /caterpillar: landed, waiting, refused, reverted. */
export async function landSummary($: Engine, worktree: string): Promise<string> {
  let rows: Landing[] = []
  try {
    rows = rowsOf(JSON.parse(String(await $.fs.read(landingsPath(worktree)))) as Record<string, unknown>)
  } catch {
    return 'Landed on your branch: none yet.'
  }
  const n = (s: Landing['state']) => rows.filter(r => r.state === s).length
  const last = rows.filter(r => r.state === 'waiting').at(-1)
  return `Landed on your branch: ${n('landed')}, waiting ${n('waiting')}, refused ${n('refused')}, reverted ${n('reverted')}.${last ? ` Waits: ${last.why}` : ''}`
}
