import type { EngineInterface } from 'claude-code'

import type { Finding } from '../types'
import { citeCommit, citedData } from './cite'
import { freshen, lastHandedOver, saprelTurn } from './janitor'
import { CHECK_SUFFIX, landTends, tendLandingsPath } from './land'
import { say } from './silk'
import { readForWrite, writeJson, writeText } from './spare'
import { mayTend, nextTend, patchTend, readTend, tendKey, tendRunning } from './tend'
import type { Unsized } from './tend'
import { ACCEPT_CODES, acceptWarning, jarEntry, judgePending, judgeWarnings, landWarningFix, mcRoot, recordFix, serverStarts, warnFixesPath, warnPrompt } from './wormwarn'
import type { DefaultsOf, WarnFix } from './wormwarn'

// ─────────────────────────────────────────────────────────────────────────────
// KNOB TENDING END TO END (plan inchworm-tend IT2; spec docs/superpowers/specs/2026-12-08-inchworm-tends.md).
// When Saprel rests with nothing edible, the inchworm takes one unmeasured knob he handed over (PASS), briefs one agent
// in its own worktree (<repo>-wormtend, branch worm-tend, following the live HEAD) to find the data that sizes it, and
// settles the verdict: SIZED/CITED commits land through land.ts past the citation check, UNSIZED writes no code and
// waits for its data, a knob in the user's files becomes one queue row. Files, all under <live>/.work/inchworm/:
// tended.json { rows: TendRow[] }, unsized.json { rows: Unsized[] }, evidence/ (the data tend comments cite).
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const TEND_SUFFIX = '-wormtend'
export const TEND_BRANCH = 'worm-tend'
/** agentfit.py pick --role fix --task inchworm-tend: sonnet at medium; `.claude/agents/inchworm.md` pins the pair. */
export const TEND_AGENT = 'inchworm:inchworm'
export const TEND_MODEL = 'sonnet'
export const TEND_FIT =
  'Fit: role=fix task=inchworm-tend budget=150k/200k. Land at 150k and stop at 200k of your own context: return what is proven plus LEFT: lines for the rest.'
/** Knobs (IT2) and repeat warnings (IT3: their fix lands in the MC tree through wormwarn.ts, not here). */
export const TENDED_KINDS = ['unmeasured knob', 'repeat warning']
/** Where the agent writes the data it cites; settle copies it to the same path in the user's tree. */
export const EVIDENCE_DIR = '.work/inchworm/evidence'
const FIRST_TEND_MS = 4 * 60_000 // after Saprel's first bite (3 min) has had its say
const TEND_EVERY_MS = 5 * 60_000 // Saprel's BITE_EVERY_MS: the same rhythm

export const tendedPath = (live: string) => `${live}/.work/inchworm/tended.json`
export const unsizedPath = (live: string) => `${live}/.work/inchworm/unsized.json`
export const leadQueuePath = (live: string) => `${live}/.work/inchworm/queue.md`

export type TendVerdict = 'SIZED' | 'CITED' | 'UNSIZED' | 'QUEUED' | 'FIXED' | 'ACCEPT' | 'MUTE'
/** `code`: an ACCEPT's reason; `fix`: a FIXED warning's MC commit; `refused`: why its proposal did not land. */
export type TendRow = { key: string; where: string; verdict: TendVerdict; at: string; commits?: string[]; need?: string; code?: string; fix?: string; refused?: string }
const isWarning = (where: string) => where.startsWith('logs/')

const rowsOf = <T>(j: Record<string, unknown>): T[] => (Array.isArray(j.rows) ? (j.rows as T[]) : [])
const hyphen = (kind: string) => kind.replace(/ /g, '-')

async function git($: Engine, cwd: string, args: string[]) {
  try {
    const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 60_000 })
    return { ok: r.exitCode === 0, out: r.stdout.trim(), err: r.stderr.trim() }
  } catch (error) {
    return { ok: false, out: '', err: String(error) }
  }
}

