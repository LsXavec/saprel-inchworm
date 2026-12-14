import { expect, test } from 'claude-code/testing'

import { bitePrompt, keptTries, nextMeal } from '../hooks/janitor'
import { ackFixed, biteSpec, keptSaid, LANE_DEFAULT, laneAgent, laneFindings, laneFound, laneLines, laneSpec, suiteLog, testFileOf, triedKey } from '../hooks/lane'
import type { LaneResult } from '../hooks/lane'
import { parseSilk, senseLines } from '../hooks/silk'
import { CAUSES } from '../hooks/inchworm'

// Plan lane-worms LW1: a red test-lane run is Saprel's rot (kind 'lane'), a green one only a Silk line, an acked one
// nothing; the result is acked once a landed fix exists for every suite it failed.

const ROOT = 'C:/repo'
const RED_SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const GREEN_SHA = '1234567890abcdef1234567890abcdef12345678'
const MANIFEST = JSON.stringify({
  suites: [
    { name: 'testlane', command: ['<py>', '-I', 'hub-tools/testlane/test_testlane.py'] },
    { name: 'safekill', command: ['powershell', '-NoProfile', '-File', 'hub-tools/safekill/test.ps1'] },
  ],
})
const red = (o: Partial<LaneResult> = {}): LaneResult => ({
  commit: RED_SHA,
  label: 'lane-worms LW1',
  status: 'fail',
  failed: ['testlane'],
  lines: ['PASS safekill: exit 0 in 1 s', 'FAIL testlane: exit 1 in 13 s, log ../../logs/abcdef012345/testall-testlane-1.log'],
  acked: false,
  finished: '2026-12-14T04:00:00-06:00',
  ...o,
})
const green = (o: Partial<LaneResult> = {}): LaneResult => ({
  commit: GREEN_SHA,
  status: 'pass',
  summary: 'TESTALL PASS 2/2',
  acked: false,
  finished: '2026-12-14T05:00:00-06:00',
  ...o,
})

test('a planted RED result becomes one finding at the suite test file, its text the log, and one Silk line', () => {
  const found = laneFindings([red()], MANIFEST, { testlane: 'AssertionError: 1 != 2' })
  expect(found.length).toBe(1)
  expect(found[0]!.kind).toBe('lane')
  expect(found[0]!.where).toBe('hub-tools/testlane/test_testlane.py:1')
  expect(found[0]!.text).toBe('testlane red at abcdef012345: log .work/testlane/logs/abcdef012345/testall-testlane-1.log')
  expect(found[0]!.why).toContain('log tail: AssertionError: 1 != 2')
  expect(found[0]!.why).toContain('(lane-worms LW1)')
  const lines = laneLines([red()], [])
  expect(lines).toEqual(['LANE RED abcdef012345 1'])
  expect(parseSilk(lines[0]!)?.who).toBe('saprel')
  expect(parseSilk(lines[0]!)?.english).toBe('The test lane found 1 suite red on commit abcdef012345: rot for me to eat.')
})

test('a GREEN result is a Silk line only; an acked result is nothing', () => {
  expect(laneFindings([green()], MANIFEST)).toEqual([])
  expect(laneLines([green()], [])).toEqual(['LANE GREEN 1234567890ab'])
  expect(parseSilk('LANE GREEN 1234567890ab')?.english).toBe('The test lane passed commit 1234567890ab.')
  expect(laneFindings([red({ acked: true })], MANIFEST)).toEqual([])
  expect(laneLines([red({ acked: true }), green({ acked: true })], [])).toEqual([])
  // said once: a result already said is not said again
  expect(laneLines([red(), green()], ['abcdef012345'])).toEqual(['LANE GREEN 1234567890ab'])
})

test('a later verdict supersedes a red; an error says nothing about the code', () => {
  expect(laneFindings([red(), green()], MANIFEST)).toEqual([])
  expect(laneFindings([red(), { commit: GREEN_SHA, status: 'error' }], MANIFEST).length).toBe(1)
  expect(laneLines([{ commit: GREEN_SHA, status: 'error' }], [])).toEqual([])
})

test('every failed suite is its own finding; one with no command path falls back to the test list', () => {
  const found = laneFindings([red({ failed: ['testlane', 'safekill', 'gone'] })], MANIFEST)
  expect(found.map(f => f.where)).toEqual([
    'hub-tools/testlane/test_testlane.py:1',
    'hub-tools/safekill/test.ps1:1',
    'hub-tools/testall/suites.json:1',
  ])
  expect(found[1]!.text).toBe('safekill red at abcdef012345: log (none)')
  expect(testFileOf(undefined)).toBe('hub-tools/testall/suites.json')
  expect(suiteLog(['FAIL x: exit 1 in 2 s, log C:/elsewhere/x.log'], 'x')).toBe('C:/elsewhere/x.log')
})

