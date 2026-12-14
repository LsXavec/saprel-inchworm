import { expect, test } from 'claude-code/testing'

import { citations, citeCheck, citeVerdict, holdsNumber } from '../hooks/cite'
import { inchwormCommand } from '../hooks/inchworm'
import { bite, EMPTY_JANITOR, handedOver, passLine } from '../hooks/janitor'
import { parseSilk, translate } from '../hooks/silk'
import { mayBite, mayTend, nextTend, readTend, tendKey, tendLeadOwned, tendRunning, UNSIZED_RETRY_DAYS } from '../hooks/tend'
import type { Finding } from '../types'

// Spec docs/superpowers/specs/2026-12-08-inchworm-tends.md, "Seams" (IT1): one invariant test per seam.

const DAY = 86_400_000
const knob = (where: string, text = 'export const X_MS = 5'): Finding => ({ kind: 'unmeasured knob', where, text, why: 'x' })
const warn = (where: string, text: string): Finding => ({ kind: 'repeat warning', where, text, why: 'x' })
const dead = (where: string): Finding => ({ kind: 'dead code', where, text: 'old()', why: 'x' })

/** `$.state` and `$.fs` in memory; `spawned` counts agent spawns. */
function fakeEngine(state: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const kept = new Map<string, { value: unknown; version: number }>(Object.entries(state).map(([k, v]) => [k, { value: v, version: 1 }]))
  let spawned = 0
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
        if (!(p in files)) throw new Error(`ENOENT ${p}`)
        return files[p]!
      },
      write: async (p: string, body: string) => {
        files[p] = body
      },
    },
    agent: {
      spawn: async () => {
        spawned++
        return { agentId: 'a1' }
      },
    },
    session: { info: async () => ({ state: { status: 'idle' } }) },
    ui: { log: () => {}, toast: () => {} },
  }
  return { $: $ as never, spawned: () => spawned }
}

// ── What it may tend ──────────────────────────────────────────────────────────

test('nextTend: only nominate-only kinds, one at a time, in scan order; deletable rot is never its', () => {
  expect(nextTend([dead('a.ts:1')], [], [])).toBe(null)
  const k = knob('a.ts:5')
  const w = warn('logs/Geyser:1', 'old config key')
  expect(nextTend([dead('a.ts:1'), k, w], [], [])).toEqual({ action: 'tend', finding: k })
  expect(nextTend([k, w], [tendKey(k)], [])).toEqual({ action: 'tend', finding: w })
  expect(nextTend([k, w], [tendKey(k), tendKey(w)], [])).toBe(null)
})

test('nextTend: a tended item is known by file and text, not by a line that moves or a warning number that renumbers', () => {
  const before = knob('a.ts:5', 'const A_MS = 5')
  const moved = knob('a.ts:9', 'const A_MS = 5')
  expect(nextTend([moved], [tendKey(before)], [])).toBe(null)
  const w1 = warn('logs/Geyser:2', 'old config key')
  const w1renumbered = warn('logs/Geyser:1', 'old config key')
  expect(nextTend([w1renumbered], [tendKey(w1)], [])).toBe(null)
})

test('nextTend: an UNSIZED item waits until the data it needs exists or 7 days pass', () => {
  const k = knob('a.ts:5')
  const parked = [{ key: tendKey(k), need: '.work/x/runs.json', at: 0 }]
  expect(UNSIZED_RETRY_DAYS).toBe(7)
  expect(nextTend([k], [], parked, 6 * DAY)).toBe(null)
  expect(nextTend([k], [], parked, 6 * DAY, p => p === '.work/x/runs.json')).toEqual({ action: 'tend', finding: k })
  expect(nextTend([k], [], parked, 7 * DAY)).toEqual({ action: 'tend', finding: k })
})