/** The user's repo root for a session folder, or null inside one of the workers' own checkouts. */
export async function liveRoot($: Engine, cwd: string): Promise<string | null> {
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || top.out === '') return null
  if ([TEND_SUFFIX, '-caterpillar', CHECK_SUFFIX].some(s => top.out.endsWith(s)) || top.out.includes('/.work/')) return null
  return top.out
}

/** The inchworm's checkout (made once, like Saprel's burrow), brought to the live HEAD when nothing of its own waits. */
async function tendTree($: Engine, live: string): Promise<string | null> {
  const wt = `${live}${TEND_SUFFIX}`
  const there = await git($, wt, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!(there.ok && there.out === TEND_BRANCH)) {
    const hasBranch = await git($, live, ['rev-parse', '--verify', '--quiet', `refs/heads/${TEND_BRANCH}`])
    const made = hasBranch.ok
      ? await git($, live, ['worktree', 'add', wt, TEND_BRANCH])
      : await git($, live, ['worktree', 'add', '-b', TEND_BRANCH, wt, 'HEAD'])
    if (!made.ok) {
      $.ui.log(`inchworm: could not make its worktree: ${made.err}`, { to: 'debug' })
      return null
    }
  }
  const r = await freshen($, wt, live, TEND_BRANCH, tendLandingsPath(live))
  return r === 'failed' || r === 'dirty' ? null : wt
}

/** The brief: one knob, find the data, then one verdict. */
export function tendPrompt(wt: string, live: string, f: Finding): string {
  const file = f.where.slice(0, f.where.lastIndexOf(':'))
  return [
    'You are the inchworm: you measure a setting nobody measured, and fix it only with the data cited. You speak only SILK. No prose.',
    '',
    TEND_FIT,
    '',
    `REALM ${wt}  (branch ${TEND_BRANCH}; never leave it, never switch branch, never push; never write in ${live} except under ${live}/${EVIDENCE_DIR})`,
    `KNOB  ${f.where}  ${f.text.trim()}`,
    `WHY   ${f.why}`,
    '',
    `1. Read ${file} around the knob: what does the value bound (a timeout, a count, a cap)?`,
    `2. Find stored data that sizes it, in ${live}: .work/rundigest/ (gate logs with durations), .work/** ledgers and json,`,
    '   hub-tools/testall cache, session transcripts via hub-tools/sight (node hub-tools/sight/part-runs.js). Read; never rerun a long job.',
    `3. Write what you measured to ${live}/${EVIDENCE_DIR}/<short-name>.json (the numbers, how many samples, their source paths).`,
    '4. One verdict:',
    `   SIZED: the data supports another value. Change the value; directly above it put one comment line that says "measured"`,
    `     and names ${EVIDENCE_DIR}/<short-name>.json and the number that sized it (that number must be in that file).`,
    '   CITED: the data shows the value is right. Add only that comment line above it.',
    '   UNSIZED: no data can size it yet. Change no file in the realm; name the file whose existence would size it.',
    `   Commit SIZED/CITED as one commit: git -C "${wt}" -c user.name=inchworm -c user.email=inchworm@localhost commit -qam "silk: SIZED|CITED ${f.where}"`,
    '   A number in a script or a guess is not data. Never edit tests, hooks, settings, CLAUDE.md or the skill.',
    '',
    'Your final message is ONLY these Silk lines:',
    `  TEND ${hyphen(f.kind)} ${f.where}`,
    `  SIZED ${f.where}   |   CITED ${f.where}   |   UNSIZED ${f.where} <path of the data it needs>`,
  ].join('\n')
}

/** An UNSIZED need as a path relative to the root: forward slashes, a root prefix (longest first) and a trailing "(note)" cut. */
export function needPath(raw: string, roots: string[]): string {
  let p = raw.replace(/\\/g, '/').replace(/\s+\(.*\)\s*$/, '').trim()
  for (const r of [...roots].map(r => r.replace(/\\/g, '/').replace(/\/+$/, '')).sort((a, b) => b.length - a.length))
    if (p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) { p = p.slice(r.length + 1); break }
  return p
}

