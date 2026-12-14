import type { EngineInterface } from 'claude-code'

import type { Finding } from '../types'
import { pluginOf, RUN_LOGS_JS, warnKey } from './rot'
import { toolPath } from './toolpath'
import type { ServerStart } from './rot'
import { say } from './silk'
import { readForWrite, sparePath, writeJson } from './spare'
import type { Spared } from './spare'
import { changedKeys, yamlKeys } from './yamlkeys'

// ─────────────────────────────────────────────────────────────────────────────
// REPEAT-WARNING TENDING (plan inchworm-tend IT3; spec docs/superpowers/specs/2026-12-08-inchworm-tends.md, Seams).
// A warning comes back start after start in the server's log. The agent never writes the MC tree: it reads the
// plugin's config and the default config in its jar, then proposes a fix (<live>/.work/inchworm/fixes/<plugin>-<n>/
// fix.json + new.yml) or accepts it (VENDORNAG|PINNED). landWarningFix applies a proposal mechanically: the file is
// unchanged since the agent read it (git blob hash) and not dirty, the new YAML parses, every changed key is in the
// plugin's default config; then one commit in the MC repo touching only that file. The server is never restarted:
// judgeWarnings reads the next ordinary start's log: the warning gone = HOLDS; still there, or a new ERROR from that
// plugin = git revert (REVERTED). An ACCEPT is a spared entry (code ACCEPT) until the warning changes or goes.
// Files under <live>/.work/inchworm/: warnfixes.json { rows: WarnFix[] }, fixes/<plugin>-<n>/.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const FIXES_DIR = '.work/inchworm/fixes'
export const ACCEPT_CODES = ['VENDORNAG', 'PINNED']
export const warnFixesPath = (live: string) => `${live}/.work/inchworm/warnfixes.json`
/** The folder a warning's proposal goes in, relative to the user's repo. */
export const fixDir = (where: string) => `${FIXES_DIR}/${where.slice('logs/'.length).replace(/[^\w.-]+/g, '-')}`

/** What the agent proposes: `file` (relative to the MC root) read at git blob `blob`; `jar` + `entry`: its default config. */
export type FixProposal = { file: string; blob: string; jar: string; entry: string }
export type WarnFix = {
  key: string
  where: string
  plugin: string
  file: string
  commit: string
  at: number
  state: 'waiting' | 'holds' | 'reverted' | 'damaged'
  why?: string
  /** ERROR lines of the plugin in the last start before the fix: a new one after it is damage. */
  errors: string[]
}
/** Reads a jar's entry (the plugin's default config), or null. */
export type DefaultsOf = (mc: string, jar: string, entry: string) => Promise<string | null>

const rowsOf = <T>(j: Record<string, unknown>): T[] => (Array.isArray(j.rows) ? (j.rows as T[]) : [])
const AS_WORM = ['-c', 'user.name=inchworm', '-c', 'user.email=inchworm@localhost']

async function git($: Engine, cwd: string, args: string[]) {
  try {
    const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 60_000 })
    return { ok: r.exitCode === 0, out: r.stdout.trim(), err: r.stderr.trim() }
  } catch (error) {
    return { ok: false, out: '', err: String(error) }
  }
}

/** The server's repo (the `git` folder of .work/saprel/runtime.json, the same one runlogs.js reads), or null. */
export async function mcRoot($: Engine, live: string): Promise<string | null> {
  try {
    const j = JSON.parse(String(await $.fs.read(`${live}/.work/saprel/runtime.json`))) as { git?: unknown }
    return typeof j.git === 'string' && j.git !== '' ? j.git.replace(/\\/g, '/').replace(/\/$/, '') : null
  } catch {
    return null
  }
}

/** The real DefaultsOf: Windows' own tar reads a jar (a zip); Git Bash's tar does not. */
export async function jarEntry($: Engine, mc: string, jar: string, entry: string): Promise<string | null> {
  try {
    const r = await $.process.run(['C:/Windows/System32/tar.exe', '-xOf', `${mc}/${jar}`, entry], { cwd: mc, timeoutMs: 60_000 })
    return r.exitCode === 0 && r.stdout !== '' ? r.stdout : null
  } catch {
    return null
  }
}

