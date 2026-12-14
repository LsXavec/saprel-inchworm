import { expect, test } from 'claude-code/testing'

import { repeatWarnings } from '../hooks/rot'
import type { ServerStart } from '../hooks/rot'
import { learnRules, sparePath } from '../hooks/spare'
import { readTend } from '../hooks/tend'
import { settleTend, TEND_SUFFIX, tendedPath, tendNext } from '../hooks/wormtend'
import { fixDir, judgeWarnings, landWarningFix, warnFixesPath } from '../hooks/wormwarn'
import type { WarnFix } from '../hooks/wormwarn'
import { changedKeys, yamlKeys } from '../hooks/yamlkeys'
import type { Finding } from '../types'

// Plan inchworm-tend IT3: repeat-warning tending, on a scripted MC repo (mod tests touch no git) and fixture logs.

const LIVE = 'C:/repo'
const MC = 'L:/mc'
const WT = `${LIVE}${TEND_SUFFIX}`
const CONF = 'plugins/Geyser/config.yml'
const JAR = 'plugins/Geyser.jar'
const OLD = 'bedrock:\n  port: 19132\n  motd: hi\nmetrics: true\n'
const NEW = 'bedrock:\n  port: 19133\n  motd: hi\nmetrics: true\n'
const DEFAULTS = 'bedrock:\n  port: 19132\n  motd: Geyser\nmetrics: true\nlog-level: info\n'
const W = 'WARN [Geyser] Port # is in use'
const warn: Finding = { kind: 'repeat warning', where: 'logs/Geyser:1', text: W, why: 'seen in 5 starts' }
const DIR = `${LIVE}/${fixDir(warn.where)}`

type Run = { cwd: string; argv: string[] }

function fake(o: { files?: Record<string, string>; state?: Record<string, unknown>; dirty?: string; blob?: string; commitFails?: boolean; show?: string } = {}) {
  const files: Record<string, string> = {
    [`${LIVE}/.work/saprel/runtime.json`]: JSON.stringify({ logs: `${MC}/logs`, git: MC }),
    [`${MC}/${CONF}`]: OLD,
    ...(o.files ?? {}),
  }
  const kept = new Map<string, { value: unknown; version: number }>(Object.entries(o.state ?? {}).map(([k, v]) => [k, { value: v, version: 1 }]))
  const runs: Run[] = []
  const spawns: Record<string, unknown>[] = []
  const said: string[] = []
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
  const $ = {
    state: {
      get: async (r: { key: string }) => kept.get(r.key) ?? { value: undefined, version: 0 },
      set: async (r: { key: string }, value: unknown) => {
        const version = (kept.get(r.key)?.version ?? 0) + 1
        kept.set(r.key, { value, version })
        if (r.key === 'silk') said.splice(0, said.length, ...((value as { value?: { lines?: { line: string }[] } }).value?.lines ?? (value as { lines?: { line: string }[] }).lines ?? []).map(l => l.line))
        return { isSet: true, version }
      },
    },
    fs: {
      read: async (p: string) => {
        if (!(p in files)) throw new Error(`ENOENT ${p}`)
        return files[p]!
      },
      write: async (p: string, body: string) => void (files[p] = body),
      exists: async (p: string) => p in files,
    },
    process: {
      run: async (argv: string[], opt: { cwd: string }) => {
        runs.push({ cwd: opt.cwd, argv })
        if (argv[0] !== 'git') return { exitCode: 1, stdout: '', stderr: 'not git' }
        const a = argv.filter(x => x !== '-c' && !x.startsWith('user.'))
        const verb = a[1]
        if (verb === 'rev-parse' && a.includes('--abbrev-ref')) return ok('worm-tend')
        if (verb === 'rev-parse') return ok(opt.cwd === MC ? 'fix1234' : 'base0')
        if (verb === 'ls-files') return ok(a[a.length - 1] ?? '')
        if (verb === 'status') return ok(o.dirty ?? '')
        if (verb === 'hash-object') return ok(o.blob ?? 'blob0')
        if (verb === 'show') return o.show === undefined ? { exitCode: 128, stdout: '', stderr: 'no such path' } : ok(o.show)
        if (verb === 'commit' && o.commitFails) return { exitCode: 1, stdout: '', stderr: 'hook refused' }
        return ok()
      },
    },
    agent: {
      spawn: async (args: Record<string, unknown>) => {
        spawns.push(args)
        return { agentId: 'w1' }
      },
    },
    session: { info: async () => ({ state: { status: 'idle' } }) },
    ui: { log: () => {}, toast: () => {} },
  }
  return { $: $ as never, files, runs, spawns, said }
}

