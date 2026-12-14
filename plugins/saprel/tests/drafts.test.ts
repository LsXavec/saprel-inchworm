import { atom, read } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import {
  addRule, addSeen, addSessions, autoTrial, DRAFT_BRANCH, judgeFlags, JUDGE_AFTER, NOISE_AFTER, readDrafts, removeRule, rotRates, rotSessions, ruleLine,
  runTrial, shipDraft, shipVerdict, SKILL_REL, TREE_REL, TRIAL_OUT_REL, TRIAL_REL, TRUE_AFTER, VERSION_REL,
} from '../hooks/drafts'
import { FLAG_NOW, inchwormCommand, inWormTree, measure, startInchworm } from '../hooks/inchworm'
import type { LedgerRow } from '../hooks/ledger'
import { ledgerPath } from '../hooks/ledger'
import { EMPTY_SILK, parseSilk, say, translate } from '../hooks/silk'

// The drafts branch seam (spec "Seams (evolve)"): writeDraft() is the only writer of worm-drafts;
// git runs only in the worm worktree; one open draft; a draft is the shipped SKILL.md plus exactly one line.

const TOP = 'C:/repo'
const WT = `${TOP}/${TREE_REL}`
const SKILL = `${TOP}/${SKILL_REL}`
const MAIN_HEAD = '1'.repeat(40)
// Shipped SKILL.md (CRLF, as git checks it out here). shell-read's move is already a rule; gate-pipe's is not.
const SHIPPED = [
  '# lsx-workflow',
  '',
  '## 5. Habits that keep it cheap',
  '',
  '- Read them, several in one message.',
  '',
  '## 6. Open user decisions',
  '',
  '- 2026-10-23: hand off automatically.',
  '',
].join('\r\n')
// flag-now's window starts at `since`; NOW is filled in when the fake runs it (a fresh window each measure), and
// SESSION with the fake's current session (its transcript `<session>.jsonl`).
const NOW = '{NOW}'
const SESSION = '{SESSION}'
const flagNow = (flags: [string, string][], since = NOW) =>
  [
    `flag-now: ${SESSION}.jsonl, 40 steps since ${since}, ${flags.length} flags`,
    ...flags.flatMap(([id, move]) => [`  [fam/warn] ${id}: text of ${id}`, `     move: ${move}`]),
  ].join('\n')
const BOTH = flagNow([
  ['shell-read', 'Read them, several in one message'],
  ['gate-pipe', 'run it   through rundigest'],
])
const GATE_LINE = '- run it through rundigest (inchworm: gate-pipe)'
const VERSION = `${TOP}/${VERSION_REL}`
const VERSION_JSON = '﻿{\r\n    "skill":  "lsx-workflow",\r\n    "version":  50,\r\n    "changes":  [ { "version": 50, "at": "x", "note": "SE10" } ]\r\n}'

const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })

// The rot ledger (ledger.ts): one row per line Saprel ate, traced to the session that wrote it and its flags.
const LEDGER = ledgerPath(TOP)
const row = (session: string | null, flags: string[], kind: LedgerRow['kind'] = 'dead code'): LedgerRow =>
  ({ file: 'a.ts', text: `x ${session} ${flags.join(' ')}`, kind, eaten: 'e1', origin: 'o1', at: 'x', from: 'bite', session, flags })
// gate-pipe and shell-read preceded rot in 2 sessions: both true.
const ROT = [row('r1', ['gate-pipe', 'shell-read']), row('r2', ['gate-pipe', 'shell-read'])]

type Call = { cwd: string; argv: string }

