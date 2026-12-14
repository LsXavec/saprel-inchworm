import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Inchworm, Tend, WormDraft, WormFlag } from '../types'
import { autoTrial, considerDrafts, considerPast, readDrafts, runTrial, setEvolve, shipStatus, TREE_REL } from './drafts'
import type { SessionFlags } from './drafts'
import { EMPTY_SILK, HABITS, parseSilk, say } from './silk'
import { readTend, setTendHeld } from './tend'
import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// THE INCHWORM: Saprel's co-entity (spec docs/superpowers/specs/2026-12-04-inchworm-design.md).
// Saprel eats the symptom; the inchworm measures how the work is done and names
// the habit behind it. It measures, listens and speaks, and drafts one skill
// rule at a time in its own worktree (drafts.ts). It never writes the main tree
// and spawns no agents. Its one measuring command is the sight's flags.js.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const FIRST_MEASURE_MS = 60_000 // first measure a minute after the session starts
export const MEASURE_EVERY_MS = 10 * 60_000 // then every 10 minutes
export const LISTEN_EVERY_MS = 60_000 // it reads Saprel's SENSE lines once a minute
export const FLAG_NOW = 'hub-tools/sight/flags.js' // Saprel's sight (was Forge's flag-now.js)
const MAX_FLAGS_SAID = 5 // FLAG lines per measure, so one measure cannot flood the 40-line channel

/** The habit each kind of rot points to (hyphenated kind -> HABITS code). */
export const CAUSES: Record<string, string> = {
  'dead-code': 'DRIFT',
  'debug-leftover': 'NOCLEAN',
  'commented-out-code': 'SHELVE',
  'stale-marker': 'NOLEFT',
  'skipped-test': 'LOOSEGATE',
  'gate-rot': 'REDGATE',
  'unmeasured-knob': 'GUESSKNOB',
  'repeat-warning': 'LOUDLOG',
  'unrun-part': 'NORUN',
  'retired-reference': 'OLDPATH',
  lane: 'REDLANE',
}

export const EMPTY_INCHWORM: Inchworm = {
  mode: 'off',
  steps: 0,
  flags: [],
  measuredAt: 0,
  blindWhy: '',
  heard: [],
  sensed: {},
}
const inchworm = atom({ plugin: 'saprel', key: 'inchworm' } as const, EMPTY_INCHWORM, { shape: 'inchworm-1' })
// The channel, as silk.ts keeps it (same key and shape). Read only here: say() is its one writer.
const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })
function patch($: Engine, p: Partial<Inchworm>) {
  return update($, inchworm, s => ({ ...s, ...p }))
}

/**
 * flag-now.js stdout: a header `flag-now: <file>, <steps> steps since <t>, <n> flags`
 * then `  [fam/level] id: text` per flag, each followed by `     move: <fix>` (Forge's
 * corrective move, kept on the flag). `since` is the window's start (ms), null when it
 * is not a date; `session` the transcript's name without `.jsonl`, null when there is none.
 * Null when the header is missing.
 */
export function parseFlagNow(stdout: string): { steps: number; since: number | null; session: string | null; flags: WormFlag[] } | null {
  const head = /^flag-now: (.*?), (\d+) steps? since ([^,\s]*)/m.exec(stdout)
  if (!head) return null
  const at = Date.parse(head[3]!)
  const session = sessionName(head[1]!)
  const flags: WormFlag[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s+\[([\w-]+)\/([a-z]+)\] ([\w.:/-]+): (.*)$/.exec(line)
    if (m) {
      flags.push({ fam: m[1]!, level: m[2]!, id: m[3]!, text: m[4]!.trim() })
      continue
    }
    const move = /^\s+move: (.*\S)\s*$/.exec(line)
    const last = flags[flags.length - 1]
    if (move && last && last.move === undefined) last.move = move[1]!
  }
  return { steps: Number(head[2]), since: Number.isFinite(at) ? at : null, session, flags }
}

