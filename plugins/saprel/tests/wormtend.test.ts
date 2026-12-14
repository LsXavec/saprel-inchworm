import { expect, test } from 'claude-code/testing'

import { citeCommit, touchedLines } from '../hooks/cite'
import { CHECK_SUFFIX, landTends, tendLandingsPath } from '../hooks/land'
import { readTend } from '../hooks/tend'
import { EMPTY_INCHWORM, tendWords, words } from '../hooks/inchworm'
import { rotCounter } from '../hooks/janitor'
import { chainsAfter, leadQueuePath, needPath, readVerdict,settleTend, TEND_AGENT, TEND_SUFFIX, tendedPath, tendNext, tendTally, unsizedPath } from '../hooks/wormtend'
import type { TendRow } from '../hooks/wormtend'
import type { WarnFix } from '../hooks/wormwarn'
import type { Finding } from '../types'

// Plan inchworm-tend IT2: knob tending end to end, with a scripted git and an in-memory engine (mod tests touch no git).

const LIVE = 'C:/repo'
const CHECK = `${LIVE}${CHECK_SUFFIX}`
const WT = `${LIVE}${TEND_SUFFIX}`
const KNOB_FILE = 'hub-tools/x.py'
const EVIDENCE = '.work/inchworm/evidence/x.json'
const DIFF = [
  `diff --git a/${KNOB_FILE} b/${KNOB_FILE}`,
  `--- a/${KNOB_FILE}`,
  `+++ b/${KNOB_FILE}`,
  '@@ -1 +1,2 @@',
  `+# measured: p95 7100 ms over 40 runs in ${EVIDENCE}`,
  '+TIMEOUT_MS = 9000',
].join('\n')
const SIZED_FILE = `# measured: p95 7100 ms over 40 runs in ${EVIDENCE}\nTIMEOUT_MS = 9000\n`

type Run = { cwd: string; argv: string[] }

