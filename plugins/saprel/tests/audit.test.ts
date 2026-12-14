import { expect, test } from 'claude-code/testing'

import {
  auditFindings,
  auditParts,
  auditPath,
  auditVerdicts,
  doneParts,
  HANDOFF_MD,
  missedLine,
  PART_RUNS_JS,
  runsOf,
  settleAudits,
  toAudit,
  withMissed,
} from '../hooks/audit'
import type { AuditStore } from '../hooks/audit'
import { CAUSES } from '../hooks/inchworm'
import { bitePrompt, nextMeal } from '../hooks/janitor'
import { ledgerPath, loadLedger, recordAudits, recordSwallows } from '../hooks/ledger'
import { HABITS, KINDS, parseSilk, senseLines } from '../hooks/silk'
import { edible, learn, learnRules, loadSpare } from '../hooks/spare'
import type { Finding } from '../types'

// Spec docs/superpowers/specs/2026-12-08-saprel-sight.md, plan saprel-sight SS4: Saprel audits done parts with his
// own sight each cycle; a part at runs 0 is prey judged MISSED / BLIND / NOISE.

const LIVE = 'C:/repo'
const WT = 'C:/repo-caterpillar'
const PLAN = [
  '{',
  '  "name": "demo",',
  '  "parts": [',
  '    { "id": "D1", "status": "done", "done": "2026-12-01T10:00:00-06:00" },',
  '    { "id": "D2", "status": "done", "done": "2026-12-01T12:30:00-06:00" },',
  '    { "id": "D3", "status": "running", "started": "2026-12-01T12:40:00-06:00" },',
  '    { "id": "D4", "status": "done" }',
  '  ]',
  '}',
].join('\n')
const SINCE = '2026-12-01T18:00:00.000Z' // 12:00 -06:00

function fakeEngine(files: Record<string, string>, runs: Record<string, string>, head = { sha: 'aaa' }) {
  const disk = new Map(Object.entries(files))
  const asked: string[] = []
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
        if (argv[0] === 'git' && argv[1] === 'ls-files')
          return { exitCode: 0, stdout: [...disk.keys()].filter(k => k.startsWith(`${LIVE}/hub-tools/stage/plain/`)).map(k => k.slice(LIVE.length + 1)).join('\n'), stderr: '' }
        if (argv[0] === 'git' && argv[1] === 'rev-parse') return { exitCode: 0, stdout: `${head.sha}\n`, stderr: '' }
        if (argv[0] === 'node' && argv[1] === PART_RUNS_JS) {
          const key = `${argv[3]}/${argv[4]}`
          asked.push(key)
          return { exitCode: 0, stdout: runs[key] ?? '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: 'unexpected' }
      },
    },
  } as never
  return { $, disk, asked }
}
const runsLine = (key: string, n: number) =>
  `${key}: window 2026-12-08T16:00:00.000Z..2026-12-08T18:30:00.000Z, workflow true, draft lsx-workflow, runs ${n}\n  try 1: no run; flags none\n`

test('audit: done parts carry their row line; running, undated and broken plans give none', () => {
  expect(doneParts('demo', PLAN)).toEqual([
    { plan: 'demo', part: 'D1', done: '2026-12-01T10:00:00-06:00', line: 4 },
    { plan: 'demo', part: 'D2', done: '2026-12-01T12:30:00-06:00', line: 5 },
  ])
  expect(doneParts('demo', '{ not json')).toEqual([])
})

test('audit: runs read from part-runs first line; a usage error reads null', () => {
  expect(runsOf(runsLine('demo/D2', 0))).toBe(0)
  expect(runsOf(runsLine('demo/D2', 7))).toBe(7)
  expect(runsOf('no plan demo in C:/repo')).toBe(null)
})

test('audit dedup: only parts done since the audit began, each once; BLIND looked at again only when HEAD moved', () => {
  const done = doneParts('demo', PLAN)
  const empty: AuditStore = { since: SINCE, parts: {} }
  expect(toAudit(empty, done, 'aaa').map(d => d.part)).toEqual(['D2']) // D1 was done before the audit began
  const seen: AuditStore = { since: SINCE, parts: { 'demo/D2': { runs: 0, line: 5, done: done[1]!.done, at: SINCE, head: 'aaa' } } }
  expect(toAudit(seen, done, 'bbb')).toEqual([]) // open, no verdict: not asked again
  seen.parts['demo/D2']!.verdict = 'BLIND'
  expect(toAudit(seen, done, 'aaa')).toEqual([])
  expect(toAudit(seen, done, 'bbb').map(d => d.part)).toEqual(['D2'])
  seen.parts['demo/D2']!.verdict = 'MISSED'
  expect(toAudit(seen, done, 'bbb')).toEqual([])
})

