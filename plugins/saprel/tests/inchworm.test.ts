import { atom, read } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import {
  CAUSES,
  EMPTY_INCHWORM,
  FIRST_MEASURE_MS,
  FLAG_NOW,
  LISTEN_EVERY_MS,
  listen,
  measure,
  MEASURE_EVERY_MS,
  parseFlagNow,
  readInchworm,
  startInchworm,
  words,
} from '../hooks/inchworm'
import { EMPTY_SILK, HABITS, KINDS, kindSlug, parseSilk, say } from '../hooks/silk'

// Real flag-now.js output shape (skillforge/scripts/flag-now.js: header, then `  [fam/level] id: text` and a move line).
const OUT = [
  'flag-now: a17f876b.jsonl, 40 steps since 2026-12-05T02:04:19.316Z, 2 flags',
  '  [shell/warn] shell-read: 3 cat calls read files',
  '     move: Read them, several in one message',
  '  [gate/over] gate-pipe: a gate piped into tail',
  '     move: run it through rundigest',
].join('\n')

const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })

/** An engine with `$.state` in memory, a scripted `process.run`, and a clock that records its timers. */
function fakeEngine(answer: { exitCode: number; stdout: string; stderr: string } | Error) {
  const kept = new Map<string, { value: unknown; version: number }>()
  const calls: string[] = []
  const timers: string[] = []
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
    process: {
      run: async (argv: string[]) => {
        calls.push(argv.join(' '))
        if (answer instanceof Error) throw answer
        return answer
      },
    },
    clock: {
      after: (ms: number) => void timers.push(`after ${ms}`),
      every: (ms: number) => void timers.push(`every ${ms}`),
    },
    ui: { status: () => undefined, log: () => undefined, toast: () => undefined },
  }
  return { $: $ as never, calls, timers }
}
const said = async ($: never) => (await read($, silk)).lines.map(l => l.line)

test('flag-now output parses into steps and flags; anything else is null', () => {
  expect(parseFlagNow(OUT)).toEqual({
    steps: 40,
    since: Date.parse('2026-12-05T02:04:19.316Z'),
    session: 'a17f876b',
    flags: [
      { fam: 'shell', level: 'warn', id: 'shell-read', text: '3 cat calls read files', move: 'Read them, several in one message' },
      { fam: 'gate', level: 'over', id: 'gate-pipe', text: 'a gate piped into tail', move: 'run it through rundigest' },
    ],
  })
  // A flag with no move line keeps none; a move line never lands on the next flag.
  expect(parseFlagNow('flag-now: x.jsonl, 3 steps since t, 2 flags\n  [a/warn] one: t1\n  [b/warn] two: t2\n     move: m2')!.flags).toEqual([
    { fam: 'a', level: 'warn', id: 'one', text: 't1' },
    { fam: 'b', level: 'warn', id: 'two', text: 't2', move: 'm2' },
  ])
  expect(parseFlagNow('flag-now: x.jsonl, 15 steps since 2026-12-05T02:04:19Z, 0 flags')).toEqual({
    steps: 15,
    since: Date.parse('2026-12-05T02:04:19Z'),
    session: 'x',
    flags: [],
  })
  // A window start it cannot read is null; a header naming no transcript has no session (never counted seen).
  expect(parseFlagNow('flag-now: x.jsonl, 3 steps since t, 0 flags')!.since).toBe(null)
  expect(parseFlagNow('flag-now: (none), 3 steps since t, 0 flags')!.session).toBe(null)
  expect(parseFlagNow('flag-now: C:\\p\\q\\d3704ecf.jsonl, 3 steps since t, 0 flags')!.session).toBe('d3704ecf')
  expect(parseFlagNow('ERR boom')).toBe(null)
  expect(parseFlagNow('')).toBe(null)
})

test('a measure runs flag-now (and finds the repo top for the ledger) and says MEASURE, each new FLAG and WAIT HELD, all in its own voice', async () => {
  const { $, calls } = fakeEngine({ exitCode: 0, stdout: OUT, stderr: '' })
  const w = await measure($, 'C:/repo')
  expect(calls).toEqual([`node ${FLAG_NOW} C:/repo`, 'git rev-parse --show-toplevel'])
  expect(await said($)).toEqual(['MEASURE 40 2', 'FLAG shell-read warn', 'FLAG gate-pipe over', 'WAIT HELD'])
  for (const l of (await read($, silk)).lines) expect(l.who).toBe('inchworm')
  expect(w.mode).toBe('waiting')
  expect(w.steps).toBe(40)
  expect(w.flags.length).toBe(2)
  // The same flags again are measured, not repeated.
  await measure($, 'C:/repo')
  expect((await said($)).slice(4)).toEqual(['MEASURE 40 2', 'WAIT HELD'])
})