/** The verdict in an agent's report: its last SIZED/CITED/UNSIZED/FIXED/ACCEPT line; MUTE when there is none (or an unknown ACCEPT code). */
export function readVerdict(text: string): { verdict: TendVerdict; need?: string; code?: string } {
  const lines = text
    .split('\n')
    .map(l => l.trim().replace(/^[`*\-\s]+|[`*\s]+$/g, ''))
    .filter(l => /^(SIZED|CITED|UNSIZED|FIXED|ACCEPT) \S+:\d+/.test(l))
  const last = lines[lines.length - 1]
  if (!last) return { verdict: 'MUTE' }
  const [verb, , arg] = last.split(/\s+/)
  // The need is the rest of the line: a path may hold spaces ("my repo").
  if (verb === 'UNSIZED') return { verdict: 'UNSIZED', need: last.split(/\s+/).slice(2).join(' ') }
  if (verb === 'ACCEPT') return ACCEPT_CODES.includes(arg ?? '') ? { verdict: 'ACCEPT', code: arg } : { verdict: 'MUTE' }
  return { verdict: verb as TendVerdict }
}

async function addRow($: Engine, live: string, row: TendRow): Promise<void> {
  const path = tendedPath(live)
  const j = await readForWrite($, path)
  await writeJson($, path, { ...j, rows: [...rowsOf<TendRow>(j), row].slice(-1000) })
}

/** One queue row for a knob in the user's files: the inchworm sizes nothing there and edits nothing. */
export function queueRow(f: Finding, now: Date = new Date()): string {
  const t = now.toISOString().slice(0, 15).replace('T', ' ')
  return `| ${t}x | inchworm-tend: the unmeasured knob at ${f.where} (\`${f.text.trim().replace(/\|/g, '\\|')}\`) is in your files (hooks, settings, CLAUDE.md or the skill), so the inchworm only queues it. Recommended: size it from stored runs and cite the data above it, or tell me to accept it as is | \`grep -n\` the line shows a comment citing a data file | say "tend ${f.where}" or "accept ${f.where}" |`
}

/** The length of an UNSIZED need under the root, or -1 when it is missing, unreadable or unnamed. */
async function needSize($: Engine, live: string, need: string): Promise<number> {
  if (!need) return -1
  return $.fs.read(`${live}/${need}`).then(b => String(b).length, () => -1)
}

async function queue($: Engine, live: string, f: Finding): Promise<void> {
  const path = leadQueuePath(live)
  const body = await $.fs.read(path).then(String, () => '')
  await writeText($, path, `${body}${body === '' || body.endsWith('\n') ? '' : '\n'}${queueRow(f)}\n`)
}

/**
 * One tend, if one may start: the user's hold, a running tend or bite, and Saprel's edible rot refuse first; then the
 * next knob of `found` (nextTend) is queued (the user's files) or handed to one agent. Answers what it did.
 */