/** State and files in memory; git and flag-now scripted; the worm tree exists once `worktree add` made it. */
function fakeRepo(opts: { treeIsPlainFolder?: boolean; rows?: LedgerRow[] } = {}) {
  const kept = new Map<string, { value: unknown; version: number }>()
  const files = new Map<string, string>([[SKILL, SHIPPED], [VERSION, VERSION_JSON]])
  if (opts.rows) files.set(LEDGER, JSON.stringify({ rows: opts.rows }))
  const writes: string[] = []
  const calls: Call[] = []
  // committed: SKILL.md at the main tree's HEAD, what `reset --hard` checks out in the worm tree.
  const world = { out: BOTH, session: 'a', made: false, commits: 0, head: '', spawned: 0, committed: SHIPPED, commitArgv: [] as string[], draftText: '',
    past: [] as string[], pastNames: [] as string[], pastArgv: [] as string[],
    // worm-trial.js: what it prints and exits with, and the out.json it writes (null: writes none).
    trial: { answer: { exitCode: 0, stdout: '', stderr: '' }, file: null as string | null, argv: [] as string[], runs: 0 } }
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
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
        const t = files.get(p)
        if (t === undefined) throw new Error(`ENOENT ${p}`)
        return t
      },
      write: async (p: string, data: string) => void (writes.push(p), files.set(p, data)),
      exists: async (p: string) => files.has(p) || (p === WT && (world.made || !!opts.treeIsPlainFolder)),
    },
    agent: { spawn: async () => (world.spawned++, { agentId: 'a1', model: 'sonnet' }) },
    process: {
      run: async (argv: string[], init: { cwd: string }) => {
        const a = argv.join(' ')
        calls.push({ cwd: init.cwd, argv: a })
        if (argv[0] === 'node' && argv[1]!.endsWith('worm-trial.js')) {
          world.trial.argv = argv
          world.trial.runs++
          if (world.trial.file !== null) files.set(argv[4]!, world.trial.file)
          return world.trial.answer
        }
        if (argv[0] === 'node' && argv[1]!.endsWith('past-flags.js')) {
          world.pastArgv = argv
          return ok(JSON.stringify(world.past.map((out, i) => ({ file: `${world.pastNames[i] ?? `s${i}`}.jsonl`, out }))))
        }
        if (argv[0] === 'node') return ok(world.out.replace(NOW, new Date().toISOString()).replace(SESSION, world.session))
        const git = argv.slice(1).filter((x, i, all) => all[i - 1] !== '-c' && x !== '-c').join(' ')
        if (git === 'rev-parse --show-toplevel') return ok(TOP)
        if (git === 'rev-parse --show-toplevel --abbrev-ref HEAD') {
          if (init.cwd !== WT) throw new Error('unexpected')
          if (world.made) return ok(`${WT}\n${DRAFT_BRANCH}`)
          // A plain folder at the tree path answers the main repo, never the tree.
          if (opts.treeIsPlainFolder) return ok(`${TOP}\ninchworm`)
          throw new Error(`cwd ${WT} does not exist`)
        }
        if (git === `rev-parse --verify --quiet refs/heads/${DRAFT_BRANCH}`) return { exitCode: 1, stdout: '', stderr: '' }
        if (git === `worktree add -b ${DRAFT_BRANCH} ${WT} HEAD`) return (world.made = true), ok()
        if (git === 'worktree list --porcelain')
          return ok(`worktree ${TOP}\nHEAD ${MAIN_HEAD}\nbranch refs/heads/inchworm\n\nworktree ${WT}\nHEAD ${'2'.repeat(40)}\nbranch refs/heads/${DRAFT_BRANCH}\n`)
        if (git === `reset --hard ${MAIN_HEAD}`) return files.set(`${WT}/${SKILL_REL}`, world.committed), ok()
        if (git === `add -- ${SKILL_REL}`) return ok()
        if (git.startsWith('commit -m ')) {
          world.draftText = files.get(`${WT}/${SKILL_REL}`) ?? ''
          world.commitArgv = argv
          world.commits++
          world.head = `c${world.commits}`.padEnd(40, '0')
          return ok()
        }
        if (git === 'rev-parse HEAD') return ok(world.head)
        if (git === `rev-parse HEAD:${SKILL_REL}`) return ok('b'.repeat(40))
        // The worm tree's SKILL.md hashes to the draft blob while it holds the bytes the draft committed.
        if (git === `hash-object -- ${SKILL_REL}` && init.cwd === WT)
          return ok(files.get(`${WT}/${SKILL_REL}`) === world.draftText ? 'b'.repeat(40) : 'd'.repeat(40))
        return { exitCode: 1, stdout: '', stderr: `unscripted git ${git}` }
      },
    },
    clock: { after: () => undefined, every: () => undefined },
    ui: { status: () => undefined, log: () => undefined, toast: () => undefined },
  }
  /** The user commits `text` as SKILL.md on the main tree. */
  const ship = (text: string) => {
    files.set(SKILL, text)
    world.committed = text
  }
  return { $: $ as never, calls, files, writes, world, ship }
}
const said = async ($: never) => (await read($, silk)).lines.map(l => l.line)
const gitCalls = (calls: Call[]) => calls.filter(c => c.argv.startsWith('git '))
const lines = (t: string) => t.split('\r\n')

test('a flag that preceded rot in 2 sessions becomes one draft: the shipped SKILL.md plus exactly one line, committed in the worm tree', async () => {
  // Rot in one session only: open, no draft, and the only git is finding the repo's top.
  const one = fakeRepo({ rows: [ROT[0]!] })
  await measure(one.$, TOP)
  expect(gitCalls(one.calls).map(c => c.argv)).toEqual(['git rev-parse --show-toplevel'])
  expect(await said(one.$)).not.toContain('DRAFT gate-pipe')
  expect((await readDrafts(one.$)).judged?.['gate-pipe']).toEqual({ verdict: 'open', rot: 1, seen: 1 })

  const { $, files, writes, world } = fakeRepo({ rows: ROT })
  await measure($, TOP)
  expect(await said($)).toContain('DRAFT gate-pipe')
  expect((await readDrafts($)).judged?.['gate-pipe']).toEqual({ verdict: 'true', rot: TRUE_AFTER, seen: 1 })
  expect(world.commits).toBe(1)
  // Only the worm tree's SKILL.md is written; the shipped one is untouched.
  expect(writes).toEqual([`${WT}/${SKILL_REL}`])
  expect(files.get(SKILL)).toBe(SHIPPED)
  const draft = files.get(`${WT}/${SKILL_REL}`)!
  expect(lines(draft).length).toBe(lines(SHIPPED).length + 1)
  expect(lines(draft).filter(l => l !== GATE_LINE).join('\r\n')).toBe(SHIPPED)
  // The line ends the habits section, before the blank line and section 6.
  const at = lines(draft).indexOf(GATE_LINE)
  expect(lines(draft)[at - 1]).toBe('- Read them, several in one message.')
  expect(lines(draft)[at + 2]).toBe('## 6. Open user decisions')
  // shell-read's move is already a rule: not drafted.
  expect(await said($)).not.toContain('DRAFT shell-read')

  const d = await readDrafts($)
  expect(d.open?.flag).toBe('gate-pipe')
  expect(d.open?.line).toBe(GATE_LINE)
  expect(d.open?.sha).toBe(world.head)
  expect(d.open?.hash).toBe('b'.repeat(40))
  expect(d.tree).toBe(WT)
  expect(world.spawned).toBe(0)
})

test('git runs only in the worm tree: outside it only reads and the one worktree add', async () => {
  const { $, calls } = fakeRepo({ rows: ROT })
  await measure($, TOP)
  await measure($, TOP)
  const outside = gitCalls(calls).filter(c => c.cwd !== WT)
  for (const c of outside)
    expect(
      [
        'git rev-parse --show-toplevel',
        `git rev-parse --verify --quiet refs/heads/${DRAFT_BRANCH}`,
        `git worktree add -b ${DRAFT_BRANCH} ${WT} HEAD`,
      ].includes(c.argv),
    ).toBe(true)
  // Every change to a checkout (reset, add, commit) happens in the worm tree.
  const changes = gitCalls(calls).filter(c => / (reset|add --|commit|checkout|merge|push) /.test(` ${c.argv.replace(/^git /, '')} `))
  expect(changes.length).toBe(3)
  for (const c of changes) expect(c.cwd).toBe(WT)
})

