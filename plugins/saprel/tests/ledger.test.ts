import { atom, read, update } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { bite, EMPTY_JANITOR, settle } from '../hooks/janitor'
import { ledgerPath, loadLedger, recordSwallows } from '../hooks/ledger'
import { commitsIn, COMMIT_SESSIONS, originOf, sessionOf } from '../hooks/origin'
import { edible, learn, learnRules, loadSpare, probate, reader, shapeOf } from '../hooks/spare'

// Spec: docs/superpowers/specs/2026-12-05-worm-saprel-loop.md (Seams): the three seam owners and their invariants.

const WT = 'C:/repo-caterpillar'
const LEDGER = 'C:/repo/.work/saprel/ledger.json'
const SPARED = 'C:/repo/.work/saprel/spared.json'

/**
 * An engine with state and files in memory. `git log -S<text>` answers `origins[text]` (the commit that added it),
 * `git grep` for console answers `hits`, the commit-sessions script answers `sessions`, flag-now answers `flagNow`.
 */
function fakeEngine(o: { origins?: Record<string, string>; hits?: string; sessions?: unknown; flagNow?: string; files?: Record<string, string> } = {}) {
  const kept = new Map<string, { value: unknown; version: number }>()
  const disk = new Map(Object.entries(o.files ?? {}))
  const runs: string[][] = []
  const spawns: { prompt?: string }[] = []
  const $ = {
    state: {
      get: async (r: { key: string }) => kept.get(r.key) ?? { value: undefined, version: 0 },
      set: async (r: { key: string }, value: unknown) => {
        const version = (kept.get(r.key)?.version ?? 0) + 1
        kept.set(r.key, { value, version })
        return { isSet: true, version }
      },
    },
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    agent: { spawn: async (r: { prompt?: string }) => (spawns.push(r), { agentId: `a${spawns.length}`, model: 'sonnet' }) },
    process: {
      run: async (argv: string[]) => {
        runs.push(argv)
        const pick = argv.find(a => a.startsWith('-S'))
        if (argv.includes('log') && pick) {
          const sha = o.origins?.[pick.slice(2)]
          return { exitCode: 0, stdout: sha ? `${sha}\nfffffff\n` : '', stderr: '' }
        }
        if (argv.some(a => a.endsWith(COMMIT_SESSIONS))) return { exitCode: 0, stdout: JSON.stringify(o.sessions ?? []), stderr: '' }
        if (argv.includes('--transcript')) return { exitCode: 0, stdout: o.flagNow ?? '', stderr: '' }
        const isLog = argv.includes('grep') && argv.some(a => a.includes('console'))
        return { exitCode: isLog && o.hits ? 0 : 1, stdout: isLog ? (o.hits ?? '') : '', stderr: '' }
      },
    },
    session: { info: async () => ({ state: { status: 'idle' } }) },
    ui: { status: () => undefined, log: () => undefined, toast: () => undefined },
  }
  return { $: $ as never, disk, runs, spawns }
}

const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })
const f = (where: string, text: string, kind = 'debug leftover') => ({ kind, where, text, why: 'w' }) as never
const row = (text: string, kind = 'debug leftover') => ({ file: 'x.js', text, kind, eaten: 'e', origin: 'unknown', at: '' }) as never

// ── Rot ledger ──────────────────────────────────────────────────────────────

test('ledger invariant: every swallowed prey has exactly one row, with its origin commit or "unknown"; sleeps have none', async () => {
  const { $, disk } = fakeEngine({ origins: { 'console.log(x)': 'abc0001' } })
  const meal = [f('a.js:3', 'console.log(x)'), f('a.js:7', "console.log('Done')"), f('a.js:9', 'debugger;')]
  const lines = ['SNIFF debug leftover a.js:3', 'SWALLOW 1111111', 'SNIFF debug leftover a.js:7', 'SLEEP INTENDED', 'SNIFF debug leftover a.js:9', 'SWALLOW 2222222']
  await recordSwallows($, WT, meal, lines)
  await recordSwallows($, WT, meal, lines) // a report delivered twice
  const rows = await loadLedger($, WT)
  expect(rows.map(r => [r.file, r.text, r.kind, r.eaten, r.origin])).toEqual([
    ['a.js', 'console.log(x)', 'debug leftover', '1111111', 'abc0001'],
    ['a.js', 'debugger;', 'debug leftover', '2222222', 'unknown'],
  ])
  expect(ledgerPath(WT)).toBe(LEDGER)
  expect(JSON.parse(disk.get(LEDGER)!).rows.length).toBe(2)
})