/** A transcript's file name or path as its session name (the ledger's): the base name without `.jsonl`. */
export function sessionName(file: string): string | null {
  const base = file.trim().split(/[\\/]/).pop() ?? ''
  return /\.jsonl$/i.test(base) ? base.slice(0, -'.jsonl'.length) || null : null
}

/** Runs flag-now.js on the repo and says what it measured, or that it is blind. */
export async function measure($: Engine, cwd: string): Promise<Inchworm> {
  let out = ''
  let why = ''
  try {
    const r = await $.process.run(['node', toolPath($, '', FLAG_NOW), cwd], { cwd, timeoutMs: 60_000 })
    out = r.stdout
    if (r.exitCode !== 0) why = (r.stderr.trim() || `flag-now exited ${r.exitCode}`).split('\n')[0]!.slice(0, 160)
  } catch (error) {
    why = String(error).slice(0, 160)
  }
  const got = why ? null : parseFlagNow(out)
  if (!got) {
    await say($, 'inchworm', 'WAIT BLIND')
    await patch($, { mode: 'blind', blindWhy: why || 'flag-now said nothing it could read', measuredAt: Date.now() })
    return read($, inchworm)
  }
  const before = new Set((await read($, inchworm)).flags.map(f => f.id))
  // A flag judged noise (seen often, never followed by rot) is spared: it is not said.
  const judged = (await readDrafts($)).judged ?? {}
  await say($, 'inchworm', `MEASURE ${got.steps} ${got.flags.length}`)
  for (const f of got.flags.filter(f => !before.has(f.id) && judged[f.id]?.verdict !== 'noise').slice(0, MAX_FLAGS_SAID))
    await say($, 'inchworm', `FLAG ${f.id} ${f.level}`)
  // A flag that preceded rot in 2 sessions becomes a draft on worm-drafts (drafts.ts); a failed draft is only logged.
  await considerDrafts($, cwd, { session: got.session, flags: got.flags }).catch(error => $.ui.log(`inchworm drafts: ${String(error)}`, { to: 'debug' }))
  // With evolve on, an untried open draft gets its trial (once a day at most); a SHIP verdict ships it.
  await autoTrial($, cwd).catch(error => $.ui.log(`inchworm trial: ${String(error)}`, { to: 'debug' }))
  await say($, 'inchworm', 'WAIT HELD')
  await patch($, { mode: 'waiting', steps: got.steps, flags: got.flags, measuredAt: Date.now(), blindWhy: '' })
  return read($, inchworm)
}

/** Answers every SENSE line of Saprel's it has not answered yet: HEAR, CAUSE when there is rot, then WAIT HELD. */
export async function listen($: Engine): Promise<number> {
  const w = await read($, inchworm)
  const heard = new Set(w.heard)
  const fresh = (await read($, silk)).lines.filter(
    l => l.who === 'saprel' && parseSilk(l.line)?.verb === 'SENSE' && !heard.has(`${l.at}|${l.line}`),
  )
  if (fresh.length === 0) return 0
  const sensed = { ...w.sensed }
  for (const l of fresh) {
    const [, kind = '', n = '0'] = l.line.split(' ')
    sensed[kind] = Number(n)
    await say($, 'inchworm', `HEAR ${kind} ${n}`)
    if (Number(n) > 0 && CAUSES[kind]) await say($, 'inchworm', `CAUSE ${kind} ${CAUSES[kind]}`)
  }
  await say($, 'inchworm', 'WAIT HELD')
  const keys = [...w.heard, ...fresh.map(l => `${l.at}|${l.line}`)].slice(-40)
  await patch($, { heard: keys, sensed })
  return fresh.length
}