test('one open draft at a time, and no line is drafted twice', async () => {
  const { $, world, ship } = fakeRepo({ rows: [...ROT, row('r3', ['explore']), row('r4', ['explore'])] })
  await measure($, TOP)
  expect(world.commits).toBe(1)
  // Another true flag shows while gate-pipe's draft is open: nothing new.
  world.out = flagNow([
    ['gate-pipe', 'run it through rundigest'],
    ['explore', 'Grep -n first'],
  ])
  await measure($, TOP)
  await measure($, TOP)
  expect(world.commits).toBe(1)
  expect((await said($)).filter(l => l.startsWith('DRAFT')).length).toBe(1)

  // The draft ships (its line is in the shipped SKILL.md): it closes, and the next flag is drafted.
  ship(addRule(SHIPPED, GATE_LINE))
  await measure($, TOP)
  expect((await readDrafts($)).open?.flag).toBe('explore')
  expect(world.commits).toBe(2)

  // explore's draft ships, and the user takes gate-pipe's line back out: gate-pipe is not drafted again.
  ship(addRule(SHIPPED, ruleLine({ fam: 'f', level: 'warn', id: 'explore', text: '', move: 'Grep -n first' })))
  world.out = flagNow([['gate-pipe', 'run it through rundigest']])
  await measure($, TOP)
  await measure($, TOP)
  expect(world.commits).toBe(2)
  expect((await said($)).filter(l => l.startsWith('DRAFT'))).toEqual(['DRAFT gate-pipe', 'DRAFT explore'])
})

test('rot counts by session: 2 rows from one session, Saprel\'s own damage, or a row with no session never make a flag true', async () => {
  const rows = [
    row('r1', ['gate-pipe']), row('r1', ['gate-pipe']), // one session, twice
    row('r2', ['gate-pipe'], 'saprel damage'), row('r3', ['gate-pipe'], 'saprel damage'), // his own damage
    row(null, ['gate-pipe']), // no session known
    { ...row('r4', ['gate-pipe']), session: undefined, flags: undefined }, // not traced yet: no session, no flags
  ]
  expect(rotSessions(rows)).toEqual({ 'gate-pipe': ['r1'] })
  const { $, world } = fakeRepo({ rows })
  await measure($, TOP)
  expect(world.commits).toBe(0)
  expect((await readDrafts($)).judged?.['gate-pipe']).toEqual({ verdict: 'open', rot: 1, seen: 1 })
  // A second session of real rot makes it true, and it drafts.
  const two = fakeRepo({ rows: [...rows, row('r5', ['gate-pipe'])] })
  await measure(two.$, TOP)
  expect(two.world.commits).toBe(1)
})

test('a flag seen in NOISE_AFTER sessions, never followed by rot, is noise: its FLAG line is no longer said', async () => {
  const { $, world } = fakeRepo({ rows: ROT })
  const flagLines = async () => (await said($)).filter(l => l === 'FLAG sed warn').length
  for (let i = 1; i <= NOISE_AFTER; i++) {
    world.session = `s${i}`
    world.out = flagNow([['sed', 'use the Edit tool']])
    await measure($, TOP)
    expect(await flagLines()).toBe(i) // said while it is still open
    world.out = flagNow([]) // a measure without it, so the next one says it anew
    await measure($, TOP)
  }
  expect((await readDrafts($)).judged?.sed).toEqual({ verdict: 'noise', rot: 0, seen: NOISE_AFTER })
  world.session = 's6'
  world.out = flagNow([['sed', 'use the Edit tool']])
  await measure($, TOP)
  expect(await flagLines()).toBe(NOISE_AFTER)
  // Noise is judged afresh: rot after it makes it open again; seen fewer than NOISE_AFTER times it is still open.
  expect(judgeFlags({ sed: ['r9'] }, { sed: ['s1', 's2', 's3', 's4', 's5'] }).sed).toEqual({ verdict: 'open', rot: 1, seen: 5 })
  expect(judgeFlags({}, { sed: ['s1', 's2', 's3', 's4'] }).sed?.verdict).toBe('open')
})

test('a tree path that holds something else: no worktree, no reset, nothing written', async () => {
  const { $, calls, writes, world } = fakeRepo({ treeIsPlainFolder: true, rows: ROT })
  await measure($, TOP)
  await measure($, TOP)
  expect(world.commits).toBe(0)
  expect(writes).toEqual([])
  expect(gitCalls(calls).some(c => /worktree add|reset|commit/.test(c.argv))).toBe(false)
  expect((await readDrafts($)).note).toMatch(/not its worktree/)
  expect(await said($)).not.toContain('DRAFT gate-pipe')
})

test('a draft is the shipped text plus one line, byte for byte: mixed line endings and a missing last newline are kept', () => {
  const mixed = '# s\r\n\n## 5. Habits\r\n- a\n\r\n## 6. Open\n- d'
  const out = addRule(mixed, '- new')
  expect(out.replace('- new\n', '')).toBe(mixed)
  expect(out.split(/\r?\n/).indexOf('- new')).toBe(out.split(/\r?\n/).indexOf('- a') + 1)
  // No section 6 and no last newline: the line goes last, after a line ending of its own.
  const tail = '# s\r\n- a\r\n- b'
  expect(addRule(tail, '- new')).toBe('# s\r\n- a\r\n- b\r\n- new')
  expect(addRule('# s\n- a\n\n', '- new')).toBe('# s\n- a\n- new\n\n')
})

