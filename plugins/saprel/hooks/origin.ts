import type { EngineInterface } from 'claude-code'

import { FLAG_NOW, parseFlagNow } from './inchworm'
import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// THE ORIGIN MAP (spec docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, Seams): commit -> session -> flags.
// A session made a commit when one of its `git commit` calls' results holds git's line `[branch sha] message`, or,
// as `git commit -q` prints none, when such a call came back just after the commit's own time. That session's
// Forge flags are flag-now over its whole transcript. originOf is the one way in.
// Invariant: a commit made in a known session maps to it; any other commit maps to none.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/** The script that lists each past session's git result lines: [{ session, commits }] (hits of COMMIT_LINE). */
export const COMMIT_SESSIONS = 'hub-tools/wormtrial/commit-sessions.js'
/** git commit's result line: `[branch sha]` or `[branch (root-commit) sha]`. */
export const COMMIT_LINE = /\[[\w./-]+(?: \(root-commit\))? ([0-9a-f]{7,40})\]/g

/**
 * One past session: its id, its transcript's full path (flag-now reads it), the commits its `git commit` calls'
 * results show, and when each such call's result came back (epoch seconds).
 */
export type SessionCommits = { session: string; file?: string; commits: string[]; times?: number[] }
export type Origin = { commit: string; session: string | null; flags: string[] }

/** A commit call's result comes back this long after the commit's own time at most (hooks, a slow disk). */
export const COMMIT_LAG_S = 300
/** Clocks may disagree by this much the other way. */
const COMMIT_LEAD_S = 5

/** Every commit sha a transcript's text shows git making. */
export const commitsIn = (text: string): string[] => [...text.matchAll(COMMIT_LINE)].map(m => m[1]!)

const isSha = (sha: string) => /^[0-9a-f]{7,40}$/.test(sha)

/** By result line first; else (`git commit -q` prints none) the session whose commit call came back nearest after `when`. */
function madeIn(sha: string, sessions: SessionCommits[], when?: number): SessionCommits | undefined {
  if (!isSha(sha)) return undefined
  const bySha = sessions.find(s => s.commits.some(c => c.startsWith(sha) || sha.startsWith(c)))
  if (bySha || when === undefined) return bySha
  let best: { s: SessionCommits; d: number } | undefined
  for (const s of sessions)
    for (const t of s.times ?? []) {
      const d = t - when
      if (d >= -COMMIT_LEAD_S && d <= COMMIT_LAG_S && (!best || Math.abs(d) < Math.abs(best.d))) best = { s, d }
    }
  return best?.s
}

/** The session that made the commit: shas match by prefix (7 characters at least), else by the commit's time. */
export const sessionOf = (sha: string, sessions: SessionCommits[], when?: number): string | null =>
  madeIn(sha, sessions, when)?.session ?? null

/** Each commit's time (epoch seconds), keyed by its full sha; `timeOf` finds a short one. Null when git failed. */
export async function commitTimes($: Engine, cwd: string): Promise<Map<string, number> | null> {
  const out = await runJson($, cwd, ['git', 'log', '--all', '--format=%H %ct'])
  if (out === null) return null
  const times = new Map<string, number>()
  for (const line of out.split('\n')) {
    const [sha, ct] = line.trim().split(' ')
    if (sha && isSha(sha) && Number.isFinite(Number(ct))) times.set(sha, Number(ct))
  }
  return times
}

export const timeOf = (sha: string, times: Map<string, number>): number | undefined => {
  if (!isSha(sha)) return undefined
  for (const [full, t] of times) if (full.startsWith(sha)) return t
  return undefined
}

async function runJson($: Engine, cwd: string, argv: string[]): Promise<string | null> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 10 * 60_000 })
    return r.exitCode === 0 ? r.stdout : null
  } catch {
    return null
  }
}

/**
 * Each past session of the repo with the commits it made. `cwd` is the main repo (its transcripts). Null when the
 * lookup failed (exit != 0, timeout, bad JSON): a failure is not "no session", the caller retries later.
 */
export async function commitSessions($: Engine, cwd: string): Promise<SessionCommits[] | null> {
  const out = await runJson($, cwd, ['node', toolPath($, cwd, COMMIT_SESSIONS), cwd, COMMIT_LINE.source])
  if (out === null) return null
  try {
    const got = JSON.parse(out) as { session: string; file?: string; commits?: string[]; times?: number[] }[]
    if (!Array.isArray(got)) return null
    return got.map(s => ({ session: s.session, file: s.file, commits: (s.commits ?? []).flatMap(commitsIn), times: s.times ?? [] }))
  } catch {
    return null
  }
}

/** The Forge flag ids of one whole past session, from its transcript; null when flag-now failed or said nothing readable. */
export async function sessionFlags($: Engine, cwd: string, transcript: string): Promise<string[] | null> {
  const out = await runJson($, cwd, ['node', toolPath($, '', FLAG_NOW), cwd, '--transcript', transcript, '--steps', '1000000'])
  if (out === null) return null
  return parseFlagNow(out)?.flags.map(f => f.id) ?? null
}

/** commit -> session -> flags; `sessions` and `times` may be passed in so many commits share one scan. */
export async function originOf(
  $: Engine,
  cwd: string,
  commit: string,
  sessions?: SessionCommits[],
  times?: Map<string, number>,
): Promise<Origin> {
  const all = sessions ?? (await commitSessions($, cwd)) ?? []
  const hit = madeIn(commit, all, timeOf(commit, times ?? (await commitTimes($, cwd)) ?? new Map()))
  if (!hit) return { commit, session: null, flags: [] }
  return { commit, session: hit.session, flags: (await sessionFlags($, cwd, hit.file ?? `${hit.session}.jsonl`)) ?? [] }
}