test('a lane finding is prey first, tried per run, and kept tried when the checkout moves', () => {
  const [f] = laneFindings([red()], MANIFEST)
  expect(nextMeal([f!], [])).toEqual([f!])
  expect(triedKey(f!)).toBe('hub-tools/testlane/test_testlane.py:1@abcdef012345')
  expect(nextMeal([f!], [triedKey(f!)])).toEqual([])
  // a later red of the same suite is a new run: not tried
  const [later] = laneFindings([red({ commit: 'fedcba9876543210fedcba9876543210fedcba98' })], MANIFEST)
  expect(nextMeal([later!], [triedKey(f!)])).toEqual([later!])
  expect(keptTries(['a.ts:3', 'FILE:b.ts', triedKey(f!)])).toEqual(['FILE:b.ts', triedKey(f!)])
  const brief = bitePrompt('C:/repo-caterpillar', [f!])
  expect(brief).toContain('PREY 1  lane hub-tools/testlane/test_testlane.py:1 | testlane red at abcdef012345')
  expect(brief).toContain('never by loosening a check')
  expect(senseLines({}, { lane: 1 })).toEqual(['SENSE lane 1'])
  expect(parseSilk('SENSE lane 1')?.english).toBe('I sense 1 of lane.')
  expect(CAUSES.lane).toBe('REDLANE')
  expect(parseSilk('CAUSE lane REDLANE')?.english).toContain('test lane then found red')
})

/** A fake engine: testlane.py answers from `lane`; ack <job> marks that run acked (as testlane's ack: -full / -quick
 * one run, a bare sha both); git answers --is-ancestor from `ancestors` ("a<b": a is in b); files live in a map. */
function fakeLane(lane: LaneResult[], files: Record<string, string> = {}, ancestors: string[] = []) {
  const disk = new Map(Object.entries(files))
  const calls: string[][] = []
  const $ = {
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    process: {
      run: async (argv: string[]) => {
        calls.push(argv)
        const cmd = argv[argv.length - 1]!
        if (argv[0] === 'git') {
          const [a, b] = argv.slice(-2)
          return { exitCode: a === b || ancestors.includes(`${a}<${b}`) ? 0 : 1, stdout: '', stderr: '' }
        }
        if (argv.includes('ack')) {
          const kind = /-(full|quick)$/.exec(cmd)?.[1]
          const sha = kind ? cmd.slice(0, -kind.length - 1) : cmd
          const hit = lane.filter(x => !x.acked && x.commit.startsWith(sha) && (!kind || !!x.full === (kind === 'full')))
          for (const r of hit) r.acked = true
          return { exitCode: hit.length ? 0 : 1, stdout: `TESTLANE: acked ${hit.length}`, stderr: '' }
        }
        if (cmd === 'results') return { exitCode: 0, stdout: JSON.stringify(lane), stderr: '' }
        return { exitCode: 1, stdout: '', stderr: 'unknown' }
      },
    },
  }
  return { $: $ as never, disk, calls }
}

test('laneFound reads the results and the failed suite log tail', async () => {
  const log = `${ROOT}/.work/testlane/logs/abcdef012345/testall-testlane-1.log`
  const { $ } = fakeLane([red()], { [log]: 'line 1\n\nTraceback\nAssertionError: lane\n' })
  const { found, results } = await laneFound($, ROOT, MANIFEST)
  expect(results.length).toBe(1)
  expect(found.length).toBe(1)
  expect(found[0]!.why).toContain('log tail: line 1 | Traceback | AssertionError: lane')
})

test('a red is acked when its fix lands green: a later covering green of a commit that contains it, every suite at once', async () => {
  // two suites red (two prey, possibly one bite or one gone): one green run after the fix settles the whole red
  const lane = [red({ failed: ['testlane', 'safekill'] }), green()]
  const { $ } = fakeLane(lane, {}, [`${RED_SHA}<${GREEN_SHA}`])
  expect(await ackFixed($, ROOT, lane)).toEqual(['abcdef012345'])
  expect(lane[0]!.acked).toBe(true)
  expect(lane[1]!.acked).toBe(false) // the green is the session's to ack (its part is done)
  expect(laneFindings(lane, MANIFEST)).toEqual([])
  expect(laneLines(lane, [])).toEqual(['LANE GREEN 1234567890ab'])
})

test('a green that does not contain the red (another branch, a reverted landing never re-run) acks nothing', async () => {
  const lane = [red(), green()]
  const { $ } = fakeLane(lane, {}, [])
  expect(await ackFixed($, ROOT, lane)).toEqual([])
  expect(lane[0]!.acked).toBe(false)
  // no green after it at all: nothing acked, the red still stands
  const alone = [red()]
  expect(await ackFixed(fakeLane(alone).$, ROOT, alone)).toEqual([])
  expect(laneFindings(alone, MANIFEST).length).toBe(1)
})

