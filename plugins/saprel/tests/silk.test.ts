import { atom, read, update } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { bite, BITE_AGENT, bitePrompt, EMPTY_JANITOR, nextMeal, PER_BITE } from '../hooks/janitor'
import { debrief } from '../hooks/portal'
import { EMPTY_SILK, KEEP, parseSilk, say, senseLines, translate } from '../hooks/silk'

// Every line either speaker emits (spec: docs/superpowers/specs/2026-12-04-inchworm-design.md).
const SAPREL = [
  'SNIFF dead code src/a.ts:3',
  'SNIFF debug-leftover src/b.py:12',
  'TASTE ROT',
  'TASTE NOROT USED',
  'BITE src/a.ts:3 -1 +0',
  'CHECK PASS',
  'CHECK FAIL',
  'CHECK NONE',
  'SPIT FAILS',
  'SWALLOW 1f7201e',
  'SLEEP PROTECTED',
  'SENSE dead-code 12',
  'SENSE skipped-test 0',
  'HELD',
  'MEAL 0 2',
  'MEAL 1 3',
]
const INCHWORM = [
  'MEASURE 40 3',
  'FLAG shell-read warn',
  'HEAR commented-out-code 7',
  'CAUSE dead-code DRIFT',
  'CAUSE debug-leftover NOCLEAN',
  'CAUSE commented-out-code SHELVE',
  'CAUSE stale-marker NOLEFT',
  'CAUSE skipped-test LOOSEGATE',
  'WAIT HELD',
  'WAIT BLIND',
  'DRAFT gate-pipe',
  'TRIAL gate-pipe SHIP',
  'SHIP gate-pipe v51',
  'KEPT gate-pipe',
  'ROLLBACK gate-pipe v52',
]

test('every line either speaker emits parses, names its speaker and translates to plain English', () => {
  for (const [who, lines] of [['saprel', SAPREL], ['inchworm', INCHWORM]] as const)
    for (const line of lines) {
      const p = parseSilk(line)
      expect(p?.who).toBe(who)
      expect((p?.english ?? '').length).toBeGreaterThan(5)
      expect(translate(line)).toBe(p?.english)
    }
})

test('what is not Silk does not parse: prose, unknown verbs, unknown codes and kinds', () => {
  for (const bad of ['I ate it', 'EAT src/a.ts:3', 'SLEEP BORED', 'CAUSE dead-code LAZY', 'SENSE rust 3', 'WAIT', ''])
    expect(parseSilk(bad)).toBe(null)
})

const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })

/** An engine with only `$.state` (in memory) and recorders for what must never run while held. */
function fakeEngine() {
  const kept = new Map<string, { value: unknown; version: number }>()
  const calls: string[] = []
  const $ = {
    state: {
      get: async (r: { key: string }) => kept.get(r.key) ?? { value: undefined, version: 0 },
      set: async (r: { key: string }, value: unknown) => {
        const version = (kept.get(r.key)?.version ?? 0) + 1
        kept.set(r.key, { value, version })
        return { isSet: true, version }
      },
    },
    agent: { spawn: async () => (calls.push('agent.spawn'), { agentId: 'a1', model: 'sonnet' }) },
    process: { run: async (argv: string[]) => (calls.push(argv.join(' ')), { exitCode: 0, stdout: '', stderr: '' }) },
    session: { info: async () => (calls.push('session.info'), { state: { status: 'idle' } }) },
    ui: { status: () => undefined, log: () => undefined, toast: () => undefined },
  }
  return { $: $ as never, calls }
}

test('say() writes only Silk in the right voice, and the channel keeps the last 40 lines', async () => {
  const { $ } = fakeEngine()
  expect(await say($, 'saprel', 'MEASURE 40 3')).toBe(false) // the inchworm's word, not Saprel's
  expect(await say($, 'inchworm', 'hello')).toBe(false)
  expect((await read($, silk)).lines.length).toBe(0)
  for (let i = 0; i < KEEP + 5; i++) expect(await say($, 'saprel', `SENSE dead-code ${i}`)).toBe(true)
  const lines = (await read($, silk)).lines
  expect(lines.length).toBe(KEEP)
  expect(lines[0]?.line).toBe('SENSE dead-code 5')
  expect(lines[KEEP - 1]?.line).toBe(`SENSE dead-code ${KEEP + 4}`)
})

test('Saprel senses only the kinds whose count changed', () => {
  expect(senseLines({}, { 'dead code': 3 })).toEqual(['SENSE dead-code 3'])
  expect(senseLines({ 'dead code': 3, 'skipped test': 1 }, { 'dead code': 3 })).toEqual(['SENSE skipped-test 0'])
  expect(senseLines({ 'dead code': 3 }, { 'dead code': 3 })).toEqual([])
})

const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })

// The user holds or releases Saprel with /caterpillar hold|release; released by default.
const RESTING = { ...EMPTY_JANITOR, mode: 'resting' as const, worktree: 'C:/repo-caterpillar' }
const HELD = { ...RESTING, held: true }

test('released by default: a fresh janitor is not held', () => {
  expect(EMPTY_JANITOR.held).toBe(false)
})

