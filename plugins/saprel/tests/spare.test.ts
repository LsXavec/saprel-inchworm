import { atom, read, update } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { bite, EMPTY_JANITOR, settle } from '../hooks/janitor'
import { edible, learn, loadSpare, reader, shapeOf, sparePath, verdicts } from '../hooks/spare'

// Spec: docs/superpowers/specs/2026-12-04-saprel-learning.md (Seams).

const WT = 'C:/repo-caterpillar'
const SPARED = 'C:/repo/.work/saprel/spared.json'

// A gate script shaped like setup/skillforge/fixtures/replay/*/gate.js: it prints its verdict on purpose.
const GATE = [
  "'use strict';",
  "const fail = m => { console.log('GATE FAIL: ' + m); process.exit(1); };",
  "console.log('GATE PASS');",
].join('\n')

/** An engine with state and files in memory, an agent recorder, and `git grep` answering `hits`. */
function fakeEngine(files: Record<string, string> = {}, hits = '') {
  const kept = new Map<string, { value: unknown; version: number }>()
  const disk = new Map(Object.entries(files))
  const spawns: { prompt?: string }[] = []
  const toasts: string[] = []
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
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    agent: { spawn: async (r: { prompt?: string }) => (spawns.push(r), { agentId: `a${spawns.length}`, model: 'sonnet' }) },
    process: {
      run: async (argv: string[]) => {
        const isLog = argv.includes('grep') && argv.some(a => a.includes('console'))
        return { exitCode: isLog && hits ? 0 : 1, stdout: isLog ? hits : '', stderr: '' }
      },
    },
    session: { info: async () => ({ state: { status: 'idle' } }) },
    ui: { status: () => undefined, log: () => undefined, toast: (t: string) => void toasts.push(t) },
  }
  return { $: $ as never, disk, spawns, toasts }
}

const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })
const RESTING = { ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT }
const f = (where: string, text: string, kind = 'debug leftover') => ({ kind, where, text, why: 'w' }) as never

test('the spared file lives in the main repo under .work/saprel, whatever the worktree', () => {
  expect(sparePath(WT)).toBe(SPARED)
  expect(sparePath('C:/repo')).toBe(SPARED)
})

test('verdicts: each SNIFF block maps to its SWALLOW or SLEEP, in order', () => {
  const lines = ['SNIFF debug leftover a.js:5', 'TASTE NOROT INTENDED', 'SLEEP INTENDED', 'SNIFF dead code a.js:9', 'BITE a.js:9 -1 +0', 'CHECK PASS', 'SWALLOW abc1234', 'SLEEP DOC']
  expect(verdicts(lines)).toEqual([
    { where: 'a.js:5', end: 'SLEEP', code: 'INTENDED' },
    { where: 'a.js:9', end: 'SWALLOW', code: '' },
  ])
})

test('learn keeps only "not rot" sleeps, by file + text, once; the file reads back; a broken file reads empty', async () => {
  const { $, disk } = fakeEngine()
  const meal = [f('a.js:5', "console.log('GATE PASS')"), f('a.js:9', 'debugger;'), f('a.js:12', 'console.log(x)')]
  const lines = ['SNIFF debug leftover a.js:5', 'SLEEP INTENDED', 'SNIFF debug leftover a.js:9', 'SWALLOW abc1234', 'SNIFF debug leftover a.js:12', 'SLEEP UNSURE']
  expect((await learn($, WT, meal, lines)).map(s => s.text)).toEqual(["console.log('GATE PASS')"])
  expect(await learn($, WT, meal, lines)).toEqual([]) // already spared
  expect((await loadSpare($, WT)).spared.map(s => [s.file, s.code])).toEqual([['a.js', 'INTENDED']])
  disk.set(SPARED, '{ not json')
  expect(await loadSpare($, WT)).toEqual({ spared: [], rules: [] })
})