test('a main tree whose SKILL.md is not the committed one: no draft, a note says why', async () => {
  const { $, files, world } = fakeRepo({ rows: ROT })
  files.set(SKILL, `${SHIPPED}- an edit not yet committed\r\n`)
  await measure($, TOP)
  expect(world.commits).toBe(0)
  expect((await readDrafts($)).open).toBe(null)
  expect((await readDrafts($)).note).toMatch(/differs/)
  expect(await said($)).not.toContain('DRAFT gate-pipe')
})

test('a shipped open draft closes even when no flag is ready', async () => {
  const { $, world, ship } = fakeRepo({ rows: ROT })
  await measure($, TOP)
  expect((await readDrafts($)).open?.flag).toBe('gate-pipe')
  ship(addRule(SHIPPED, GATE_LINE))
  world.out = flagNow([])
  await measure($, TOP)
  expect((await readDrafts($)).open).toBe(null)
  expect((await readDrafts($)).note).toBe('gate-pipe shipped')
})

test('the same session measured again is seen once; a measure with no session name is not seen', async () => {
  const { $, world } = fakeRepo()
  world.out = flagNow([['gate-pipe', 'run it through rundigest']])
  await measure($, TOP)
  await measure($, TOP)
  expect((await readDrafts($)).seen).toEqual({ 'gate-pipe': ['a'] })
  world.session = '' // flag-now named no transcript
  await measure($, TOP)
  expect((await readDrafts($)).seen).toEqual({ 'gate-pipe': ['a'] })
  world.session = 'b'
  await measure($, TOP)
  expect((await readDrafts($)).seen).toEqual({ 'gate-pipe': ['a', 'b'] })
  // Kept up to NOISE_AFTER sessions per flag: enough to judge noise, no more.
  const many = Array.from({ length: NOISE_AFTER + 3 }, (_, i) => ({ session: `s${i}`, flags: [{ fam: 'f', level: 'warn', id: 'x', text: '' }] }))
  expect(many.reduce(addSeen, {}).x?.length).toBe(NOISE_AFTER)
})

test('two measures at once never draft twice, and the draft commit never asks to sign', async () => {
  const { $, world } = fakeRepo({ rows: ROT })
  await Promise.all([measure($, TOP), measure($, TOP)])
  expect(world.commits).toBe(1)
  expect((await said($)).filter(l => l.startsWith('DRAFT')).length).toBe(1)
  expect(world.commitArgv.join(' ')).toContain('-c commit.gpgsign=false')
})

test('DRAFT is Silk in the inchworm voice only, with an English translation', async () => {
  expect(parseSilk('DRAFT gate-pipe')?.who).toBe('inchworm')
  expect(translate('DRAFT gate-pipe')).toMatch(/drafted one skill rule for gate-pipe/)
  const { $ } = fakeRepo()
  expect(await say($, 'saprel', 'DRAFT gate-pipe')).toBe(false)
  expect(await say($, 'inchworm', 'DRAFT gate-pipe')).toBe(true)
})

test('a measure with no true flag runs flag-now and finds the repo\'s top, nothing else', async () => {
  const { $, calls } = fakeRepo()
  await measure($, TOP)
  expect(calls.map(c => c.argv)).toEqual([`node ${FLAG_NOW} ${TOP}`, 'git rev-parse --show-toplevel'])
})

// The trial verdict seam: the verdict is worm-trial.js's line (Forge decide()); the mod never judges, and a verdict
// counts only for the draft hash the trial measured.
const DRAFT_HASH = 'b'.repeat(40)
const OUT = `${TOP}/${TRIAL_OUT_REL}/${DRAFT_HASH}.json`
const SKILL_DIR = '.claude/skills/lsx-workflow'
async function drafted() {
  const r = fakeRepo({ rows: ROT })
  await measure(r.$, TOP)
  expect((await readDrafts(r.$)).open?.hash).toBe(DRAFT_HASH)
  return r
}
const verdict = (ship: boolean) => ({ exitCode: 0, stdout: `TRIAL ship=${ship} savings ${ship ? '25.0' : '0.0'} % passes 18/18\n  draft x\n`, stderr: '' })

test('a trial runs worm-trial.js on the shipped skill and the worm tree draft, and keeps its verdict under the draft hash', async () => {
  const { $, world, writes } = await drafted()
  world.trial.answer = verdict(true)
  world.trial.file = JSON.stringify({ draft: { hash: DRAFT_HASH } })
  const before = writes.length
  expect(await runTrial($, TOP)).toBe('TRIAL ship=true savings 25.0 % passes 18/18')
  expect(world.trial.argv).toEqual(['node', `${TOP}/${TRIAL_REL}`, `${TOP}/${SKILL_DIR}`, `${WT}/${SKILL_DIR}`, OUT, '--flag', 'gate-pipe'])
  const t = (await readDrafts($)).trial!
  expect([t.flag, t.hash, t.ship, t.line]).toEqual(['gate-pipe', DRAFT_HASH, true, 'TRIAL ship=true savings 25.0 % passes 18/18'])
  expect(await said($)).toContain('TRIAL gate-pipe SHIP')
  // The mod writes no file of its own for a trial.
  expect(writes.length).toBe(before)
})

test('the verdict is the line\'s: ship=false says NOSHIP', async () => {
  const { $, world } = await drafted()
  world.trial.answer = verdict(false)
  world.trial.file = JSON.stringify({ draft: { hash: DRAFT_HASH } })
  await runTrial($, TOP)
  expect((await readDrafts($)).trial?.ship).toBe(false)
  expect(await said($)).toContain('TRIAL gate-pipe NOSHIP')
})