test('a failed or unreadable measure says WAIT BLIND and keeps why', async () => {
  for (const answer of [
    { exitCode: 2, stdout: '', stderr: 'no transcript for C:/repo under projects' },
    { exitCode: 0, stdout: 'something else', stderr: '' },
    new Error('spawn node ENOENT'),
  ]) {
    const { $ } = fakeEngine(answer)
    const w = await measure($, 'C:/repo')
    expect(await said($)).toEqual(['WAIT BLIND'])
    expect(w.mode).toBe('blind')
    expect(w.blindWhy.length).toBeGreaterThan(3)
    expect(words(w)).toMatch(/could not measure/)
  }
})

test('it answers each of Saprel\'s SENSE lines once: HEAR, CAUSE when there is rot, WAIT HELD', async () => {
  const { $, calls } = fakeEngine({ exitCode: 0, stdout: OUT, stderr: '' })
  await say($, 'saprel', 'SENSE dead-code 3')
  await say($, 'saprel', 'SENSE skipped-test 0')
  await say($, 'saprel', 'HELD')
  expect(await listen($)).toBe(2)
  expect((await said($)).slice(3)).toEqual(['HEAR dead-code 3', 'CAUSE dead-code DRIFT', 'HEAR skipped-test 0', 'WAIT HELD'])
  expect(await listen($)).toBe(0) // nothing new: silent
  expect((await said($)).length).toBe(7)
  await say($, 'saprel', 'SENSE dead-code 4')
  expect(await listen($)).toBe(1)
  expect((await said($)).slice(8)).toEqual(['HEAR dead-code 4', 'CAUSE dead-code DRIFT', 'WAIT HELD'])
  expect((await readInchworm($)).sensed).toEqual({ 'dead-code': 4, 'skipped-test': 0 })
  expect(calls).toEqual([]) // listening runs nothing
})

test('every kind has a habit, and every CAUSE line it can say is Silk in its voice', () => {
  for (const k of KINDS) {
    const habit = CAUSES[kindSlug(k)]
    expect(HABITS[habit ?? '']?.length ?? 0).toBeGreaterThan(5)
    expect(parseSilk(`CAUSE ${kindSlug(k)} ${habit}`)?.who).toBe('inchworm')
  }
})

test('its words are one paragraph, for every mode', () => {
  const off = words(EMPTY_INCHWORM)
  const waiting = words({ ...EMPTY_INCHWORM, mode: 'waiting', steps: 40, flags: parseFlagNow(OUT)!.flags, sensed: { 'dead-code': 3 } })
  for (const p of [off, waiting]) {
    expect(p.length).toBeGreaterThan(30)
    expect(p.includes('\n')).toBe(false)
  }
  expect(waiting).toMatch(/40 steps/)
  expect(waiting).toMatch(/shell-read \(warn\)/)
  expect(waiting).toMatch(/dead code left behind/)
  expect(waiting).toMatch(/change nothing/)
})

test('it starts on the clock: first measure after 1 minute, then every 10, listening every minute; nothing runs at start', () => {
  const { $, calls, timers } = fakeEngine({ exitCode: 0, stdout: OUT, stderr: '' })
  startInchworm($, 'C:/repo')
  expect(timers).toEqual([`after ${FIRST_MEASURE_MS}`, `every ${MEASURE_EVERY_MS}`, `every ${LISTEN_EVERY_MS}`])
  expect([FIRST_MEASURE_MS, MEASURE_EVERY_MS]).toEqual([60_000, 600_000])
  expect(calls).toEqual([])
})

test('a session inside its own worm tree starts no clock: a trial or a look at a draft is never measured', () => {
  const { $, calls, timers } = fakeEngine({ exitCode: 0, stdout: OUT, stderr: '' })
  startInchworm($, 'C:/repo/.work/worm-tree')
  startInchworm($, 'C:\\repo\\.work\\worm-tree\\.claude')
  expect(timers).toEqual([])
  expect(calls).toEqual([])
})