test('audit findings: runs 0 open or BLIND is prey; MISSED, NOISE, counted and failed checks are not', () => {
  const a = (runs: number | null, verdict?: 'MISSED' | 'BLIND' | 'NOISE') => ({ runs, line: 5, done: 'd', at: 'a', ...(verdict ? { verdict } : {}) })
  const store: AuditStore = {
    since: SINCE,
    parts: { 'demo/D2': a(0), 'demo/D5': a(0, 'BLIND'), 'demo/D6': a(0, 'MISSED'), 'demo/D7': a(0, 'NOISE'), 'demo/D8': a(3), 'demo/D9': a(null) },
  }
  const found = auditFindings(store)
  expect(found.map(f => f.text)).toEqual(['demo/D2 runs 0', 'demo/D5 runs 0'])
  expect(found[0]).toEqual({
    kind: 'unrun part',
    where: 'hub-tools/stage/plain/demo.json:5',
    text: 'demo/D2 runs 0',
    why: `marked done d, but the sight (${PART_RUNS_JS}) finds no session in its window that worked on it or ran its gate`,
  })
  expect(nextMeal(found, []).length).toBe(2) // prey, not nominate-only: both rows of one plan file in one bite
  expect(nextMeal(found, ['hub-tools/stage/plain/demo.json:5'])).toEqual([])
})