export async function tendNext($: Engine, live: string, found: Finding[], force = false): Promise<string> {
  const t = await readTend($)
  const s = await saprelTurn($)
  const why = mayTend({ tendHeld: t.held, biting: s.biting, tending: await tendRunning($), edible: s.edible })
  if (why !== '') return `The inchworm waits: ${why}.`
  if (!force) {
    const info = await $.session.info()
    if (info.state?.status !== 'idle') return 'The inchworm waits for the session to be idle.'
  }
  const rows = rowsOf<TendRow>(await readForWrite($, tendedPath(live)))
  const unsized = rowsOf<Unsized>(await readForWrite($, unsizedPath(live)))
  // A need already there at the verdict (live: an empty trial.log) is not new data: only a non-empty change counts.
  const have = new Set<string>()
  for (const u of unsized) {
    const size = await needSize($, live, u.need)
    if (size > 0 && size !== (u.size ?? 0)) have.add(u.need)
  }
  const tried = rows.filter(r => r.verdict !== 'UNSIZED').map(r => r.key)
  const pick = nextTend(found.filter(f => TENDED_KINDS.includes(f.kind)), tried, unsized, Date.now(), p => have.has(p))
  if (!pick) return 'Nothing to tend.'
  const f = pick.finding
  const key = tendKey(f)
  if (pick.action === 'queue') {
    await queue($, live, f)
    await addRow($, live, { key, where: f.where, verdict: 'QUEUED', at: new Date().toISOString() })
    await say($, 'inchworm', `QUEUED ${f.where}`)
    return `Queued for the user: ${f.where}.`
  }
  const mc = isWarning(f.where) ? await mcRoot($, live) : null
  if (isWarning(f.where) && !mc) return 'The inchworm knows no server repo (.work/saprel/runtime.json).'
  const wt = await tendTree($, live)
  if (!wt) return 'The inchworm has no clean worktree to tend in.'
  const base = (await git($, wt, ['rev-parse', 'HEAD'])).out
  const started = await $.agent.spawn({
    prompt: mc ? warnPrompt(wt, live, mc, f, TEND_FIT, EVIDENCE_DIR) : tendPrompt(wt, live, f),
    description: `inchworm: ${f.where}`,
    subagentType: TEND_AGENT,
    model: TEND_MODEL,
    cwd: wt,
  })
  if (started.deny !== undefined || !started.agentId) return `Could not start a tend: ${started.deny ?? 'no agent started'}`
  await patchTend($, { agentId: started.agentId, where: f.where, startedAt: Date.now(), key, base })
  await say($, 'inchworm', `TEND ${hyphen(f.kind)} ${f.where}`)
  return `Tending ${f.where}: ${f.text.trim()}`
}

/** Copies the evidence a tend commit cites under EVIDENCE_DIR from the worktree to the user's tree (when it is there). */
async function copyEvidence($: Engine, wt: string, live: string, sha: string): Promise<void> {
  const shown = await git($, wt, ['show', '--name-only', '--format=', sha])
  for (const file of shown.out.split('\n').map(s => s.trim()).filter(Boolean)) {
    const text = await $.fs.read(`${wt}/${file}`).then(String, () => null)
    if (text === null) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++)
      for (const p of citedData(lines, i).filter(p => p.startsWith(`${EVIDENCE_DIR}/`))) {
        if (await $.fs.exists(`${live}/${p}`).catch(() => false)) continue
        const body = await $.fs.read(`${wt}/${p}`).then(String, () => null)
        if (body !== null) await writeText($, `${live}/${p}`, body)
      }
  }
}

/**
 * A tend finished: its verdict is recorded (tended.json, unsized.json), an UNSIZED or silent tend's commits are dropped
 * (it writes no code), and SIZED/CITED commits land through landTends past the citation check.
 */