test('held, the timer path spawns nothing and runs nothing: the hold refuses first', async () => {
  const { $, calls } = fakeEngine()
  await update($, janitor, () => HELD)
  const said = [await bite($), await bite($, true)]
  expect(calls).toEqual([]) // no agent, no scan, not even the idle check
  for (const s of said) expect(s).toMatch(/held/i)
  expect((await read($, janitor)).mode).toBe('resting')
  expect((await read($, silk)).lines.map(l => l.line)).toEqual(['HELD', 'HELD'])
})

test('released, the timer path bites: one agent, in the worktree', async () => {
  const { $, calls } = fakeEngine()
  const spawns: { cwd?: string }[] = []
  const eng = $ as unknown as { agent: { spawn: (r: { cwd?: string }) => Promise<unknown> }; process: { run: unknown } }
  eng.agent.spawn = async r => (spawns.push(r), { agentId: 'a1', model: 'sonnet' })
  eng.process.run = async (argv: string[]) => {
    calls.push(argv.join(' '))
    const isGrep = argv.includes('grep')
    return { exitCode: isGrep ? 0 : 1, stdout: isGrep ? 'src/a.ts:3:console.log("x")' : '', stderr: '' }
  }
  await update($, janitor, () => RESTING)
  const said = await bite($)
  expect(said).toMatch(/^Biting/)
  expect(spawns.length).toBe(1)
  expect(spawns[0]?.cwd).toBe('C:/repo-caterpillar')
  const j = await read($, janitor)
  expect(j.mode).toBe('eating')
  expect(j.agentId).toBe('a1')
  expect(await bite($)).toMatch(/^Already eating/) // one bite at a time
  expect(spawns.length).toBe(1)
})