test('audit cycle: asks the sight once per new part, records it, and a landed BLIND fix clears the finding', async () => {
  const { $, disk, asked } = fakeEngine(
    { [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN, [auditPath(WT)]: JSON.stringify({ since: SINCE, parts: {} }) },
    { 'demo/D2': runsLine('demo/D2', 0) },
  )
  let store = await auditParts($, WT, LIVE)
  expect(asked).toEqual(['demo/D2'])
  expect(store.parts['demo/D2']?.runs).toBe(0)
  expect(auditFindings(JSON.parse(disk.get(auditPath(WT))!) as AuditStore).map(f => f.text)).toEqual(['demo/D2 runs 0'])
  await auditParts($, WT, LIVE)
  expect(asked).toEqual(['demo/D2']) // dedup: the next cycle does not ask again
})

test('audit cycle: the first cycle starts the record now, so older done parts are never asked about', async () => {
  const { $, disk, asked } = fakeEngine({ [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN }, {})
  await auditParts($, WT, LIVE)
  expect(asked).toEqual([])
  const rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(Date.parse(rec.since)).toBeGreaterThan(Date.parse('2026-12-01T18:30:00Z'))
})

test('audit BLIND path: re-asked once HEAD moves; when the sight now counts the part it leaves the findings', async () => {
  const head = { sha: 'aaa' }
  const runs: Record<string, string> = { 'demo/D2': runsLine('demo/D2', 0) }
  const { $, asked } = fakeEngine(
    {
      [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN,
      [auditPath(WT)]: JSON.stringify({ since: SINCE, parts: { 'demo/D2': { runs: 0, line: 5, done: 'd', at: 'a', head: 'aaa', verdict: 'BLIND' } } }),
    },
    runs,
    head,
  )
  await auditParts($, WT, LIVE)
  expect(asked).toEqual([])
  head.sha = 'bbb'
  runs['demo/D2'] = runsLine('demo/D2', 2)
  const store = await auditParts($, WT, LIVE)
  expect(asked).toEqual(['demo/D2'])
  expect(store.parts['demo/D2']).toMatchObject({ runs: 2, verdict: 'BLIND', head: 'bbb' })
  expect(auditFindings(store)).toEqual([])
})

test('audit failed sight: asked again next cycle up to 3 tries, then prey "runs ?"; a failed BLIND re-ask keeps runs 0', async () => {
  const head = { sha: 'aaa' }
  const runs: Record<string, string> = {} // no runs line: the sight failed
  const { $, disk, asked } = fakeEngine(
    { [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN, [auditPath(WT)]: JSON.stringify({ since: SINCE, parts: {} }) },
    runs,
    head,
  )
  await auditParts($, WT, LIVE)
  await auditParts($, WT, LIVE)
  expect(asked).toEqual(['demo/D2', 'demo/D2'])
  let rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(rec.parts['demo/D2']).toMatchObject({ runs: null, tries: 2 })
  expect(auditFindings(rec)).toEqual([])
  await auditParts($, WT, LIVE)
  await auditParts($, WT, LIVE)
  expect(asked.length).toBe(3) // capped at 3 tries
  rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(auditFindings(rec).map(f => f.text)).toEqual(['demo/D2 runs ?']) // not silent: his sight failed on it
  // A BLIND part whose re-ask fails stays a finding at runs 0.
  rec.parts['demo/D2'] = { runs: 0, line: 5, done: 'd', at: 'a', head: 'aaa', verdict: 'BLIND' }
  disk.set(auditPath(WT), JSON.stringify(rec))
  head.sha = 'bbb'
  await auditParts($, WT, LIVE)
  rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(rec.parts['demo/D2']).toMatchObject({ runs: 0, verdict: 'BLIND' })
  expect(auditFindings(rec).map(f => f.text)).toEqual(['demo/D2 runs 0'])
})

test('audit cycle keeps a verdict written to the record while it asked the sight', async () => {
  const { $, disk } = fakeEngine(
    {
      [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN,
      [auditPath(WT)]: JSON.stringify({ since: SINCE, parts: { 'demo/D1': { runs: 0, line: 4, done: 'd', at: 'a', head: 'aaa' } } }),
    },
    { 'demo/D2': runsLine('demo/D2', 0) },
  )
  const run = ($ as { process: { run: (argv: string[]) => Promise<unknown> } }).process.run
  ;($ as { process: { run: (argv: string[]) => Promise<unknown> } }).process.run = async (argv: string[]) => {
    if (argv[0] === 'node') {
      const rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
      rec.parts['demo/D1']!.verdict = 'MISSED' // a bite settled while the sight ran
      disk.set(auditPath(WT), JSON.stringify(rec))
    }
    return run(argv)
  }
  await auditParts($, WT, LIVE)
  const rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(rec.parts['demo/D1']?.verdict).toBe('MISSED')
  expect(rec.parts['demo/D2']?.runs).toBe(0)
})

test('audit broken record: the cycle replaces it with a fresh one, and a settle on it does not throw', async () => {
  const { $, disk } = fakeEngine({ [`${LIVE}/hub-tools/stage/plain/demo.json`]: PLAN, [auditPath(WT)]: '{ "since": "2026-12-0' }, {})
  await auditParts($, WT, LIVE)
  const rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(rec.parts).toEqual({})
  disk.set(auditPath(WT), '{ broken')
  const n = await settleAudits($, WT, LIVE, [prey('D2', 5)], ['SNIFF unrun-part hub-tools/stage/plain/demo.json:5', 'TASTE NOISE', 'SLEEP NOISE'])
  expect(n).toBe(1)
  expect(() => JSON.parse(disk.get(auditPath(WT))!)).not.toThrow()
})

const prey =(part: string, line: number): Finding => ({ kind: 'unrun part', where: `hub-tools/stage/plain/demo.json:${line}`, text: `demo/${part} runs 0`, why: 'x' })
const MEAL = [prey('D2', 5), prey('D5', 8), prey('D6', 9), prey('D7', 10)]
const SILK = [
  'SNIFF unrun-part hub-tools/stage/plain/demo.json:5', 'TASTE MISSED', 'SLEEP MISSED',
  'SNIFF unrun-part hub-tools/stage/plain/demo.json:8', 'TASTE BLIND', 'BITE hub-tools/sight/engine/studio.js:40 -1 +3', 'CHECK PASS', 'SWALLOW abc1234',
  'SNIFF unrun-part hub-tools/stage/plain/demo.json:9', 'TASTE NOISE', 'SLEEP NOISE',
  'SNIFF unrun-part hub-tools/stage/plain/demo.json:10', 'TASTE BLIND', 'CHECK FAIL', 'SPIT FAILS', 'SLEEP FAILS',
]

test('audit verdicts: SLEEP MISSED, SWALLOW (BLIND), SLEEP NOISE; a failed BLIND fix has no verdict; other kinds none', () => {
  expect(auditVerdicts(MEAL, SILK).map(v => [v.prey.text, v.verdict, v.commit])).toEqual([
    ['demo/D2 runs 0', 'MISSED', 'none'],
    ['demo/D5 runs 0', 'BLIND', 'abc1234'],
    ['demo/D6 runs 0', 'NOISE', 'none'],
  ])
  const dead: Finding = { kind: 'dead code', where: 'a.ts:3', text: 'x', why: 'y' }
  expect(auditVerdicts([dead], ['SNIFF dead-code a.ts:3', 'TASTE ROT', 'SWALLOW abc1234'])).toEqual([])
})

test('audit MISSED: one open-item line in the handoff, under Still open, once; made when the section is missing', () => {
  const note = '# HANDOFF\n\n## Still open\n- user queue: x.\n\n## Next step\ny\n'
  const once = (n: string) => n.replace('- user queue: x.\n', `- user queue: x.\n${missedLine('demo/D2')}\n`)
  expect(withMissed(note, 'demo/D2')).toBe(once(note))
  expect(withMissed(withMissed(note, 'demo/D2'), 'demo/D2')).toBe(once(note))
  expect(withMissed('# HANDOFF\r\n\r\nbody\r\n', 'demo/D2')).toBe(`# HANDOFF\r\n\r\nbody\r\n\r\n## Still open\r\n${missedLine('demo/D2')}\r\n`)
})

test('audit settle: verdicts in the record, MISSED in the handoff, one ledger row per part with its verdict, NOISE spared', async () => {
  const parts = Object.fromEntries(['D2', 'D5', 'D6', 'D7'].map(p => [`demo/${p}`, { runs: 0, line: 5, done: 'd', at: 'a' }]))
  const { $, disk } = fakeEngine(
    { [auditPath(WT)]: JSON.stringify({ since: SINCE, parts }), [`${LIVE}/${HANDOFF_MD}`]: '# H\n\n## Still open\n- a\n' },
    {},
  )
  for (let i = 0; i < 2; i++) {
    // the same report twice: nothing doubles
    await recordSwallows($, WT, MEAL, SILK)
    expect(await settleAudits($, WT, LIVE, MEAL, SILK)).toBe(3)
    await recordAudits($, WT, auditVerdicts(MEAL, SILK))
    await learn($, WT, MEAL, SILK, await loadLedger($, WT))
  }
  const rec = JSON.parse(disk.get(auditPath(WT))!) as AuditStore
  expect(Object.entries(rec.parts).map(([k, a]) => [k, a.verdict ?? null])).toEqual([
    ['demo/D2', 'MISSED'],
    ['demo/D5', 'BLIND'],
    ['demo/D6', 'NOISE'],
    ['demo/D7', null],
  ])
  expect(auditFindings(rec).map(f => f.text)).toEqual(['demo/D5 runs 0', 'demo/D7 runs 0'])
  expect(disk.get(`${LIVE}/${HANDOFF_MD}`)).toBe(`# H\n\n## Still open\n- a\n${missedLine('demo/D2')}\n`)
  const rows = await loadLedger($, WT)
  expect(rows.map(r => [r.text, r.eaten, r.verdict ?? null])).toEqual([
    ['demo/D5 runs 0', 'abc1234', 'BLIND'],
    ['demo/D2 runs 0', 'none', 'MISSED'],
    ['demo/D6 runs 0', 'none', 'NOISE'],
  ])
  expect(JSON.parse(disk.get(ledgerPath(WT))!).rows.length).toBe(3)
  const spare = await loadSpare($, WT)
  expect(spare.spared.map(s => [s.text, s.code])).toEqual([['demo/D6 runs 0', 'NOISE']])
  const read = async () => null
  expect((await edible(MEAL, spare, read)).map(f => f.text)).toEqual(['demo/D2 runs 0', 'demo/D5 runs 0', 'demo/D7 runs 0'])
})

test('audit spares teach no rules: two plans whose names differ by digits keep their own parts', () => {
  const s = (file: string, text: string) => ({ file, text, kind: 'unrun part' as const, code: 'NOISE', at: 'a' })
  const spared = [s('hub-tools/stage/plain/dev1-batch1.json', 'dev1-batch1/D1 runs 0'), s('hub-tools/stage/plain/dev2-batch1.json', 'dev2-batch1/D1 runs 0')]
  expect(learnRules({ spared, rules: [] }, 'a')).toEqual([])
})

test('audit Silk: the kind is sensed, its habit named, the verdicts spoken; the bite prompt carries the rules only for it', () => {
  expect(KINDS).toContain('unrun part')
  expect(senseLines({}, { 'unrun part': 2 })).toEqual(['SENSE unrun-part 2'])
  expect(CAUSES['unrun-part']).toBe('NORUN')
  expect(HABITS.NORUN).toBe('a part marked done that no session ran')
  expect(parseSilk('TASTE MISSED')?.english).toBe('My audit says MISSED: the part was marked done with no run: it goes to the open items.')
  expect(parseSilk('TASTE BLIND')?.who).toBe('saprel')
  expect(parseSilk('SLEEP NOISE')?.english).toBe('I leave it alone: it is no real part run.')
  expect(parseSilk('TASTE NOROT USED')?.english).toBe('It is not rot: it is still used.')
  expect(bitePrompt(WT, [prey('D2', 5)])).toContain(`node ${PART_RUNS_JS} "C:/repo" <plan> <part>`)
  expect(bitePrompt(WT, [prey('D2', 5)])).toContain('TASTE MISSED, SLEEP MISSED')
  expect(bitePrompt(WT, [{ kind: 'dead code', where: 'a.ts:3', text: 'x', why: 'y' }])).not.toContain('unrun part')
})
