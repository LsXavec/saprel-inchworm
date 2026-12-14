import type { EngineInterface } from 'claude-code'

import type { Finding, RotKind } from '../types'

// ─────────────────────────────────────────────────────────────────────────────
// WHAT SAPREL SPARED: his "not rot" verdicts teach the scanner, so the same false
// alarm never costs a bite twice (spec docs/superpowers/specs/2026-12-04-saprel-learning.md).
//
// One plain file, <repo>/.work/saprel/spared.json, the user can read and edit:
//   spared  every line he judged not rot, by file + line text (line numbers move)
//   rules   one kind + one line shape spared in RULE_FILES files or more: skipped everywhere.
//           `"veto": true` (the user's edit) switches a rule off for good; it is never learned again.
// loadSpare/saveSpare own it; edible() is the one gate between the scanner and a bite.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

/** One line Saprel judged not rot. */
export type Spared = { file: string; text: string; kind: RotKind; code: string; at: string }
/**
 * A rule's life (spec 2026-12-05-worm-saprel-loop, Seams: rule probation; this file is its one owner).
 * probation: it hides its shape, but with nothing else to eat Saprel re-judges one line it hides (onProbation);
 * live: PASSES later "not rot" verdicts of its shape; killed: any line of its shape was ever swallowed (the ledger).
 * No state: a rule from before probation, hand-checked, live until the ledger says otherwise.
 */
export type RuleState = 'probation' | 'live' | 'killed'
/** A learned skip rule: this kind of finding with this shape is not rot, anywhere. */
export type Rule = { kind: RotKind; shape: string; from: string[]; veto: boolean; at: string; state?: RuleState }
export type Spare = { spared: Spared[]; rules: Rule[] }
export const EMPTY_SPARE: Spare = { spared: [], rules: [] }
/** What a rule needs to know of the rot ledger (ledger.ts owns it). */
export type Eaten = { kind: RotKind; text: string }

/** Files a shape must be spared in before it becomes a rule. */
export const RULE_FILES = 2
/** Later "not rot" verdicts of its shape a probation rule needs to go live. */
export const PASSES = 2

const inForce = (r: Rule) => !r.veto && r.state !== 'killed'

/** Every rule's state from the spared lines and the ledger: killed on any eaten line of its shape, live after PASSES. */
export function probate(rules: Rule[], spared: Spared[], ledger: Eaten[]): Rule[] {
  return rules.map(r => {
    if (r.veto || r.state === 'killed') return r
    if (ledger.some(x => x.kind === r.kind && shapeOf(x.kind, x.text) === r.shape)) return { ...r, state: 'killed' }
    if (r.state !== 'probation') return r
    const passes = spared.filter(s => s.code !== 'PROTECTED' && s.kind === r.kind && s.at > r.at && shapeOf(s.kind, s.text) === r.shape)
    return passes.length >= PASSES ? { ...r, state: 'live' } : r
  })
}

/** The findings only a probation rule hides (not spared line by line): what Saprel may re-judge. */
export function onProbation(found: Finding[], spare: Spare): Finding[] {
  return found.filter(f => {
    if (spare.spared.some(s => isSame(s, { file: fileOf(f.where), text: f.text, kind: f.kind }))) return false
    const shape = shapeOf(f.kind, f.text)
    const hits = spare.rules.filter(r => inForce(r) && r.kind === f.kind && r.shape === shape)
    return hits.length > 0 && hits.every(r => r.state === 'probation')
  })
}