test('the origin is searched in the prey\'s own file, as a fixed string', async () => {
  const { $, runs } = fakeEngine({ origins: { 'console.log(x)': 'abc0001' } })
  await recordSwallows($, WT, [f('src/a.js:3', 'console.log(x)')], ['SNIFF debug leftover src/a.js:3', 'SWALLOW 1111111'])
  const log = runs.find(a => a.includes('log'))!
  expect(log).toContain('-Sconsole.log(x)')
  expect(log.slice(log.indexOf('--') + 1)).toEqual(['src/a.js'])
  expect(log).not.toContain('--pickaxe-regex')
})

test('a ledger that will not parse is never overwritten', async () => {
  const { $, disk } = fakeEngine({ files: { [LEDGER]: '{ broken' } })
  await expect(recordSwallows($, WT, [f('a.js:3', 'debugger;')], ['SNIFF debug leftover a.js:3', 'SWALLOW 1111111'])).rejects.toThrow()
  expect(disk.get(LEDGER)).toBe('{ broken')
  expect(await loadLedger($, WT)).toEqual([])
})

test('a finished bite writes its swallows to the ledger', async () => {
  const { $, disk } = fakeEngine({ hits: 'src/a.ts:3:console.log(y)', origins: { 'console.log(y)': 'beef001' } })
  await update($, janitor, () => ({ ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT }))
  expect(await bite($)).toMatch(/^Biting src\/a\.ts: 1 rot/)
  await settle($, { agentId: 'a1', text: ['SNIFF debug leftover src/a.ts:3', 'SWALLOW 3333333'].join('\n'), status: 'completed' })
  const rows = JSON.parse(disk.get(LEDGER)!).rows as { text: string; origin: string; eaten: string }[]
  expect(rows.map(r => [r.text, r.eaten, r.origin])).toEqual([['console.log(y)', '3333333', 'beef001']])
})

// ── Origin map ──────────────────────────────────────────────────────────────

test('commitsIn reads git commit result lines, root commits too, and nothing else', () => {
  const text = 'ok [inchworm e60b739] Saprel bite\n[main (root-commit) abc1234] first\n[x] not a commit\n[a b] no\n[feat/x-1 0123456789abcdef0123456789abcdef01234567] long'
  expect(commitsIn(text)).toEqual(['e60b739', 'abc1234', '0123456789abcdef0123456789abcdef01234567'])
})