/** Wires the janitor atom through `on` (seeded with `seed`) and records spawns and process runs. */
function wire(on: Parameters<Parameters<typeof test>[1]>[1], seed: unknown) {
  const spawned: { cwd?: string }[] = []
  const ran: string[] = []
  let kept: { value: unknown; version: number } = { value: { shape: 'janitor-2', value: seed }, version: 1 }
  on('state.get', (_, e, next) => ((e as { key: string }).key === 'janitor' ? ({ value: kept } as never) : next(e)))
  on('state.set', (_, e, next) => {
    if ((e as { key: string }).key !== 'janitor') return next(e)
    kept = { value: (e as { value: unknown }).value, version: kept.version + 1 }
    return { value: { isSet: true, version: kept.version } } as never
  })
  on('agent.spawn', (_, e) => {
    spawned.push(e as { cwd?: string })
    return { model: 'sonnet' } as never // the event's answer; the test engine assigns no agent id
  })
  on('process.run', (_, e) => {
    ran.push(e.argv.join(' '))
    const isGrep = e.argv.includes('grep')
    return { value: { exitCode: isGrep ? 0 : 1, stdout: isGrep ? 'src/a.ts:3:console.log("x")' : '', stderr: '' } } as never
  })
  on('session.info', () => ({ value: { state: { status: 'idle' } } }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  const held =() => ((kept.value as { value: { held?: boolean } }).value.held ?? false)
  return { spawned, ran, held }
}

test('/caterpillar hold then release flips the state, and released /caterpillar now bites once', async ($, on) => {
  const w = wire(on, RESTING)
  const run = (args: string) => $.command.run({ command: 'caterpillar', args, origin: { kind: 'composer' } } as never)
  expect(JSON.stringify(await run('hold'))).toMatch(/held/i)
  expect(w.held()).toBe(true)
  expect(JSON.stringify(await run('now'))).toMatch(/held/i)
  expect(w.spawned.length).toBe(0)
  expect(JSON.stringify(await run('release'))).toMatch(/released/i)
  expect(w.held()).toBe(false)
  expect(JSON.stringify(await run('now'))).not.toMatch(/held/i)
  expect(w.spawned.length).toBe(1) // released: the bite reached the spawn, once
  expect(w.spawned[0]?.cwd).toBe('C:/repo-caterpillar')
})

test('every finding is eaten: a finished bite starts the next at once, and each finding is tried once', async ($, on) => {
  const w = wire(on, { ...RESTING, mode: 'eating', agentId: 'a0', target: 'debug leftover · src/b.ts:1: x' })
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  const report = { agentId: 'a0', text: 'SWALLOW abc1234', status: 'completed' }
  await ($ as unknown as { agent: { report: (e: unknown) => Promise<unknown> } }).agent.report(report)
  for (let i = 0; i < 40 && w.spawned.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  expect(w.spawned.length).toBe(1) // the next finding, without waiting for the timer
  expect(w.spawned[0]?.cwd).toBe('C:/repo-caterpillar')
})

test('one agent per file: a meal is one file\'s untried findings, at most PER_BITE, and the prompt names each', () => {
  const f = (where: string, kind = 'debug leftover') => ({ kind, where, text: `t ${where}`, why: 'w' }) as never
  const found = [f('a.ts:1', 'dead code'), f('b.ts:2'), f('a.ts:9'), ...Array.from({ length: 12 }, (_, i) => f(`c.ts:${i + 1}`))]
  expect(nextMeal(found, []).map((x: { where: string }) => x.where)).toEqual(['a.ts:1', 'a.ts:9'])
  expect(nextMeal(found, ['a.ts:1', 'a.ts:9']).map((x: { where: string }) => x.where)).toEqual(['b.ts:2'])
  expect(nextMeal(found, ['FILE:a.ts', 'b.ts:2']).length).toBe(PER_BITE) // c.ts has 12: capped
  expect(nextMeal(found, found.map((x: { where: string }) => x.where))).toEqual([])
  const p = bitePrompt('C:/wt', nextMeal(found, []))
  expect(p).toContain('FILE  a.ts  (2 prey')
  expect(p).toContain('PREY 1  dead code a.ts:1')
  expect(p).toContain('PREY 2  debug leftover a.ts:9')
})

test('a bite passes the project agent guard: the saprel type pins sonnet + medium, and the Fit line on its own line of the brief', async () => {
  const { $ } = fakeEngine()
  const spawns: { model?: string; effort?: string; prompt?: string; subagentType?: string }[] = []
  const eng = $ as unknown as { agent: { spawn: unknown }; process: { run: unknown } }
  eng.agent.spawn = async (r: { prompt?: string }) => (spawns.push(r), { agentId: 'a1', model: 'sonnet' })
  eng.process.run = async (argv: string[]) => {
    const isLog = argv.includes('grep') && argv.some(a => a.includes('console'))
    return { exitCode: isLog ? 0 : 1, stdout: isLog ? 'src/a.ts:3:console.log("x")' : '', stderr: '' }
  }
  await update($, janitor, () => RESTING)
  await bite($)
  // The real $.agent.spawn drops an `effort` key (AgentSpawnArgs has none): the effort comes from .claude/agents/saprel.md.
  expect([spawns[0]?.subagentType, spawns[0]?.model]).toEqual([BITE_AGENT, 'sonnet'])
  expect(spawns[0] && 'effort' in spawns[0]).toBe(false)
  // agentfit.FIT: ^Fit: role=(\S+) task=(\S+) budget=(\d+)k/(\d+)k, multiline; sonnet's budget is 150k/200k.
  expect(spawns[0]?.prompt).toMatch(/^Fit: role=fix task=saprel-bite budget=150k\/200k/m)
})

test('released, one bite takes every finding in the file, and all of them count as tried', async () => {
  const { $ } = fakeEngine()
  const eng = $ as unknown as { process: { run: unknown } }
  eng.process.run = async (argv: string[]) => {
    const isLog = argv.includes('grep') && argv.some(a => a.includes('console'))
    return { exitCode: isLog ? 0 : 1, stdout: isLog ? 'src/a.ts:3:console.log("x")\nsrc/a.ts:7:console.log("y")\nsrc/b.ts:1:console.log("z")' : '', stderr: '' }
  }
  await update($, janitor, () => RESTING)
  expect(await bite($)).toMatch(/^Biting src\/a\.ts: 2 rot/)
  const j = await read($, janitor)
  expect(j.tried).toEqual(['src/a.ts:3', 'src/a.ts:7'])
  expect(j.target).toMatch(/^2 rot · src\/a\.ts:3/)
})

test('the debrief no longer says he eats slowly', () => {
  const p = { eaten: 2, branch: 'caterpillar', counts: { 'dead code': 1 }, total: 1 } as never as Parameters<typeof debrief>[0]
  for (const eaten of [0, 2]) expect(debrief({ ...p, eaten }).join(' ')).not.toMatch(/slowly|one piece at a time/)
})

test('held, /caterpillar now spawns no agent, with a repo and rot to eat', async ($, on) => {
  const spawned: unknown[] = []
  const ran: string[] = []
  // The janitor's value, kept here (seeded held, with a checkout) and written through.
  let kept: { value: unknown; version: number } = { value: { shape: 'janitor-2', value: HELD }, version: 1 }
  on('state.get', (_, e, next) => ((e as { key: string }).key === 'janitor' ? ({ value: kept } as never) : next(e)))
  on('state.set', (_, e, next) => {
    if ((e as { key: string }).key !== 'janitor') return next(e)
    kept = { value: (e as { value: unknown }).value, version: kept.version + 1 }
    return { value: { isSet: true, version: kept.version } } as never
  })
  on('agent.spawn', (_, e) => {
    spawned.push(e)
    return { agentId: 'a1', model: 'sonnet' } as never
  })
  // Real rot to eat, so without the hold a bite would start.
  on('process.run', (_, e) => {
    ran.push(e.argv.join(' '))
    const isGrep = e.argv.includes('grep')
    return { value: { exitCode: isGrep ? 0 : 1, stdout: isGrep ? 'src/a.ts:3:console.log("x")' : '', stderr: '' } } as never
  })
  on('session.info', () => ({ value: { state: { status: 'idle' } } }) as never)

  const now = await $.command.run({ command: 'caterpillar', args: 'now', origin: { kind: 'composer' } } as never)
  expect(spawned.length).toBe(0)
  expect(ran.length).toBe(0)
  expect(JSON.stringify(now)).toMatch(/held/i)
})
