import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { RotKind, Silk, SilkLine, Speaker } from '../types'
import { silkFeed, writeFeed } from './feed'

// ─────────────────────────────────────────────────────────────────────────────
// SILK: the one language Saprel and the inchworm speak to each other.
// One grammar for both dialects; every line has a plain-English translation.
// `say()` is the only writer of the `silk` atom (the channel, last 40 lines).
//
// Saprel (bites):  SNIFF <kind> <path:line>   TASTE ROT | TASTE NOROT <CODE> | TASTE MISSED|BLIND|NOISE (unrun part)
//                  BITE <path:line> -<n> +<n> CHECK PASS|FAIL|NONE
//                  SPIT <CODE>   SWALLOW <sha>   SLEEP <CODE>
// Saprel (watch):  SENSE <kind> <n>   HELD   MEAL <swallowed> <prey>   PASS <n>
//                  LANE GREEN <sha>   LANE RED <sha> <n suites>
// Inchworm (tend): TEND <kind> <path:line>   SIZED|CITED|FIXED|QUEUED|HOLDS|REVERTED <path:line>
//                  UNSIZED <path:line> <need>   ACCEPT <path:line> VENDORNAG|PINNED
// Inchworm:        MEASURE <steps> <nflags>   FLAG <id> <level>
//                  HEAR <kind> <n>   CAUSE <kind> <HABIT>   WAIT <CODE>
//                  DRAFT <flag id>   TRIAL <flag id> SHIP|NOSHIP   SHIP <flag id> v<N>
//                  KEPT <flag id>   ROLLBACK <flag id> v<N>
// Kinds are hyphenated (`dead-code`).
// ─────────────────────────────────────────────────────────────────────────────

export const KEEP = 40

/** Saprel's reason codes for leaving a bite alone or spitting it out. */
export const SILK_CODES: Record<string, string> = {
  USED: 'it is still used',
  PROTECTED: "the repo's rules forbid touching it",
  DESIGN: 'it needs a human design decision',
  INTENDED: 'it is intended behaviour, not leftovers',
  DOC: 'it is documentation or an example',
  FAILS: "the project's check failed with the change",
  UNSURE: 'not clearly safe',
  GONE: 'it was already gone',
  // An unrun part's verdicts (audit.ts).
  MISSED: 'the part was marked done with no run: it goes to the open items',
  BLIND: 'a run happened and my own sight missed it',
  NOISE: 'it is no real part run',
}

/** The workflow habit a kind of rot points to. */
export const HABITS: Record<string, string> = {
  DRIFT: 'dead code left behind after a change',
  NOCLEAN: 'debug leftovers: no cleanup step',
  SHELVE: 'code switched off instead of deleted',
  NOLEFT: 'unfinished work not handed on as LEFT',
  LOOSEGATE: 'a check switched off',
  REDGATE: 'a red check left riding along on every gate',
  GUESSKNOB: 'a spend setting fixed by a guess, never measured',
  LOUDLOG: 'a run-time warning left repeating, start after start',
  NORUN: 'a part marked done that no session ran',
  OLDPATH: 'a tool retired while the instructions still send work to it',
  REDLANE: 'a commit made without its tests run, which the test lane then found red',
}

/** Why the inchworm accepts a repeat warning it cannot fix without changing a vendor plugin's code. */
export const ACCEPTS: Record<string, string> = {
  VENDORNAG: 'the plugin prints it every start and has no setting for it',
  PINNED: 'it follows from the deliberate Paper 26.1.2 pin',
}
const TEND_RETRY_WORDS = '7 days' // tend.ts UNSIZED_RETRY_DAYS (silk.ts imports no tend code)

/** Why the inchworm waits. */
export const WAITS: Record<string, string> = {
  HELD: 'the user holds us',
  BLIND: 'it could not measure',
}

export const KINDS: RotKind[] = [
  'dead code',
  'debug leftover',
  'commented-out code',
  'stale marker',
  'skipped test',
  'gate rot',
  'unmeasured knob',
  'repeat warning',
  'unrun part',
  'retired reference',
  'lane',
]
export const kindSlug = (k: RotKind) => k.replace(/ /g, '-')
const KIND_RE = `(${KINDS.map(kindSlug).join('|')})`
const kindWords = (slug: string) => slug.replace(/-/g, ' ')
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

type Verb = {
  who: Speaker
  re: RegExp
  say: (m: RegExpExecArray) => string
}

const code = (table: Record<string, string>) => (c: string) => table[c] ?? ''