// Where a debug leftover's own words start on its line (the janitor's detector, token by token).
const DEBUG_TOKEN = /console\.log\(|\bdebugger\b|pdb\.set_trace\(|breakpoint\(\)|binding\.pry|dbg!\(/

/**
 * A line's shape: from the rot's own token to the first word of its first string literal,
 * so `console.log('GATE PASS')` and `x => { console.log('GATE FAIL: ' + m) }` share `console.log('GATE`.
 * A line with no literal, or whose literal opens on no word (`'  ' + r`, `${x}`), keeps its whole text, digits as 0:
 * an empty word would make one shape of every formatted dump.
 */
export function shapeOf(kind: RotKind, text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const from = kind === 'debug leftover' ? Math.max(0, flat.search(DEBUG_TOKEN)) : 0
  const s = flat.slice(from).replace(/"|`/g, "'")
  const lit = /^[^']*'\w+/.exec(s)
  return lit ? lit[0] : s.replace(/\d+/g, '0')
}

/**
 * The rules the spared lines teach: a kind + shape spared in RULE_FILES files; a vetoed rule stays vetoed.
 * PROTECTED speaks of the file, not the line, so it teaches nothing about lines elsewhere.
 */
export function learnRules(s: Spare, at: string): Rule[] {
  const groups = new Map<string, { kind: RotKind; shape: string; files: Set<string> }>()
  for (const x of s.spared) {
    // An unrun part's text names one part: a shape across plans (`dev0-batch0/D0 runs 0`) would hide parts never judged.
    // An inchworm ACCEPT judges one warning of one plugin (IT3): it teaches no shape for other plugins' warnings.
    // A lane finding names one suite of one run: its shape would hide a later red of another suite.
    if (x.code === 'PROTECTED' || x.code === 'ACCEPT' || x.kind === 'unrun part' || x.kind === 'lane') continue
    const shape = shapeOf(x.kind, x.text)
    const k = `${x.kind}|${shape}`
    const g = groups.get(k) ?? { kind: x.kind, shape, files: new Set<string>() }
    g.files.add(x.file)
    groups.set(k, g)
  }
  const rules = [...s.rules]
  for (const g of groups.values()) {
    if (g.files.size < RULE_FILES) continue
    const had = rules.find(r => r.kind === g.kind && r.shape === g.shape)
    if (had) had.from = [...new Set([...(Array.isArray(had.from) ? had.from : []), ...g.files])]
    else rules.push({ kind: g.kind, shape: g.shape, from: [...g.files], veto: false, at, state: 'probation' })
  }
  return rules
}

/** SLEEP codes that mean "this is not rot": the line stays as it is, for good. */
export const NOROT = ['USED', 'PROTECTED', 'DESIGN', 'INTENDED', 'DOC', 'NOISE']

const BURROW = '-caterpillar'
export const fileOf = (where: string) => where.slice(0, where.lastIndexOf(':'))

/** The main repo of Saprel's worktree (its name minus `-caterpillar`): transcripts, ledger and spared live there. */
export const mainOf = (worktree: string) => (worktree.endsWith(BURROW) ? worktree.slice(0, -BURROW.length) : worktree)

/** The spared file lives in the main repo, under its ignored `.work/`. */
export function sparePath(worktree: string): string {
  return `${mainOf(worktree)}/.work/saprel/spared.json`
}

const asSpare = (j: Partial<Spare>): Spare => ({
  spared: Array.isArray(j.spared) ? j.spared : [],
  rules: Array.isArray(j.rules) ? j.rules : [],
})

/** The spared file, or empty when it is missing or broken (never throws): what the scanner skips. */
export async function loadSpare($: Engine, worktree: string): Promise<Spare> {
  try {
    return asSpare(JSON.parse(String(await $.fs.read(sparePath(worktree)))) as Partial<Spare>)
  } catch {
    return { spared: [], rules: [] }
  }
}

/** A JSON file before a write: {} only when it is missing; a file that will not parse throws, never overwritten. */
export async function readForWrite($: Engine, path: string): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = String(await $.fs.read(path))
  } catch (error) {
    if (/ENOENT|no such file|not found/i.test(String(error))) return {}
    throw error
  }
  return JSON.parse(raw) as Record<string, unknown>
}

async function loadForWrite($: Engine, worktree: string): Promise<Spare> {
  return asSpare((await readForWrite($, sparePath(worktree))) as Partial<Spare>)
}

export function saveSpare($: Engine, worktree: string, s: Spare): Promise<void> {
  return writeJson($, sparePath(worktree), s)
}

/** Writes a JSON file under .work, making its folder when it is missing. */
export async function writeJson($: Engine, path: string, value: unknown): Promise<void> {
  await writeText($, path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Writes a file under .work, making its folder when it is missing. */
export async function writeText($: Engine, path: string, body: string): Promise<void> {
  try {
    await $.fs.write(path, body)
  } catch {
    // .work/saprel may not exist yet: make it, then write once more.
    const dir = path.slice(0, path.lastIndexOf('/'))
    await $.process.run(['node', '-e', 'require("fs").mkdirSync(process.argv[1], { recursive: true })', dir], { timeoutMs: 30_000 })
    await $.fs.write(path, body)
  }
}

/** One prey's verdict, from its Silk block (SNIFF ... SWALLOW|SLEEP). */
export type Verdict = { where: string; end: 'SWALLOW' | 'SLEEP'; code: string }

/** Each SNIFF block's ending, in order, with the word after it (a SWALLOW's commit). A block with no SNIFF is skipped. */
function blocks(lines: string[]): (Verdict & { word: string })[] {
  const out: (Verdict & { word: string })[] = []
  let where: string | null = null
  for (const l of lines) {
    const sniff = /^SNIFF .+ (\S+:\d+)$/.exec(l)
    if (sniff) {
      where = sniff[1]!
      continue
    }
    const end = /^(SWALLOW|SLEEP)\s+(\S+)/.exec(l)
    if (end && where !== null) {
      out.push({ where, end: end[1] as Verdict['end'], code: end[1] === 'SLEEP' ? end[2]! : '', word: end[2]! })
      where = null
    }
  }
  return out
}

/** Each SNIFF block's ending, in order. A block with no SNIFF before it is skipped. */
export const verdicts = (lines: string[]): Verdict[] => blocks(lines).map(({ where, end, code }) => ({ where, end, code }))

/**
 * The prey each verdict judged. Line numbers move as he eats, so when every prey has its verdict the order decides;
 * only a short or long report falls back to the place, and a place that names no prey judges nothing.
 */
function preyOf(meal: Finding[], all: Verdict[], v: Verdict, i: number): Finding | undefined {
  return all.length === meal.length ? meal[i] : meal.find(f => f.where === v.where)
}

/** Every verdict of one bite with the prey it judged (a verdict that names no prey is dropped). */
export function judged(meal: Finding[], silkLines: string[]): (Verdict & { word: string; prey: Finding })[] {
  const all = blocks(silkLines)
  return all.flatMap((v, i) => {
    const prey = preyOf(meal, all, v, i)
    return prey ? [{ ...v, prey }] : []
  })
}

/** Every prey one bite swallowed, with the commit it was eaten in (the rot ledger's input). */
export function swallowed(meal: Finding[], silkLines: string[]): { prey: Finding; commit: string }[] {
  return judged(meal, silkLines).flatMap(v => (v.end === 'SWALLOW' ? [{ prey: v.prey, commit: v.word }] : []))
}

/**
 * Adds every "not rot" verdict of one bite to the spared file, and puts every rule through probation against the
 * ledger (a swallow kills a rule even when nothing new was spared); answers what it added.
 */
export async function learn($: Engine, worktree: string, meal: Finding[], silkLines: string[], ledger: Eaten[] = []): Promise<Spared[]> {
  const at = new Date().toISOString()
  const all = verdicts(silkLines)
  const fresh = all
    .map((v, i) => [v, preyOf(meal, all, v, i)] as const)
    .filter(([v, f]) => f !== undefined && v.end === 'SLEEP' && NOROT.includes(v.code))
    .map(([v, f]): Spared => ({ file: fileOf(f!.where), text: f!.text, kind: f!.kind, code: v.code, at }))
  if (fresh.length === 0 && ledger.length === 0) return []
  const s = await loadForWrite($, worktree)
  const added = fresh.filter(n => !s.spared.some(o => isSame(o, n)))
  const spared = [...s.spared, ...added]
  const rules = probate(added.length > 0 ? learnRules({ spared, rules: s.rules }, at) : s.rules, spared, ledger)
  if (added.length === 0 && JSON.stringify(rules) === JSON.stringify(s.rules)) return []
  await saveSpare($, worktree, { spared, rules })
  return added
}

const isSame = (a: { file: string; text: string; kind: string }, b: { file: string; text: string; kind: string }) =>
  a.file === b.file && a.text === b.text && a.kind === b.kind

// The free check before a spawn: a command-line script prints its result on purpose.
const CLI = /process\.exit\(|require\.main\s*===\s*module|^#!.*\bnode\b/m
/** Every console.log on the line starts with a string literal: a status line, not a variable dump. */
function logsOnlyLiterals(text: string): boolean {
  const args = [...text.matchAll(/console\.log\(\s*(.)/g)].map(m => m[1])
  return args.length > 0 && args.every(c => c === "'" || c === '"' || c === '`')
}

export type ReadFile = (file: string) => Promise<string | null>

/** A file reader over the worktree that reads each file once and never throws. */
export function reader($: Engine, worktree: string): ReadFile {
  const seen = new Map<string, Promise<string | null>>()
  return file => {
    if (!seen.has(file))
      seen.set(
        file,
        (async () => {
          try {
            return String(await $.fs.read(`${worktree}/${file}`))
          } catch {
            return null
          }
        })(),
      )
    return seen.get(file)!
  }
}

/** Intended output by the shape of its file: a literal console.log in a command-line script. */
async function isIntendedOutput(f: Finding, read: ReadFile): Promise<boolean> {
  if (f.kind !== 'debug leftover' || !logsOnlyLiterals(f.text)) return false
  const body = await read(fileOf(f.where))
  return body !== null && CLI.test(body)
}

/** What the scanner found minus what Saprel spared and what the free check clears: what may be shown and bitten. */
export async function edible(found: Finding[], spare: Spare, read: ReadFile): Promise<Finding[]> {
  const kept: Finding[] = []
  for (const f of found) {
    const file = fileOf(f.where)
    if (spare.spared.some(s => isSame(s, { file, text: f.text, kind: f.kind }))) continue
    const shape = shapeOf(f.kind, f.text)
    if (spare.rules.some(r => inForce(r) && r.kind === f.kind && r.shape === shape)) continue
    if (await isIntendedOutput(f, read)) continue
    kept.push(f)
  }
  return kept
}