/** Its one paragraph to the user, in its own voice. */
export function words(w: Inchworm, draft: WormDraft | null = null, tending: Pick<Tend, 'held' | 'where'> | null = null): string {
  if (w.mode === 'off') return 'I am the inchworm. I have not measured yet: I take my first step a minute after the session starts.'
  const parts: string[] = []
  if (w.mode === 'blind') parts.push(`I could not measure the work this time (${w.blindWhy}).`)
  else {
    const fl = w.flags.length
    parts.push(
      `I measured the last ${w.steps} steps of the work and found ${fl === 0 ? 'no flags' : fl === 1 ? '1 flag' : `${fl} flags`}` +
        (fl > 0 ? `: ${w.flags.slice(0, 3).map(f => `${f.id} (${f.level})`).join(', ')}${fl > 3 ? ', and more' : ''}.` : '.'),
    )
  }
  const rot = Object.entries(w.sensed).filter(([, n]) => n > 0)
  if (rot.length > 0) {
    const [kind, n] = rot.sort((a, b) => b[1] - a[1])[0]!
    const habit = CAUSES[kind]
    parts.push(
      `Saprel senses ${n} of ${kind.replace(/-/g, ' ')}${habit ? `, and I think it comes from ${HABITS[habit]}` : ''}.`,
    )
  } else if (Object.keys(w.sensed).length > 0) parts.push('Saprel senses no rot right now.')
  if (draft) parts.push(`I drafted one skill rule for ${draft.flag} on the worm-drafts branch; it waits for a trial.`)
  parts.push(tendWords(tending))
  return parts.join(' ')
}

/** Its sentence about tending: held, what it tends now, or waiting for Saprel's leftovers. */
export function tendWords(t: Pick<Tend, 'held' | 'where'> | null): string {
  if (!t) return 'I measure, listen and draft; I change nothing in your working tree without data cited.'
  if (t.held) return 'The user holds my tending, so I change nothing in your working tree: I measure, listen and draft.'
  if (t.where) return `I am tending ${t.where}: an agent looks for the data that sizes it, and nothing lands without that data cited.`
  return 'I tend what Saprel only nominates (unmeasured settings, repeat warnings) when he has nothing left to eat; nothing lands without its data cited.'
}

export async function readInchworm($: Engine): Promise<Inchworm> {
  return read($, inchworm)
}

/** True when `cwd` is the inchworm's own worktree or below it: a session there is measured by no one. */
export function inWormTree(cwd: string): boolean {
  const p = cwd.replace(/\\/g, '/').toLowerCase()
  const t = TREE_REL.toLowerCase()
  return p.endsWith(`/${t}`) || p.includes(`/${t}/`)
}

/** The look-back script: flag-now over each past session, whole, oldest first (JSON [{ file, out }]). */
export const PAST_FLAGS = 'hub-tools/wormtrial/past-flags.js'
export const PAST_SESSIONS = 10

/**
 * `/inchworm past [n]`: measures the n newest past sessions whole, counts each as seen for its flags, and
 * drafts the true flag (one that preceded rot in 2 sessions, by the rot ledger) with the most rot.
 */