test('edible drops a spared line even after it moved, and keeps everything else', async () => {
  const { $ } = fakeEngine()
  const spare = { spared: [{ file: 'a.js', text: "console.log('hi')", kind: 'debug leftover' as const, code: 'INTENDED', at: '' }], rules: [] }
  const out = await edible([f('a.js:40', "console.log('hi')"), f('b.js:1', "console.log('hi')"), f('a.js:2', 'debugger;')], spare, reader($, WT))
  expect(out.map((x: { where: string }) => x.where)).toEqual(['b.js:1', 'a.js:2'])
})

test('the free check: a literal console.log in a command-line script is intended; a variable dump or a module log is not', async () => {
  const { $ } = fakeEngine({ [`${WT}/g/gate.js`]: GATE, [`${WT}/src/lib.js`]: "export const a = 1\nconsole.log('hi')" })
  const found = [
    f('g/gate.js:2', "const fail = m => { console.log('GATE FAIL: ' + m); process.exit(1); };"),
    f('g/gate.js:3', "console.log('GATE PASS');"),
    f('g/gate.js:9', 'console.log(x)'),
    f('g/gate.js:10', 'debugger;'),
    f('src/lib.js:2', "console.log('hi')"),
  ]
  const out = await edible(found, { spared: [], rules: [] }, reader($, WT))
  expect(out.map((x: { where: string }) => x.where)).toEqual(['g/gate.js:9', 'g/gate.js:10', 'src/lib.js:2'])
})

test('a bite never spawns for a spared line: the wormhole and the bite see the same rot', async () => {
  const spare = { spared: [{ file: 'src/a.ts', text: 'console.log("x")', kind: 'debug leftover', code: 'INTENDED', at: '' }] }
  const { $, spawns } = fakeEngine({ [SPARED]: JSON.stringify(spare) }, 'src/a.ts:30:console.log("x")')
  await update($, janitor, () => RESTING)
  expect(await bite($)).toBe('No code rot found.')
  expect(spawns.length).toBe(0)
  expect((await read($, janitor)).rot).toEqual([])
})

test('rot he cannot eat is never called "no code rot": the reply counts it and says why', async () => {
  const { $, spawns } = fakeEngine({}, 'src/a.ts:30:console.log("x")')
  await update($, janitor, () => ({ ...RESTING, tried: ['src/a.ts:30'] }))
  const said = await bite($)
  expect(said).not.toBe('No code rot found.')
  expect(said).toMatch(/^Nothing to eat: 1 rot found, 1 already tried/)
  expect(spawns.length).toBe(0)
})

test('a gate script\'s PASS/FAIL prints cost no bite', async () => {
  const { $, spawns } = fakeEngine({ [`${WT}/g/gate.js`]: GATE }, "g/gate.js:2:const fail = m => { console.log('GATE FAIL: ' + m); process.exit(1); };\ng/gate.js:3:console.log('GATE PASS');")
  await update($, janitor, () => RESTING)
  expect(await bite($)).toBe('No code rot found.')
  expect(spawns.length).toBe(0)
})

test('a finished bite remembers its "not rot" verdicts: the same line is never bitten again', async () => {
  const { $, spawns, disk } = fakeEngine({}, 'src/a.ts:3:console.log("x")\nsrc/a.ts:7:console.log(y)')
  await update($, janitor, () => RESTING)
  expect(await bite($)).toMatch(/^Biting src\/a\.ts: 2 rot/)
  const report = ['SNIFF debug leftover src/a.ts:3', 'TASTE NOROT INTENDED', 'SLEEP INTENDED', 'SNIFF debug leftover src/a.ts:7', 'SLEEP UNSURE'].join('\n')
  await settle($, { agentId: 'a1', text: report, status: 'completed' })
  expect(JSON.parse(disk.get(SPARED)!).spared.map((s: { text: string }) => s.text)).toEqual(['console.log("x")'])
  // A fresh session (tried forgotten) with the line moved: only the unsure one comes back.
  await update($, janitor, () => RESTING)
  const hits = 'src/a.ts:4:console.log("x")\nsrc/a.ts:8:console.log(y)'
  ;($ as unknown as { process: { run: unknown } }).process.run = async (argv: string[]) =>
    ({ exitCode: argv.includes('grep') && argv.some(a => a.includes('console')) ? 0 : 1, stdout: argv.some(a => a.includes('console')) ? hits : '', stderr: '' })
  expect(await bite($)).toMatch(/^Biting src\/a\.ts: 1 rot\n {2}src\/a\.ts:8 /)
  expect(spawns.length).toBeGreaterThanOrEqual(2)
})