/** The brief for one warning: find its cause, then FIXED (a proposal), ACCEPT with a code, or UNSIZED. */
export function warnPrompt(wt: string, live: string, mc: string, f: Finding, fit: string, evidenceDir: string): string {
  const plugin = pluginOf(f.where)
  const dir = `${live}/${fixDir(f.where)}`
  return [
    'You are the inchworm: you find why a warning comes back at every server start, and fix its cause only with evidence. You speak only SILK. No prose.',
    '',
    fit,
    '',
    `REALM ${wt}  (read-only for you). The server ${mc} is LIVE: read it, never write it, never start or stop it.`,
    `      You write only under ${dir}/ and ${live}/${evidenceDir}/.`,
    `WARNING ${f.where}  ${f.text.trim()}`,
    `WHY     ${f.why}`,
    '',
    plugin
      ? `1. Read ${mc}/plugins/${plugin}/ (its config.yml and the files the warning names) and the default config inside its jar:`
      : '1. The warning names no plugin: it is the server\'s own. Read the server log around it and the server\'s yml files.',
    plugin ? `   C:/Windows/System32/tar.exe -tf "${mc}/plugins/<its jar>.jar" lists it; tar -xOf "<jar>" config.yml prints it.` : '',
    `2. Read the log lines around it in ${mc}/logs/ (latest.log and the newest *.log.gz) to see what it complains about.`,
    '3. One verdict:',
    `   FIXED: one config file of plugins/${plugin ?? '<plugin>'}/ changes and the cause is gone. Write the whole new file to ${dir}/new.yml`,
    `     and ${dir}/fix.json: {"file": "plugins/.../x.yml", "blob": "<git -C ${mc} hash-object <that file>, before any change>",`,
    '     "jar": "plugins/<its jar>.jar", "entry": "<the default config\'s path inside the jar>"}. Change only keys that the',
    '     default config has (removing an unknown key is fine). A lander checks all of this and commits it; the next ordinary',
    '     server start judges it, and a fix that does not stop the warning or brings a new ERROR is reverted.',
    `   ACCEPT VENDORNAG: the plugin prints it whatever its config says (no key in the default config governs it).`,
    `   ACCEPT PINNED: it follows from the deliberate Paper 26.1.2 pin (a plugin built for another version).`,
    `     For an ACCEPT write what shows it to ${live}/${evidenceDir}/<short-name>.json (the lines, the files you read).`,
    `   UNSIZED: you cannot tell yet; name the file whose existence would tell (e.g. a newer log).`,
    '   Never edit tests, hooks, settings, CLAUDE.md or the skill. Never commit anything.',
    '',
    'Your final message is ONLY these Silk lines:',
    `  TEND repeat-warning ${f.where}`,
    `  FIXED ${f.where}   |   ACCEPT ${f.where} VENDORNAG|PINNED   |   UNSIZED ${f.where} <path of the data it needs>`,
  ]
    .filter(l => l !== '')
    .join('\n')
}

/**
 * Applies one FIXED proposal to the live MC tree, or refuses it: '' and the commit when it landed, else why not.
 * Refused before any write: a server warning; a file outside plugins/<plugin>/ or not YAML; a file the user has dirty
 * or that changed since the agent read it; a new file that does not parse; a changed key not in the default config.
 */
