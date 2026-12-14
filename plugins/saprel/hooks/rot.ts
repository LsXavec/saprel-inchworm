import type { RotKind } from '../types'

// The rot a line's own text shows: one owner for the patterns, so the live scan (janitor.ts detect) and the history
// miner (mine.ts) can never disagree on what rot looks like. Dead code needs a compiler and is not here.

/** A marker untouched this long has rotted. */
export const STALE_DAYS = 90

/** The paths no detector reads (git pathspec). */
export const NOT_SCANNED = [':!*.min.js', ':!*.lock', ':!.claude']

export type RotGrep = { kind: RotKind; why: string; pattern: string }

/** git grep -E / git log -G patterns, one per kind a line's text shows; the same text in JS reads the same lines. */
export const ROT_GREPS: RotGrep[] = [
  {
    kind: 'debug leftover',
    why: 'a debugging statement left in shipped code',
    pattern: 'console\\.log\\(|^\\s*debugger;?\\s*$|pdb\\.set_trace\\(|breakpoint\\(\\)|binding\\.pry|dbg!\\(',
  },
  {
    kind: 'commented-out code',
    why: 'code switched off with comment markers instead of deleted',
    pattern: '^\\s*//\\s*(const|let|var|function|return|if|for|import|export|await)\\b.*[;{)]\\s*$',
  },
  { kind: 'stale marker', why: '', pattern: '\\b(TODO|FIXME|HACK|XXX)\\b' },
  {
    kind: 'skipped test',
    why: 'a test switched off: it no longer guards anything',
    pattern: '\\b(it|test|describe)\\.skip\\(|\\bx(it|describe)\\(|@pytest\\.mark\\.skip|@Disabled\\b|@Ignore\\b|t\\.Skip\\(',
  },
]

export const grepFor = (kind: RotKind): RotGrep => ROT_GREPS.find(g => g.kind === kind)!

// ── Knob rot (design docs/superpowers/specs/2026-12-05-worm-saprel-loop.md "Knob rot") ──────────────────────────
// A constant that sets how much work is spent (runs, tasks, timeouts, caps, samples, intervals), fixed once with no
// measurement cited beside it. Saprel nominates it and never eats it: there is nothing to delete; the inchworm sizes it.

/** Kinds Saprel only nominates: they go to the inchworm as a cause and never into a meal. */
export const NOMINATE_ONLY: RotKind[] = ['unmeasured knob', 'repeat warning']

/**
 * A spend knob's line: an UPPER_CASE constant with a spend word as one of its `_` segments, set to a decimal number
 * (not inside a string, not a hex flag); or a CLI flag's numeric default (`opt('--runs', 3)`).
 */
export const KNOB_PATTERN =
  '(^|[^"\'A-Za-z0-9_])([A-Z0-9]+_)*(RUNS|TASKS|TIMEOUT|MS|SECS?|CAP|LIMIT|MAX|MIN|SAMPLES?|INTERVAL|EVERY|BUDGET|RETRIES|BATCH|PER|DAYS|HOURS|KEEP)(_[A-Z0-9]+)*(\\s*,\\s*[A-Z][A-Z0-9_]*)*\\s*(:\\s*\\w+\\s*)?=\\s*[0-9][0-9_.]*([^0-9A-Za-z_.]|$)|--(runs|tasks|timeout|samples?|budget|usd|retries|limit|max)[\'"],\\s*[0-9]'

/** False for prose (markdown, text): a doc quoting `CLEAN_RUNS = 5` as an example sets nothing (IT4 live tend). */
export function knobFile(path: string): boolean {
  return !/\.(md|markdown|txt)$/i.test(path)
}

/** Words that cite the data a setting was sized from: a measurement, its file, or a count out of a count. */
export const MEASURED_RE =
  /\bmeasured\b|\bmedian\b|\bp(50|90|95|99)\b|\bcalibrat|\breplay\b|\.work\/\S+\.(js|json|jsonl|log|md|py)|\b\d+ of \d+\b|\bdata:/i

/** How far above a knob its citation may sit (the line itself and this many comment lines above). */
const CITE_ABOVE = 3