const proposal = (p: Record<string, unknown> = {}, body = NEW) => ({
  [`${DIR}/fix.json`]: JSON.stringify({ file: CONF, blob: 'blob0', jar: JAR, entry: 'config.yml', ...p }),
  [`${DIR}/new.yml`]: body,
})
const defaults = async () => DEFAULTS
const gitVerbs = (runs: Run[]) => runs.filter(r => r.argv[0] === 'git').map(r => r.argv.filter(x => x !== '-c' && !x.startsWith('user.'))[1])
const rowsAt = <T>(files: Record<string, string>, p: string) => (JSON.parse(files[p] ?? '{"rows":[]}') as { rows: T[] }).rows

test('yamlKeys: nested keys, a list at its key\'s depth, namespaced keys, block scalars; tabs and stray lines refused', () => {
  const r = yamlKeys('a:\n  b: 1 # note\n  c:\n  - x\n  - y: z\n    w: v\nminecraft:lore: \'it\'\'s\'\nt: |\n  one\n  two\nd: "q # not a comment"\n')
  expect(r.ok).toBe(true)
  const k = (r as { keys: Map<string, string> }).keys
  expect(k.get('a.b')).toBe('1')
  expect(k.get('a.c')).toBe('[x], [y: z] w: v')
  expect(k.has('a.c.w')).toBe(false)
  expect(k.get('minecraft:lore')).toBe("'it''s'")
  expect(k.has('t')).toBe(true)
  expect(k.get('d')).toBe('"q # not a comment"')
  expect(yamlKeys('a:\n\tb: 1\n')).toMatchObject({ ok: false })
  expect(yamlKeys('a: 1\nnot a key\n')).toMatchObject({ ok: false })
  expect(yamlKeys('{\n"a": 1\n}\n')).toMatchObject({ ok: false })
})

test('changedKeys: added and changed leaves only; a removed key is not listed', () => {
  const before = (yamlKeys('a:\n  b: 1\n  old: 2\n') as { keys: Map<string, string> }).keys
  const after = (yamlKeys('a:\n  b: 3\n  c: 4\n') as { keys: Map<string, string> }).keys
  expect(changedKeys(before, after)).toEqual(['a.b', 'a.c'])
})

test('landWarningFix: a proposal changing a default key lands as one MC commit touching only that file', async () => {
  const g = fake({ files: proposal() })
  const r = await landWarningFix(g.$, LIVE, warn, defaults)
  expect(r.why).toBe('')
  expect(r.fix).toMatchObject({ where: 'logs/Geyser:1', plugin: 'Geyser', file: CONF, commit: 'fix1234', state: 'waiting' })
  expect(g.files[`${MC}/${CONF}`]).toBe(NEW)
  const commit = g.runs.find(x => x.argv.includes('commit'))!
  expect(commit.cwd).toBe(MC)
  expect(commit.argv.slice(-3)).toEqual(['--only', '--', CONF])
  expect(g.runs.some(x => /restart|stop|run\.bat|java/.test(x.argv.join(' ')))).toBe(false)
})