/** State, files, git and agents in memory. `diff` is what `git show -U0` prints; `commits` what rev-list base..HEAD lists. */
function fake(o: { files?: Record<string, string>; state?: Record<string, unknown>; diff?: string; commits?: string } = {}) {
  const files: Record<string, string> = { ...(o.files ?? {}) }
  const kept = new Map<string, { value: unknown; version: number }>(Object.entries(o.state ?? {}).map(([k, v]) => [k, { value: v, version: 1 }]))
  const runs: Run[] = []
  const spawns: Record<string, unknown>[] = []
  const said: string[] = []
  let live = 'base0'
  let check = ''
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
      exists: async (p: string) => p in files || p === CHECK || p.endsWith('hub-tools/testall/testall.py'),
    },
    process: {
      run: async (argv: string[], opt: { cwd: string }) => {
        runs.push({ cwd: opt.cwd, argv })
        if (argv[0] !== 'git') return ok('TESTALL PASS 3/3')
        const a = argv.filter(x => x !== '-c' && !x.startsWith('user.'))
        const verb = a[1]
        if (verb === 'rev-parse' && a.includes('--abbrev-ref')) return ok('worm-tend')
        if (verb === 'rev-parse') return ok(opt.cwd === CHECK ? check : live)
        if (verb === 'rev-list') return ok(o.commits ?? '')
        if (verb === 'show' && a.includes('-U0')) return ok(o.diff ?? DIFF)
        if (verb === 'show') return ok(KNOB_FILE)
        if (verb === 'checkout' && opt.cwd === CHECK) return ((check = a[a.length - 1]!), ok())
        if (verb === 'cherry-pick' && a[2] !== '--abort') return ((check = `pick(${check})`), ok())
        if (verb === 'update-ref') {
          if (a[a.length - 1] !== live) return { exitCode: 1, stdout: '', stderr: 'moved' }
          live = a[a.length - 2]!
          return ok()
        }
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
  return { $: $ as never, files, runs, spawns, said, head: () => live }
}

const knob = (where: string, text = 'TIMEOUT_MS = 600'): Finding => ({ kind: 'unmeasured knob', where, text, why: 'x' })
const rowsAt = (files: Record<string, string>, p: string) => (JSON.parse(files[p] ?? '{"rows":[]}') as { rows: Record<string, unknown>[] }).rows
const ranTests = (runs: Run[]) => runs.some(r => r.argv[0] !== 'git')

test('touchedLines: added lines and the line below each added run, per file; deletions alone touch nothing', () => {
  expect([...touchedLines(DIFF)]).toEqual([[KNOB_FILE, [1, 2, 3]]])
  const cited = ['+++ b/a.ts', '@@ -4,0 +5 @@', '+// measured 7100 in .work/x.json'].join('\n')
  expect(touchedLines(cited).get('a.ts')).toEqual([5, 6])
  expect(touchedLines(['+++ b/a.ts', '@@ -4 +3,0 @@'].join('\n')).size).toBe(0)
})

test('landing: a SIZED commit whose comment cites real data lands, marked by tend', async () => {
  const g = fake({ files: { [`${CHECK}/${KNOB_FILE}`]: SIZED_FILE, [`${LIVE}/${EVIDENCE}`]: '{ "p95_ms": 7100, "runs": 40 }' } })
  const rows = await landTends(g.$, LIVE, ['aaaa111'], (check, sha) => citeCommit(g.$, check, LIVE, sha))
  expect(rows[0]).toMatchObject({ sha: 'aaaa111', state: 'landed', by: 'tend' })
  expect(g.head()).toBe('pick(base0)')
  expect(rowsAt(g.files, tendLandingsPath(LIVE))[0]).toMatchObject({ state: 'landed', by: 'tend' })
})

test('landing: a fake citation (a number the data file does not hold) is refused before any test runs', async () => {
  const g = fake({ files: { [`${CHECK}/${KNOB_FILE}`]: SIZED_FILE, [`${LIVE}/${EVIDENCE}`]: '{ "p95_ms": 8200, "runs": 12 }' } })
  const rows = await landTends(g.$, LIVE, ['aaaa111'], (check, sha) => citeCommit(g.$, check, LIVE, sha))
  expect(rows[0]!.state).toBe('refused')
  expect(String(rows[0]!.why)).toContain('citation fails at hub-tools/x.py:2')
  expect(g.head()).toBe('base0')
  expect(ranTests(g.runs)).toBe(false)
})

test('landing: evidence only in the worktree (not the user\'s .work) or a commit touching no knob is refused', async () => {
  const noData = fake({ files: { [`${CHECK}/${KNOB_FILE}`]: SIZED_FILE } })
  expect(await citeCommit(noData.$, CHECK, LIVE, 'aaaa111')).toContain('names no data file that exists')
  const noKnob = fake({ files: { [`${CHECK}/a.md`]: 'text\n' }, diff: ['+++ b/a.md', '@@ -0,0 +1 @@', '+text'].join('\n') })
  expect(await citeCommit(noKnob.$, CHECK, LIVE, 'aaaa111')).toBe('the commit touches no knob')
})

test('tendNext: a knob spawns one inchworm agent in its worktree and says TEND; a second waits while it runs', async () => {
  const g = fake()
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/x.py:2')])).toContain('Tending hub-tools/x.py:2')
  expect(g.spawns).toHaveLength(1)
  expect(g.spawns[0]).toMatchObject({ subagentType: TEND_AGENT, model: 'sonnet', cwd: WT })
  expect(String(g.spawns[0]!.prompt)).toContain('Fit: role=fix task=inchworm-tend')
  expect((await readTend(g.$)).agentId).toBe('w1')
  expect(g.said).toContain('TEND unmeasured-knob hub-tools/x.py:2')
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/y.py:2')])).toContain('a tend already runs')
  expect(g.spawns).toHaveLength(1)
})

test('tendNext: held, nothing spawns; a warning without a known MC repo spawns nothing', async () => {
  const held = fake({ state: { tend: { shape: 'tend-1', value: { held: true, agentId: null, where: null, startedAt: 0 } } } })
  expect(await tendNext(held.$, LIVE, [knob('hub-tools/x.py:2')])).toContain('the user holds the inchworm')
  expect(held.spawns).toHaveLength(0)
  const w = fake()
  expect(await tendNext(w.$, LIVE, [{ kind: 'repeat warning', where: 'logs/Geyser:1', text: 'w', why: 'x' }])).toContain('knows no server repo')
  expect(w.spawns).toHaveLength(0)
})

test('a hook knob only queues: one queue row, QUEUED said and recorded, no agent, never again', async () => {
  const g = fake({ files: { [leadQueuePath(LIVE)]: '| when | what | check | command |\n' } })
  const k = knob('hub-tools/hooks/context_guard.py:12', 'WARN_LIMIT = 150')
  expect(await tendNext(g.$, LIVE, [k])).toContain('Queued for the user')
  expect(g.spawns).toHaveLength(0)
  const q = g.files[leadQueuePath(LIVE)]!.split('\n').filter(Boolean)
  expect(q).toHaveLength(2)
  expect(q[1]).toContain('hub-tools/hooks/context_guard.py:12')
  expect(rowsAt(g.files, tendedPath(LIVE))[0]).toMatchObject({ verdict: 'QUEUED', where: k.where })
  expect(g.said).toContain('QUEUED hub-tools/hooks/context_guard.py:12')
  expect(await tendNext(g.$, LIVE, [k])).toBe('Nothing to tend.')
  expect(g.runs.some(r => r.argv.includes('commit'))).toBe(false)
})

const running = { tend: { shape: 'tend-1', value: { held: false, agentId: 'w1', where: 'hub-tools/x.py:2', startedAt: Date.now(), key: 'hub-tools/x.py|TIMEOUT_MS = 600', base: 'base0' } } }

test('UNSIZED writes no code: its commits are dropped, nothing lands, the need is recorded', async () => {
  const g = fake({ state: running, commits: 'bbbb222' })
  const row = await settleTend(g.$, LIVE, { agentId: 'w1', text: 'TEND unmeasured-knob hub-tools/x.py:2\nUNSIZED hub-tools/x.py:2 .work/x/runs.json', status: 'completed' })
  expect(row).toMatchObject({ verdict: 'UNSIZED', need: '.work/x/runs.json' })
  expect(row!.commits).toBeUndefined()
  expect(g.runs.some(r => r.cwd === WT && r.argv.join(' ') === 'git reset -q --hard base0')).toBe(true)
  expect(rowsAt(g.files, unsizedPath(LIVE))[0]).toMatchObject({ key: 'hub-tools/x.py|TIMEOUT_MS = 600', need: '.work/x/runs.json' })
  expect(g.files[tendLandingsPath(LIVE)]).toBeUndefined()
  expect((await readTend(g.$)).agentId).toBe(null)
  expect(g.said).toContain('UNSIZED hub-tools/x.py:2 .work/x/runs.json')
  // Live 2026-12-08: the same UNSIZED knob was tended again every few minutes. Settled, it waits for its need.
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/x.py:2')])).toBe('Nothing to tend.')
  g.files[`${LIVE}/.work/x/runs.json`] = '{}'
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/x.py:2')])).toContain('Tending hub-tools/x.py:2')
})

test('UNSIZED whose need already exists (an empty .work/trim/trial.log, live 2026-12-08) waits until that file changes', async () => {
  const need = `${LIVE}/.work/x/runs.json`
  const g = fake({ state: running, files: { [need]: '' } })
  await settleTend(g.$, LIVE, { agentId: 'w1', text: 'UNSIZED hub-tools/x.py:2 .work/x/runs.json', status: 'completed' })
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/x.py:2')])).toBe('Nothing to tend.')
  g.files[need] = '{"runs": 40}'
  expect(await tendNext(g.$, LIVE, [knob('hub-tools/x.py:2')])).toContain('Tending hub-tools/x.py:2')
  // A stored row from before sizes were kept: an empty need is not data.
  const old = fake({ files: { [need]: '', [unsizedPath(LIVE)]: JSON.stringify({ rows: [{ key: 'hub-tools/x.py|TIMEOUT_MS = 600', need: '.work/x/runs.json', at: Date.now() }] }) } })
  expect(await tendNext(old.$, LIVE, [knob('hub-tools/x.py:2')])).toBe('Nothing to tend.')
})

test('SIZED settles: recorded with its commits, cited evidence copied to the user\'s .work, then landed past the check', async () => {
  const g = fake({
    state: running,
    commits: 'aaaa111',
    files: { [`${WT}/${KNOB_FILE}`]: SIZED_FILE, [`${WT}/${EVIDENCE}`]: '{ "p95_ms": 7100 }', [`${CHECK}/${KNOB_FILE}`]: SIZED_FILE },
  })
  const row = await settleTend(g.$, LIVE, { agentId: 'w1', text: 'TEND unmeasured-knob hub-tools/x.py:2\nSIZED hub-tools/x.py:2', status: 'completed' })
  expect(row).toMatchObject({ verdict: 'SIZED', commits: ['aaaa111'] })
  expect(g.files[`${LIVE}/${EVIDENCE}`]).toBe('{ "p95_ms": 7100 }')
  expect(rowsAt(g.files, tendedPath(LIVE))[0]).toMatchObject({ verdict: 'SIZED' })
  // the landing runs on its own; settle another tick for it
  for (let i = 0; i < 50 && !g.files[tendLandingsPath(LIVE)]; i++) await new Promise(r => setTimeout(r, 5))
  expect(rowsAt(g.files, tendLandingsPath(LIVE))[0]).toMatchObject({ sha: 'aaaa111', state: 'landed', by: 'tend' })
})

test('readVerdict: the last verdict line; no verdict is MUTE', () => {
  expect(readVerdict('TEND unmeasured-knob a.py:2\nCITED a.py:2')).toEqual({ verdict: 'CITED' })
  expect(readVerdict('`UNSIZED a.py:2 .work/r.json`')).toEqual({ verdict: 'UNSIZED', need: '.work/r.json' })
  expect(readVerdict('I looked around.')).toEqual({ verdict: 'MUTE' })
})

test('needPath: a need on a root with a space stays whole, relative to the root, without a note', () => {
  const root = 'C:/work/my repo'
  const raw = readVerdict(`UNSIZED a.py:2 ${root}/.work/trim/trial.log (Forge trial of the draft)`).need ?? ''
  expect(needPath(raw, [root])).toBe('.work/trim/trial.log')
  expect(needPath('C:\\work\\my repo-tend\\.work\\r.json', [root, `${root}-tend`])).toBe('.work/r.json')
  expect(needPath('.work/r.json', [root])).toBe('.work/r.json')
  expect(needPath('', [root])).toBe('')
})

test('/inchworm status (tendTally): counts by latest verdict per key, unsized needs, queued rows, refusals, fixes by state', () => {
  const row = (key: string, verdict: TendRow['verdict'], more: Partial<TendRow> = {}): TendRow => ({ key, where: `${key}:1`, verdict, at: 'x', ...more })
  const rows = [
    row('a.py|A', 'UNSIZED'),
    row('a.py|A', 'SIZED'), // retried later: the latest verdict counts, once
    row('b.py|B', 'CITED'),
    row('c.py|C', 'UNSIZED'),
    row('hub-tools/hooks/x.py|X', 'QUEUED'),
    row('logs/P|w1', 'FIXED', { refused: 'not in defaults' }),
    row('logs/Q|w2', 'FIXED', { fix: 'abc' }),
  ]
  const unsized = [{ key: 'a.py|A', need: '.work/old.json', at: 0 }, { key: 'c.py|C', need: '.work/runs.json', at: 0 }]
  const fix = (state: WarnFix['state']): WarnFix => ({ key: 'k', where: 'logs/Q:1', plugin: 'Q', file: 'f', commit: 'c', at: 0, state, errors: [] })
  const s = tendTally(rows, unsized, [fix('waiting'), fix('holds'), fix('reverted')], false, null)
  expect(s).toMatch(/released\. I tended 6: 1 SIZED, 1 CITED, 2 FIXED, 1 UNSIZED, 1 QUEUED\./)
  expect(s).toMatch(/1 wait for data: \.work\/runs\.json\./) // a.py's old need is gone: it was sized
  expect(s).toMatch(/1 row waits for you/)
  expect(s).toMatch(/1 warning fix was refused/)
  expect(s).toMatch(/1 waiting for a finished start, 1 hold, 1 reverted, 0 damaged/)
  expect(tendTally([], [], [], true, null)).toBe('My tending is held. I have tended nothing yet.')
  expect(tendTally([], [], [], false, 'a.py:3')).toMatch(/^I am tending a\.py:3\./)
})

test('its words say what it tends: held, the item now, or waiting for Saprel', () => {
  expect(tendWords({ held: true, where: 'a.py:1' })).toMatch(/holds my tending/)
  expect(tendWords({ held: false, where: 'a.py:1' })).toMatch(/I am tending a\.py:1/)
  expect(tendWords({ held: false, where: null })).toMatch(/when he has nothing left to eat/)
  expect(words({ ...EMPTY_INCHWORM, mode: 'waiting', steps: 4 }, null, { held: false, where: 'k.ts:9' })).toMatch(/I am tending k\.ts:9/)
})

test('a verdict chains the next tend (no typing between tends); a MUTE or no tend waits for the timer', () => {
  const row = (verdict: TendRow['verdict']): TendRow => ({ key: 'k', where: 'a.py:1', verdict, at: '' })
  for (const v of ['SIZED', 'CITED', 'UNSIZED', 'FIXED', 'ACCEPT'] as const) expect(chainsAfter(row(v))).toBe(true)
  expect(chainsAfter(row('MUTE'))).toBe(false)
  expect(chainsAfter(null)).toBe(false)
})

test('the rot counter splits Saprel\'s share from the inchworm\'s', () => {
  const rot = ['dead code · a.js:1: x', 'unmeasured knob · b.py:2: X_MS = 5', 'repeat warning · logs/P:1: w', 'debug leftover · c.js:3: y']
  expect(rotCounter(rot)).toBe("4 rot found (2 Saprel's, 2 the inchworm's)")
  expect(rotCounter([])).toBe("0 rot found (0 Saprel's, 0 the inchworm's)")
})
