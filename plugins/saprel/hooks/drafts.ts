import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { FlagJudged, WormDraft, WormDrafts, WormFlag, WormShipped } from '../types'
import type { LedgerRow } from './ledger'
import { loadLedger } from './ledger'
import { say } from './silk'
import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// THE INCHWORM'S DRAFTS (spec docs/superpowers/specs/2026-12-04-inchworm-design.md, "Evolve" 1; judged by
// damage per 2026-12-05-worm-saprel-loop.md, loop 4-5). A flag is true when it preceded real rot in TRUE_AFTER
// sessions (the rot ledger's rows name the session that made the rot and its flags); one with Forge's move for
// it becomes a draft: the shipped lsx-workflow SKILL.md plus one rule line, committed on the
// `worm-drafts` branch in the inchworm's own worktree (.work/worm-tree). One open
// draft at a time; a move already in SKILL.md, or a line drafted before, is not
// drafted. It never touches the main tree: the shipped SKILL.md is only read, and
// after the worktree exists every git command runs inside it.
// `writeDraft()` is the only writer of `worm-drafts`.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const DRAFT_BRANCH = 'worm-drafts'
export const TREE_REL = '.work/worm-tree'
export const SKILL_REL = '.claude/skills/lsx-workflow/SKILL.md'
/** Sessions of real rot a flag must have preceded to be true (spec loop 4: "2+ sessions"). */
export const TRUE_AFTER = 2
/**
 * Sessions a flag must be seen in, none followed by rot, before it is spared as noise (spec loop 5's N). A guess:
 * the ledger held no rot rows when this was set (WS2 mined none), so nothing sizes it yet; resize once rows exist.
 */
export const NOISE_AFTER = 5
/** Forge's move text for a flag it has no stored move for: nothing to draft. */
const NO_MOVE = /no stored move/
/** The rule line ends the section before this heading (the habits, section 5); without it, the file. */
const RULES_END = /^## 6\. /
const KEEP_DRAFTED = 200
/** The draft commit's author, so a draft never borrows the user's identity; never signed (a signer may pop a window). */
const AUTHOR = ['-c', 'user.name=Inchworm', '-c', 'user.email=inchworm@localhost', '-c', 'commit.gpgsign=false']

export const EMPTY_DRAFTS: WormDrafts = { seen: {}, judged: {}, open: null, drafted: [], tree: null, note: '' }
const drafts = atom({ plugin: 'saprel', key: 'drafts' } as const, EMPTY_DRAFTS, { shape: 'drafts-1' })
function patch($: Engine, p: Partial<WormDrafts>) {
  return update($, drafts, s => ({ ...s, ...p }))
}