const VERBS: Record<string, Verb> = {
  // Saprel, biting. SNIFF takes the rot kind as the bite prompt names it (spaces) or hyphenated.
  SNIFF: { who: 'saprel', re: /^SNIFF ([a-z][a-z -]*?) (\S+:\d+)$/, say: m => `I take the ${kindWords(m[1]!)} at ${m[2]}.` },
  TASTE: {
    who: 'saprel',
    re: /^TASTE (ROT|NOROT ([A-Z]+)|MISSED|BLIND|NOISE)$/,
    say: m =>
      m[1] === 'ROT'
        ? 'It is real rot.'
        : m[2] === undefined
          ? `My audit says ${m[1]}: ${SILK_CODES[m[1]!]}.`
          : code(SILK_CODES)(m[2]) && `It is not rot: ${SILK_CODES[m[2]]}.`,
  },
  BITE: { who: 'saprel', re: /^BITE (\S+:\d+) -(\d+) \+(\d+)$/, say: m => `I bite ${m[1]}: ${plural(+m[2]!, 'line')} out, ${m[3]} in.` },
  CHECK: {
    who: 'saprel',
    re: /^CHECK (PASS|FAIL|NONE)$/,
    say: m => ({ PASS: "The project's check passes.", FAIL: "The project's check fails.", NONE: 'There is no check to run.' })[m[1]!]!,
  },
  SPIT: { who: 'saprel', re: /^SPIT ([A-Z]+)$/, say: m => code(SILK_CODES)(m[1]!) && `I spit it out: ${SILK_CODES[m[1]!]}.` },
  SWALLOW: { who: 'saprel', re: /^SWALLOW ([0-9a-f]{4,40})$/, say: m => `Swallowed, commit ${m[1]}.` },
  SLEEP: { who: 'saprel', re: /^SLEEP ([A-Z]+)$/, say: m => code(SILK_CODES)(m[1]!) && `I leave it alone: ${SILK_CODES[m[1]!]}.` },
  // Saprel, watching.
  SENSE: { who: 'saprel', re: new RegExp(`^SENSE ${KIND_RE} (\\d+)$`), say: m => `I sense ${m[2]} of ${kindWords(m[1]!)}.` },
  HELD: { who: 'saprel', re: /^HELD$/, say: () => 'The user holds me: I take no bites.' },
  // The test lane's verdicts on a commit (lane.ts), heard by him once per result: a red is rot he eats.
  LANE: {
    who: 'saprel',
    // <job>: <sha>, or <sha>-full for the full run of that commit (testlane's job name).
    re: /^LANE (GREEN ([0-9a-f]{4,40}(?:-full)?)|RED ([0-9a-f]{4,40}(?:-full)?) (\d+))$/,
    say: m => {
      const run = (job: string) => (job.endsWith('-full') ? `${job.slice(0, -5)} (full run)` : job)
      return m[2] !== undefined
        ? `The test lane passed commit ${run(m[2])}.`
        : `The test lane found ${plural(+m[4]!, 'suite')} red on commit ${run(m[3]!)}: rot for me to eat.`
    },
  },
  // After each bite: how many prey he swallowed of how many (0 swallowed is a wasted bite).
  MEAL: {
    who: 'saprel',
    re: /^MEAL (\d+) (\d+)$/,
    say: m => (+m[1]! === 0 ? `A wasted bite: none of ${m[2]} was rot.` : `I ate ${m[1]} of ${m[2]}.`),
  },
  // His meal is empty but rot he only nominates is left: he hands it to the inchworm (spec 2026-12-08-inchworm-tends).
  PASS: {
    who: 'saprel',
    re: /^PASS (\d+)$/,
    say: m => `Nothing left I can eat: I hand you ${plural(+m[1]!, 'rot')} I cannot eat.`,
  },
  // The inchworm.
  MEASURE: {
    who: 'inchworm',
    re: /^MEASURE (\d+) (\d+)$/,
    say: m => `I measured ${plural(+m[1]!, 'step')} of the work and found ${plural(+m[2]!, 'flag')}.`,
  },
  FLAG: { who: 'inchworm', re: /^FLAG ([\w.:/-]+) ([a-z]+)$/, say: m => `A ${m[2]} flag: ${m[1]}.` },
  HEAR: { who: 'inchworm', re: new RegExp(`^HEAR ${KIND_RE} (\\d+)$`), say: m => `I hear you: ${m[2]} of ${kindWords(m[1]!)}.` },
  CAUSE: {
    who: 'inchworm',
    re: new RegExp(`^CAUSE ${KIND_RE} ([A-Z]+)$`),
    say: m => code(HABITS)(m[2]!) && `The ${kindWords(m[1]!)} comes from a habit: ${HABITS[m[2]!]}.`,
  },
  WAIT: { who: 'inchworm', re: /^WAIT ([A-Z]+)$/, say: m => code(WAITS)(m[1]!) && `I wait: ${WAITS[m[1]!]}.` },
  DRAFT: {
    who: 'inchworm',
    re: /^DRAFT ([\w.:/-]+)$/,
    say: m => `I drafted one skill rule for ${m[1]} on the worm-drafts branch; it waits for a trial.`,
  },
  TRIAL: {
    who: 'inchworm',
    re: /^TRIAL ([\w.:/-]+) (SHIP|NOSHIP)$/,
    say: m => `The trial of my draft for ${m[1]} says ${m[2] === 'SHIP' ? 'it may ship' : 'it does not ship'}.`,
  },
  SHIP: {
    who: 'inchworm',
    re: /^SHIP ([\w.:/-]+) v(\d+)$/,
    say: m => `I shipped my rule for ${m[1]} into the live skill: lsx-workflow v${m[2]}.`,
  },
  // After a ship, real sessions judge it: rot per session fell (KEPT), or it did not and the rule is taken out.
  KEPT: { who: 'inchworm', re: /^KEPT ([\w.:/-]+)$/, say: m => `Real rot per session fell after my rule for ${m[1]} shipped: it stays.` },
  ROLLBACK: {
    who: 'inchworm',
    re: /^ROLLBACK ([\w.:/-]+) v(\d+)$/,
    say: m => `Real rot per session did not fall after my rule for ${m[1]} shipped: I took it out again, lsx-workflow v${m[2]}.`,
  },
  // Tending (spec 2026-12-08-inchworm-tends "Verdicts"): it measures what Saprel cannot eat, then fixes it with evidence.
  TEND: { who: 'inchworm', re: new RegExp(`^TEND ${KIND_RE} (\\S+:\\d+)$`), say: m => `I tend the ${kindWords(m[1]!)} at ${m[2]}.` },
  SIZED: { who: 'inchworm', re: /^SIZED (\S+:\d+)$/, say: m => `The data sizes ${m[1]} at another value: I changed it and cited the data.` },
  CITED: { who: 'inchworm', re: /^CITED (\S+:\d+)$/, say: m => `The data shows ${m[1]} is right as it is: I cited it beside the value.` },
  UNSIZED: {
    who: 'inchworm',
    re: /^UNSIZED (\S+:\d+) (\S+)$/,
    say: m => `No data sizes ${m[1]} yet: I wrote nothing, and I try again once ${m[2]} exists or in ${TEND_RETRY_WORDS}.`,
  },
  FIXED: { who: 'inchworm', re: /^FIXED (\S+:\d+)$/, say: m => `I fixed the cause of ${m[1]}: the next server start judges it.` },
  ACCEPT: {
    who: 'inchworm',
    re: /^ACCEPT (\S+:\d+) ([A-Z]+)$/,
    say: m => code(ACCEPTS)(m[2]!) && `I accept ${m[1]}: ${ACCEPTS[m[2]!]}.`,
  },
  // The next ordinary server start judges a FIXED warning (IT3): gone and no new ERROR, or reverted.
  HOLDS: { who: 'inchworm', re: /^HOLDS (\S+:\d+)$/, say: m => `The server started without ${m[1]}: my fix holds.` },
  REVERTED: { who: 'inchworm', re: /^REVERTED (\S+:\d+)$/, say: m => `My fix for ${m[1]} did not hold at the next server start: I took it back out.` },
  QUEUED: { who: 'inchworm', re: /^QUEUED (\S+:\d+)$/, say: m => `${m[1]} is in the user's files: I put the change in the user's queue.` },
}