export async function settleTend(
  $: Engine,
  live: string,
  e: { agentId: string; text: string; status: string },
  defaults: DefaultsOf = (mc, jar, entry) => jarEntry($, mc, jar, entry),
): Promise<TendRow | null> {
  const t = await readTend($)
  if (!t.agentId || e.agentId !== t.agentId || !t.where) return null
  const wt = `${live}${TEND_SUFFIX}`
  const v = readVerdict(e.text)
  const key = t.key ?? t.where
  const base = t.base ?? ''
  const listed = base ? await git($, wt, ['rev-list', '--reverse', `${base}..HEAD`]) : { ok: false, out: '' }
  const commits = listed.ok ? listed.out.split('\n').map(s => s.trim()).filter(Boolean) : []
  const at = new Date().toISOString()
  const row: TendRow = { key, where: t.where, verdict: v.verdict, at, ...(commits.length > 0 ? { commits } : {}) }
  // A warning's tend writes nothing in the worktree: anything it committed there is dropped like an UNSIZED's.
  if (v.verdict === 'UNSIZED' || v.verdict === 'MUTE' || isWarning(t.where)) {
    if (base && commits.length > 0) await git($, wt, ['reset', '-q', '--hard', base])
    delete row.commits
    if (v.verdict === 'UNSIZED') {
      row.need = needPath(v.need ?? '', [live, wt])
      const j = await readForWrite($, unsizedPath(live))
      const kept = rowsOf<Unsized>(j).filter(u => u.key !== key)
      const size = await needSize($, live, row.need)
      await writeJson($, unsizedPath(live), { ...j, rows: [...kept, { key, need: row.need, at: Date.now(), size }] })
    }
  }
  const warning: Finding = { kind: 'repeat warning', where: t.where, text: key.slice(key.indexOf('|') + 1), why: '' }
  if (v.verdict === 'FIXED') {
    const r = await landWarningFix($, live, warning, defaults)
    if (r.fix) {
      await recordFix($, live, r.fix, await serverStarts($, live))
      row.fix = r.fix.commit
    } else row.refused = r.why
  }
  if (v.verdict === 'ACCEPT') {
    await acceptWarning($, live, warning, v.code!)
    row.code = v.code
  }
  await addRow($, live, row)
  await patchTend($, { agentId: null, where: null, startedAt: 0, key: undefined, base: undefined })
  if (row.refused) $.ui.log(`inchworm: the fix for ${t.where} did not land: ${row.refused}`, { to: 'debug' })
  else
    await say(
      $,
      'inchworm',
      v.verdict === 'UNSIZED'
        ? `UNSIZED ${t.where} ${row.need || '?'}`
        : v.verdict === 'MUTE'
          ? `MUTE ${e.status}`
          : v.verdict === 'ACCEPT'
            ? `ACCEPT ${t.where} ${v.code}`
            : `${v.verdict} ${t.where}`,
    )
  if (row.commits) {
    for (const sha of row.commits) await copyEvidence($, wt, live, sha)
    void landTends($, live, row.commits, (check, sha) => citeCommit($, check, live, sha)).catch(error =>
      $.ui.log(`inchworm: land: ${String(error)}`, { to: 'debug' }),
    )
  }
  return row
}

const VERDICT_ORDER: TendVerdict[] = ['SIZED', 'CITED', 'FIXED', 'ACCEPT', 'UNSIZED', 'QUEUED', 'MUTE']

/**
 * `/inchworm status`'s tending half: tended counts by verdict (the latest row per key), the needs still unsized,
 * the rows queued for the user, refused fixes, and the warning fixes by state (waiting, holds, reverted, damaged).
 */
export function tendTally(rows: TendRow[], unsized: Unsized[], fixes: WarnFix[], held: boolean, now: string | null): string {
  const latest = new Map<string, TendRow>()
  for (const r of rows) latest.set(r.key, r)
  const all = [...latest.values()]
  const head = held ? 'My tending is held.' : now ? `I am tending ${now}.` : 'My tending is released.'
  if (all.length === 0 && fixes.length === 0) return `${head} I have tended nothing yet.`
  const by = VERDICT_ORDER.map(v => [v, all.filter(r => r.verdict === v).length] as const).filter(([, n]) => n > 0)
  const parts = [`${head} I tended ${all.length}: ${by.map(([v, n]) => `${n} ${v}`).join(', ')}.`]
  const needs = unsized.filter(u => latest.get(u.key)?.verdict === 'UNSIZED')
  if (needs.length > 0)
    parts.push(`${needs.length} wait for data: ${needs.slice(0, 3).map(u => u.need || '?').join(', ')}${needs.length > 3 ? ', and more' : ''}.`)
  const queued = all.filter(r => r.verdict === 'QUEUED').length
  if (queued > 0) parts.push(`${queued} ${queued === 1 ? 'row waits' : 'rows wait'} for you in .work/inchworm/queue.md.`)
  const refused = all.filter(r => r.refused).length
  if (refused > 0) parts.push(`${refused} warning ${refused === 1 ? 'fix was' : 'fixes were'} refused before landing.`)
  if (fixes.length > 0) {
    const st = (s: WarnFix['state']) => fixes.filter(f => f.state === s).length
    parts.push(
      `Warning fixes in the server: ${st('waiting')} waiting for a finished start, ${st('holds')} hold, ${st('reverted')} reverted, ${st('damaged')} damaged.`,
    )
  }
  return parts.join(' ')
}

