import { expect, test } from 'claude-code/testing'

import { CHECK_SUFFIX, landingsPath, landLane, landSwallows, laneResultPath, redOf, testCommand } from '../hooks/land'
import { ledgerPath } from '../hooks/ledger'

// Plan worm-saprel-loop WS6: Saprel's swallows land on the live branch when the tests hold. Mod tests cannot touch
// git, so a scripted git stands in: the live HEAD, the check checkout's HEAD, and a test command whose result
// depends on what the check checkout holds.

const WT = 'C:/repo-caterpillar'
const LIVE = 'C:/repo'
const CHECK = `${LIVE}${CHECK_SUFFIX}`
const RED = { code: 1, out: 'FAIL x: 1 failed\nTESTALL FAIL 1 of 3: x' }
const GREEN = { code: 0, out: 'TESTALL PASS 3/3' }

function fakeGit(o: { dirty?: string; tests: (checkHead: string) => { code: number; out: string }; files?: Record<string, string> }) {
  const disk = new Map(Object.entries(o.files ?? {}))
  const runs: { cwd: string; argv: string[] }[] = []
  let live = 'base0'
  let check = ''
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
  const $ = {
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
      exists: async (p: string) => p === CHECK || p.endsWith('hub-tools/testall/testall.py'),
    },
    process: {
      run: async (argv: string[], opt: { cwd: string }) => {
        runs.push({ cwd: opt.cwd, argv })
        if (argv[0] !== 'git') return { exitCode: 0, stdout: '', stderr: '', ...((r => ({ exitCode: r.code, stdout: r.out }))(o.tests(check))) }
        const a = argv.filter(x => x !== '-c' && !x.startsWith('user.'))
        const verb = a[1]
        if (verb === 'rev-parse') return ok(opt.cwd === LIVE ? live : check)
        if (verb === 'show') return ok('a.js\n')
        if (verb === 'status') return ok(o.dirty ?? '')
        if (verb === 'checkout' && opt.cwd === CHECK) return ((check = a[a.length - 1]!), ok())
        if (verb === 'cherry-pick' && a[2] !== '--abort') return ((check = `pick(${check})`), ok())
        if (verb === 'revert' && a[2] !== '--abort') return ((check = `revert(${check})`), ok())
        if (verb === 'update-ref') {
          if (a[a.length - 1] !== live) return { exitCode: 1, stdout: '', stderr: 'moved' }
          live = a[a.length - 2]!
          return ok()
        }
        return ok()
      },
    },
  }
  return { $: $ as never, disk, runs, head: () => live }
}

const rowsAt = (disk: Map<string, string>, path: string) => (JSON.parse(disk.get(path) ?? '{"rows":[]}') as { rows: Record<string, unknown>[] }).rows
const commitAll = (runs: { cwd: string; argv: string[] }[]) => runs.filter(r => r.cwd === LIVE && r.argv.includes('commit'))

test('redOf: testall names its red suites; any other failing command is "tests"; a pass is none', () => {
  expect(redOf(1, RED.out)).toEqual(['x'])
  expect(redOf(1, 'TESTALL FAIL 2 of 9: a, b')).toEqual(['a', 'b'])
  expect(redOf(2, 'npm ERR')).toEqual(['tests'])
  expect(redOf(0, GREEN.out)).toEqual([])
})

test('another repo: .work/saprel/test.json names its test command, testall is used only where it exists, else none', async () => {
  const exists = (yes: boolean) => async (p: string) => yes && p.endsWith('hub-tools/testall/testall.py')
  const at = (files: Record<string, string>, testall: boolean) =>
    ({ fs: { read: async (p: string) => { if (!(p in files)) throw new Error(`ENOENT ${p}`); return files[p]! }, exists: exists(testall) } }) as never
  const json = `${LIVE}/.work/saprel/test.json`
  expect(await testCommand(at({ [json]: '{"argv":["npm","test"]}' }, true), LIVE)).toEqual(['npm', 'test'])
  expect((await testCommand(at({}, true), LIVE))?.slice(1)).toEqual(['-I', 'hub-tools/testall/testall.py'])
  expect(await testCommand(at({ [json]: '{"argv":[]}' }, false), LIVE)).toBeNull()
  expect(await testCommand(at({}, false), LIVE)).toBeNull()
})