export type Parsed = { who: Speaker; verb: string; line: string; english: string }

/** One Silk line, parsed and translated; null when it is not Silk (or a code is unknown). */
export function parseSilk(text: string): Parsed | null {
  const line = text.trim().replace(/\s+/g, ' ')
  const verb = line.split(' ')[0] ?? ''
  const v = VERBS[verb]
  if (!v) return null
  const m = v.re.exec(line)
  if (!m) return null
  const english = v.say(m)
  return english ? { who: v.who, verb, line, english } : null
}

/** The plain-English translation of a Silk line, or '' when it is not Silk. */
export function translate(text: string): string {
  return parseSilk(text)?.english ?? ''
}

export const EMPTY_SILK: Silk = { lines: [] }
const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })

/**
 * The only writer of the channel. A line that is not Silk, or that belongs to
 * the other speaker, is refused (false) and nothing is written.
 */
export async function say($: EngineInterface, who: Speaker, text: string): Promise<boolean> {
  const p = parseSilk(text)
  if (!p || p.who !== who) return false
  const entry: SilkLine = { who, line: p.line, at: Date.now() }
  let lines: SilkLine[] = []
  await update($, silk, s => {
    lines = [...s.lines, entry].slice(-KEEP)
    return { lines }
  })
  await writeFeed($, 'silk', silkFeed(lines, translate))
  return true
}

/** Saprel's SENSE lines for every kind whose count changed since `before`. */
export function senseLines(before: Partial<Record<RotKind, number>>, now: Partial<Record<RotKind, number>>): string[] {
  return KINDS.filter(k => (before[k] ?? 0) !== (now[k] ?? 0)).map(k => `SENSE ${kindSlug(k)} ${now[k] ?? 0}`)
}

export { silk as silkAtom }