test('a line\'s shape runs from the rot\'s own token to the first word of its first literal', () => {
  expect(shapeOf('debug leftover', "const fail = m => { console.log('GATE FAIL: ' + m); process.exit(1); };")).toBe("console.log('GATE")
  expect(shapeOf('debug leftover', 'console.log("GATE PASS");')).toBe("console.log('GATE")
  expect(shapeOf('debug leftover', 'console.log(x1)')).toBe('console.log(x0)')
  expect(shapeOf('debug leftover', 'debugger;')).toBe('debugger;')
})

test('one shape spared in 2 files becomes a rule: a third file\'s line costs no bite, other shapes still do', async () => {
  const { $, disk } = fakeEngine()
  const sleep = (where: string) => [`SNIFF debug leftover ${where}`, 'SLEEP INTENDED']
  await learn($, WT, [f('a/gate.js:3', "console.log('GATE PASS');")], sleep('a/gate.js:3'))
  expect((await loadSpare($, WT)).rules).toEqual([]) // one file is not a rule yet
  await learn($, WT, [f('b/gate.js:5', "x => { console.log('GATE FAIL: ' + m) }")], sleep('b/gate.js:5'))
  const s = await loadSpare($, WT)
  expect(s.rules.map(r => [r.kind, r.shape, r.from.length, r.veto])).toEqual([['debug leftover', "console.log('GATE", 2, false]])
  const found = [f('c/gate.js:3', "console.log('GATE PASS');"), f('c/gate.js:4', 'console.log(result)'), f('c/lib.js:1', "console.log('hello')")]
  const left = await edible(found, s, reader($, WT))
  expect(left.map((x: { where: string }) => x.where)).toEqual(['c/gate.js:4', 'c/lib.js:1'])
  // The user vetoes it in the plain file: it stops applying, and a new spare never learns it back.
  s.rules[0]!.veto = true
  disk.set(SPARED, JSON.stringify(s))
  expect((await edible(found, await loadSpare($, WT), reader($, WT))).length).toBe(3)
  await learn($, WT, [f('d/gate.js:2', "console.log('GATE PASS');")], sleep('d/gate.js:2'))
  const after = await loadSpare($, WT)
  expect(after.rules.length).toBe(1)
  expect(after.rules[0]?.veto).toBe(true)
  expect((await edible(found, after, reader($, WT))).length).toBe(3)
})

// SL3 review fixes.

test('a literal with no word in front keeps the whole line as its shape: a formatted dump is not a status line', () => {
  expect(shapeOf('debug leftover', "console.log('  ' + r)")).toBe("console.log(' ' + r)") // spaces fold to one
  expect(shapeOf('debug leftover', 'console.log(`${name}: ${n}`)')).toBe("console.log('${name}: ${n}')")
  expect(shapeOf('debug leftover', 'console.log(`state=${s}`)')).toBe("console.log('state")
})

test('learn refuses a spared file that will not parse: the ledger and the vetoes are never overwritten', async () => {
  const { $, disk } = fakeEngine({ [SPARED]: '{ "spared": [], "rules": [{"veto": true},] }' })
  const lines = ['SNIFF debug leftover a.js:5', 'SLEEP INTENDED']
  await expect(learn($, WT, [f('a.js:5', "console.log('hi')")], lines)).rejects.toThrow()
  expect(disk.get(SPARED)).toBe('{ "spared": [], "rules": [{"veto": true},] }')
})

