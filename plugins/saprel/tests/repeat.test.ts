import { expect, test } from 'claude-code/testing'

import { CAUSES } from '../hooks/inchworm'
import { nextMeal } from '../hooks/janitor'
import { ledgerPath, loadLedger, recordNominations } from '../hooks/ledger'
import { NOMINATE_ONLY, pluginOf, REPEAT_STARTS, repeatWarnings, warnKey } from '../hooks/rot'
import type { ServerStart } from '../hooks/rot'
import { KINDS, parseSilk, senseLines } from '../hooks/silk'
import type { Finding } from '../types'

// Plan everydev-integrate EI3 (spec docs/superpowers/specs/2026-12-06-everydev-integrations.md): warnings that come back
// start after start in a server's logs are rot Saprel nominates for the inchworm and never eats.

const DAY = 86_400_000
const T0 = Date.UTC(2026, 9, 1)
const start = (i: number, ...lines: string[]): ServerStart => ({ at: T0 + i * DAY, file: `s${i}.log.gz`, lines })
const LOOT = 'WARN [MythicDungeons] Could not save loot.yml to plugins\\MythicDungeons\\loot.yml because loot.yml already exists.'
const ONCE = "WARN Couldn't find profile with name: hoopmaster4230"

test('repeat warning: a fixture with one repeat and one one-off nominates exactly the repeat', () => {
  const starts = [start(0, LOOT), start(1, LOOT, ONCE), start(2, LOOT)]
  const found = repeatWarnings(starts, {})
  expect(found.map(f => [f.kind, f.where, f.text])).toEqual([['repeat warning', 'logs/MythicDungeons:1', LOOT]])
  expect(found[0]!.why).toContain('seen in 3 server starts since 2026-10-01')
  expect(REPEAT_STARTS).toBe(3)
  expect(repeatWarnings(starts.slice(0, 2), {})).toEqual([]) // 2 starts: not yet
})

test('repeat warning: starts before the plugin\'s last commit do not count; a commit that did not stop it does not clear it', () => {
  const starts = [start(0, LOOT), start(1, LOOT), start(2, LOOT), start(3, LOOT)]
  const at = (i: number) => ({ at: T0 + i * DAY + 1000, commit: 'c0ffee1' })
  expect(repeatWarnings(starts, { MythicDungeons: at(1) })).toEqual([]) // touched after 2 sightings: 2 left
  expect(repeatWarnings(starts, { MythicDungeons: at(0) }).length).toBe(1) // 3 sightings after the touch
  expect(repeatWarnings(starts, { MythicDungeons: at(0) })[0]!.why).toContain("plugins/MythicDungeons's last commit (2026-10-01) came before them")
  expect(repeatWarnings(starts, { OtherPlugin: at(3) }).length).toBe(1) // another plugin's commit is no touch
})

test('repeat warning: one gone from the latest start is no rot; the changing parts of a line are one warning', () => {
  expect(repeatWarnings([start(0, LOOT), start(1, LOOT), start(2, LOOT), start(3)], {})).toEqual([])
  const via = (v: string) => `WARN [ViaVersion] There is a newer plugin version available: ${v}, you're on: 5.12.2-SNAPSHOT`
  const found = repeatWarnings([start(0, via('5.12.3')), start(1, via('5.12.4')), start(2, via('5.13.0'))], {})
  expect(found.map(f => f.text)).toEqual(["WARN [ViaVersion] There is a newer plugin version available: #, you're on: #-SNAPSHOT"])
  expect(warnKey('WARN [OperatorsRoom] Window update failed: C:\\x\\3f2a9c1e-1b2c-4d5e-8f90-a1b2c3d4e5f6.jsonl').key).toBe(
    'WARN [OperatorsRoom] Window update failed: C:\\x\\#.jsonl',
  )
  expect(warnKey(ONCE).plugin).toBe(null)
  expect(pluginOf('logs/server:2')).toBe(null)
  expect(pluginOf('logs/MythicDungeons:1')).toBe('MythicDungeons')
})

test('repeat warning: nominate-only, sensed in Silk, and the inchworm names its habit', () => {
  const r: Finding = { kind: 'repeat warning', where: 'logs/MythicDungeons:1', text: LOOT, why: 'x' }
  const s: Finding = { kind: 'skipped test', where: 'a.test.js:3', text: 'it.skip(', why: 'x' }
  expect(NOMINATE_ONLY).toContain('repeat warning')
  expect(nextMeal([r, s], [])).toEqual([s])
  expect(KINDS).toContain('repeat warning')
  expect(senseLines({}, { 'repeat warning': 32 })).toEqual(['SENSE repeat-warning 32'])
  expect(CAUSES['repeat-warning']).toBe('LOUDLOG')
  expect(parseSilk('CAUSE repeat-warning LOUDLOG')?.english).toBe(
    'The repeat warning comes from a habit: a run-time warning left repeating, start after start.',
  )
})

test('ledger invariant: every nominated repeat warning has exactly one row, with its origin or "unknown"', async () => {
  const disk = new Map<string, string>()
  const $ = {
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
  } as never
  const WT = 'C:/repo-caterpillar'
  const a: Finding = { kind: 'repeat warning', where: 'logs/MythicDungeons:1', text: LOOT, why: 'x' }
  const b: Finding = { kind: 'repeat warning', where: 'logs/server:1', text: ONCE, why: 'x' }
  const origin = (f: Finding) => (f === a ? 'c0ffee1' : '')
  await recordNominations($, WT, [a, b], origin)
  await recordNominations($, WT, [a, b], origin) // the next scan sees them again
  const rows = await loadLedger($, WT)
  expect(rows.map(r => [r.file, r.kind, r.eaten, r.origin, r.from])).toEqual([
    ['logs/MythicDungeons', 'repeat warning', 'none', 'c0ffee1', 'nomination'],
    ['logs/server', 'repeat warning', 'none', 'unknown', 'nomination'],
  ])
  expect(JSON.parse(disk.get(ledgerPath(WT))!).rows.length).toBe(2)
})