test('landWarningFix refuses before any write: unknown key, changed since read, the user\'s dirty file, outside the plugin, broken YAML', async () => {
  const cases: [ReturnType<typeof fake>, string][] = [
    [fake({ files: proposal({}, `${NEW}made-up: 1\n`) }), "not in the plugin's default config: made-up"],
    [fake({ files: proposal(), blob: 'blob9' }), 'changed since the agent read it'],
    [fake({ files: proposal(), dirty: ` M ${CONF}` }), 'uncommitted changes'],
    [fake({ files: proposal({ file: 'plugins/Essentials/config.yml' }) }), 'is not a YAML file of plugins/Geyser/'],
    [fake({ files: proposal({ file: 'plugins/Geyser/../../server.properties' }) }), 'is not a YAML file'],
    [fake({ files: proposal({}, 'bedrock:\n\tport: 1\n') }), 'does not parse'],
    [fake({ files: proposal({}, OLD) }), 'changes no key'],
    [fake(), 'no proposal'],
  ]
  for (const [g, why] of cases) {
    const r = await landWarningFix(g.$, LIVE, warn, defaults)
    expect(r.why).toContain(why)
    expect(g.files[`${MC}/${CONF}`]).toBe(OLD)
    expect(gitVerbs(g.runs)).not.toContain('commit')
  }
  const server = fake({ files: proposal() })
  expect((await landWarningFix(server.$, LIVE, { ...warn, where: 'logs/server:1' }, defaults)).why).toContain('server warning')
})

test('landWarningFix: a failed commit puts the file back as it was', async () => {
  const g = fake({ files: proposal(), commitFails: true })
  const r = await landWarningFix(g.$, LIVE, warn, defaults)
  expect(r.why).toContain('the MC commit failed')
  expect(g.files[`${MC}/${CONF}`]).toBe(OLD)
})

const fixRow = (o: Partial<WarnFix> = {}): WarnFix => ({ key: W, where: warn.where, plugin: 'Geyser', file: CONF, commit: 'fix1234', at: 1000, state: 'waiting', errors: ['ERROR [Geyser] old trouble'], ...o })
const start = (at: number, lines: string[]): ServerStart => ({ at, file: `${at}.log`, lines })

test('judgeWarnings: no start after the fix waits; gone holds; back again or a new ERROR reverts in the MC repo', async () => {
  const at = (rows: WarnFix[]) => ({ [warnFixesPath(LIVE)]: JSON.stringify({ rows }) })
  const before = [start(500, [W])]
  const waits = fake({ files: at([fixRow()]) })
  expect(await judgeWarnings(waits.$, LIVE, before)).toEqual([])
  expect(rowsAt<WarnFix>(waits.files, warnFixesPath(LIVE))[0]!.state).toBe('waiting')

  const holds = fake({ files: at([fixRow()]) })
  expect(await judgeWarnings(holds.$, LIVE, [...before, start(2000, ['ERROR [Geyser] old trouble'])])).toEqual(['HOLDS logs/Geyser:1'])
  expect(rowsAt<WarnFix>(holds.files, warnFixesPath(LIVE))[0]!.state).toBe('holds')
  expect(gitVerbs(holds.runs)).not.toContain('revert')
  expect(holds.said).toContain('HOLDS logs/Geyser:1')

  const back = fake({ files: at([fixRow()]), show: OLD })
  expect(await judgeWarnings(back.$, LIVE, [...before, start(2000, ['WARN [Geyser] Port 19133 is in use'])])).toEqual(['REVERTED logs/Geyser:1'])
  const reverted = rowsAt<WarnFix>(back.files, warnFixesPath(LIVE))[0]!
  expect(reverted).toMatchObject({ state: 'reverted', why: 'the warning came back at the next start' })
  expect(back.runs.find(x => x.argv.includes('show'))).toMatchObject({ cwd: MC, argv: ['git', 'show', `fix1234^:${CONF}`] })

  const broke = fake({ files: at([fixRow()]), show: OLD })
  await judgeWarnings(broke.$, LIVE, [...before, start(2000, ['ERROR [Geyser] Could not bind'])])
  expect(rowsAt<WarnFix>(broke.files, warnFixesPath(LIVE))[0]).toMatchObject({ state: 'reverted' })

  const dirty = fake({ files: at([fixRow()]), dirty: ` M ${CONF}` })
  expect(await judgeWarnings(dirty.$, LIVE, [...before, start(2000, [W])])).toEqual([])
  expect(rowsAt<WarnFix>(dirty.files, warnFixesPath(LIVE))[0]).toMatchObject({ state: 'damaged' })
  expect(gitVerbs(dirty.runs)).not.toContain('revert')
})