async function run($: Engine, cwd: string, argv: string[]) {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 60_000 })
    return { ok: r.exitCode === 0, out: r.stdout.trim(), err: r.stderr.trim() }
  } catch (error) {
    return { ok: false, out: '', err: String(error) }
  }
}
function git($: Engine, cwd: string, args: string[]) {
  return run($, cwd, ['git', ...args])
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const samePath = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

/** The rule line a flag drafts: `- <move> (inchworm: <flag id>)`. */
export function ruleLine(f: WormFlag): string {
  return `- ${oneLine(f.move ?? '')} (inchworm: ${f.id})`
}

/**
 * The shipped text plus `line` as the last line of the habits section. Inserted at a
 * character offset, so every other byte (each line's own ending) stays as shipped.
 */
export function addRule(shipped: string, line: string): string {
  // Each line with its own ending and its start offset.
  const rows: { text: string; eol: string; start: number }[] = []
  for (const m of shipped.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    if (m[0] === '' && m.index! >= shipped.length) break
    rows.push({ text: m[1]!, eol: m[2]!, start: m.index! })
  }
  let at = rows.findIndex(r => RULES_END.test(r.text))
  if (at < 0) at = rows.length
  while (at > 0 && rows[at - 1]!.text.trim() === '') at--
  const prev = rows[at - 1]
  const eol = prev?.eol || /\r\n|\n|\r/.exec(shipped)?.[0] || '\n'
  if (prev && prev.eol === '') return `${shipped}${eol}${line}` // the last line had no ending
  const offset = at < rows.length ? rows[at]!.start : shipped.length
  return `${shipped.slice(0, offset)}${line}${eol}${shipped.slice(offset)}`
}

/** A flag Forge has a move for: only such a flag can be drafted. */
export const hasMove = (f: WormFlag) => oneLine(f.move ?? '') !== '' && !NO_MOVE.test(f.move ?? '')

/** One session's flags, named by the session (its transcript's name; null when flag-now did not say). */
export type SessionFlags = { session: string | null; flags: WormFlag[] }

/** The sessions each flag was seen in, with one more session's flags: distinct, kept up to NOISE_AFTER each. */
export function addSeen(prev: Record<string, string[]>, s: SessionFlags): Record<string, string[]> {
  if (!s.session) return prev
  const out = { ...prev }
  for (const f of s.flags) {
    const had = out[f.id] ?? []
    if (!had.includes(s.session) && had.length < NOISE_AFTER) out[f.id] = [...had, s.session]
  }
  return out
}

/** A ledger row that is real rot some session made: not Saprel's own damage, traced to a session. */
const sessionRot = (r: LedgerRow) => r.kind !== 'saprel damage' && !!r.session

/** Each flag's sessions of real rot: the distinct sessions of ledger rows whose flags name it (his own damage is no session's). */
export function rotSessions(rows: LedgerRow[]): Record<string, string[]> {
  const out: Record<string, Set<string>> = {}
  for (const r of rows) {
    if (!sessionRot(r)) continue
    for (const id of r.flags ?? []) {
      const s = out[id] ?? new Set<string>()
      s.add(r.session!)
      out[id] = s
    }
  }
  return Object.fromEntries(Object.entries(out).map(([id, s]) => [id, [...s]]))
}

/**
 * Every flag judged by damage: true when it preceded rot in TRUE_AFTER sessions; noise when seen in NOISE_AFTER
 * sessions and never followed by rot; else open. Judged afresh each time, so a noise flag that later precedes rot is not noise.
 */
export function judgeFlags(rot: Record<string, string[]>, seen: Record<string, string[]>): Record<string, FlagJudged> {
  const out: Record<string, FlagJudged> = {}
  for (const id of new Set([...Object.keys(rot), ...Object.keys(seen)])) {
    const r = rot[id]?.length ?? 0
    const s = seen[id]?.length ?? 0
    out[id] = { verdict: r >= TRUE_AFTER ? 'true' : r === 0 && s >= NOISE_AFTER ? 'noise' : 'open', rot: r, seen: s }
  }
  return out
}

/** Finds (or makes) the worm worktree on `worm-drafts`. Null when it cannot, or the path holds something else. */
async function wormTree($: Engine, top: string): Promise<string | null> {
  const wt = `${top}/${TREE_REL}`
  // Its own checkout only: a plain folder there answers the main repo's top, never the tree's.
  const ours = async () => {
    const r = await git($, wt, ['rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'])
    const [where = '', branch = ''] = r.out.split(/\r?\n/)
    return r.ok && samePath(where, wt) && branch === DRAFT_BRANCH
  }
  if (await ours()) return wt
  if (await $.fs.exists(wt)) {
    await patch($, { note: `${TREE_REL} holds something that is not its worktree; it drafts nothing` })
    return null
  }
  const has = await git($, top, ['rev-parse', '--verify', '--quiet', `refs/heads/${DRAFT_BRANCH}`])
  const made = has.ok
    ? await git($, top, ['worktree', 'add', wt, DRAFT_BRANCH])
    : await git($, top, ['worktree', 'add', '-b', DRAFT_BRANCH, wt, 'HEAD'])
  if (!made.ok || !(await ours())) {
    await patch($, { note: `could not make its worktree: ${made.err.split('\n')[0] ?? ''}`.slice(0, 160) })
    return null
  }
  return wt
}

/**
 * The only writer of `worm-drafts`: in the worm tree, back to the main tree's HEAD,
 * SKILL.md = the shipped text plus `line`, one commit. Every git call runs in `wt`.
 */
async function writeDraft($: Engine, wt: string, flag: string, line: string, shipped: string): Promise<WormDraft | string> {
  const failed = `the draft for ${flag} did not commit`
  // The main worktree is listed first; its HEAD is the draft's base.
  const list = await git($, wt, ['worktree', 'list', '--porcelain'])
  const base = /^HEAD ([0-9a-f]{40})$/m.exec(list.out)?.[1]
  if (!list.ok || !base) return failed
  if (!(await git($, wt, ['reset', '--hard', base])).ok) return failed
  // The draft is HEAD's SKILL.md plus one line: a main tree with SKILL.md edits not yet committed drafts nothing.
  const committed = await $.fs.read(`${wt}/${SKILL_REL}`).catch(() => null)
  if (committed !== shipped) return `the shipped SKILL.md differs from the one committed at HEAD; ${flag} is not drafted`
  await $.fs.write(`${wt}/${SKILL_REL}`, addRule(shipped, line))
  if (!(await git($, wt, ['add', '--', SKILL_REL])).ok) return failed
  if (!(await git($, wt, [...AUTHOR, 'commit', '-m', `inchworm draft: ${flag}`])).ok) return failed
  const sha = await git($, wt, ['rev-parse', 'HEAD'])
  const hash = await git($, wt, ['rev-parse', `HEAD:${SKILL_REL}`])
  if (!sha.ok || !hash.ok) return failed
  return { flag, line, sha: sha.out, hash: hash.out, at: Date.now() }
}

// Two measures never draft at once: each considerDrafts waits for the one before it.
let turn: Promise<unknown> = Promise.resolve()

/**
 * After a measure: counts the session as seen for its flags, judges every flag by the rot ledger and, when a
 * true flag with a move is in this measure and no draft is open, drafts it (Silk `DRAFT <id>`). An open draft
 * closes once its line is in the shipped SKILL.md. The same session measured again is seen once.
 */
export function considerDrafts($: Engine, cwd: string, now: SessionFlags): Promise<WormDraft | null> {
  const mine = turn.then(() => considerNow($, cwd, [now], true))
  turn = mine.catch(() => undefined)
  return mine
}

/** The look back (`/inchworm past`): past sessions, each measured whole, are seen and judged like live ones. */
export function considerPast($: Engine, cwd: string, sessions: SessionFlags[]): Promise<WormDraft | null> {
  const mine = turn.then(() => considerNow($, cwd, sessions, false))
  turn = mine.catch(() => undefined)
  return mine
}

async function considerNow($: Engine, cwd: string, sessions: SessionFlags[], live: boolean): Promise<WormDraft | null> {
  const d = await read($, drafts)
  const seen = sessions.reduce(addSeen, d.seen ?? {})
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || top.out === '' || top.out.includes('\n')) return null
  const rows = await loadLedger($, top.out)
  const judged = judgeFlags(rotSessions(rows), seen)
  await patch($, { seen, judged, sessions: addSessions(d.sessions ?? {}, sessions, live) })
  await judgeShips($, top.out, rows)
  // The flags these sessions raised (the newest move per id), true ones only, the most rot first.
  const byId = new Map<string, WormFlag>()
  for (const s of sessions) for (const f of s.flags) if (hasMove(f)) byId.set(f.id, f)
  const ready = [...byId.values()]
    .filter(f => judged[f.id]?.verdict === 'true')
    .sort((a, b) => judged[b.id]!.rot - judged[a.id]!.rot)
  if (ready.length === 0 && !d.open) return null

  // A repo without lsx-workflow (Saprel burrows anywhere): flags are judged above, but there is no skill to draft into.
  const shipped = await $.fs.read(`${top.out}/${SKILL_REL}`).catch(() => null)
  if (shipped === null) {
    await patch($, { note: `this repo has no lsx-workflow skill (${SKILL_REL})` })
    return null
  }
  if (d.open) {
    if (!shipped.includes(d.open.line)) return null // one open draft at a time
    await patch($, { open: null, note: `${d.open.flag} shipped` })
  }
  const next = ready.find(f => !shipped.includes(oneLine(f.move!)) && !d.drafted.includes(ruleLine(f)))
  if (!next) return null

  const wt = await wormTree($, top.out)
  if (!wt) return null
  const line = ruleLine(next)
  const draft = await writeDraft($, wt, next.id, line, shipped)
  if (typeof draft === 'string') {
    await patch($, { tree: wt, note: draft })
    return null
  }
  await update($, drafts, s => ({
    ...s,
    open: draft,
    tree: wt,
    drafted: [...s.drafted, line].slice(-KEEP_DRAFTED),
    note: `drafted ${next.id}`,
  }))
  await say($, 'inchworm', `DRAFT ${next.id}`)
  return draft
}