test('dirty-file wait: a file the user has dirty holds the landing back, untested, and the live branch stays put', async () => {
  // The engine hands stdout back trimmed: the first line lost its leading space.
  const g = fakeGit({ dirty: 'M a.js\nMM b.js', tests: () => GREEN })
  const rows = await landSwallows(g.$, WT, ['1111111'])
  expect(rows[0]).toMatchObject({ sha: '1111111', state: 'waiting' })
  expect(rows[0]!.why).toBe('dirty in your tree: a.js, b.js')
  expect(g.head()).toBe('base0')
  expect(g.runs.some(r => r.argv[0] !== 'git')).toBe(false)
  expect(g.runs.some(r => r.argv.includes('update-ref'))).toBe(false)
})

test('test-fail no land: a commit that turns a suite red is refused and never reaches the live branch', async () => {
  const g = fakeGit({ tests: h => (h.startsWith('pick(') ? RED : GREEN) })
  const rows = await landSwallows(g.$, WT, ['1111111'])
  expect(rows[0]).toMatchObject({ state: 'refused', why: 'turns red: x' })
  expect(g.head()).toBe('base0')
  expect(g.runs.some(r => r.argv.includes('update-ref'))).toBe(false)
})

test('land: green tests move the live branch from the tested HEAD and write only its files; never commit in the live tree', async () => {
  const g = fakeGit({ tests: () => GREEN })
  const rows = await landSwallows(g.$, WT, ['1111111'])
  expect(rows[0]).toMatchObject({ state: 'landed', live: 'pick(base0)', files: ['a.js'], red: [] })
  expect(g.head()).toBe('pick(base0)')
  const ref = g.runs.find(r => r.argv.includes('update-ref'))!
  expect(ref.cwd).toBe(LIVE)
  expect(ref.argv.slice(-3)).toEqual(['HEAD', 'pick(base0)', 'base0'])
  expect(g.runs.some(r => r.cwd === LIVE && r.argv.join(' ') === 'git checkout pick(base0) -- a.js')).toBe(true)
  expect(commitAll(g.runs)).toEqual([])
  // Tests ran in the check checkout, never in the user's tree.
  expect(g.runs.filter(r => r.argv[0] !== 'git').every(r => r.cwd === CHECK)).toBe(true)
  // Saved, and the same sha is never added twice.
  expect(rowsAt(g.disk, landingsPath(WT)).length).toBe(1)
  expect((await landSwallows(g.$, WT, ['1111111'])).length).toBe(1)
})

test('a bite that ends while a landing runs is never dropped: its shas wait for that run and land after it', async () => {
  const g = fakeGit({ tests: () => GREEN })
  const running = landSwallows(g.$, WT, ['1111111'])
  await Promise.resolve() // the first run has started
  const [first, second, third] = await Promise.all([running, landSwallows(g.$, WT, ['2222222']), landSwallows(g.$, WT, ['3333333'])])
  expect(first.map(r => r.sha)).toEqual(['1111111'])
  // the two that came while the first ran share one run after it
  expect(second).toBe(third)
  expect(second.map(r => [r.sha, r.state])).toEqual([['1111111', 'landed'], ['2222222', 'landed'], ['3333333', 'landed']])
  expect(rowsAt(g.disk, landingsPath(WT)).map(r => r.sha)).toEqual(['1111111', '2222222', '3333333'])
})

test('already-red suites do not block a landing: only a suite the commit turns red does', async () => {
  const g = fakeGit({ tests: () => RED })
  const rows = await landSwallows(g.$, WT, ['1111111'])
  expect(rows[0]).toMatchObject({ state: 'landed', red: ['x'] })
})

test('revert-to-ledger: a landed commit whose revert alone turns a new red suite green is reverted, and the ledger names it saprel damage', async () => {
  // Landed earlier at green; the live HEAD has since moved (the user committed) and suite x is red there.
  const landed = { sha: '1111111', state: 'landed', why: 'landed', at: '', live: 'L1', files: ['a.js'], red: [] }
  const g = fakeGit({
    tests: h => (h.startsWith('revert(') ? GREEN : RED),
    files: { [landingsPath(WT)]: JSON.stringify({ rows: [landed], checkedHead: 'old' }) },
  })
  const rows = await landSwallows(g.$, WT, [])
  expect(rows[0]).toMatchObject({ state: 'reverted', revert: 'revert(base0)' })
  expect(g.head()).toBe('revert(base0)')
  const ledger = rowsAt(g.disk, ledgerPath(WT))
  expect(ledger).toEqual([expect.objectContaining({ kind: 'saprel damage', eaten: 'revert(base0)', origin: 'L1', file: 'a.js', text: 'turned red: x' })])
  expect(commitAll(g.runs)).toEqual([])
})

