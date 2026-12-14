export type Activity = { tool: string | null; calls: number; log: string[] }

export type RotKind =
  | 'dead code'
  | 'debug leftover'
  | 'commented-out code'
  | 'stale marker'
  | 'skipped test'
  | 'gate rot'
  | 'unmeasured knob'
  | 'repeat warning'
  | 'unrun part'
  | 'retired reference'
  | 'lane'

/** One piece of real rot a detector nominated, with its evidence. */
export type Finding = { kind: RotKind; where: string; text: string; why: string }

/** The caterpillar janitor: real rot found in the repo, and what it's eating. */
export type Janitor = {
  /** off: no git repo here. resting: between bites. eating: an agent is fixing `target`. */
  mode: 'off' | 'resting' | 'eating'
  /** The rot item being eaten, `kind · path:line: text`. */
  target: string | null
  /** Real rot still in the repo, as labels, most certain first. */
  rot: string[]
  /** The same rot with its evidence, for the wormhole (first 40). */
  finds: Finding[]
  /** What its last bites came to, newest last. */
  meals: string[]
  /** Commits on the caterpillar branch: real bites taken. */
  eaten: number
  /** One line on what happened last. */
  note: string
  /** The caterpillar's own checkout, or null before it has one. */
  worktree: string | null
  /** The agent eating now. */
  agentId: string | null
  /** Rot it already tried (path:line), so a failed bite isn't retried forever. */
  tried: string[]
  /** When it opened a wormhole to show you something (ms), or 0 when closed. */
  portalSince: number
  /** How many findings you had already been shown, so it calls only for news. */
  shown: number
  /** The user holds him (/caterpillar hold): he scans and speaks but takes no bites. Released by default. */
  held: boolean
  /** The prey of the bite in progress, so its verdicts can be learned by file + text (spare.ts). Absent in old state. */
  meal?: Finding[]
  /** Bites finished, and those that swallowed nothing: the wasted-bite rate is wasted / bites (tallyMeal). */
  bites?: number
  wasted?: number
  /** Lane results (short shas) whose LANE GREEN/RED line he already said (lane.ts laneLines). Absent in old state. */
  laneSaid?: string[]
}

/** Who speaks a Silk line. */
export type Speaker = 'saprel' | 'inchworm'

/** One line on the Silk channel between Saprel and the inchworm. */
export type SilkLine = { who: Speaker; line: string; at: number }

/** The Silk channel: the last 40 lines, oldest first. Written only by silk.ts `say()`. */
export type Silk = { lines: SilkLine[] }

/** One flag Skill Forge's flag-now.js raised on the last steps of the work, with Forge's corrective move when it printed one. */
export type WormFlag = { fam: string; level: string; id: string; text: string; move?: string }

/** One skill draft: the shipped SKILL.md plus one rule line, committed on `worm-drafts`. */
export type WormDraft = {
  flag: string
  /** The one line added, `- <move> (inchworm: <flag id>)`. */
  line: string
  /** The draft commit on `worm-drafts`. */
  sha: string
  /** The draft SKILL.md's blob id: what a trial and ship() name it by. */
  hash: string
  at: number
}

/** A flag judged by damage: true after preceding rot in 2+ sessions, noise when seen often and never followed by rot. */
export type FlagJudged = { verdict: 'true' | 'noise' | 'open'; rot: number; seen: number }

/** The inchworm's drafts: flags judged by the rot ledger, the one open draft, and every line it ever drafted. */
export type WormDrafts = {
  /** The sessions each flag id was seen in (distinct, up to the noise count: more never changes a verdict). */
  seen?: Record<string, string[]>
  /** Each flag's last verdict (drafts.ts judgeFlags). */
  judged?: Record<string, FlagJudged>
  open: WormDraft | null
  /** Rule lines already drafted, so none is drafted twice. */
  drafted: string[]
  /** The worm worktree, or null before it has one. */
  tree: string | null
  note: string
  /** The last trial's verdict (worm-trial.js, Forge decide()), named by the draft's hash it judged. */
  trial?: WormTrial | null
  /** Evolve (`/inchworm evolve on|off`, off by default): only then may ship() write the live skill. */
  evolve?: boolean
  /** When the last automatic trial started (ms); at most one a day. */
  autoTrialAt?: number
  /** Each session measured, by name: its order of first live measure (1, 2, ...); a look-back session never measured live is 0. */
  sessions?: Record<string, number>
  /** Every rule ship() wrote into the live skill, judged by real rot per session after it (drafts.ts judgeShips). */
  shipped?: WormShipped[]
}

/** One shipped rule: kept when rot per session fell over the sessions after it, else taken out again. */
export type WormShipped = {
  flag: string
  line: string
  /** The skill version the ship made. */
  version: number
  at: number
  /** The newest session order at the ship: sessions above it came after. */
  seq: number
  verdict: 'pending' | 'kept' | 'rollback'
  /** The version the rollback made; null when the line was already gone from the live skill. */
  rolledTo?: number | null
}

/** One trial: Forge decide()'s verdict on a draft, bound to the draft SKILL.md blob the trial ran. */
export type WormTrial = {
  flag: string
  /** The draft SKILL.md's blob id the trial measured; ship() trusts only a verdict for its draft's hash. */
  hash: string
  ship: boolean
  /** worm-trial.js's verdict line, as decide() made it. */
  line: string
  at: number
}

/** The inchworm (watch mode): what it last measured and which of Saprel's lines it answered. */
export type Inchworm = {
  /** off: not started. waiting: measured, held. blind: the last measure failed. */
  mode: 'off' | 'waiting' | 'blind'
  /** Tool calls the last measure covered. */
  steps: number
  flags: WormFlag[]
  /** When it last measured (ms), 0 before the first. */
  measuredAt: number
  /** Why the last measure failed, '' when it did not. */
  blindWhy: string
  /** Saprel's SENSE lines it already answered, as `at|line` keys (last 40). */
  heard: string[]
  /** Saprel's last count per hyphenated kind, as it heard them. */
  sensed: Record<string, number>
}

/** The inchworm's tending (tend.ts, spec 2026-12-08-inchworm-tends): the user's hold and the one tend in progress. */
export type Tend = {
  /** The user holds its tending (/inchworm hold). Released by default, like Saprel. */
  held: boolean
  /** The agent tending now, or null. */
  agentId: string | null
  /** The finding being tended (path:line), or null. */
  where: string | null
  /** When that tend started (ms), 0 when none runs. */
  startedAt: number
  /** The tended finding's tendKey (tend.ts), and the commit its worktree started from (its commits are base..HEAD). */
  key?: string
  base?: string
}

declare module 'claude-code' {
  interface PluginState {
    'saprel': {
      activity: Shaped<Activity>
      janitor: Shaped<Janitor>
      silk: Shaped<Silk>
      inchworm: Shaped<Inchworm>
      drafts: Shaped<WormDrafts>
      tend: Shaped<Tend>
    }
  }
}
