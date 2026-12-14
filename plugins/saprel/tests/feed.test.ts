import { expect, test } from 'claude-code/testing'

import { FEED_KEEP, FEED_LABELS, feedPath, liveFeed, setFeedRoot, silkFeed, writeFeed } from '../hooks/feed'
import { EMPTY_JANITOR } from '../hooks/janitor'
import { KEEP, say, translate } from '../hooks/silk'

/** An engine with `$.state` and `$.fs.write` in memory; `failWrites` makes every write throw. */
function fakeEngine(failWrites = false) {
  const kept = new Map<string, { value: unknown; version: number }>()
  const files: Record<string, string> = {}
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
      write: async (p: string, body: string) => {
        if (failWrites) throw new Error('EACCES')
        files[p] = body
      },
    },
  }
  return { $: $ as never, files }
}

const SILK = feedPath('C:/repo', 'silk')
const LIVE = feedPath('C:/repo', 'live')

test('the root comes from Saprel\'s worktree; nothing is written before it is known', async () => {
  setFeedRoot(null)
  const { $, files } = fakeEngine()
  expect(await say($, 'saprel', 'TASTE ROT')).toBe(true)
  expect(Object.keys(files)).toEqual([])
  setFeedRoot('C:\\repo-caterpillar')
  expect(SILK).toBe('C:/repo/.work/saprel/silk.json')
  await writeFeed($, 'live', { a: 1 })
  expect(Object.keys(files)).toEqual([LIVE])
  setFeedRoot(null)
})

test('every Silk line said lands in silk.json, in order, with its English, capped at the last FEED_KEEP', async () => {
  setFeedRoot('C:/repo-caterpillar')
  const { $, files } = fakeEngine()
  const said: string[] = []
  for (let i = 0; i < FEED_KEEP + 7; i++) {
    const line = i % 2 ? `SENSE dead-code ${i}` : `MEASURE ${i} 0`
    const who = i % 2 ? 'saprel' : 'inchworm'
    expect(await say($, who, line)).toBe(true)
    said.push(line)
    const got = JSON.parse(files[SILK]!) as { lines: { who: string; line: string; english: string; at: number }[] }
    expect(got.lines.map(l => l.line)).toEqual(said.slice(-FEED_KEEP))
    expect(got.lines.at(-1)!.who).toBe(who)
    expect(got.lines.at(-1)!.english).toBe(translate(line))
    expect(got.lines.at(-1)!.english.length).toBeGreaterThan(5)
  }
  expect(FEED_KEEP).toBeLessThan(KEEP + 1)
  // A refused line (wrong speaker, not Silk) writes nothing new.
  const before = files[SILK]
  expect(await say($, 'saprel', 'MEASURE 1 1')).toBe(false)
  expect(await say($, 'saprel', 'hello')).toBe(false)
  expect(files[SILK]).toBe(before)
  setFeedRoot(null)
})

test('live.json carries mode, target, eaten, rot count, the first FEED_LABELS labels and held', () => {
  const rot = Array.from({ length: 20 }, (_, i) => `dead code · a.ts:${i}: x`)
  const j = { ...EMPTY_JANITOR, mode: 'eating' as const, target: rot[0]!, eaten: 3, rot, held: true }
  expect(liveFeed(j, 42)).toEqual({ mode: 'eating', target: rot[0]!, eaten: 3, rot: 20, rotLabels: rot.slice(0, FEED_LABELS), held: true, at: 42 })
  expect(liveFeed(EMPTY_JANITOR, 1)).toEqual({ mode: 'off', target: null, eaten: 0, rot: 0, rotLabels: [], held: false, at: 1 })
})

test('silkFeed keeps the last FEED_KEEP lines, oldest first', () => {
  const lines = Array.from({ length: 50 }, (_, i) => ({ who: 'saprel' as const, line: `SENSE dead-code ${i}`, at: i }))
  const f = silkFeed(lines, translate)
  expect(f.lines.length).toBe(FEED_KEEP)
  expect(f.lines[0]!.at).toBe(50 - FEED_KEEP)
  expect(f.lines.at(-1)!.at).toBe(49)
})

test('a failing write, or an engine with no fs, is swallowed and say() still speaks', async () => {
  setFeedRoot('C:/repo-caterpillar')
  const { $ } = fakeEngine(true)
  expect(await say($, 'saprel', 'TASTE ROT')).toBe(true)
  const bare = { state: (fakeEngine() as { $: { state: unknown } }).$.state } as never
  expect(await say(bare, 'saprel', 'TASTE ROT')).toBe(true)
  await writeFeed(bare, 'live', { a: 1 })
  setFeedRoot(null)
})

test('writes of one file land in order: the newest body is the one left', async () => {
  setFeedRoot('C:/repo-caterpillar')
  const { $, files } = fakeEngine()
  await Promise.all([writeFeed($, 'live', { n: 1 }), writeFeed($, 'live', { n: 2 }), writeFeed($, 'live', { n: 3 })])
  expect(JSON.parse(files[LIVE]!)).toEqual({ n: 3 })
  setFeedRoot(null)
})