test('no damage pinned on him: a red suite his revert does not fix leaves his commit landed and the ledger empty', async () => {
  const landed = { sha: '1111111', state: 'landed', why: 'landed', at: '', live: 'L1', files: ['a.js'], red: [] }
  const g = fakeGit({ tests: () => RED, files: { [landingsPath(WT)]: JSON.stringify({ rows: [landed], checkedHead: 'old' }) } })
  const rows = await landSwallows(g.$, WT, [])
  expect(rows[0]).toMatchObject({ state: 'landed' })
  expect(g.head()).toBe('base0')
  expect(g.disk.has(ledgerPath(WT))).toBe(false)
})

// Plan lane-worms LW2: a lane bite's fix is tested by the test lane, never here, and lands only on its run's GREEN.
const testallRuns = (runs: { argv: string[] }[]) => runs.filter(r => r.argv.some(a => a.endsWith('testall.py')))

test('a lane fix is enqueued in the lane at the live HEAD and waits for that run: no tests here, the branch stays put', async () => {
  const g = fakeGit({ tests: () => GREEN })
  const rows = await landSwallows(g.$, WT, ['1111111'], { lane: true })
  expect(rows[0]).toMatchObject({ state: 'waiting', why: 'in the lane: pick(base0)', lane: { pick: 'pick(base0)', base: 'base0' } })
  const q = g.runs.find(r => r.argv.includes('enqueue'))!
  expect(q.argv.slice(-4)).toEqual(['--commit', 'pick(base0)', '--label', 'saprel lane fix 1111111'])
  expect(testallRuns(g.runs)).toEqual([])
  expect(g.head()).toBe('base0')
  // the scan's poll before the run ends: still waiting, nothing enqueued again
  const before = g.runs.length
  expect((await landLane(g.$, WT))[0]).toMatchObject({ state: 'waiting', why: 'in the lane: pick(base0)' })
  expect(g.runs.slice(before).some(r => r.argv.includes('enqueue') || r.argv.includes('cherry-pick'))).toBe(false)
  expect(g.head()).toBe('base0')
})

test('its lane run GREEN: the scan lands it from the HEAD it was picked on and writes only its files', async () => {
  const g = fakeGit({ tests: () => GREEN })
  await landSwallows(g.$, WT, ['1111111'], { lane: true })
  g.disk.set(laneResultPath(LIVE, 'pick(base0)'), JSON.stringify({ status: 'pass' }))
  const rows = await landLane(g.$, WT)
  expect(rows[0]).toMatchObject({ state: 'landed', why: 'landed, lane green', live: 'pick(base0)', files: ['a.js'] })
  expect(g.head()).toBe('pick(base0)')
  expect(rowsAt(g.disk, landingsPath(WT))[0]).toMatchObject({ state: 'landed' })
  expect(testallRuns(g.runs)).toEqual([])
  expect(commitAll(g.runs)).toEqual([])
})

test('its lane run RED: never lands, the fix is reverted and the ledger records saprel damage', async () => {
  const g = fakeGit({ tests: () => GREEN })
  await landSwallows(g.$, WT, ['1111111'], { lane: true })
  g.disk.set(laneResultPath(LIVE, 'pick(base0)'), JSON.stringify({ status: 'fail', failed: ['x'] }))
  const rows = await landLane(g.$, WT)
  expect(rows[0]).toMatchObject({ state: 'reverted', why: 'lane red, not landed: x' })
  expect(g.head()).toBe('base0')
  expect(g.runs.some(r => r.argv.includes('update-ref'))).toBe(false)
  expect(rowsAt(g.disk, ledgerPath(WT))).toEqual([
    expect.objectContaining({ kind: 'saprel damage', eaten: 'pick(base0)', origin: '1111111', file: 'a.js', text: 'lane red: x' }),
  ])
  // a later poll leaves it alone
  expect((await landLane(g.$, WT))[0]).toMatchObject({ state: 'reverted' })
})

test('an ordinary bite still lands on the tests here; landLane with no lane row waiting does nothing', async () => {
  const g = fakeGit({ tests: () => GREEN })
  expect(await landLane(g.$, WT)).toEqual([])
  await landSwallows(g.$, WT, ['1111111'])
  const before = g.runs.length
  expect((await landLane(g.$, WT))[0]).toMatchObject({ state: 'landed' })
  expect(g.runs.length).toBe(before)
})