test('a sized trial\'s early stop is a NOSHIP verdict: it keeps the line and closes the draft', async () => {
  const { $, world } = await drafted()
  const line = 'TRIAL ship=false stopped at 4/18 runs: stopped after 4 runs: calls can fall at most 0.0 %, the bar is 10 %'
  world.trial.answer = { exitCode: 0, stdout: `${line}\n  draft x\n`, stderr: '' }
  world.trial.file = JSON.stringify({ draft: { hash: DRAFT_HASH } })
  expect(await runTrial($, TOP)).toBe(line)
  const d = await readDrafts($)
  expect([d.trial?.ship, d.trial?.line, d.open ?? null]).toEqual([false, line, null])
  expect(await said($)).toContain('TRIAL gate-pipe NOSHIP')
  // a stop that claims a ship is no verdict at all: only decide()'s line can say ship=true
  const again = await drafted()
  again.world.trial.answer = { exitCode: 0, stdout: 'TRIAL ship=true stopped at 4/18 runs: x\n', stderr: '' }
  again.world.trial.file = JSON.stringify({ draft: { hash: DRAFT_HASH } })
  expect(await runTrial(again.$, TOP)).toMatch(/^no verdict/)
  expect((await readDrafts(again.$)).trial ?? null).toBe(null)
})

test('a ship verdict on other bytes than the open draft is no ship for it', async () => {
  const { $, world } = await drafted()
  world.trial.answer = verdict(true)
  world.trial.file = JSON.stringify({ draft: { hash: 'c'.repeat(40) } })
  await runTrial($, TOP)
  expect((await readDrafts($)).trial?.ship).toBe(false)
  expect(await said($)).toContain('TRIAL gate-pipe NOSHIP')
  world.trial.file = null // and with no out.json to name the bytes, the same
  await runTrial($, TOP)
  expect((await readDrafts($)).trial?.ship).toBe(false)
})

test('a trial with no verdict line (failed run) says no TRIAL and keeps no verdict; no open draft runs nothing', async () => {
  const { $, world } = await drafted()
  world.trial.answer = { exitCode: 2, stdout: '', stderr: 'worm-trial: claude CLI not found\n' }
  expect(await runTrial($, TOP)).toMatch(/no verdict: worm-trial: claude CLI not found/)
  world.trial.answer = { exitCode: 0, stdout: 'TRIAL ship=maybe\n', stderr: '' }
  expect(await runTrial($, TOP)).toMatch(/no verdict/)
  const d = await readDrafts($)
  expect(d.trial ?? null).toBe(null)
  expect(d.note).toMatch(/gave no verdict/)
  expect((await said($)).some(l => l.startsWith('TRIAL'))).toBe(false)

  const fresh = fakeRepo()
  expect(await runTrial(fresh.$, TOP)).toBe('no open draft to try')
  expect(fresh.world.trial.runs).toBe(0)
})

test('/inchworm trial starts the trial in the background; /inchworm alone only speaks', async () => {
  const { $, world } = await drafted()
  world.trial.answer = verdict(true)
  world.trial.file = JSON.stringify({ draft: { hash: DRAFT_HASH } })
  startInchworm($, TOP)
  expect(await inchwormCommand($, '')).toMatch(/^I measured the last 40 steps/)
  expect(world.trial.runs).toBe(0)
  expect(await inchwormCommand($, ' trial ')).toMatch(/I start a trial of my draft for gate-pipe/)
  for (let i = 0; i < 20 && !(await said($)).includes('TRIAL gate-pipe SHIP'); i++) await new Promise(r => setTimeout(r, 5))
  expect(world.trial.runs).toBe(1)
  expect(await said($)).toContain('TRIAL gate-pipe SHIP')
})

test('TRIAL is Silk in the inchworm voice only; a session inside the worm tree is not measured', async () => {
  expect(parseSilk('TRIAL gate-pipe SHIP')?.who).toBe('inchworm')
  expect(translate('TRIAL gate-pipe SHIP')).toMatch(/may ship/)
  expect(translate('TRIAL gate-pipe NOSHIP')).toMatch(/does not ship/)
  expect(parseSilk('TRIAL gate-pipe MAYBE')).toBe(null)
  const { $ } = fakeRepo()
  expect(await say($, 'saprel', 'TRIAL gate-pipe SHIP')).toBe(false)
  for (const p of [WT, `${WT}/sub`, 'C:\\repo\\.work\\worm-tree', 'c:/REPO/.WORK/WORM-TREE/x']) expect(inWormTree(p)).toBe(true)
  for (const p of [TOP, `${TOP}/.work/worm-tree2`, `${TOP}/.work`]) expect(inWormTree(p)).toBe(false)
})

// The live skill seam: ship() is the only writer of the live skill, and refuses unless evolve is on AND the
// draft's trial said ship for this draft's hash.
const SHIP_OUT = JSON.stringify({ draft: { hash: DRAFT_HASH } })
const liveWrites = (writes: string[]) => writes.filter(p => p === SKILL || p === VERSION)

test('evolve off (the default): a SHIP verdict writes nothing live; ship() refuses', async () => {
  const { $, world, writes, files } = await drafted()
  expect((await readDrafts($)).evolve ?? false).toBe(false)
  world.trial.answer = verdict(true)
  world.trial.file = SHIP_OUT
  await runTrial($, TOP)
  expect(await shipDraft($, TOP)).toBe('evolve is off')
  expect(liveWrites(writes)).toEqual([])
  expect(files.get(SKILL)).toBe(SHIPPED)
  expect((await said($)).some(l => l.startsWith('SHIP'))).toBe(false)
})

test('evolve on with no verdict, a NOSHIP, or a SHIP for other bytes: ship() refuses and writes nothing live', async () => {
  const { $, world, writes } = await drafted()
  await inchwormCommand($, 'evolve on')
  expect(await shipDraft($, TOP)).toMatch(/^no ship verdict/)
  world.trial.answer = verdict(true)
  world.trial.file = JSON.stringify({ draft: { hash: 'c'.repeat(40) } })
  await runTrial($, TOP)
  expect(await shipDraft($, TOP)).toMatch(/^no ship verdict/)
  world.trial.answer = verdict(false)
  world.trial.file = SHIP_OUT
  await runTrial($, TOP)
  // A NOSHIP on this draft closes it: the next flag may be drafted, and nothing ships.
  expect((await readDrafts($)).open).toBe(null)
  expect(await shipDraft($, TOP)).toBe('no open draft')
  expect(liveWrites(writes)).toEqual([])
})

