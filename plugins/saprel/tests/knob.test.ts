import { expect, test } from 'claude-code/testing'

import { CAUSES } from '../hooks/inchworm'
import { nextMeal } from '../hooks/janitor'
import { appList, appOf, gateRot, knobFile, moveOut, NOMINATE_ONLY, RED_RUNS, SUITES_JSON, unmeasuredKnob } from '../hooks/rot'
import type { SuiteRun } from '../hooks/rot'
import { parseSilk, senseLines } from '../hooks/silk'
import type { Finding } from '../types'
import { MANIFEST, RUNS, TOUCHED } from './gate-history'

// Spec: docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, "Knob rot" (WS5): unmeasured spend settings are
// nominated, never eaten; gate rot (a suite red run after run, its code untouched since) is eaten by a move.

const knob = (...lines: string[]) => unmeasuredKnob(lines, lines.length - 1)

test('knob: a spend setting with no measurement cited is nominated (the trial\'s fixed runs first)', () => {
  expect(knob("  const o = { runs: +opt('--runs', 3), usd: +opt('--usd', 0.75) }")).toBe(true)
  expect(knob('CLEAN_RUNS = 5')).toBe(true)
  expect(knob('export const BITE_EVERY_MS = 5 * 60_000')).toBe(true)
  expect(knob('PART_WARN_MIN, PART_CAP_MIN = 20, 30')).toBe(true)
  expect(knob('MAX_PER_HOUR = 1000   # user 2026-11-11: a runaway-loop backstop')).toBe(true) // a word, not data
})

test('knob: a cited measurement (same line or the comment above) clears it; flags, strings and lookalikes are no knobs', () => {
  expect(knob('// of suites red 4 running, 0 of 6 healed (.work/WS5/redruns.js)', 'export const RED_RUNS = 4')).toBe(false)
  expect(knob('/**', ' * measured over 18 stored runs', ' */', 'const SAMPLE_CAP = 6')).toBe(false)
  expect(knob('TIMEOUT_MS = 9000 // p95 of 40 runs was 7.1 s')).toBe(false)
  expect(knob('# measured once, long ago', '', 'RETRY_MAX = 3')).toBe(true) // a blank line ends the comment block
  expect(knob('CREATE_NO_WINDOW = 0x08000000')).toBe(false)
  expect(knob('pub const OBU_TEMPORAL_DELIMITER: u8 = 2;')).toBe(false)
  expect(knob('    "proposal-at-1": ("CLEAN_RUNS = 5", "CLEAN_RUNS = 1"),')).toBe(false)
  expect(knob('const runs = 3')).toBe(false) // lower case: a local, not a setting
})

test('knob: prose is no setting (IT4 live: the tend spec\'s example `CLEAN_RUNS = 5` was tended); code files are', () => {
  expect(knobFile('docs/superpowers/specs/2026-12-08-inchworm-tends.md')).toBe(false)
  expect(knobFile('README.MD')).toBe(false)
  expect(knobFile('notes/plan.txt')).toBe(false)
  expect(knobFile('hub-tools/x.py')).toBe(true)
  expect(knobFile('.work/trim/check-draft.js')).toBe(true)
  expect(knobFile('app/index.html')).toBe(true)
})

test('knob: never a meal (nominate-only); Saprel senses it and the inchworm names the habit', () => {
  const k: Finding = { kind: 'unmeasured knob', where: 'hub-tools/wormtrial/worm-trial.js:40', text: "runs: +opt('--runs', 3)", why: 'x' }
  const s: Finding = { kind: 'skipped test', where: 'a.test.js:3', text: 'it.skip(', why: 'x' }
  expect(NOMINATE_ONLY).toEqual(['unmeasured knob', 'repeat warning'])
  expect(nextMeal([k], [])).toEqual([])
  expect(nextMeal([k, s], [])).toEqual([s])
  expect(senseLines({}, { 'unmeasured knob': 55, 'gate rot': 5 })).toEqual(['SENSE gate-rot 5', 'SENSE unmeasured-knob 55'])
  expect(CAUSES['unmeasured-knob']).toBe('GUESSKNOB')
  expect(parseSilk('CAUSE unmeasured-knob GUESSKNOB')?.english).toBe('The unmeasured knob comes from a habit: a spend setting fixed by a guess, never measured.')
  expect(parseSilk('CAUSE gate-rot REDGATE')?.who).toBe('inchworm')
})

test('gate rot, live history (recorded 2026-12-05): exactly the 5 red FilaTune suites; a red suite worked on is not rot', () => {
  const found = gateRot(MANIFEST, RUNS, TOUCHED)
  expect(found.map(f => f.text.match(/"name": "(\w+)"/)?.[1]).sort()).toEqual([
    'filatune_desktop', 'filatune_exe', 'filatune_page', 'filatune_server', 'filatune_slice',
  ])
  for (const f of found) {
    expect(f.kind).toBe('gate rot')
    expect(f.where.startsWith(`${SUITES_JSON}:`)).toBe(true)
    const line = MANIFEST.split(/\r?\n/)[Number(f.where.split(':')[1]) - 1]!
    expect(line.trim().slice(0, 120)).toBe(f.text)
    expect(f.why).toMatch(/^red in its last \d+ runs \(since 2026-1\d-\d\d\); its code untouched since 2026-10-26$/)
  }
  // recenc was red 9 runs running too, but its code was committed after it went red: work in progress, not rot
  const recenc = RUNS['recenc']!
  expect(recenc.slice(-RED_RUNS).every(r => r.exit !== 0)).toBe(true)
  expect(TOUCHED['recenc']! > recenc[0]!.at).toBe(true)
  expect(found.some(f => f.text.includes('"recenc"'))).toBe(false)
})

test('gate rot: RED_RUNS is the measured edge (3 red is not rot, 4 is); unknown code age is never rot', () => {
  const m = JSON.stringify({ suites: [{ name: 's', command: ['<py>', 'apps/x/t.py'] }] }, null, 1)
  const red = (n: number): SuiteRun[] => [{ at: 1, exit: 0 }, ...Array.from({ length: n }, (_, i) => ({ at: 10 + i, exit: 1 }))]
  expect(RED_RUNS).toBe(4)
  expect(gateRot(m, { s: red(3) }, { s: 5 })).toEqual([])
  expect(gateRot(m, { s: red(4) }, { s: 5 }).length).toBe(1)
  expect(gateRot(m, { s: red(4) }, { s: 10 })).toEqual([]) // touched at the first red run: being worked on
  expect(gateRot(m, { s: red(9) }, {})).toEqual([])
  expect(gateRot(m, { s: [...red(4), { at: 99, exit: 0 }] }, { s: 5 })).toEqual([])
})

test('gate rot is eaten by a move: entries leave suites.json for their app\'s list, every test kept, twice is once', () => {
  const manifest = JSON.parse(MANIFEST)
  const names = ['filatune_slice', 'filatune_exe']
  const { manifest: kept, lists } = moveOut(manifest, names, {})
  expect(appOf(manifest.suites.find((s: { name: string }) => s.name === 'filatune_exe'))).toBe('filatune')
  expect(Object.keys(lists)).toEqual([appList('filatune')])
  expect(lists[appList('filatune')]!.suites.map(s => s.name)).toEqual(names) // manifest order
  expect(kept.suites.length + 2).toBe(manifest.suites.length)
  expect(kept.cache).toEqual(manifest.cache)
  const again = moveOut(kept, names, lists)
  expect(again.lists).toEqual({})
  expect(moveOut(manifest, names, lists).lists[appList('filatune')]!.suites.length).toBe(2)
})
