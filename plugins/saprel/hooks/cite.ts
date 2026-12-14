import type { EngineInterface } from 'claude-code'

import { KNOB_PATTERN, unmeasuredKnob } from './rot'

// ─────────────────────────────────────────────────────────────────────────────
// CITATION CHECK (spec docs/superpowers/specs/2026-12-08-inchworm-tends.md, "Evidence before landing").
// A knob the inchworm sized lands only when a comment near it names a file that exists and a number that file holds:
// the evidence is read mechanically, never taken on the word "measured".
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/** How many lines above or below the knob its citing comment may sit. */
export const CITE_REACH = 3

const COMMENT_START = /^(\/\/|#|\*|\/\*\*?)/
const TRAILING = /(?:\/\/|#)(.*)$/
/** A cited file: a path with a directory or a data extension. */
const PATH_RE = /(?:[A-Za-z]:)?[\w.-]*(?:\/[\w.-]+)+|[\w-]+\.(?:jsonl?|log|md|py|js|ts|txt|csv)\b/g
/** A number worth citing: two or more digits, or a decimal (a lone digit is in every file). */
const NUMBER_RE = /(?<![\w.])(\d{2,}(?:\.\d+)?|\d+\.\d+)(?![\w.]*\d)/g

/** Evidence is data or a written result, not code: a number in a script restates a guess, it does not measure one. */
export const DATA_EXT = /\.(json|jsonl|log|md|txt|csv)$/i
export const isDataFile = (p: string) => DATA_EXT.test(p)

/** The comment text near line `i` (0-based): its own trailing comment and the comment lines within CITE_REACH. */
export function commentsNear(lines: string[], i: number): string[] {
  const out: string[] = []
  const own = TRAILING.exec(lines[i] ?? '')
  if (own) out.push(own[1]!)
  for (let k = Math.max(0, i - CITE_REACH); k <= Math.min(lines.length - 1, i + CITE_REACH); k++) {
    if (k === i) continue
    const t = lines[k]!.trim()
    if (COMMENT_START.test(t)) out.push(t.replace(COMMENT_START, ''))
  }
  return out
}

/** The paths and numbers a comment cites (numbers inside a path are not citations). */
export function citations(comment: string): { paths: string[]; numbers: string[] } {
  const paths = [...comment.matchAll(PATH_RE)].map(m => m[0].replace(/[.,;:)]+$/, '')).filter(p => /[/.]/.test(p))
  let rest = comment
  for (const p of paths) rest = rest.split(p).join(' ')
  const numbers = [...rest.matchAll(NUMBER_RE)].map(m => m[1]!)
  return { paths, numbers }
}

/** True when `text` holds `n` as a whole number (not part of a longer one). */
export function holdsNumber(text: string, n: string): boolean {
  const esc = n.replace(/\./g, '\\.')
  return new RegExp(`(?<![\\d.])${esc}(?![\\d]|\\.\\d)`).test(text)
}

/**
 * The verdict on line `i` of `lines`: '' when a comment within CITE_REACH lines names a file `readFile` can read and a
 * number in that same comment appears in that file; else why it fails.
 */
export function citeVerdict(lines: string[], i: number, readFile: (path: string) => string | null): string {
  const comments = commentsNear(lines, i)
  if (comments.length === 0) return 'no comment near the knob'
  // The scanner must stop counting it, or the rot counter never falls (review of the Seams, point 2).
  if (unmeasuredKnob(lines, i)) return "the scanner still counts it unmeasured: cite in the comment right above or on the line, with a measurement word (measured, median, p95, 'n of m', data:)"
  let sawPath = false
  for (const c of comments) {
    const { paths, numbers } = citations(c)
    for (const p of paths.filter(isDataFile)) {
      const body = readFile(p)
      if (body === null) continue
      sawPath = true
      if (numbers.some(n => holdsNumber(body, n))) return ''
    }
  }
  return sawPath ? 'no number in the comment appears in the file it cites' : 'the comment names no data file that exists (.json .jsonl .log .md .txt .csv)'
}

/**
 * `citeCheck(root, file, line)`: reads `root/file` and every path its comment near `line` (1-based) names, relative to
 * `root` (so `.work/...` counts) or absolute. '' when the citation holds, else why not.
 */
export async function citeCheck($: Engine, root: string, file: string, line: number, dataRoot: string = root): Promise<string> {
  let text: string
  try {
    text = String(await $.fs.read(`${root}/${file}`))
  } catch {
    return `cannot read ${file}`
  }
  const lines = text.split(/\r?\n/)
  const bodies = new Map<string, string | null>()
  for (const p of citedData(lines, line - 1)) {
    const full = /^([A-Za-z]:)?\//.test(p) ? p : `${dataRoot}/${p}`
    bodies.set(p, await $.fs.read(full).then(String, () => null))
  }
  return citeVerdict(lines, line - 1, p => bodies.get(p) ?? null)
}

/** The data files the comments near line `i` (0-based) cite. */
export function citedData(lines: string[], i: number): string[] {
  const wanted = new Set<string>()
  for (const c of commentsNear(lines, i)) for (const p of citations(c).paths.filter(isDataFile)) wanted.add(p)
  return [...wanted]
}

/**
 * The lines a commit may have sized or cited, from `git show -U0 --format=` output: per file (new path), every added
 * line and the line just below each added run (a citing comment inserted above an unchanged knob). 1-based.
 */
export function touchedLines(diff: string): Map<string, number[]> {
  const out = new Map<string, number[]>()
  let file: string | null = null
  for (const l of diff.split(/\r?\n/)) {
    const f = /^\+\+\+ (?:b\/(.+)|\/dev\/null)$/.exec(l)
    if (f) {
      file = f[1] ?? null
      continue
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l)
    if (!h || !file) continue
    const start = Number(h[1])
    const n = h[2] === undefined ? 1 : Number(h[2])
    if (n === 0) continue
    const lines = out.get(file) ?? []
    for (let k = start; k <= start + n; k++) if (!lines.includes(k)) lines.push(k)
    out.set(file, lines)
  }
  return out
}

/**
 * The citation check on one tend commit, picked in the check checkout `check`: every knob line it touched
 * (touchedLines that match the knob pattern) must pass citeCheck with its data read from the user's `live` root
 * (`.work` is gitignored, so the evidence is there, never in a checkout). '' when all hold; a commit that touches no
 * knob is refused too: a tend changes knobs and their citations only.
 */
export async function citeCommit($: Engine, check: string, live: string, sha: string): Promise<string> {
  let diff = ''
  try {
    const r = await $.process.run(['git', 'show', '-U0', '--format=', sha], { cwd: check, timeoutMs: 60_000 })
    if (r.exitCode !== 0) return 'cannot read the commit'
    diff = r.stdout
  } catch {
    return 'cannot read the commit'
  }
  const knob = new RegExp(KNOB_PATTERN)
  let checked = 0
  for (const [file, nums] of touchedLines(diff)) {
    const text = await $.fs.read(`${check}/${file}`).then(String, () => null)
    if (text === null) continue
    const lines = text.split(/\r?\n/)
    for (const n of nums) {
      if (!knob.test(lines[n - 1] ?? '')) continue
      checked++
      const why = await citeCheck($, check, file, n, live)
      if (why !== '') return `citation fails at ${file}:${n}: ${why}`
    }
  }
  return checked > 0 ? '' : 'the commit touches no knob'
}