test('evolve on and a SHIP verdict for this hash: the live SKILL.md becomes the draft, the version bumps, Silk SHIP', async () => {
  const { $, world, writes, files } = await drafted()
  expect(await inchwormCommand($, ' Evolve  ON ')).toMatch(/^Evolve is on/)
  world.trial.answer = verdict(true)
  world.trial.file = SHIP_OUT
  await runTrial($, TOP)
  expect(files.get(SKILL)).toBe(addRule(SHIPPED, GATE_LINE))
  const v = JSON.parse(files.get(VERSION)!) as { skill: string; version: number; changes: { version: number; note: string }[] }
  expect([v.skill, v.version, v.changes.length]).toEqual(['lsx-workflow', 51, 2])
  expect(v.changes[1]!.version).toBe(51)
  expect(v.changes[1]!.note).toContain(GATE_LINE)
  expect(liveWrites(writes)).toEqual([SKILL, VERSION])
  expect(await said($)).toContain('SHIP gate-pipe v51')
  const d = await readDrafts($)
  expect([d.open, d.trial]).toEqual([null, null])
  // Shipped once: a second call has nothing to ship.
  expect(await shipDraft($, TOP)).toBe('no open draft')
})

test('ship() writes only the bytes the trial judged, onto the live text the draft was made from', async () => {
  const { $, world, writes, files } = await drafted()
  await inchwormCommand($, 'evolve on')
  world.trial.answer = verdict(true)
  world.trial.file = SHIP_OUT
  await inchwormCommand($, 'evolve off')
  await runTrial($, TOP)
  await inchwormCommand($, 'evolve on')
  // The worm tree's file was changed after the trial: not the draft's blob.
  files.set(`${WT}/${SKILL_REL}`, `${world.draftText}x`)
  expect(await shipDraft($, TOP)).toMatch(/is not the draft/)
  files.set(`${WT}/${SKILL_REL}`, world.draftText)
  // The live skill moved on since the draft.
  files.set(SKILL, `${SHIPPED}- a user edit\r\n`)
  expect(await shipDraft($, TOP)).toBe('the live skill changed since the draft')
  expect(liveWrites(writes)).toEqual([])
  files.set(SKILL, SHIPPED)
  expect(await shipDraft($, TOP)).toBe('shipped gate-pipe as v51')
})

test('the automatic trial: only with evolve on, only for an untried draft, once a day', async () => {
  const { $, world } = await drafted()
  world.trial.answer = verdict(false)
  world.trial.file = SHIP_OUT
  expect(await autoTrial($, TOP)).toBe(false) // evolve off
  await inchwormCommand($, 'evolve on')
  expect(await autoTrial($, TOP)).toBe(true)
  for (let i = 0; i < 20 && !(await said($)).includes('TRIAL gate-pipe NOSHIP'); i++) await new Promise(r => setTimeout(r, 5))
  expect(world.trial.runs).toBe(1)
  expect(await autoTrial($, TOP)).toBe(false) // no open draft now (NOSHIP closed it)
  const again = await drafted()
  await inchwormCommand(again.$, 'evolve on')
  expect(await autoTrial(again.$, TOP)).toBe(true)
  await new Promise(r => setTimeout(r, 20))
  expect(await autoTrial(again.$, TOP)).toBe(false) // a day has not passed
})

// The look back: past sessions measured whole are seen like live ones; the true flag with the most rot is drafted now.
const GP: [string, string] = ['gate-pipe', 'run it through rundigest']
const CTX: [string, string] = ['context', 'hand off at 150k']
const SED: [string, string] = ['sed', 'use the Edit tool']

test('/inchworm past drafts the true flag with the most rot, and names the noise', async () => {
  const rows = [...ROT, row('r3', ['context']), row('r4', ['context']), row('r5', ['context'])]
  const { $, world, files } = fakeRepo({ rows })
  startInchworm($, TOP)
  world.past = [flagNow([CTX, SED]), flagNow([CTX, GP]), flagNow([GP, SED]), flagNow([SED]), flagNow([SED]), flagNow([SED])]
  const said = await inchwormCommand($, 'past 6')
  expect(world.pastArgv.slice(2)).toEqual([TOP, '6'])
  expect(said).toMatch(/over 6 sessions/)
  expect(said).toMatch(/Flags that preceded rot: context \(3 sessions\), gate-pipe \(2 sessions\)/)
  expect(said).toMatch(/Noise, never followed by rot: sed \(seen in 5\)/)
  expect(said).toMatch(/I drafted a skill rule for context/)
  expect(world.commits).toBe(1)
  expect(files.get(`${WT}/${SKILL_REL}`)).toBe(addRule(SHIPPED, '- hand off at 150k (inchworm: context)'))
  expect((await readDrafts($)).seen?.sed).toEqual(['s0', 's2', 's3', 's4', 's5'])
  // One draft at a time: a second look back drafts nothing new.
  expect(await inchwormCommand($, 'past')).toMatch(/still open/)
  expect(world.commits).toBe(1)
})