test("nextTend: a knob in the user's files (hooks, settings, CLAUDE.md, the skill) is QUEUED, never tended into a commit", () => {
  for (const where of ['hub-tools/hooks/context_guard.py:12', '.claude/settings.json:4', 'CLAUDE.md:3', '.claude/skills/lsx-workflow/SKILL.md:40'])
    expect(nextTend([knob(where)], [], [])?.action).toBe('queue')
  expect(tendLeadOwned('hub-tools\\hooks\\x.py:1')).toBe(true)
  expect(tendLeadOwned('hub-tools/testall/testall.py:9')).toBe(false)
  expect(nextTend([knob('hub-tools/testall/testall.py:9')], [], [])?.action).toBe('tend')
})

// ── Who works when ────────────────────────────────────────────────────────────

test('who works when: the inchworm tends only while Saprel rests with nothing edible; never two at once; held never', () => {
  const idle = { tendHeld: false, biting: false, tending: false, edible: 0 }
  expect(mayTend(idle)).toBe('')
  expect(mayTend({ ...idle, biting: true })).not.toBe('')
  expect(mayTend({ ...idle, edible: 1 })).not.toBe('')
  expect(mayTend({ ...idle, tending: true })).not.toBe('')
  expect(mayTend({ ...idle, tendHeld: true })).not.toBe('')
  expect(mayBite({ tending: true })).not.toBe('')
  expect(mayBite({ tending: false })).toBe('')
})

test('who works when: a bite (even the forced chain after a meal) never starts while a tend runs', async () => {
  const now = Date.now()
  const { $, spawned } = fakeEngine({
    janitor: { shape: 'janitor-2', value: { ...EMPTY_JANITOR, mode: 'resting', worktree: 'C:/repo-caterpillar' } },
    tend: { shape: 'tend-1', value: { held: false, agentId: 't1', where: 'a.ts:5', startedAt: now } },
  })
  expect(await tendRunning($)).toBe(true)
  expect(await bite($, true)).toBe('Waiting: the inchworm is tending.')
  expect(spawned()).toBe(0)
})

test('hold: /inchworm hold and release switch tending; released by default', async () => {
  const { $ } = fakeEngine()
  expect((await readTend($)).held).toBe(false)
  await inchwormCommand($, 'hold')
  expect((await readTend($)).held).toBe(true)
  expect(mayTend({ tendHeld: (await readTend($)).held, biting: false, tending: false, edible: 0 })).not.toBe('')
  await inchwormCommand($, 'release')
  expect((await readTend($)).held).toBe(false)
})

test('hand-off: an empty meal with nominate-only rot says PASS <n>, only when n changes; all of it, warnings too', () => {
  const found = [...Array.from({ length: 63 }, (_, i) => knob(`k.ts:${i + 1}`)), warn('logs/Geyser:1', 'w'), dead('d.ts:1')]
  expect(handedOver(found).length).toBe(64)
  expect(handedOver(found).some(f => f.kind === 'repeat warning')).toBe(true)
  expect(passLine(found, 0)).toBe('PASS 64')
  expect(passLine(found, 64)).toBe('')
  expect(passLine([dead('d.ts:1')], 0)).toBe('')
})

// ── Evidence before landing ───────────────────────────────────────────────────

const DATA = '{ "suites": 6, "p95_ms": 7100, "runs": 40 }'

test('citeCheck: a comment within reach naming an existing data file and a number from it passes', () => {
  const read = (p: string) => (p === '.work/IT2/runs.json' ? DATA : null)
  expect(citeVerdict(['// p95 of 40 runs was 7100 ms (.work/IT2/runs.json)', 'const T_MS = 9000'], 1, read)).toBe('')
  expect(citeVerdict(['const T_MS = 9000 // measured: p95 7100 in .work/IT2/runs.json'], 0, read)).toBe('')
})