test('review: a start still running (latest.log, nothing after it) is never judged; ACCEPTs are not dropped by it', async () => {
  const live = (at: number, lines: string[]): ServerStart => ({ at, file: 'latest.log', lines })
  const g = fake({ files: { [warnFixesPath(LIVE)]: JSON.stringify({ rows: [fixRow()] }), [sparePath(LIVE)]: JSON.stringify({ spared: [{ file: 'logs/Essentials', text: 'WARN [Essentials] nag', kind: 'repeat warning', code: 'ACCEPT', at: 'x' }], rules: [] }) } })
  expect(await judgeWarnings(g.$, LIVE, [start(500, [W, 'WARN [Essentials] nag']), live(2000, [])])).toEqual([])
  expect(rowsAt<WarnFix>(g.files, warnFixesPath(LIVE))[0]!.state).toBe('waiting')
  expect((JSON.parse(g.files[sparePath(LIVE)]!) as { spared: unknown[] }).spared).toHaveLength(1)
  expect(await judgeWarnings(g.$, LIVE, [start(500, [W]), start(2000, []), live(3000, [])])).toEqual(['HOLDS logs/Geyser:1'])
})

test('review: the server\'s own errors about the plugin (config not loaded, enabling failed) are damage', async () => {
  for (const err of ['ERROR Cannot load plugins\\Geyser\\config.yml', 'ERROR Error occurred while enabling Geyser v2.1 (Is it up to date?)']) {
    const g = fake({ files: { [warnFixesPath(LIVE)]: JSON.stringify({ rows: [fixRow()] }) }, show: OLD })
    await judgeWarnings(g.$, LIVE, [start(500, [W]), start(2000, [err])])
    expect(rowsAt<WarnFix>(g.files, warnFixesPath(LIVE))[0]).toMatchObject({ state: 'reverted' })
  }
})

test('review: a warning cut at a space matches its log line (findings carry no trailing space)', async () => {
  const long = `WARN [Geyser] x${'word '.repeat(40)}end`
  const g = fake({ files: { [warnFixesPath(LIVE)]: JSON.stringify({ rows: [fixRow({ key: long.slice(0, 160).trim() })] }) }, show: OLD })
  expect(long.slice(0, 160).endsWith(' ')).toBe(true)
  expect(await judgeWarnings(g.$, LIVE, [start(500, [long]), start(2000, [long])])).toEqual(['REVERTED logs/Geyser:1'])
  const found = repeatWarnings([start(1, [long]), start(2, [long]), start(3, [long])], {})
  expect(found[0]!.text.endsWith(' ')).toBe(false)
})

test('review: a failed fix is reverted by restoring the file and one --only commit, so a staged user index does not block it', async () => {
  const g = fake({ files: { [warnFixesPath(LIVE)]: JSON.stringify({ rows: [fixRow()] }) }, show: OLD })
  g.files[`${MC}/${CONF}`] = NEW
  expect(await judgeWarnings(g.$, LIVE, [start(500, [W]), start(2000, [W])])).toEqual(['REVERTED logs/Geyser:1'])
  expect(g.files[`${MC}/${CONF}`]).toBe(OLD)
  expect(gitVerbs(g.runs)).not.toContain('revert')
  expect(g.runs.filter(x => x.argv.includes('commit')).at(-1)!.argv.slice(-3)).toEqual(['--only', '--', CONF])
})

test('review: a key-shaped line deeper than a plain value is broken YAML, not part of the value', () => {
  expect(yamlKeys('settings:\n  debug: false\n    verbose: true\n')).toMatchObject({ ok: false })
  expect(yamlKeys('motd: "a long\n  quoted: text"\n')).toMatchObject({ ok: true })
})

const running = (where: string, text: string) => ({ tend: { shape: 'tend-1', value: { held: false, agentId: 'w1', where, startedAt: Date.now(), key: `${where.slice(0, where.lastIndexOf(':'))}|${text}`, base: 'base0' } } })