test('a repo without lsx-workflow: flags are still judged, nothing is drafted, and neither the look back nor a measure throws', async () => {
  const rows = [...ROT, row('r3', ['context']), row('r4', ['context']), row('r5', ['context'])]
  const { $, world, files, calls } = fakeRepo({ rows })
  files.delete(SKILL)
  startInchworm($, TOP)
  world.past = [flagNow([CTX, SED]), flagNow([CTX, GP]), flagNow([GP, SED])]
  const said = await inchwormCommand($, 'past 3')
  expect(said).toMatch(/Flags that preceded rot: context \(3 sessions\), gate-pipe \(2 sessions\)/)
  expect(said).toMatch(/I drafted nothing: this repo has no lsx-workflow skill/)
  await measure($, TOP)
  expect(world.commits).toBe(0)
  expect(gitCalls(calls).some(c => c.argv.includes('worktree add'))).toBe(false)
  expect(files.has(SKILL)).toBe(false)
})

test('replay of WS2\'s history: 4 real sessions, an empty ledger: nothing true, nothing noise, no draft', async () => {
  // WS2 mined this repo: sessions 79995859 [], 32ff7f61 [gate-pipe], eec27ca0 [], d3704ecf [context]; 0 rot rows.
  const { $, world, calls } = fakeRepo({ rows: [] })
  startInchworm($, TOP)
  world.pastNames = ['79995859', '32ff7f61', 'eec27ca0', 'd3704ecf']
  world.past = [flagNow([]), flagNow([GP]), flagNow([]), flagNow([CTX])]
  const said = await inchwormCommand($, 'past 4')
  expect(said).toBe('I looked back over 4 sessions: no flag preceded rot in 2 sessions.')
  const d = await readDrafts($)
  expect(d.seen).toEqual({ 'gate-pipe': ['32ff7f61'], context: ['d3704ecf'] })
  expect(Object.values(d.judged ?? {}).map(j => j.verdict)).toEqual(['open', 'open'])
  expect(world.commits).toBe(0)
  expect(gitCalls(calls).some(c => /worktree|commit/.test(c.argv))).toBe(false)
})

// The rollback seam (worm-saprel-loop loop 6): a ship is judged by real rot per session (ledger rows that are not
// Saprel's damage and name a session) over the JUDGE_AFTER sessions after it against those before it.
const rotIn = (sessions: string[], each = 1) => sessions.flatMap(s => Array.from({ length: each }, (_, i) => ({ ...row(s, []), text: `rot ${s} ${i}` })))

/** A repo where gate-pipe shipped as v51 during session `a`; `rows` is the ledger after the ship. */
async function shippedRule() {
  const r = await drafted()
  await inchwormCommand(r.$, 'evolve on')
  r.world.trial.answer = verdict(true)
  r.world.trial.file = SHIP_OUT
  await runTrial(r.$, TOP)
  expect(r.files.get(SKILL)).toBe(addRule(SHIPPED, GATE_LINE))
  const sessionsAfter = async (names: string[]) => {
    for (const n of names) {
      r.world.session = n
      await measure(r.$, TOP)
    }
  }
  const ledger = (rows: LedgerRow[]) => r.files.set(LEDGER, JSON.stringify({ rows: [...ROT, ...rows] }))
  return { ...r, sessionsAfter, ledger }
}
const AFTER = ['n1', 'n2', 'n3', 'n4', 'n5']