test('quick and full runs of one commit are two runs: own keys, own Silk lines, own acks; a quick green never covers a full red', async () => {
  const fullRed = red({ full: true, failed: ['safekill'], lines: [] })
  const quickGreen = green({ commit: RED_SHA })
  const lane = [fullRed, quickGreen]
  // the full red still stands after a quick green of the same commit (the quick run skipped what the full one runs)
  const [f] = laneFindings(lane, MANIFEST)
  expect(f!.text).toBe('safekill red at abcdef012345-full: log (none)')
  expect(f!.why).toContain('(full run)')
  expect(triedKey(f!)).toBe('hub-tools/safekill/test.ps1:1@abcdef012345-full')
  expect(laneLines(lane, [])).toEqual(['LANE RED abcdef012345-full 1', 'LANE GREEN abcdef012345'])
  expect(parseSilk('LANE RED abcdef012345-full 1')?.who).toBe('saprel')
  expect(parseSilk('LANE GREEN abcdef012345-full')?.english).toBe('The test lane passed commit abcdef012345 (full run).')
  // saying the full red does not mark the quick green said
  expect(laneLines(lane, ['abcdef012345-full'])).toEqual(['LANE GREEN abcdef012345'])
  const { $, calls } = fakeLane(lane)
  expect(await ackFixed($, ROOT, lane)).toEqual([])
  // a full green later acks the full red, by its own job name, leaving the quick green unacked
  lane.push(green({ full: true }))
  const g = fakeLane(lane, {}, [`${RED_SHA}<${GREEN_SHA}`])
  expect(await ackFixed(g.$, ROOT, lane)).toEqual(['abcdef012345-full'])
  expect(g.calls.find(c => c.includes('ack'))!.at(-1)).toBe('abcdef012345-full')
  expect([lane[0]!.acked, lane[1]!.acked]).toEqual([true, false])
  expect(calls.some(c => c.includes('ack'))).toBe(false)
  // a quick red is acked as <sha>-quick: never the full run of its commit
  const both = [red(), red({ full: true }), green()]
  const q = fakeLane(both, {}, [`${RED_SHA}<${GREEN_SHA}`])
  expect(await ackFixed(q.$, ROOT, both)).toEqual(['abcdef012345'])
  expect(q.calls.find(c => c.includes('ack'))!.at(-1)).toBe('abcdef012345-quick')
  expect([both[0]!.acked, both[1]!.acked]).toEqual([true, false])
})

test('the said list keeps every run still in the lane (however many later runs), and drops acked ones gone from it', () => {
  const waiting = red()
  const later = Array.from({ length: 60 }, (_, i) => green({ commit: `${String(i).padStart(2, '0')}${'0'.repeat(38)}`, acked: true }))
  const results = [waiting, ...later]
  const said = keptSaid([], laneLines([waiting], []), results)
  expect(said).toEqual(['abcdef012345'])
  const after = keptSaid(said, later.map(r => `LANE GREEN ${r.commit.slice(0, 12)}`), results)
  expect(after.length).toBe(61)
  expect(after).toContain('abcdef012345')
  expect(laneLines(results, after)).toEqual([])
  // the red acked and gone from the lane's answer: its key goes too
  expect(keptSaid(after, [], later)).not.toContain('abcdef012345')
})

// Plan lane-worms LW2: a lane bite runs at the model and effort of the plan part whose commit went red.
const PLAN = JSON.stringify({
  parts: [
    { id: 'LW1', model: 'opus', effort: 'medium' },
    { id: 'LW2', model: 'sonnet', effort: 'low' },
    { id: 'LW3', model: 'opus', effort: 'max' },
  ],
})

test('a RED from an opus/medium part spawns opus with the medium agent (its plan file read by the label)', async () => {
  const reads: string[] = []
  const $ = { fs: { read: async (p: string) => (reads.push(p), PLAN) } } as never
  const spec = await laneSpec($, ROOT, [red()], 'abcdef012345')
  expect(reads).toEqual([`${ROOT}/hub-tools/stage/plain/lane-worms.json`])
  expect(spec).toEqual({ model: 'opus', effort: 'medium', from: 'lane-worms LW1' })
  expect(laneAgent(spec)).toEqual({ subagentType: 'saprel-medium', model: 'opus' })
  expect(laneAgent(biteSpec('lane-worms LW2', PLAN))).toEqual({ subagentType: 'saprel-low', model: 'sonnet' })
})

test('no part to read (no label, an unknown part, no plan file, xhigh/max) falls back to the session default', async () => {
  expect(biteSpec(undefined, PLAN)).toEqual(LANE_DEFAULT)
  expect(biteSpec('worm-release + testlane L2', PLAN)).toEqual(LANE_DEFAULT)
  expect(biteSpec('lane-worms LW9', PLAN)).toEqual(LANE_DEFAULT)
  expect(biteSpec('lane-worms LW1', null)).toEqual(LANE_DEFAULT)
  expect(biteSpec('lane-worms LW1', '{not json')).toEqual(LANE_DEFAULT)
  // max is the user's word: the default effort, the part's model kept
  expect(biteSpec('lane-worms LW3', PLAN)).toMatchObject({ model: 'opus', effort: 'medium' })
  const missing = { fs: { read: async () => { throw new Error('ENOENT') } } } as never
  expect(await laneSpec(missing, ROOT, [red()], 'abcdef012345')).toEqual(LANE_DEFAULT)
  expect(await laneSpec(missing, ROOT, [red()], 'nosuchrun')).toEqual(LANE_DEFAULT)
  expect(LANE_DEFAULT).toMatchObject({ model: 'opus', effort: 'medium' })
})