test('verdicts in meal order win over a moved line number: a SLEEP never spares the swallowed rot', async () => {
  const { $ } = fakeEngine()
  const meal = [f('a.js:10', 'console.log(x)'), f('a.js:11', "console.log('Done')")]
  const lines = ['SNIFF debug leftover a.js:10', 'SWALLOW abc1234', 'SNIFF debug leftover a.js:10', 'SLEEP INTENDED']
  expect((await learn($, WT, meal, lines)).map(s => s.text)).toEqual(["console.log('Done')"])
})

test('PROTECTED is about a file, so it never makes a rule; a hand rule without from does not break learning', async () => {
  const { $, disk } = fakeEngine()
  const prot = (where: string) => [`SNIFF debug leftover ${where}`, 'SLEEP PROTECTED']
  await learn($, WT, [f('fx/a.js:1', 'debugger;')], prot('fx/a.js:1'))
  await learn($, WT, [f('fx/b.js:1', 'debugger;')], prot('fx/b.js:1'))
  expect((await loadSpare($, WT)).rules).toEqual([])
  disk.set(SPARED, JSON.stringify({ spared: [], rules: [{ kind: 'debug leftover', shape: "console.log('GATE", veto: false }] }))
  const sleep = (where: string) => [`SNIFF debug leftover ${where}`, 'SLEEP INTENDED']
  await learn($, WT, [f('a/g.js:1', "console.log('GATE PASS')")], sleep('a/g.js:1'))
  await learn($, WT, [f('b/g.js:1', "console.log('GATE PASS')")], sleep('b/g.js:1'))
  const s = await loadSpare($, WT)
  expect(s.spared.length).toBe(2)
  expect(s.rules[0]?.from).toEqual(['a/g.js', 'b/g.js'])
})

test('the spared file is written even when .work/saprel does not exist yet', async () => {
  const { $, disk } = fakeEngine()
  let made = false
  const e = $ as unknown as { fs: { write: unknown }; process: { run: unknown } }
  e.fs.write = async (p: string, d: string) => {
    if (!made) throw new Error(`ENOENT ${p}`)
    disk.set(p, d)
  }
  e.process.run = async (argv: string[]) => {
    if (argv[0] === 'node' && argv.includes('C:/repo/.work/saprel')) made = true
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  await learn($, WT, [f('a.js:5', "console.log('hi')")], ['SNIFF debug leftover a.js:5', 'SLEEP INTENDED'])
  expect(JSON.parse(disk.get(SPARED)!).spared.length).toBe(1)
})

test('a ruff finding carries its source line, not the message: one spare never hides the whole category', async () => {
  const src = 'import os\n# x = 1\nimport sys\n'
  const { $ } = fakeEngine({ [`${WT}/pkg/m.py`]: src })
  ;($ as unknown as { process: { run: unknown } }).process.run = async (argv: string[]) => {
    if (argv.includes('ls-files')) return { exitCode: 0, stdout: argv.includes('*.py') ? 'pkg/m.py' : '', stderr: '' }
    if (argv[0] === 'ruff' && argv.includes('--version')) return { exitCode: 0, stdout: 'ruff 0.6', stderr: '' }
    if (argv[0] === 'ruff') return { exitCode: 1, stdout: 'pkg\\m.py:1:8: F401 `os` imported but unused\npkg\\m.py:2:1: ERA001 Found commented-out code', stderr: '' }
    return { exitCode: 1, stdout: '', stderr: '' }
  }
  await update($, janitor, () => RESTING)
  await bite($)
  const rot = (await read($, janitor)).meal as { where: string; text: string; why: string }[]
  expect(rot.map(r => [r.where, r.text])).toEqual([['pkg/m.py:1', 'import os'], ['pkg/m.py:2', '# x = 1']])
  expect(rot[0]?.why).toMatch(/F401.*`os` imported but unused/)
})