test('rot per session counts only real rot of measured sessions, JUDGE_AFTER each side of the ship', () => {
  expect(JUDGE_AFTER).toBe(5)
  const sessions = addSessions(addSessions({}, ['p0', 'p1'].map(s => ({ session: s, flags: [] })), false),
    ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', ...AFTER, 'n6', null].map(s => ({ session: s, flags: [] })), true)
  expect([sessions.p0, sessions.b1, sessions.b6, sessions.n6, Object.keys(sessions).length]).toEqual([0, 1, 6, 12, 14])
  // A session keeps its first order; a look-back of a live session never moves it to 0.
  expect(addSessions(sessions, [{ session: 'b1', flags: [] }], false).b1).toBe(1)
  const rows = [
    ...rotIn(['b2', 'b3'], 2), ...rotIn(['b1'], 9), ...rotIn(['n1']),
    row(null, []), row('n2', [], 'saprel damage'), ...rotIn(['n6'], 9), ...rotIn(['p0'], 9),
  ]
  // Before: b2..b6 (b1 and the look-back p0, p1 are older than the window), 4 rows; after: n1..n5, 1 row (n6 is past the window).
  const r = rotRates(rows, sessions, 6)
  expect(r).toEqual({ before: { sessions: 5, rot: 4, rate: 0.8 }, after: { sessions: 5, rot: 1, rate: 0.2 } })
  expect(shipVerdict(r)).toBe('kept')
  expect(shipVerdict({ ...r, after: { sessions: 4, rot: 0, rate: 0 } })).toBe(null)
  expect(shipVerdict({ ...r, after: { sessions: 5, rot: 4, rate: 0.8 } })).toBe('rollback')
  // No session before the ship: no fall can be shown.
  expect(shipVerdict({ before: { sessions: 0, rot: 0, rate: 0 }, after: { sessions: 5, rot: 0, rate: 0 } })).toBe('rollback')
})

test('a rule taken out is the live text without its line, byte for byte; a line not there is null', () => {
  expect(removeRule(addRule(SHIPPED, GATE_LINE), GATE_LINE)).toBe(SHIPPED)
  expect(removeRule(addRule('a\nb', GATE_LINE), GATE_LINE)).toBe('a\nb')
  expect(removeRule(addRule('a\r\n\r\n## 6. x\r\n', GATE_LINE), GATE_LINE)).toBe('a\r\n\r\n## 6. x\r\n')
  expect(removeRule(SHIPPED, GATE_LINE)).toBe(null)
  expect(removeRule(`${GATE_LINE} more\r\n`, GATE_LINE)).toBe(null)
})

test('rot per session fell over 5 sessions after the ship: KEPT, the live skill stays', async () => {
  const { $, files, writes, sessionsAfter, ledger } = await shippedRule()
  ledger([...rotIn(['a'], 3), ...rotIn(['n2'])])
  await sessionsAfter(AFTER.slice(0, 4))
  expect((await readDrafts($)).shipped?.[0]?.verdict).toBe('pending')
  expect((await said($)).some(l => l.startsWith('KEPT'))).toBe(false)
  const before = writes.length
  await sessionsAfter(AFTER.slice(4))
  const d = await readDrafts($)
  expect([d.shipped?.[0]?.verdict, d.shipped?.[0]?.version, d.shipped?.[0]?.seq]).toEqual(['kept', 51, 1])
  expect(await said($)).toContain('KEPT gate-pipe')
  expect(files.get(SKILL)).toBe(addRule(SHIPPED, GATE_LINE))
  expect(writes.slice(before).filter(p => p === SKILL || p === VERSION)).toEqual([])
  // Judged once: more sessions say nothing more.
  await sessionsAfter(['n6'])
  expect((await said($)).filter(l => l.startsWith('KEPT')).length).toBe(1)
})

test('no fall over 5 sessions: the line comes out of the live skill, the version bumps, Silk ROLLBACK', async () => {
  const { $, files, sessionsAfter, ledger } = await shippedRule()
  ledger(rotIn(['a', ...AFTER]))
  await sessionsAfter(AFTER)
  expect(files.get(SKILL)).toBe(SHIPPED)
  const v = JSON.parse(files.get(VERSION)!) as { version: number; changes: { version: number; note: string }[] }
  expect([v.version, v.changes.length, v.changes[2]!.version]).toEqual([52, 3, 52])
  expect(v.changes[2]!.note).toMatch(/^inchworm rollback: - run it through rundigest/)
  expect(await said($)).toContain('ROLLBACK gate-pipe v52')
  const d = await readDrafts($)
  expect([d.shipped?.[0]?.verdict, d.shipped?.[0]?.rolledTo]).toEqual(['rollback', 52])
  // The line stays drafted: gate-pipe, still true, is never drafted again.
  await sessionsAfter(['n6'])
  expect((await readDrafts($)).open).toBe(null)
  expect(files.get(SKILL)).toBe(SHIPPED)
})

test('a rollback with evolve off writes nothing live and waits; with evolve on it rolls back. A line already gone bumps nothing', async () => {
  const { $, files, writes, sessionsAfter, ledger } = await shippedRule()
  ledger(rotIn(['a', ...AFTER], 2))
  await inchwormCommand($, 'evolve off')
  const before = writes.length
  await sessionsAfter(AFTER)
  expect(writes.slice(before).filter(p => p === SKILL || p === VERSION)).toEqual([])
  const d = await readDrafts($)
  expect(d.shipped?.[0]?.verdict).toBe('pending')
  expect(d.note).toMatch(/should be rolled back.*evolve is off/)
  await inchwormCommand($, 'evolve on')
  await sessionsAfter(['n6'])
  expect(files.get(SKILL)).toBe(SHIPPED)
  expect(await said($)).toContain('ROLLBACK gate-pipe v52')

  // The user already took the line out by hand: the ship is closed as rolled back, nothing written.
  const s = await shippedRule()
  s.ledger(rotIn(['a', ...AFTER]))
  s.files.set(SKILL, SHIPPED)
  const n = s.writes.length
  await s.sessionsAfter(AFTER)
  expect(s.writes.slice(n).filter(p => p === SKILL || p === VERSION)).toEqual([])
  expect((await readDrafts(s.$)).shipped?.[0]).toMatchObject({ verdict: 'rollback', rolledTo: null })
  expect((await said(s.$)).some(l => l.startsWith('ROLLBACK'))).toBe(false)
})

test('look-back sessions are past: they never fill the window after a ship', async () => {
  const { $, world, files, ledger } = await shippedRule()
  ledger(rotIn(['a', ...AFTER]))
  world.past = AFTER.map(() => BOTH)
  world.pastNames = AFTER
  startInchworm($, TOP)
  await inchwormCommand($, 'past 5')
  expect((await readDrafts($)).shipped?.[0]?.verdict).toBe('pending')
  expect(files.get(SKILL)).toBe(addRule(SHIPPED, GATE_LINE))
})

test('/inchworm status shows each shipped rule\'s rot per session before and after, and its verdict', async () => {
  const { $, sessionsAfter, ledger } = await shippedRule()
  startInchworm($, TOP)
  ledger([...rotIn(['a'], 2), ...rotIn(['n1'])])
  await sessionsAfter(AFTER.slice(0, 2))
  expect(await inchwormCommand($, 'status')).toBe(
    'Evolve is on. I measured 3 sessions. gate-pipe (v51): rot per session 2.00 over 1 sessions before, 0.50 over 2 after; waiting for 3 more sessions.',
  )
  await sessionsAfter(AFTER.slice(2))
  expect(await inchwormCommand($, ' Status ')).toMatch(/0\.20 over 5 after; kept\.$/)
  const { $: fresh } = fakeRepo()
  startInchworm(fresh, TOP)
  expect(await inchwormCommand(fresh, 'status')).toBe('Evolve is off. I measured 0 sessions. I have shipped no rule yet.')
})

test('KEPT and ROLLBACK are Silk in the inchworm voice only', async () => {
  expect(translate('KEPT gate-pipe')).toMatch(/fell/)
  expect(translate('ROLLBACK gate-pipe v52')).toMatch(/v52/)
  const { $ } = fakeRepo()
  expect(await say($, 'saprel', 'ROLLBACK gate-pipe v52')).toBe(false)
})

test('SHIP is Silk in the inchworm voice only', async () => {
  expect(parseSilk('SHIP gate-pipe v51')?.who).toBe('inchworm')
  expect(translate('SHIP gate-pipe v51')).toMatch(/live skill: lsx-workflow v51/)
  expect(parseSilk('SHIP gate-pipe 51')).toBe(null)
  const { $ } = fakeRepo()
  expect(await say($, 'saprel', 'SHIP gate-pipe v51')).toBe(false)
})
