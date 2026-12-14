import { expect, test } from 'claude-code/testing'

import { freshen, keptTries } from '../hooks/janitor'
import { landingsPath } from '../hooks/land'

// Saprel scanned his checkout as it was made (12-04) and never moved it: 25 commits behind, the same 82 findings,
// each tried once, so he stopped biting. freshen moves it to the user's HEAD when nothing of his is unsettled.

const WT = 'C:/repo-caterpillar'
const LIVE = 'C:/repo'

function fakeGit(o: { head?: string; own?: string; cherry?: string; dirty?: string; landings?: unknown }) {
  const runs: { cwd: string; argv: string[] }[] = []
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
  const $ = {
    fs: {
      read: async (p: string) => {
        if (p !== landingsPath(WT) || o.landings === undefined) throw new Error(`ENOENT ${p}`)
        return JSON.stringify(o.landings)
      },
    },
    process: {
      run: async (argv: string[], opt: { cwd: string }) => {
        runs.push({ cwd: opt.cwd, argv })
        const verb = argv[1]
        if (verb === 'rev-parse') return ok(opt.cwd === LIVE ? (o.head ?? 'h2') : (o.own ?? 'h1'))
        if (verb === 'cherry') return ok(o.cherry ?? '')
        if (verb === 'status') return ok(o.dirty ?? '')
        return ok()
      },
    },
  }
  const resets = () => runs.filter(r => r.argv[1] === 'reset')
  return { $: $ as never, runs, resets }
}

test('behind with nothing of his own: moves his checkout to the user HEAD', async () => {
  const g = fakeGit({ head: 'a2d604f', own: 'c60e07d' })
  expect(await freshen(g.$, WT, LIVE)).toBe('moved')
  expect(g.resets()).toEqual([{ cwd: WT, argv: ['git', 'reset', '-q', '--hard', 'a2d604f'] }])
})

test('already at HEAD: nothing to do', async () => {
  const g = fakeGit({ head: 'x', own: 'x' })
  expect(await freshen(g.$, WT, LIVE)).toBe('same')
  expect(g.resets()).toEqual([])
})

test('an own commit not on HEAD and not settled (no landing, or waiting) holds the checkout', async () => {
  const cherry = '+ 1111111aaaa\n- 2222222bbbb'
  expect(await freshen(fakeGit({ cherry }).$, WT, LIVE)).toBe('pending')
  const waiting = { rows: [{ sha: '1111111', state: 'waiting', why: 'new', at: '' }] }
  const g = fakeGit({ cherry, landings: waiting })
  expect(await freshen(g.$, WT, LIVE)).toBe('pending')
  expect(g.resets()).toEqual([])
})

test('own commits landed, refused or reverted are settled: the checkout moves', async () => {
  const cherry = '+ 1111111aaaa\n+ 3333333cccc'
  const rows = [
    { sha: '1111111', state: 'refused', why: 'red', at: '' },
    { sha: '3333333', state: 'reverted', why: 'damage', at: '' },
  ]
  expect(await freshen(fakeGit({ cherry, landings: { rows } }).$, WT, LIVE)).toBe('moved')
})

test('a dirty checkout (a bite mid-change) is never reset', async () => {
  const g = fakeGit({ dirty: 'M a.js' })
  expect(await freshen(g.$, WT, LIVE)).toBe('dirty')
  expect(g.resets()).toEqual([])
})

test('after a move only PROTECTED files stay tried; line tries point at old lines', () => {
  expect(keptTries(['a.js:3', 'FILE:b.js', 'c.ts:9'])).toEqual(['FILE:b.js'])
})