test('citeCheck: a bare "measured", a missing file, a number not in the file, a lone digit, or a script fails', () => {
  const read = (p: string) => (p === '.work/IT2/runs.json' ? DATA : p === 'tools/size.js' ? 'const n = 7100' : null)
  expect(citeVerdict(['// measured', 'const T_MS = 9000'], 1, read)).not.toBe('')
  expect(citeVerdict(['// measured 7100 in .work/IT2/gone.json', 'const T_MS = 9000'], 1, read)).not.toBe('')
  expect(citeVerdict(['// measured 8200 in .work/IT2/runs.json', 'const T_MS = 9000'], 1, read)).not.toBe('')
  expect(citeVerdict(['// measured 6 in .work/IT2/runs.json', 'const T_MS = 9000'], 1, read)).not.toBe('') // a lone digit
  expect(citeVerdict(['// measured 7100 in tools/size.js', 'const T_MS = 9000'], 1, read)).not.toBe('') // code is no evidence
  expect(citeVerdict(['const T_MS = 9000'], 0, read)).not.toBe('')
})

test('citeCheck: a citation the scanner would still count as unmeasured fails (the counter must fall)', () => {
  const read = (p: string) => (p === '.work/IT2/runs.json' || p === 'docs/runs.md' ? DATA : null)
  // below the knob: within reach, but the scanner reads only the comment block above
  expect(citeVerdict(['const T_MS = 9000', '// measured 7100 in .work/IT2/runs.json'], 0, read)).not.toBe('')
  // no measurement word or .work path the scanner knows
  expect(citeVerdict(['// from docs/runs.md: 7100', 'const T_MS = 9000'], 1, read)).not.toBe('')
  expect(citeVerdict(['// measured in docs/runs.md: 7100', 'const T_MS = 9000'], 1, read)).toBe('')
})

test('cite: paths and numbers are read apart; a number holds only as a whole token', () => {
  expect(citations('p95 7100 ms in .work/IT2/runs.json, 40 runs')).toEqual({ paths: ['.work/IT2/runs.json'], numbers: ['7100', '40'] })
  expect(holdsNumber('runs 7100', '7100')).toBe(true)
  expect(holdsNumber('runs 71000', '7100')).toBe(false)
  expect(holdsNumber('runs 17100', '7100')).toBe(false)
})

test('citeCheck reads the file and its cited data from the root (so .work counts)', async () => {
  const { $ } = fakeEngine({}, {
    'C:/repo/a.ts': 'x\n// p95 7100 measured (.work/IT2/runs.json)\nconst T_MS = 9000\n',
    'C:/repo/b.ts': '// p95 7100 measured (.work/IT2/gone.json)\nconst T_MS = 9000\n',
    'C:/repo/.work/IT2/runs.json': DATA,
  })
  expect(await citeCheck($, 'C:/repo', 'a.ts', 3)).toBe('')
  expect(await citeCheck($, 'C:/repo', 'b.ts', 2)).not.toBe('')
  expect(await citeCheck($, 'C:/repo', 'gone.ts', 1)).not.toBe('')
})

// ── Silk ──────────────────────────────────────────────────────────────────────

test('silk: every tending verb parses, belongs to its speaker and translates', () => {
  const lines: [string, string][] = [
    ['PASS 91', 'saprel'],
    ['TEND unmeasured-knob hub-tools/x.py:12', 'inchworm'],
    ['TEND repeat-warning logs/Geyser:1', 'inchworm'],
    ['SIZED hub-tools/x.py:12', 'inchworm'],
    ['CITED hub-tools/x.py:12', 'inchworm'],
    ['UNSIZED hub-tools/x.py:12 .work/x/runs.json', 'inchworm'],
    ['FIXED logs/Geyser:1', 'inchworm'],
    ['ACCEPT logs/Geyser:1 VENDORNAG', 'inchworm'],
    ['ACCEPT logs/server:1 PINNED', 'inchworm'],
    ['QUEUED hub-tools/hooks/context_guard.py:12', 'inchworm'],
    ['HOLDS logs/Geyser:1', 'inchworm'],
    ['REVERTED logs/Geyser:1', 'inchworm'],
  ]
  for (const [line, who] of lines) {
    const p = parseSilk(line)
    expect(p?.who).toBe(who)
    expect(translate(line)).not.toBe('')
  }
  for (const bad of ['ACCEPT logs/Geyser:1 BECAUSE', 'TEND dead-cod a.ts:1', 'PASS', 'SIZED a.ts']) expect(parseSilk(bad)).toBe(null)
})