/** True when line `i` (0-based) of `lines` sets a spend knob and neither it nor the comment lines above cite data. */
export function unmeasuredKnob(lines: string[], i: number): boolean {
  const line = lines[i] ?? ''
  if (!new RegExp(KNOB_PATTERN).test(line)) return false
  if (MEASURED_RE.test(line)) return false
  for (let k = i - 1; k >= 0 && k >= i - CITE_ABOVE; k--) {
    const above = lines[k]!.trim()
    if (!/^(\/\/|#|\*|\/\*\*?)/.test(above)) break
    if (MEASURED_RE.test(above)) return false
  }
  return true
}

// ── Gate rot (user 2026-12-05: "that would be considered code rot") ─────────────────────────────────────────────
// A test-list entry whose suite has been red run after run while nobody touched its code costs every gate and blocks
// it. Saprel eats it by moving the entry to its app's own list (the test is kept, never deleted).

/**
 * Red this many runs in a row: measured over testall's own history (.work/WS5/redruns.js, 8227 suite logs to
 * 2026-12-05): of suites red 3 runs running, 2 of 8 were green again within 10 runs; red 4 running, 0 of 6.
 */
export const RED_RUNS = 4

/** The test list, where gate rot is found and moved from. */
export const SUITES_JSON = 'hub-tools/testall/suites.json'

export type SuiteEntry = { name: string; command: string[]; [k: string]: unknown }
export type SuiteRun = { at: number; exit: number }

/** The app a suite belongs to (`apps/<app>/...` in its command), or null for the project's own tools. */
export function appOf(s: SuiteEntry): string | null {
  for (const a of s.command) {
    const m = /^apps\/([\w.-]+)\//.exec(a.replace(/\\/g, '/'))
    if (m) return m[1]!
  }
  return null
}

/** The app's own list, where its rotted entries go (same shape as suites.json; `testall.py --suites <it>` runs it). */
export const appList = (app: string) => `hub-tools/testall/apps/${app}.json`

/**
 * Gate rot: each entry of the manifest text whose last RED_RUNS runs (oldest first in `runs`) all failed and whose
 * code had no commit since the first of them (`touched`: the suite's newest commit time, ms; absent = unknown, never rot).
 */
export function gateRot(manifestText: string, runs: Record<string, SuiteRun[]>, touched: Record<string, number>) {
  const suites: SuiteEntry[] = JSON.parse(manifestText).suites ?? []
  const lines = manifestText.split(/\r?\n/)
  const out: { kind: RotKind; where: string; text: string; why: string }[] = []
  for (const s of suites) {
    const r = runs[s.name] ?? []
    const last = r.slice(-RED_RUNS)
    if (last.length < RED_RUNS || last.some(x => x.exit === 0)) continue
    let streak = 0
    for (let k = r.length - 1; k >= 0 && r[k]!.exit !== 0; k--) streak++
    const since = r[r.length - streak]!.at
    const t = touched[s.name]
    if (t === undefined || t >= since) continue
    const n = lines.findIndex(l => l.includes(`"name": "${s.name}"`))
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    out.push({
      kind: 'gate rot',
      where: `${SUITES_JSON}:${n + 1}`,
      text: (lines[n] ?? s.name).trim().slice(0, 120),
      why: `red in its last ${streak} runs (since ${day(since)}); its code untouched since ${day(t)}`,
    })
  }
  return out
}

/** Moves the named entries out of the manifest into their apps' lists; the tests are kept, never deleted. */
export function moveOut(manifest: { suites: SuiteEntry[] }, names: string[], lists: Record<string, { suites: SuiteEntry[] }>) {
  const moving = manifest.suites.filter(s => names.includes(s.name))
  const kept = { ...manifest, suites: manifest.suites.filter(s => !names.includes(s.name)) }
  const out: Record<string, { suites: SuiteEntry[] }> = {}
  for (const s of moving) {
    const path = appList(appOf(s) ?? 'project')
    const list = out[path] ?? { suites: [...(lists[path]?.suites ?? [])] }
    if (!list.suites.some(x => x.name === s.name)) list.suites.push(s)
    out[path] = list
  }
  return { manifest: kept, lists: out }
}

// ── Repeat warnings (EveryDev plan EI3, spec docs/superpowers/specs/2026-12-06-everydev-integrations.md) ─────────
// A run-time WARN/ERROR line that comes back start after start while nobody touches the plugin it names: rot that
// lives in a server's logs, not its code. Nominated for the inchworm, never eaten (the fix is the plugin's or its config's).

/**
 * Seen in this many server starts. Measured (.work/EI3/measure.ts, the server's 256 starts 2026-04-05..12-05): of
 * warnings seen in 2 starts, 95 of 169 came back within 5 starts; in 3, 80 of 115. 2, 3 and 4 nominate the same 32 live.
 */
export const REPEAT_STARTS = 3

/** One server start's warnings (hub-tools/saprel/runlogs.js): `LEVEL message` lines, each once. */
export type ServerStart = { at: number; file: string; lines: string[] }
/** The newest commit under plugins/<plugin> (ms, hash). */
export type Touch = { at: number; commit: string }

/** A warning's plugin (`[Name]` opening its message; null: the server's own) and its text with the changing parts cut. */
export function warnKey(line: string): { plugin: string | null; key: string } {
  const plugin = /^(?:WARN|ERROR) \[([A-Za-z0-9_.+-]+)\]/.exec(line)?.[1] ?? null
  const key = line
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
    .replace(/\b[0-9a-f]*[0-9][0-9a-f]*\b/gi, m => (/^[0-9]+$/.test(m) || m.length >= 6 ? '#' : m))
    .replace(/#(?:[.:,_-]?#)+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  return { plugin, key }
}

/** Where a repeat warning is filed: `logs/<plugin or server>:<n>`, n counting that plugin's nominations from 1. */
export const pluginOf = (where: string) => {
  const p = where.slice('logs/'.length, where.lastIndexOf(':'))
  return p === 'server' ? null : p
}

/**
 * Repeat warnings: each warning seen in REPEAT_STARTS or more of `starts` (oldest first) after its plugin's newest
 * commit (`touched` absent: none since its import, every start counts), in the latest start too (a warning gone is no rot).
 * A start before the commit does not count: the commit may have been the fix. One that did not stop it does not clear
 * it (live: one archive commit, 2026-11-05, touched every plugin folder; a "since first sighting" rule cleared all).
 */
export function repeatWarnings(starts: ServerStart[], touched: Record<string, Touch>, minStarts = REPEAT_STARTS) {
  const seen = new Map<string, { plugin: string | null; first: number; count: number; last: number }>()
  starts.forEach((s, i) => {
    const keys = new Map(s.lines.map(l => warnKey(l)).map(w => [w.key, w.plugin]))
    for (const [key, plugin] of keys) {
      const t = plugin ? touched[plugin] : undefined
      if (t && s.at <= t.at) continue
      const w = seen.get(key) ?? { plugin, first: s.at, count: 0, last: -1 }
      w.count++
      w.last = i
      seen.set(key, w)
    }
  })
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const out: { kind: RotKind; where: string; text: string; why: string }[] = []
  const per = new Map<string, number>()
  for (const [key, w] of [...seen].sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1))) {
    if (w.count < minStarts || w.last !== starts.length - 1) continue
    const t = w.plugin ? touched[w.plugin] : undefined
    const name = w.plugin ?? 'server'
    const n = (per.get(name) ?? 0) + 1
    per.set(name, n)
    out.push({
      kind: 'repeat warning',
      where: `logs/${name}:${n}`,
      text: key.slice(0, 160).trimEnd(), // trimmed like tendKey, so a spared or judged warning matches its finding
      why: `seen in ${w.count} server starts since ${day(w.first)}, the latest too; ${
        w.plugin ? (t ? `plugins/${w.plugin}'s last commit (${day(t.at)}) came before them` : `no commit to plugins/${w.plugin} since its import`) : 'no plugin named'
      }`,
    })
  }
  return out
}

// ── Retired references (plan saprel-sight SS6, user 2026-12-08) ──────────────────────────────────────────────────
// A live instruction that still sends work to a tool nothing automatic uses any more. Only instruction files are
// read: history (session transcripts, finished plans, HANDOFF-log, skill-version.json's notes) is evidence, not rot.

/** The retired tools: { name, match (regex, case-insensitive), use (its successor), since }. */
export const RETIRED_JSON = 'hub-tools/sight/RETIRED.json'
/** A server's run-time history (its log and repo folders in .work/saprel/runtime.json): JSON { starts, touched }. */
export const RUN_LOGS_JS = 'hub-tools/saprel/runlogs.js'
export type Retired = { name: string; match: string; use: string; since: string }

/** The files an agent is told to follow: these and the project skill's .md files. */
export const INSTRUCTION_FILES = ['CLAUDE.md', 'LESSONS.md', 'docs/superpowers/stage/HANDOFF.md']
export const SKILL_DIR = '.claude/skills/'
export const isInstructionFile = (p: string) => INSTRUCTION_FILES.includes(p) || (p.startsWith(SKILL_DIR) && p.endsWith('.md'))

/** A line that keeps naming the old tool on purpose: it records what the tool did. */
export const HISTORY_MARK = '[history]'

/** The user's own files: their rot is nominated (a queue row or a skill proposal), never eaten by a bite. */
export const leadOwned = (where: string) => {
  const p = where.slice(0, where.lastIndexOf(':')).replace(/\\/g, '/')
  return p === 'CLAUDE.md' || p.startsWith(SKILL_DIR)
}

/**
 * Each line of an instruction file (`files`: path -> text) naming a retired tool, unless the line also names its
 * successor (repointed) or carries HISTORY_MARK. Files that are not instruction files are skipped.
 */
export function retiredRefs(files: Record<string, string>, retired: Retired[]) {
  const out: { kind: RotKind; where: string; text: string; why: string }[] = []
  for (const [path, text] of Object.entries(files)) {
    if (!isInstructionFile(path)) continue
    text.split(/\r?\n/).forEach((line, i) => {
      if (line.includes(HISTORY_MARK)) return
      const r = retired.find(t => new RegExp(t.match, 'i').test(line) && !line.includes(t.use))
      if (!r) return
      out.push({
        kind: 'retired reference',
        where: `${path}:${i + 1}`,
        text: line.trim().slice(0, 120),
        why: `names ${r.name}, retired ${r.since}: point it at ${r.use}, or mark it ${HISTORY_MARK} if it only records what ${r.name} did`,
      })
    })
  }
  return out
}

/** The kind a line's text shows (first in ROT_GREPS order), or null. */
export function rotKindOf(line: string): RotKind | null {
  return ROT_GREPS.find(g => new RegExp(g.pattern).test(line))?.kind ?? null
}