export async function landWarningFix(
  $: Engine,
  live: string,
  f: Finding,
  defaults: DefaultsOf,
): Promise<{ why: string; fix?: WarnFix }> {
  const plugin = pluginOf(f.where)
  if (!plugin) return { why: 'a server warning has no plugin config to fix' }
  const mc = await mcRoot($, live)
  if (!mc) return { why: 'no MC repo in .work/saprel/runtime.json' }
  const dir = `${live}/${fixDir(f.where)}`
  let p: FixProposal
  let next: string
  try {
    p = JSON.parse(String(await $.fs.read(`${dir}/fix.json`))) as FixProposal
    next = String(await $.fs.read(`${dir}/new.yml`))
  } catch {
    return { why: `no proposal in ${fixDir(f.where)} (fix.json and new.yml)` }
  }
  const file = String(p.file ?? '').replace(/\\/g, '/')
  if (!file.toLowerCase().startsWith(`plugins/${plugin.toLowerCase()}/`) || file.includes('..') || !/\.ya?ml$/.test(file))
    return { why: `${file || 'no file'} is not a YAML file of plugins/${plugin}/` }
  const jar = String(p.jar ?? '').replace(/\\/g, '/')
  if (!/^plugins\/[^/]+\.jar$/.test(jar)) return { why: `${jar || 'no jar'} is not a plugin jar` }
  if (!(await git($, mc, ['ls-files', '--', file])).out) return { why: `${file} is not tracked in the MC repo` }
  const dirty = await git($, mc, ['status', '--porcelain', '--', file])
  if (!dirty.ok || dirty.out !== '') return { why: `${file} has uncommitted changes in the MC tree (the user's)` }
  const blob = await git($, mc, ['hash-object', '--', file])
  if (!blob.ok || blob.out !== String(p.blob ?? '')) return { why: `${file} changed since the agent read it` }
  const before = String(await $.fs.read(`${mc}/${file}`))
  const was = yamlKeys(before)
  const now = yamlKeys(next)
  if (!now.ok) return { why: `the new ${file} does not parse: ${now.error}` }
  if (!was.ok) return { why: `the current ${file} does not parse: ${was.error}` }
  const def = await defaults(mc, jar, String(p.entry ?? ''))
  if (def === null) return { why: `no default config ${p.entry} in ${jar}` }
  const d = yamlKeys(def)
  if (!d.ok) return { why: `the default config does not parse: ${d.error}` }
  const changed = changedKeys(was.keys, now.keys)
  if (changed.length === 0) return { why: 'the proposal changes no key' }
  const unknown = changed.filter(k => !d.keys.has(k))
  if (unknown.length > 0) return { why: `not in the plugin's default config: ${unknown.slice(0, 5).join(', ')}` }
  // CRLF files stay CRLF: an agent's LF text would otherwise rewrite every line.
  const body = before.includes('\r\n') && !next.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next
  await $.fs.write(`${mc}/${file}`, body)
  const made = await git($, mc, [...AS_WORM, 'commit', '-q', '-m', `inchworm: FIXED ${f.where} (${changed.slice(0, 3).join(', ')})`, '--only', '--', file])
  if (!made.ok) {
    await $.fs.write(`${mc}/${file}`, before)
    return { why: `the MC commit failed: ${made.err.slice(0, 200)}` }
  }
  const sha = (await git($, mc, ['rev-parse', 'HEAD'])).out
  return { why: '', fix: { key: f.text.trim(), where: f.where, plugin, file, commit: sha, at: Date.now(), state: 'waiting', errors: [] } }
}

/** A plugin's ERROR lines in one start (warnKey'd, so changing numbers do not make an old error new). */
/** Also the server's own errors about it: a config that will not load, a plugin that fails to enable (review IT3). */
function aboutPlugin(line: string, plugin: string): boolean {
  if (!line.startsWith('ERROR ')) return false
  if (line.startsWith(`ERROR [${plugin}]`)) return true
  const l = line.toLowerCase().replace(/\\/g, '/')
  const p = plugin.toLowerCase()
  return l.includes(`plugins/${p}/`) || l.includes(`enabling ${p} `)
}
const errorsOf = (s: ServerStart | undefined, plugin: string) => (s?.lines ?? []).filter(l => aboutPlugin(l, plugin)).map(l => warnKey(l).key)
const keysOf = (s: ServerStart) => new Set(s.lines.map(l => warnKey(l).key.slice(0, 160).trim()))
/** A start whose log is complete: another start came after it, or it was archived (not the running latest.log). */
const finished = (starts: ServerStart[]) => starts.filter((s, i) => i < starts.length - 1 || s.file !== 'latest.log')

/** Records a landed fix, with the plugin's ERRORs of the last start before it (what the judge compares against). */
export async function recordFix($: Engine, live: string, fix: WarnFix, starts: ServerStart[]): Promise<void> {
  const before = [...starts].reverse().find(s => s.at <= fix.at)
  const j = await readForWrite($, warnFixesPath(live))
  await writeJson($, warnFixesPath(live), { ...j, rows: [...rowsOf<WarnFix>(j), { ...fix, errors: errorsOf(before, fix.plugin) }] })
}

/** An ACCEPT: the warning goes to Saprel's spared list (code ACCEPT), so it stops counting as rot. */
export async function acceptWarning($: Engine, live: string, f: Finding, code: string): Promise<void> {
  const j = await readForWrite($, sparePath(live))
  const spared = Array.isArray(j.spared) ? (j.spared as Spared[]) : []
  const file = f.where.slice(0, f.where.lastIndexOf(':'))
  const kept = spared.filter(s => !(s.kind === f.kind && s.file === file && s.text === f.text))
  const entry: Spared = { file, text: f.text, kind: f.kind, code: 'ACCEPT', at: new Date().toISOString() }
  await writeJson($, sparePath(live), { ...j, spared: [...kept, { ...entry, why: code }], rules: Array.isArray(j.rules) ? j.rules : [] })
}

/**
 * The next-start judge (`starts` oldest first, from runlogs.js). A waiting fix whose first later start is in: the
 * warning gone and no new ERROR of its plugin = holds; else its commit is reverted in the MC repo (damaged when the
 * user has the file dirty: it is left for the user). ACCEPTs whose warning is not in the latest start are dropped,
 * so a changed warning is judged again. Answers the Silk lines it said.
 */