/** The trial script (Forge replay on the shipped skill and the draft; its verdict is decide()'s alone). */
export const TRIAL_REL = 'hub-tools/wormtrial/worm-trial.js'
export const TRIAL_OUT_REL = '.work/worm-trial'
/** A full trial is 2 x 6 tasks x 3 runs of `claude -p`, each up to 20 minutes. */
export const TRIAL_TIMEOUT_MS = 12 * 60 * 60_000
/** decide()'s line, or a sized trial's early stop (a certain NOSHIP: it can never say ship=true). */
const VERDICT = /^TRIAL ship=(?:(true|false) savings (-?[\d.]+) % passes (\d+)\/(\d+)|false stopped at (\d+)\/(\d+) runs: .+)$/m

let trying = false

/**
 * `/inchworm trial`: runs worm-trial.js on the shipped skill and the open draft, keeps
 * the verdict under the draft hash the trial measured, and says `TRIAL <flag> SHIP|NOSHIP`.
 * It never judges: ship is the verdict line's, and a trial of other bytes than the
 * open draft's hash never counts as ship. One trial at a time. Returns the line, or why not.
 */
export async function runTrial($: Engine, cwd: string): Promise<string> {
  const d = await read($, drafts)
  if (!d.open || !d.tree) return 'no open draft to try'
  if (trying) return 'a trial is already running'
  trying = true
  const open = d.open
  try {
    const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
    if (!top.ok || top.out === '' || top.out.includes('\n')) return 'not in a git repo'
    const out = `${top.out}/${TRIAL_OUT_REL}/${open.hash}.json`
    const skillDir = SKILL_REL.slice(0, SKILL_REL.lastIndexOf('/'))
    let stdout = ''
    let why = ''
    try {
      const r = await $.process.run(
        ['node', toolPath($, top.out, TRIAL_REL), `${top.out}/${skillDir}`, `${d.tree}/${skillDir}`, out, '--flag', open.flag],
        { cwd: top.out, timeoutMs: TRIAL_TIMEOUT_MS },
      )
      stdout = r.stdout
      if (r.exitCode !== 0) why = (r.stderr.trim() || `worm-trial exited ${r.exitCode}`).split('\n')[0]!.slice(0, 160)
    } catch (error) {
      why = String(error).slice(0, 160)
    }
    const m = why ? null : VERDICT.exec(stdout)
    if (!m) {
      await patch($, { note: `the trial of ${open.flag} gave no verdict: ${why || 'no TRIAL line'}`.slice(0, 200) })
      return `no verdict: ${why || 'no TRIAL line'}`
    }
    // The trial names the draft bytes it ran; a verdict on other bytes is no ship for this draft.
    let measured = ''
    try {
      measured = (JSON.parse(await $.fs.read(out)) as { draft?: { hash?: string } }).draft?.hash ?? ''
    } catch {
      measured = ''
    }
    const same = measured === open.hash
    const ship = same && m[1] === 'true'
    const trial = { flag: open.flag, hash: open.hash, ship, line: m[0], at: Date.now() }
    await patch($, { trial, note: same ? `trial of ${open.flag}: ${m[0]}` : `the trial ran other bytes than the draft ${open.hash}` })
    await say($, 'inchworm', `TRIAL ${open.flag} ${ship ? 'SHIP' : 'NOSHIP'}`)
    // A NOSHIP on this very draft closes it (its line stays in `drafted`, so it is never drafted again).
    if (same && !ship) await patch($, { open: null, note: `${open.flag} did not ship: ${m[0]}` })
    if (ship && (await read($, drafts)).evolve) await shipDraft($, top.out)
    return m[0]
  } finally {
    trying = false
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EVOLVE ("Evolve" 4). `ship()` is the only writer of the live skill: it refuses
// unless evolve is on (typed by the user, off by default) AND the last trial said
// ship AND that verdict names this draft's hash. It writes the draft's bytes only
// when they still are the live SKILL.md plus the one line, and bumps skill-version.json.
// ─────────────────────────────────────────────────────────────────────────────

export const VERSION_REL = '.claude/skills/lsx-workflow/skill-version.json'
/** One automatic trial a day at most, and only with evolve on. */
export const AUTO_TRIAL_EVERY_MS = 24 * 60 * 60_000

/** `/inchworm evolve on|off`. */
export async function setEvolve($: Engine, on: boolean) {
  await patch($, { evolve: on, note: `evolve ${on ? 'on' : 'off'}` })
}

/** Merges the open draft into the live skill when every gate holds; returns what it did, or why not. */
export async function shipDraft($: Engine, cwd: string): Promise<string> {
  const d = await read($, drafts)
  if (!d.evolve) return 'evolve is off'
  const open = d.open
  if (!open || !d.tree) return 'no open draft'
  const t = d.trial
  if (!t || t.ship !== true || t.hash !== open.hash || t.flag !== open.flag) return `no ship verdict for the draft ${open.hash}`
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || top.out === '' || top.out.includes('\n')) return 'not in a git repo'
  // The bytes it writes are the ones the trial judged: the worm tree's file hashes to the draft's blob.
  const blob = await git($, d.tree, ['hash-object', '--', SKILL_REL])
  if (!blob.ok || blob.out !== open.hash) return `the worm tree's SKILL.md is not the draft ${open.hash}`
  const draft = await $.fs.read(`${d.tree}/${SKILL_REL}`)
  const live = await $.fs.read(`${top.out}/${SKILL_REL}`)
  if (addRule(live, open.line) !== draft) {
    await patch($, { note: `the live skill changed since the draft of ${open.flag}; not shipped` })
    return 'the live skill changed since the draft'
  }
  const next = await nextVersion($, top.out, `inchworm: ${open.line} (${t.line})`)
  if (typeof next === 'string') return `${next}; not shipped`
  await $.fs.write(`${top.out}/${SKILL_REL}`, draft)
  await $.fs.write(next.path, next.text)
  const { version } = next
  await update($, drafts, s => {
    const record: WormShipped = { flag: open.flag, line: open.line, version, at: Date.now(), seq: lastSeq(s.sessions ?? {}), verdict: 'pending' }
    return { ...s, open: null, trial: null, note: `shipped ${open.flag} as v${version}`, shipped: [...(s.shipped ?? []), record].slice(-KEEP_SHIPPED) }
  })
  await say($, 'inchworm', `SHIP ${open.flag} v${version}`)
  return `shipped ${open.flag} as v${version}`
}

/** skill-version.json one version on, with a change note: its path, text and new version, or why it cannot. */
async function nextVersion($: Engine, top: string, note: string): Promise<{ path: string; text: string; version: number } | string> {
  const path = `${top}/${VERSION_REL}`
  let meta: { version?: number; shippedAt?: string; changes?: unknown[] } & Record<string, unknown>
  try {
    meta = JSON.parse((await $.fs.read(path)).replace(/^﻿/, ''))
  } catch {
    return 'skill-version.json is unreadable'
  }
  if (typeof meta.version !== 'number') return 'skill-version.json has no version'
  const version = meta.version + 1
  const at = new Date().toISOString()
  const changes = Array.isArray(meta.changes) ? meta.changes : []
  const next = { ...meta, version, shippedAt: at, changes: [...changes, { version, at, note }] }
  return { path, text: `${JSON.stringify(next, null, 4)}\n`, version }
}

// ─────────────────────────────────────────────────────────────────────────────
// ROLLBACK (2026-12-05-worm-saprel-loop.md, loop 6). A ship is judged by real rot per session: ledger rows that
// are not Saprel's damage and name a session, divided by the sessions measured. The JUDGE_AFTER sessions first
// measured after the ship are compared with the JUDGE_AFTER measured last before it; a fall keeps the rule (KEPT),
// anything else takes its line out of the live skill again (ROLLBACK, a new version), with evolve on only.
// ─────────────────────────────────────────────────────────────────────────────

/** Sessions after a ship before it is judged (spec: "5 sessions"). */
export const JUDGE_AFTER = 5
const KEEP_SHIPPED = 50
const KEEP_SESSIONS = 400

/** The newest session order among the measured sessions (0 when none was measured live). */
export const lastSeq = (sessions: Record<string, number>) => Math.max(0, ...Object.values(sessions))

/**
 * The measured sessions with these ones added: a session keeps the order it was first given. A live measure gives
 * each new session the next order; a look-back gives 0 (it is past, before any ship it could judge).
 */
export function addSessions(prev: Record<string, number>, sessions: SessionFlags[], live: boolean): Record<string, number> {
  const out = { ...prev }
  let seq = lastSeq(out)
  for (const s of sessions) if (s.session && !(s.session in out)) out[s.session] = live ? ++seq : 0
  if (Object.keys(out).length <= KEEP_SESSIONS) return out
  return Object.fromEntries(Object.entries(out).sort((a, b) => a[1] - b[1]).slice(-KEEP_SESSIONS))
}

/** Rot per session over the sessions before and after a ship at order `seq`: `JUDGE_AFTER` each side at most. */
export type RotWindow = { sessions: number; rot: number; rate: number }
export function rotRates(rows: LedgerRow[], sessions: Record<string, number>, seq: number): { before: RotWindow; after: RotWindow } {
  const inOrder = Object.entries(sessions).sort((a, b) => a[1] - b[1])
  const before = inOrder.filter(([, n]) => n <= seq).slice(-JUDGE_AFTER).map(([s]) => s)
  const after = inOrder.filter(([, n]) => n > seq).slice(0, JUDGE_AFTER).map(([s]) => s)
  const win = (names: string[]): RotWindow => {
    const set = new Set(names)
    const rot = rows.filter(r => sessionRot(r) && set.has(r.session!)).length
    return { sessions: names.length, rot, rate: names.length === 0 ? 0 : rot / names.length }
  }
  return { before: win(before), after: win(after) }
}

/** The verdict once JUDGE_AFTER sessions came after the ship: kept only when rot per session fell; else null (wait). */
export function shipVerdict(r: { before: RotWindow; after: RotWindow }): 'kept' | 'rollback' | null {
  if (r.after.sessions < JUDGE_AFTER) return null
  return r.before.sessions > 0 && r.after.rate < r.before.rate ? 'kept' : 'rollback'
}

/** The live text without `line` (and its own line ending), byte for byte otherwise; null when the line is not there. */
export function removeRule(live: string, line: string): string | null {
  for (const m of live.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    if (m[0] === '' && m.index! >= live.length) break
    if (m[1] !== line) continue
    // The last line has no ending: the one before it loses its ending instead, as addRule added it.
    const head = m[2] === '' ? live.slice(0, m.index!).replace(/(\r\n|\n|\r)$/, '') : live.slice(0, m.index!)
    return head + live.slice(m.index! + m[0].length)
  }
  return null
}

/** Judges each pending ship whose window is full: Silk KEPT, or the line out of the live skill and Silk ROLLBACK. */
async function judgeShips($: Engine, top: string, rows: LedgerRow[]) {
  const d = await read($, drafts)
  for (const s of d.shipped ?? []) {
    if (s.verdict !== 'pending') continue
    const verdict = shipVerdict(rotRates(rows, d.sessions ?? {}, s.seq))
    if (!verdict) continue
    if (verdict === 'kept') {
      await setShipped($, s, { verdict: 'kept' }, `kept ${s.flag}: rot per session fell`)
      await say($, 'inchworm', `KEPT ${s.flag}`)
      continue
    }
    if (!(await read($, drafts)).evolve) {
      await patch($, { note: `${s.flag} should be rolled back (rot per session did not fall), but evolve is off` })
      continue
    }
    const live = await $.fs.read(`${top}/${SKILL_REL}`)
    const without = removeRule(live, s.line)
    if (without === null) {
      await setShipped($, s, { verdict: 'rollback', rolledTo: null }, `${s.flag}'s line is already out of the live skill`)
      continue
    }
    const next = await nextVersion($, top, `inchworm rollback: ${s.line} (rot per session did not fall in ${JUDGE_AFTER} sessions)`)
    if (typeof next === 'string') {
      await patch($, { note: `${s.flag} not rolled back: ${next}` })
      continue
    }
    await $.fs.write(`${top}/${SKILL_REL}`, without)
    await $.fs.write(next.path, next.text)
    await setShipped($, s, { verdict: 'rollback', rolledTo: next.version }, `rolled back ${s.flag} as v${next.version}`)
    await say($, 'inchworm', `ROLLBACK ${s.flag} v${next.version}`)
  }
}

function setShipped($: Engine, s: WormShipped, p: Partial<WormShipped>, note: string) {
  return update($, drafts, d => ({
    ...d, note, shipped: (d.shipped ?? []).map(x => (x.version === s.version && x.flag === s.flag ? { ...x, ...p } : x)),
  }))
}

/** `/inchworm status`: each shipped rule with its rot per session before and after, and its verdict. */
export async function shipStatus($: Engine, cwd: string): Promise<string> {
  const d = await read($, drafts)
  const head = `Evolve is ${d.evolve ? 'on' : 'off'}. I measured ${Object.keys(d.sessions ?? {}).length} sessions.`
  const ships = d.shipped ?? []
  if (ships.length === 0) return `${head} I have shipped no rule yet${d.open ? `; my draft for ${d.open.flag} is open` : ''}.`
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  const rows = top.ok && top.out !== '' && !top.out.includes('\n') ? await loadLedger($, top.out) : []
  const fix = (n: number) => n.toFixed(2)
  const lines = ships.map(s => {
    const r = rotRates(rows, d.sessions ?? {}, s.seq)
    const rates = `rot per session ${fix(r.before.rate)} over ${r.before.sessions} sessions before, ${fix(r.after.rate)} over ${r.after.sessions} after`
    const what = s.verdict === 'kept' ? 'kept'
      : s.verdict === 'rollback' ? (s.rolledTo ? `rolled back as v${s.rolledTo}` : 'rolled back (its line was already gone)')
      : `waiting for ${JUDGE_AFTER - Math.min(r.after.sessions, JUDGE_AFTER)} more sessions`
    return `${s.flag} (v${s.version}): ${rates}; ${what}.`
  })
  return [head, ...lines].join(' ')
}

/** After a measure: with evolve on, an open draft with no verdict of its own gets one trial a day. */
export async function autoTrial($: Engine, cwd: string): Promise<boolean> {
  const d = await read($, drafts)
  if (!d.evolve || !d.open || trying) return false
  if (d.trial && d.trial.hash === d.open.hash) return false
  if (Date.now() - (d.autoTrialAt ?? 0) < AUTO_TRIAL_EVERY_MS) return false
  await patch($, { autoTrialAt: Date.now() })
  void runTrial($, cwd).catch(error => $.ui.log(`inchworm trial: ${String(error)}`, { to: 'debug' }))
  return true
}

export async function readDrafts($: Engine): Promise<WormDrafts> {
  return read($, drafts)
}

export { drafts as draftsAtom }