test('origin map invariant: a commit made in a known session maps to it, by short or full sha; others to none', () => {
  const sessions = [{ session: 's1', commits: ['e60b739'] }, { session: 's2', commits: ['268745bffff'] }]
  expect(sessionOf('e60b739aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sessions)).toBe('s1')
  expect(sessionOf('268745b', sessions)).toBe('s2')
  expect(sessionOf('1234567', sessions)).toBe(null)
  expect(sessionOf('unknown', sessions)).toBe(null)
  expect(sessionOf('e60', sessions)).toBe(null) // too short to name a commit
})

test('originOf: commit -> session -> that session\'s Forge flags; an unknown commit has no session and no flags', async () => {
  const flagNow = 'flag-now: s1.jsonl, 120 steps since 2026-12-01T00:00:00Z, 2 flags\n  [shell/warn] shell-read: cat used\n     move: Read\n  [gate/fail] gate-pipe: piped\n'
  // The script's shape: each hit is git's whole result-line bracket, and the transcript's full path.
  const { $ } = fakeEngine({ sessions: [{ session: 's1', file: 'C:/p/s1.jsonl', commits: ['[inchworm e60b739]'] }], flagNow })
  expect(await originOf($, 'C:/repo', 'e60b739')).toEqual({ commit: 'e60b739', session: 's1', flags: ['shell-read', 'gate-pipe'] })
  expect(await originOf($, 'C:/repo', 'unknown')).toEqual({ commit: 'unknown', session: null, flags: [] })
  expect(await originOf($, 'C:/repo', '9999999')).toEqual({ commit: '9999999', session: null, flags: [] })
})

// ── Rule probation ──────────────────────────────────────────────────────────

const sparedAt = (file: string, text: string, at: string) => ({ file, text, kind: 'debug leftover' as const, code: 'INTENDED', at })

test('a newly learned rule starts on probation', () => {
  const spared = [sparedAt('a/g.js', "console.log('GATE PASS')", 't1'), sparedAt('b/g.js', "console.log('GATE FAIL')", 't1')]
  expect(learnRules({ spared, rules: [] }, 't1').map(r => r.state)).toEqual(['probation'])
})

test('probation: 2 later spares of its shape make it live; any ledger row of its shape kills it, for good', () => {
  const base = { kind: 'debug leftover' as const, shape: "console.log('GATE", from: ['a', 'b'], veto: false, at: 't1', state: 'probation' as const }
  const later = [sparedAt('c/g.js', "console.log('GATE OK')", 't2'), sparedAt('d/g.js', "console.log('GATE OK')", 't3')]
  expect(probate([base], later.slice(0, 1), [])[0]!.state).toBe('probation')
  expect(probate([base], later, [])[0]!.state).toBe('live')
  const killed = probate([{ ...base, state: 'live' as const }], later, [row("console.log('GATE BROKEN')")])
  expect(killed[0]!.state).toBe('killed')
  expect(probate(killed, later, [])[0]!.state).toBe('killed')
  // A rule from before probation (no state) is live until the ledger says otherwise.
  const old = { kind: 'debug leftover' as const, shape: "console.log('Wrote", from: [], veto: false, at: 't0' }
  expect(probate([old], [], [])[0]!.state ?? 'live').toBe('live')
  expect(probate([old], [], [row("console.log('Wrote x')")])[0]!.state).toBe('killed')
})

test('probation invariant: after any learn, no rule in force matches a ledger row', async () => {
  const { $ } = fakeEngine()
  const ledger = [row("console.log('GATE BROKEN')")]
  const sleep = (where: string) => [`SNIFF debug leftover ${where}`, 'SLEEP INTENDED']
  await learn($, WT, [f('a/g.js:1', "console.log('GATE PASS')")], sleep('a/g.js:1'), ledger)
  await learn($, WT, [f('b/g.js:1', "console.log('GATE FAIL')")], sleep('b/g.js:1'), ledger)
  const s = await loadSpare($, WT)
  expect(s.rules.length).toBe(1)
  for (const r of s.rules) {
    const inForce = !r.veto && r.state !== 'killed'
    expect(inForce && ledger.some((x: { kind: string; text: string }) => x.kind === r.kind && shapeOf(r.kind, x.text) === r.shape)).toBe(false)
  }
  // A killed rule hides nothing.
  expect((await edible([f('c/g.js:1', "console.log('GATE PASS')")], s, reader($, WT))).length).toBe(1)
})

test('a swallow kills a rule even when the bite spared nothing new', async () => {
  const rules = [{ kind: 'debug leftover', shape: "console.log('Wrote", from: ['a', 'b'], veto: false, at: 't0', state: 'live' }]
  const { $, disk } = fakeEngine({ files: { [SPARED]: JSON.stringify({ spared: [], rules }) } })
  await learn($, WT, [f('a.js:1', "console.log('Wrote it')")], ['SNIFF debug leftover a.js:1', 'SWALLOW 1111111'], [row("console.log('Wrote it')")])
  expect(JSON.parse(disk.get(SPARED)!).rules[0].state).toBe('killed')
})

test('a bite to a file re-judges one line there a probation rule hides; a sample never costs a bite of its own', async () => {
  const rules = [{ kind: 'debug leftover', shape: "console.log('GATE", from: ['a', 'b'], veto: false, at: 't0', state: 'probation' }]
  const hits = "c/g.js:3:console.log('GATE PASS')\nc/g.js:4:console.log('GATE FAIL')\nc/g.js:9:console.log(x)\nd/h.js:1:console.log('GATE OK')"
  const { $, spawns } = fakeEngine({ hits, files: { [SPARED]: JSON.stringify({ spared: [], rules }) } })
  await update($, janitor, () => ({ ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT }))
  expect(await bite($)).toMatch(/^Biting c\/g\.js: 2 rot\n {2}c\/g\.js:9 .*\n {2}c\/g\.js:3 /)
  expect(spawns.length).toBe(1)
  expect((await read($, janitor)).rot.length).toBe(1) // the wormhole still shows the hidden lines as spared
  // Only hidden lines left (d/h.js): no bite is spent on them.
  const only = fakeEngine({ hits: "d/h.js:1:console.log('GATE OK')", files: { [SPARED]: JSON.stringify({ spared: [], rules }) } })
  await update(only.$, janitor, () => ({ ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT }))
  expect(await bite(only.$)).toBe('No code rot found.')
  expect(only.spawns.length).toBe(0)
  // A live rule is not re-judged.
  rules[0]!.state = 'live'
  const live = fakeEngine({ hits, files: { [SPARED]: JSON.stringify({ spared: [], rules }) } })
  await update(live.$, janitor, () => ({ ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT }))
  expect(await bite(live.$)).toMatch(/^Biting c\/g\.js: 1 rot/)
})