export async function judgeWarnings($: Engine, live: string, all: ServerStart[]): Promise<string[]> {
  const said: string[] = []
  // A running start may not have printed the warning yet: judge only complete logs (review IT3).
  const starts = finished(all)
  const latest = starts[starts.length - 1]
  if (!latest) return said
  const j = await readForWrite($, warnFixesPath(live))
  const rows = rowsOf<WarnFix>(j)
  const mc = rows.some(r => r.state === 'waiting') ? await mcRoot($, live) : null
  let changed = false
  for (const r of rows) {
    if (r.state !== 'waiting' || !mc) continue
    const after = starts.find(s => s.at > r.at)
    if (!after) continue
    const still = keysOf(after).has(r.key.slice(0, 160).trim())
    const fresh = errorsOf(after, r.plugin).filter(e => !r.errors.includes(e))
    changed = true
    if (!still && fresh.length === 0) {
      r.state = 'holds'
      said.push(`HOLDS ${r.where}`)
      continue
    }
    r.why = still ? 'the warning came back at the next start' : `a new ERROR of ${r.plugin}: ${fresh[0]!.slice(0, 120)}`
    const back = await restoreFile($, mc, r)
    if (back === '') {
      r.state = 'reverted'
      said.push(`REVERTED ${r.where}`)
    } else {
      r.state = 'damaged'
      r.why += `; revert failed: ${back}`
      $.ui.log(`inchworm: ${r.where} did not hold and could not be reverted: ${r.why}`, { to: 'debug' })
    }
  }
  if (changed) await writeJson($, warnFixesPath(live), { ...j, rows })
  const s = await readForWrite($, sparePath(live))
  const spared = Array.isArray(s.spared) ? (s.spared as Spared[]) : []
  const seen = keysOf(latest)
  const kept = spared.filter(x => x.code !== 'ACCEPT' || seen.has(x.text.slice(0, 160).trim()))
  if (kept.length !== spared.length) await writeJson($, sparePath(live), { ...s, spared: kept })
  for (const line of said) await say($, 'inchworm', line)
  return said
}

/**
 * Undoes one fix: the file as it was before the fix commit, committed with --only like the landing, so a user's staged
 * index elsewhere does not block it (git revert would refuse). '' when done, else why not; a dirty file is left alone.
 */
async function restoreFile($: Engine, mc: string, r: WarnFix): Promise<string> {
  const dirty = await git($, mc, ['status', '--porcelain', '--', r.file])
  if (!dirty.ok || dirty.out !== '') return 'the user has the file dirty'
  let old: { exitCode: number; stdout: string; stderr: string }
  try {
    old = await $.process.run(['git', 'show', `${r.commit}^:${r.file}`], { cwd: mc, timeoutMs: 60_000 })
  } catch (error) {
    return String(error).slice(0, 120)
  }
  if (old.exitCode !== 0) return old.stderr.trim().slice(0, 120)
  const now = String(await $.fs.read(`${mc}/${r.file}`))
  await $.fs.write(`${mc}/${r.file}`, old.stdout)
  const made = await git($, mc, [...AS_WORM, 'commit', '-q', '-m', `inchworm: REVERTED ${r.where} (${r.why ?? ''})`.slice(0, 200), '--only', '--', r.file])
  if (made.ok) return ''
  await $.fs.write(`${mc}/${r.file}`, now)
  return made.err.slice(0, 120)
}

/** The server's starts (hub-tools/saprel/runlogs.js), oldest first; [] when it cannot be read. */
export async function serverStarts($: Engine, live: string): Promise<ServerStart[]> {
  try {
    const r = await $.process.run(['node', toolPath($, '', RUN_LOGS_JS), live], { cwd: live, timeoutMs: 120_000 })
    return r.exitCode === 0 ? ((JSON.parse(r.stdout) as { starts?: ServerStart[] }).starts ?? []) : []
  } catch {
    return []
  }
}

/** True when something waits for the next start (a fix to judge or an ACCEPT to keep honest): runlogs is worth a run. */
export async function judgePending($: Engine, live: string): Promise<boolean> {
  const fixes = rowsOf<WarnFix>(await readForWrite($, warnFixesPath(live)).catch(() => ({})))
  if (fixes.some(r => r.state === 'waiting')) return true
  const s = await readForWrite($, sparePath(live)).catch(() => ({}) as Record<string, unknown>)
  return Array.isArray(s.spared) && (s.spared as Spared[]).some(x => x.code === 'ACCEPT')
}