export async function lookBack($: Engine, cwd: string, n: number): Promise<string> {
  let sessions: SessionFlags[] = []
  try {
    const r = await $.process.run(['node', toolPath($, cwd, PAST_FLAGS), cwd, String(n)], { cwd, timeoutMs: 30 * 60_000 })
    if (r.exitCode !== 0) return `I could not look back: ${(r.stderr.trim() || `exit ${r.exitCode}`).split('\n')[0]}`
    const got = JSON.parse(r.stdout) as { file?: string; out: string }[]
    sessions = got.map(s => ({ session: sessionName(s.file ?? ''), flags: parseFlagNow(s.out)?.flags ?? [] }))
  } catch (error) {
    return `I could not look back: ${String(error).slice(0, 160)}`
  }
  const draft = await considerPast($, cwd, sessions)
  const d = await readDrafts($)
  const judged = Object.entries(d.judged ?? {})
  const named = (v: string) => judged.filter(([, j]) => j.verdict === v).sort((a, b) => b[1].rot - a[1].rot || b[1].seen - a[1].seen)
  const truths = named('true')
  const noise = named('noise')
  const seen = truths.length === 0
    ? `I looked back over ${sessions.length} sessions: no flag preceded rot in 2 sessions.`
    : `I looked back over ${sessions.length} sessions. Flags that preceded rot: ${truths.map(([id, j]) => `${id} (${j.rot} sessions)`).join(', ')}.`
  const spared = noise.length > 0 ? ` Noise, never followed by rot: ${noise.map(([id, j]) => `${id} (seen in ${j.seen})`).join(', ')}.` : ''
  const what = draft
    ? ` I drafted a skill rule for ${draft.flag}; it waits for a trial.`
    : d.open
      ? ` My draft for ${d.open.flag} is still open, so I draft nothing new until it is tried.`
      : truths.length > 0
        ? ` I drafted nothing: ${d.note || 'their moves are already rules, were drafted before, or Forge has none'}.`
        : ''
  return seen + spared + what
}

// Where the session started (session.start's cwd), for /inchworm.
let home: string | null = null

/**
 * `/inchworm [trial | status | evolve on|off | hold | release]`: hold/release switch its tending (tend.ts); its words, each shipped rule's rot per session (status), a trial of the open draft run in the background
 * (Silk TRIAL when done), or evolve switched (only with evolve on does a SHIP verdict write the live skill).
 */
export async function inchwormCommand($: Engine, args: string): Promise<string> {
  const d = await readDrafts($)
  const a = args.trim().toLowerCase().split(/\s+/).join(' ')
  if (a === 'evolve on' || a === 'evolve off') {
    await setEvolve($, a === 'evolve on')
    return a === 'evolve on'
      ? 'Evolve is on: once a day I try my open draft, and a draft whose trial says ship goes into the live lsx-workflow skill (Silk SHIP).'
      : 'Evolve is off: I draft and try, but I never write the live skill.'
  }
  if (a === 'hold' || a === 'release') return setTendHeld($, a === 'hold')
  if (a === 'status') {
    if (!home) return 'The inchworm does not run in this folder.'
    return shipStatus($, home)
  }
  if (a === 'past' || /^past \d+$/.test(a)) {
    if (!home) return 'The inchworm does not run in this folder.'
    return lookBack($, home, Number(a.split(' ')[1] ?? PAST_SESSIONS))
  }
  if (a !== 'trial') return words(await read($, inchworm), d.open, await readTend($))
  if (!home) return 'The inchworm does not run in this folder.'
  if (!d.open) return 'I have no open draft to try.'
  const flag = d.open.flag
  const cwd = home
  void runTrial($, cwd)
    .then(r => $.ui.log(`inchworm trial: ${r}`, { to: 'debug' }))
    .catch(error => $.ui.log(`inchworm trial: ${String(error)}`, { to: 'debug' }))
  return `I start a trial of my draft for ${flag}: Forge's replay bench on the shipped skill and on the draft (up to 2 x 6 tasks x 3 runs of claude -p, $0.75 a run at most; the shipped skill's runs are reused when cached). Silk says TRIAL when it is done.`
}

/** Called from the mod's session.start: measures after a minute and every 10, listens every minute. */
export function startInchworm($: Engine, cwd: string) {
  // A session inside its own worktree (a draft being looked at) is not the work it measures.
  if (inWormTree(cwd)) return
  home = cwd
  const step = () => void measure($, cwd).catch(error => $.ui.log(`inchworm: ${String(error)}`, { to: 'debug' }))
  const hear = () => void listen($).catch(error => $.ui.log(`inchworm: ${String(error)}`, { to: 'debug' }))
  $.clock.after(FIRST_MEASURE_MS, step)
  $.clock.every(MEASURE_EVERY_MS, step)
  $.clock.every(LISTEN_EVERY_MS, hear)
}

export { inchworm as inchwormAtom }