/** `/inchworm status`'s tending half, read from the user's tree. */
export async function tendStatus($: Engine): Promise<string> {
  if (!home) return 'The inchworm does not tend in this folder.'
  const t = await readTend($)
  return tendTally(
    rowsOf<TendRow>(await readForWrite($, tendedPath(home))),
    rowsOf<Unsized>(await readForWrite($, unsizedPath(home))),
    rowsOf<WarnFix>(await readForWrite($, warnFixesPath(home))),
    t.held,
    t.agentId ? t.where : null,
  )
}

let home: string | null = null

/** `/inchworm tend`: one tend now (still never past the hold, a bite, or Saprel's edible rot). */
export async function tendNow($: Engine): Promise<string> {
  if (!home) return 'The inchworm does not tend in this folder.'
  await judgeNow($, home)
  return tendNext($, home, lastHandedOver(), true)
}

/** The next-start judge of warning fixes and ACCEPTs, when one waits (runlogs.js runs only then). Never held: it undoes damage. */
export async function judgeNow($: Engine, live: string): Promise<string[]> {
  if (!(await judgePending($, live))) return []
  return judgeWarnings($, live, await serverStarts($, live))
}

/** How long after a verdict the next tend starts (the user asked: chain tends, no typing between them). */
const CHAIN_MS = 15_000
/** Queued knobs start no agent, so one step queues at most this many before it tends or stops. */
const QUEUE_RUN = 10

/** True when a settled tend starts the next one: a MUTE (the agent broke or said nothing) waits for the timer. */
export function chainsAfter(row: TendRow | null): boolean {
  return row !== null && row.verdict !== 'MUTE'
}

/** One idle-only tend step: the judge, then tends; a queued knob starts no agent, so the next one follows at once. */
async function tendStep($: Engine, live: string): Promise<void> {
  await judgeNow($, live)
  for (let i = 0; i < QUEUE_RUN; i++) {
    if (!(await tendNext($, live, lastHandedOver())).startsWith('Queued')) return
  }
}

function step($: Engine, live: string): void {
  void tendStep($, live).catch(error => $.ui.log(`inchworm: tend: ${String(error)}`, { to: 'debug' }))
}

/** Called from the mod's session.start: finds the user's repo, then tries a tend on Saprel's rhythm (idle only). */
export async function startTending($: Engine, cwd: string): Promise<void> {
  home = await liveRoot($, cwd)
  if (!home) return
  const live = home
  $.clock.after(FIRST_TEND_MS, () => step($, live))
  $.clock.every(TEND_EVERY_MS, () => step($, live))
}

/**
 * A finished agent's report, if it is the running tend's: settled, and its consumed note; else null. The mod allows one
 * agent.report hook, so the janitor's hook calls this for every report that is not his bite.
 */
export async function tendReport($: Engine, e: { agentId: string; text: string; status: string }): Promise<{ consumed: string } | null> {
  const t = await readTend($)
  if (!home || !t.agentId || e.agentId !== t.agentId) return null
  const live = home
  const row = await settleTend($, live, e)
  if (chainsAfter(row)) $.clock.after(CHAIN_MS, () => step($, live))
  return { consumed: 'inchworm tend: spoken in Silk, shown in the wormhole' }
}