test('tendNext: a warning briefs one agent with the MC tree read-only and its proposal folder', async () => {
  const g = fake()
  expect(await tendNext(g.$, LIVE, [warn])).toContain('Tending logs/Geyser:1')
  expect(g.spawns).toHaveLength(1)
  expect(g.spawns[0]).toMatchObject({ cwd: WT, model: 'sonnet' })
  const p = String(g.spawns[0]!.prompt)
  expect(p).toContain(`The server ${MC} is LIVE: read it, never write it, never start or stop it.`)
  expect(p).toContain(`${DIR}/fix.json`)
  expect(p).toContain('ACCEPT logs/Geyser:1 VENDORNAG|PINNED')
  expect(g.said).toContain('TEND repeat-warning logs/Geyser:1')
})

test('settle FIXED: the proposal lands in the MC repo and waits for the next start; a refused one says no FIXED', async () => {
  const g = fake({ state: running(warn.where, W), files: proposal() })
  const row = await settleTend(g.$, LIVE, { agentId: 'w1', text: `TEND repeat-warning ${warn.where}\nFIXED ${warn.where}`, status: 'completed' }, defaults)
  expect(row).toMatchObject({ verdict: 'FIXED', fix: 'fix1234' })
  expect(rowsAt<WarnFix>(g.files, warnFixesPath(LIVE))[0]).toMatchObject({ key: W, state: 'waiting', commit: 'fix1234' })
  expect(g.said).toContain('FIXED logs/Geyser:1')
  expect((await readTend(g.$)).agentId).toBe(null)

  const bad = fake({ state: running(warn.where, W), files: proposal({}, `${NEW}made-up: 1\n`) })
  const r2 = await settleTend(bad.$, LIVE, { agentId: 'w1', text: `FIXED ${warn.where}`, status: 'completed' }, defaults)
  expect(r2!.refused).toContain('made-up')
  expect(bad.said).not.toContain('FIXED logs/Geyser:1')
  expect(bad.files[warnFixesPath(LIVE)]).toBeUndefined()
  expect(rowsAt(bad.files, tendedPath(LIVE))[0]).toMatchObject({ verdict: 'FIXED' })
})

test('settle ACCEPT: a spared entry (code ACCEPT) that teaches no rule; dropped once the warning is gone from the latest start', async () => {
  const g = fake({ state: running(warn.where, W) })
  const row = await settleTend(g.$, LIVE, { agentId: 'w1', text: `ACCEPT ${warn.where} VENDORNAG`, status: 'completed' }, defaults)
  expect(row).toMatchObject({ verdict: 'ACCEPT', code: 'VENDORNAG' })
  const spare = JSON.parse(g.files[sparePath(LIVE)]!) as { spared: { file: string; text: string; code: string; kind: string }[]; rules: unknown[] }
  expect(spare.spared[0]).toMatchObject({ file: 'logs/Geyser', text: W, code: 'ACCEPT', kind: 'repeat warning' })
  expect(g.said).toContain('ACCEPT logs/Geyser:1 VENDORNAG')
  const twin = { ...spare.spared[0]!, file: 'logs/Essentials', at: '2026-12-08' }
  expect(learnRules({ spared: [spare.spared[0] as never, twin as never], rules: [] }, 'now')).toEqual([])

  await judgeWarnings(g.$, LIVE, [start(3000, [W])])
  expect((JSON.parse(g.files[sparePath(LIVE)]!) as { spared: unknown[] }).spared).toHaveLength(1)
  await judgeWarnings(g.$, LIVE, [start(4000, ['WARN [Geyser] Port # is in use, try another'])])
  expect((JSON.parse(g.files[sparePath(LIVE)]!) as { spared: unknown[] }).spared).toHaveLength(0)

  const odd = fake({ state: running(warn.where, W) })
  expect(await settleTend(odd.$, LIVE, { agentId: 'w1', text: `ACCEPT ${warn.where} BECAUSE`, status: 'completed' }, defaults)).toMatchObject({ verdict: 'MUTE' })
  expect(odd.files[sparePath(LIVE)]).toBeUndefined()
})
