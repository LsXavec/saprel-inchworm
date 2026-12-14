import { expect, test } from 'claude-code/testing'

import { judgeFlags, rotSessions } from '../hooks/drafts'
import { ledgerPath, loadLedger, recordCorrections, recordSwallows } from '../hooks/ledger'
import { LEAD_CORRECTIONS, lessonOrigins, mineArgs, mineCorrections, mineOnce, parseHistory, traceBites } from '../hooks/mine'
import { COMMIT_SESSIONS, sessionOf } from '../hooks/origin'
import { ROT_GREPS, rotKindOf } from '../hooks/rot'

// Spec: docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, WS2 (history mining) and the origin map's commit -> session.

const DAY = 86_400
const T0 = 1_790_000_000
/** One commit in the miner's log shape: `@@C sha time`, then file diffs with zero context. */
const commit = (sha: string, at: number, ...files: string[]) => [`@@C ${sha.padEnd(40, '0')} ${at}`, '', ...files].join('\n')
const diff = (file: string, lines: string[], head: string[] = []) =>
  [`diff --git a/${file} b/${file}`, ...head, `--- a/${file}`, `+++ b/${file}`, '@@ -1,0 +1,1 @@', ...lines].join('\n')

test('rot patterns: one owner; a line\'s kind reads the same as the live scan\'s grep', () => {
  expect(ROT_GREPS.map(g => g.kind)).toEqual(['debug leftover', 'commented-out code', 'stale marker', 'skipped test'])
  expect(rotKindOf('  console.log(x)')).toBe('debug leftover')
  expect(rotKindOf('// const a = 1;')).toBe('commented-out code')
  expect(rotKindOf('# TODO later')).toBe('stale marker')
  expect(rotKindOf("it.skip('x', () => {})")).toBe('skipped test')
  expect(rotKindOf('const ok = 1')).toBe(null)
  expect(mineArgs().find(a => a.startsWith('-G'))).toBe(`-G${ROT_GREPS.map(g => g.pattern).join('|')}`)
})

test('history: a rot line added in one commit and removed in a later one is a row, origin and eaten named', () => {
  const log = [
    commit('aaaaaaa', T0, diff('src/a.js', ['+console.log(x)', '+const ok = 1', '+debugger;'])),
    commit('bbbbbbb', T0 + 60, diff('src/a.js', ['-console.log(x)'])),
  ].join('\n')
  expect(parseHistory(log)).toEqual([
    { file: 'src/a.js', text: 'console.log(x)', kind: 'debug leftover', origin: 'aaaaaaa'.padEnd(40, '0'), eaten: 'bbbbbbb'.padEnd(40, '0'), bornAt: T0, diedAt: T0 + 60 },
  ])
})

test('history: a line moved or re-indented within a commit is neither added nor removed; another file\'s line is not this one', () => {
  const log = [
    commit('aaaaaaa', T0, diff('a.js', ['+console.log(x)']), diff('b.js', ['+console.log(x)'])),
    commit('bbbbbbb', T0 + 1, diff('a.js', ['-console.log(x)', '+    console.log(x)'])), // re-indented: same trimmed text
    commit('ccccccc', T0 + 2, diff('b.js', ['-console.log(x)'])),
  ].join('\n')
  const rows = parseHistory(log)
  expect(rows.map(r => [r.file, r.origin[0], r.eaten[0]])).toEqual([['b.js', 'a', 'c']])
})

test('history: a rename carries the line\'s origin to its new path; a removal with no known origin is no row', () => {
  const log = [
    commit('aaaaaaa', T0, diff('old.js', ['+debugger;'])),
    commit('bbbbbbb', T0 + 1, diff('new.js', [], ['similarity index 100%', 'rename from old.js', 'rename to new.js'])),
    commit('ccccccc', T0 + 2, diff('new.js', ['-debugger;']), diff('x.js', ['-console.log(never added here)'])),
  ].join('\n')
  expect(parseHistory(log).map(r => [r.file, r.text, r.origin[0], r.eaten[0]])).toEqual([['new.js', 'debugger;', 'a', 'c']])
})

test('history: a marker counts only if it lived STALE_DAYS (sooner it was finished, not rotted)', () => {
  const log = [
    commit('aaaaaaa', T0, diff('a.py', ['+# TODO soon', '+# FIXME old'])),
    commit('bbbbbbb', T0 + 3 * DAY, diff('a.py', ['-# TODO soon'])),
    commit('ccccccc', T0 + 91 * DAY, diff('a.py', ['-# FIXME old'])),
  ].join('\n')
  expect(parseHistory(log).map(r => r.text)).toEqual(['# FIXME old'])
})

test('origin map by time: `git commit -q` prints no sha; the call that came back nearest after the commit names the session', () => {
  const sessions = [
    { session: 's1', commits: [], times: [T0 + 2, T0 + 900] },
    { session: 's2', commits: [], times: [T0 + 40] },
    { session: 's3', commits: ['ddddddd'], times: [T0 + 1] },
  ]
  expect(sessionOf('aaaaaaa', sessions, T0)).toBe('s3') // nearest: 1 s after
  expect(sessionOf('aaaaaaa', sessions, T0 + 38)).toBe('s2')
  expect(sessionOf('aaaaaaa', sessions, T0 + 500)).toBe(null) // s1's next call is 400 s after: over the 300 s lag
  expect(sessionOf('aaaaaaa', sessions, T0 + 600)).toBe('s1') // 300 s after: still in
  expect(sessionOf('ddddddd', sessions, T0 + 38)).toBe('s3') // a result line beats time
  expect(sessionOf('aaaaaaa', sessions)).toBe(null) // no time, no sha: none
  expect(sessionOf('unknown', sessions, T0)).toBe(null)
})

/** Saprel's worktree and its main repo: transcripts (scan, flag-now) exist only in the main one. */
const WT = 'C:/repo-caterpillar'
const MAIN = 'C:/repo'

/**
 * An engine whose git log answers `log`, whose transcript scan and flag-now answer `sessions` and `flagNow`, the scan
 * and flag-now only when run in the main repo (from the worktree they fail, as live: exit 2). `fail` makes one fail.
 */
function fakeEngine(o: {
  log: string
  sessions: unknown
  times: string
  flagNow: string
  files?: Record<string, string>
  fail?: 'sessions' | 'flagNow' | 'times'
}) {
  const disk = new Map(Object.entries(o.files ?? {}))
  const runs: string[][] = []
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' })
  const no = { exitCode: 2, stdout: '', stderr: 'no transcript folder' }
  const $ = {
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    process: {
      run: async (argv: string[], opts?: { cwd?: string }) => {
        runs.push(argv)
        const inMain = opts?.cwd === MAIN && !argv.some(a => a.includes('-caterpillar'))
        if (argv.some(a => a.startsWith('-G'))) return ok(o.log)
        if (argv.includes('--format=%H %ct')) return o.fail === 'times' ? no : ok(o.times)
        if (argv.some(a => a.endsWith(COMMIT_SESSIONS))) return inMain && o.fail !== 'sessions' ? ok(JSON.stringify(o.sessions)) : no
        if (argv.includes('--transcript')) return inMain && o.fail !== 'flagNow' ? ok(o.flagNow) : no
        return { exitCode: 1, stdout: '', stderr: '' }
      },
    },
    ui: { log: () => undefined },
  }
  return { $: $ as never, disk, runs }
}

test('mineOnce fills the ledger: each row has origin, eaten, its session and that session\'s flags; once per ledger', async () => {
  const A = 'a'.padEnd(40, '0')
  const log = [
    commit('aaaaaaa', T0, diff('a.js', ['+console.log(x)']), diff('b.ts', ["+it.skip('x', () => {})"])),
    commit('bbbbbbb', T0 + 60, diff('a.js', ['-console.log(x)']), diff('b.ts', ["-it.skip('x', () => {})"])),
  ].join('\n')
  const flagNow = 'flag-now: s1.jsonl, 9 steps since 2026-12-01T00:00:00Z, 1 flag\n  [shell/warn] shell-read: cat used\n     move: Read\n'
  const { $, disk, runs } = fakeEngine({
    log,
    sessions: [{ session: 's1', file: 'C:/p/s1.jsonl', commits: [], times: [T0 + 1] }],
    times: `${'b'.padEnd(40, '0')} ${T0 + 60}\n${A} ${T0}\n`,
    flagNow,
  })
  const added = await mineOnce($, 'C:/repo-caterpillar')
  expect(added.map(r => [r.file, r.kind, r.origin, r.eaten, r.session, r.flags, r.from])).toEqual([
    ['a.js', 'debug leftover', 'aaaaaaa', 'bbbbbbb', 's1', ['shell-read'], 'history'],
    ['b.ts', 'skipped test', 'aaaaaaa', 'bbbbbbb', 's1', ['shell-read'], 'history'],
  ])
  expect(runs.filter(a => a.includes('--transcript')).length).toBe(1) // one flag-now per session
  expect((await loadLedger($, 'C:/repo-caterpillar')).length).toBe(2)
  expect(JSON.parse(disk.get(ledgerPath('C:/repo-caterpillar'))!).mined).toMatch(/^\d{4}-/)

  const before = runs.length
  expect(await mineOnce($, 'C:/repo-caterpillar')).toEqual([])
  expect(runs.length).toBe(before) // a mined ledger is left alone: no git, no scan
})

test('mining keeps the bite rows already in the ledger and adds none twice', async () => {
  const bite = { file: 'a.js', text: 'console.log(x)', kind: 'debug leftover', eaten: 'bbbbbbb', origin: 'aaaaaaa', at: 'x' }
  const log = [commit('aaaaaaa', T0, diff('a.js', ['+console.log(x)'])), commit('bbbbbbb', T0 + 60, diff('a.js', ['-console.log(x)']))].join('\n')
  const { $ } = fakeEngine({
    log,
    sessions: [],
    times: '',
    flagNow: '',
    files: { 'C:/repo/.work/saprel/ledger.json': JSON.stringify({ rows: [bite] }) },
  })
  await mineOnce($, 'C:/repo-caterpillar')
  const rows = await loadLedger($, 'C:/repo-caterpillar')
  expect(rows).toEqual([bite])
})

test('traceBites: each untraced bite row gets its origin\'s session and flags; unknown origins, his damage and traced rows as they were', async () => {
  const bite = (text: string, origin: string, more: Record<string, unknown> = {}) =>
    ({ file: 'a.js', text, kind: 'debug leftover', eaten: 'ccccccc', origin, at: 'x', from: 'bite', ...more })
  const rows = [
    bite('console.log(1)', 'aaaaaaa'),
    bite('console.log(2)', 'aaaaaaa'),
    bite('console.log(3)', 'unknown'),
    bite('console.log(4)', 'ccccccc', { kind: 'saprel damage' }),
    bite('console.log(5)', 'aaaaaaa', { session: 'old', flags: ['context'] }),
  ]
  const flagNow = 'flag-now: s1.jsonl, 9 steps since 2026-12-01T00:00:00Z, 1 flag\n  [gate/warn] gate-pipe: piped\n     move: rundigest\n'
  const { $, runs } = fakeEngine({
    log: '',
    sessions: [{ session: 's1', file: 'C:/p/s1.jsonl', commits: [], times: [T0 + 1] }],
    times: `${'aaaaaaa'.padEnd(40, '0')} ${T0}\n`, // the bite row's short origin is found by its full sha's time
    flagNow,
    files: { 'C:/repo/.work/saprel/ledger.json': JSON.stringify({ rows }) },
  })
  expect(await traceBites($, 'C:/repo-caterpillar')).toBe(3)
  const got = await loadLedger($, 'C:/repo-caterpillar')
  expect(got.map(r => [r.text, r.session, r.flags])).toEqual([
    ['console.log(1)', 's1', ['gate-pipe']],
    ['console.log(2)', 's1', ['gate-pipe']],
    ['console.log(3)', null, []],
    ['console.log(4)', undefined, undefined],
    ['console.log(5)', 'old', ['context']],
  ])
  expect(runs.filter(a => a.includes('--transcript')).length).toBe(1) // one flag-now per session
  // Traced once: a second pass finds nothing to trace and runs nothing.
  const before = runs.length
  expect(await traceBites($, 'C:/repo-caterpillar')).toBe(0)
  expect(runs.length).toBe(before)
})

test('LW3: a swallowed lane red is traced to the session that made the commit the lane ran, and its flags count as before rot', async () => {
  const sha = 'aaaaaaa00000'
  const red = (suite: string, job: string) => ({ kind: 'lane', where: `hub-tools/${suite}/test_${suite}.py:1`, text: `${suite} red at ${job}: log .work/testlane/logs/${suite}.log`, why: 'w' }) as never
  const meal = [red('plancheck', sha), red('agentfit', `${sha}-full`), red('planfit', 'bbbbbbb00000')]
  const silk = [
    'SNIFF lane hub-tools/plancheck/test_plancheck.py:1', 'SWALLOW 1111111',
    'SNIFF lane hub-tools/agentfit/test_agentfit.py:1', 'SWALLOW 2222222',
    'SNIFF lane hub-tools/planfit/test_planfit.py:1', 'SWALLOW 3333333',
  ]
  const { $, runs } = fakeEngine({
    log: '',
    sessions: [{ session: 's1', file: 'C:/p/s1.jsonl', commits: ['[inchworm aaaaaaa] LW2'], times: [] }],
    times: `${'aaaaaaa'.padEnd(40, '0')} ${T0}\n`,
    flagNow: S1_FLAGS,
  })
  await recordSwallows($, WT, meal, silk)
  expect(runs.some(a => a.some(x => x.startsWith('-S')))).toBe(false) // no pickaxe on a suite's failure text
  expect((await loadLedger($, WT)).map(r => [r.kind, r.origin])).toEqual([['lane', sha], ['lane', sha], ['lane', 'bbbbbbb00000']])
  expect(await traceBites($, WT)).toBe(3)
  const got = await loadLedger($, WT)
  expect(got.map(r => [r.origin, r.session, r.flags])).toEqual([
    [sha, 's1', ['gate-pipe']],
    [sha, 's1', ['gate-pipe']],
    ['bbbbbbb00000', null, []], // a commit no session made: final, no flags
  ])
  expect(rotSessions(got)).toEqual({ 'gate-pipe': ['s1'] })
})

test('traceBites with only unknown origins scans no transcript', async () => {
  const row = { file: 'a.js', text: 'debugger;', kind: 'debug leftover', eaten: 'ccccccc', origin: 'unknown', at: 'x', from: 'bite' }
  const { $, runs } = fakeEngine({ log: '', sessions: [], times: '', flagNow: '', files: { 'C:/repo/.work/saprel/ledger.json': JSON.stringify({ rows: [row] }) } })
  expect(await traceBites($, 'C:/repo-caterpillar')).toBe(1)
  expect(runs).toEqual([])
  expect((await loadLedger($, 'C:/repo-caterpillar'))[0]!.session).toBe(null)
})

const S1_FLAGS = 'flag-now: s1.jsonl, 9 steps since 2026-12-01T00:00:00Z, 1 flag\n  [gate/warn] gate-pipe: piped\n     move: rundigest\n'
const S1 = [{ session: 's1', file: 'C:/p/s1.jsonl', commits: [], times: [T0 + 1] }]
const A_TIME = `${'aaaaaaa'.padEnd(40, '0')} ${T0}\n`

test('lookups run in the main repo, never in Saprel\'s worktree (it has no transcripts)', async () => {
  const row = { file: 'a.js', text: 'debugger;', kind: 'debug leftover', eaten: 'ccccccc', origin: 'aaaaaaa', at: 'x', from: 'bite' }
  const { $, runs } = fakeEngine({ log: '', sessions: S1, times: A_TIME, flagNow: S1_FLAGS, files: { [`${MAIN}/.work/saprel/ledger.json`]: JSON.stringify({ rows: [row] }) } })
  expect(await traceBites($, WT)).toBe(1)
  const got = (await loadLedger($, WT))[0]!
  expect([got.session, got.flags]).toEqual(['s1', ['gate-pipe']])
  const scan = runs.find(a => a.some(x => x.endsWith(COMMIT_SESSIONS)))!
  expect(scan.slice(0, 3)).toEqual(['node', `${MAIN}/${COMMIT_SESSIONS}`, MAIN])
})

for (const fail of ['sessions', 'times', 'flagNow'] as const) {
  test(`traceBites: a failed lookup (${fail}) leaves the row untraced; the next settle traces it`, async () => {
    const rows = [
      { file: 'a.js', text: 'debugger;', kind: 'debug leftover', eaten: 'ccccccc', origin: 'aaaaaaa', at: 'x', from: 'bite' },
      { file: 'a.js', text: 'console.log(1)', kind: 'debug leftover', eaten: 'ccccccc', origin: 'unknown', at: 'x', from: 'bite' },
    ]
    const files = { [`${MAIN}/.work/saprel/ledger.json`]: JSON.stringify({ rows }) }
    const broken = fakeEngine({ log: '', sessions: S1, times: A_TIME, flagNow: S1_FLAGS, files, fail })
    expect(await traceBites(broken.$, WT)).toBe(1) // only the unknown origin: it needs no lookup
    const after = await loadLedger(broken.$, WT)
    expect(after.map(r => [r.text, r.session])).toEqual([['debugger;', undefined], ['console.log(1)', null]])
    expect('session' in after[0]!).toBe(false)

    const working = fakeEngine({ log: '', sessions: S1, times: A_TIME, flagNow: S1_FLAGS, files: Object.fromEntries(broken.disk) })
    expect(await traceBites(working.$, WT)).toBe(1)
    expect((await loadLedger(working.$, WT)).map(r => [r.text, r.session, r.flags])).toEqual([
      ['debugger;', 's1', ['gate-pipe']],
      ['console.log(1)', null, []],
    ])
  })
}

test('traceBites: a lookup that worked and found no session is final (session null)', async () => {
  const row = { file: 'a.js', text: 'debugger;', kind: 'debug leftover', eaten: 'ccccccc', origin: 'aaaaaaa', at: 'x', from: 'bite' }
  const { $ } = fakeEngine({ log: '', sessions: [], times: A_TIME, flagNow: '', files: { [`${MAIN}/.work/saprel/ledger.json`]: JSON.stringify({ rows: [row] }) } })
  expect(await traceBites($, WT)).toBe(1)
  expect((await loadLedger($, WT)).map(r => [r.session, r.flags])).toEqual([[null, []]])
})

test('mineOnce with a failed scan writes its rows untraced; traceBites traces them later', async () => {
  const log = [commit('aaaaaaa', T0, diff('a.js', ['+console.log(x)'])), commit('bbbbbbb', T0 + 60, diff('a.js', ['-console.log(x)']))].join('\n')
  const broken = fakeEngine({ log, sessions: S1, times: A_TIME, flagNow: S1_FLAGS, fail: 'sessions' })
  const added = await mineOnce(broken.$, WT)
  expect(added.length).toBe(1)
  expect('session' in added[0]!).toBe(false)
  const working = fakeEngine({ log, sessions: S1, times: A_TIME, flagNow: S1_FLAGS, files: Object.fromEntries(broken.disk) })
  expect(await traceBites(working.$, WT)).toBe(1)
  expect((await loadLedger(working.$, WT)).map(r => [r.origin, r.session, r.flags])).toEqual([['aaaaaaa', 's1', ['gate-pipe']]])
})

// Spec 2026-12-06-everydev-integrations.md S3b: user corrections as ledger rows.

test('lessonOrigins: each lesson line maps to the commit that first added it', () => {
  const log = ['@@C aaaaaaa', 'diff --git a/LESSONS.md b/LESSONS.md', '+++ b/LESSONS.md', '@@ -1,0 +1,2 @@', '+- 2026-12-05 WS2: one', '+# heading',
    '@@C bbbbbbb', '@@ -2,0 +3 @@', '+- 2026-12-06 EI3: two\r', '+- 2026-12-05 WS2: one'].join('\n')
  expect([...lessonOrigins(log)]).toEqual([['- 2026-12-05 WS2: one', 'aaaaaaa'], ['- 2026-12-06 EI3: two', 'bbbbbbb']])
})

/** An engine whose correction scan answers `matched`, whose LESSONS.md log answers `log`, flag-now `flags[session]` (absent: fails). */
function correctionsEngine(matched: unknown, log: string, flags: Record<string, string>, files: Record<string, string> = {}) {
  const disk = new Map(Object.entries(files))
  const runs: string[][] = []
  const $ = {
    fs: {
      read: async (p: string) => {
        if (!disk.has(p)) throw new Error(`ENOENT ${p}`)
        return disk.get(p)!
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    process: {
      run: async (argv: string[], opts?: { cwd?: string }) => {
        runs.push(argv)
        if (opts?.cwd !== MAIN) return { exitCode: 2, stdout: '', stderr: 'not the main repo' }
        if (argv.some(a => a.endsWith(LEAD_CORRECTIONS))) return { exitCode: 0, stdout: JSON.stringify(matched), stderr: '' }
        if (argv.includes('LESSONS.md')) return { exitCode: 0, stdout: log, stderr: '' }
        const t = argv[argv.indexOf('--transcript') + 1] ?? ''
        const s = Object.keys(flags).find(k => t.includes(k))
        return argv.includes('--transcript') && s ? { exitCode: 0, stdout: flags[s]!, stderr: '' } : { exitCode: 2, stdout: '', stderr: 'flag-now failed' }
      },
    },
    ui: { log: () => undefined },
  }
  return { $: $ as never, disk, runs }
}

const fl = (s: string, id: string) => `flag-now: ${s}.jsonl, 9 steps since 2026-12-01T00:00:00Z, 1 flag\n  [shell/warn] ${id}: x\n     move: y\n`

test('mineCorrections: one row per (correction, session) with its flags and origin; none matched is one null row; a failed flag-now is retried', async () => {
  const L1 = '- 2026-12-05 WS2: one'
  const L2 = '- 2026-12-05 review: two'
  const L3 = '- 2026-12-06 EI3: three'
  const matched = [
    { line: L1, sessions: [{ session: 's1', file: 'C:/p/s1.jsonl' }, { session: 's2', file: 'C:/p/s2.jsonl' }] },
    { line: L2, sessions: [] },
    { line: L3, sessions: [{ session: 's3', file: 'C:/p/s3.jsonl' }] },
  ]
  const log = `@@C aaaaaaa\n+${L1}\n+${L2}\n`
  const a = correctionsEngine(matched, log, { s1: fl('s1', 'gate-pipe'), s2: fl('s2', 'gate-pipe') })
  expect(await mineCorrections(a.$, WT)).toBe(3)
  const rows = await loadLedger(a.$, WT)
  expect(rows.map(r => [r.text, r.kind, r.origin, r.eaten, r.session, r.flags, r.from])).toEqual([
    [L1, 'lead correction', 'aaaaaaa', 'none', 's1', ['gate-pipe'], 'correction'],
    [L1, 'lead correction', 'aaaaaaa', 'none', 's2', ['gate-pipe'], 'correction'],
    [L2, 'lead correction', 'aaaaaaa', 'none', null, [], 'correction'],
  ])
  // the corrections alone carry gate-pipe over the inchworm's 2-session bar
  expect(judgeFlags(rotSessions(rows), {})['gate-pipe']).toEqual({ verdict: 'true', rot: 2, seen: 0 })
  // again: nothing new, and only the failed line's session is asked again
  const b = correctionsEngine(matched, log, { s1: fl('s1', 'gate-pipe'), s2: fl('s2', 'gate-pipe') }, Object.fromEntries(a.disk))
  expect(await mineCorrections(b.$, WT)).toBe(0)
  expect(b.runs.filter(r => r.includes('--transcript')).map(r => r[r.indexOf('--transcript') + 1])).toEqual(['C:/p/s3.jsonl'])
  const c = correctionsEngine(matched, log, { s3: fl('s3', 'shell-read') }, Object.fromEntries(b.disk))
  expect(await mineCorrections(c.$, WT)).toBe(1)
  const all = await loadLedger(c.$, WT)
  // seam invariant: each (correction, session) exactly once, each with an origin commit or 'unknown'
  expect(all.map(r => [r.text, r.session, r.origin])).toEqual([[L1, 's1', 'aaaaaaa'], [L1, 's2', 'aaaaaaa'], [L2, null, 'aaaaaaa'], [L3, 's3', 'unknown']])
  expect(new Set(all.map(r => `${r.text}|${r.session}`)).size).toBe(all.length)
})

test('recordCorrections is the seam owner: the same (correction, session) written twice, or by two racing scans, is one row', async () => {
  const { $ } = correctionsEngine([], '', {})
  const c = [{ text: '- 2026-12-05 WS2: one', origin: 'aaaaaaa', session: 's1', flags: ['gate-pipe'] }, { text: '- 2026-12-05 WS2: one', origin: '', session: null, flags: [] }]
  await recordCorrections($, WT, c)
  const rows = await recordCorrections($, WT, [...c, c[0]!])
  expect(rows.map(r => [r.session, r.origin])).toEqual([['s1', 'aaaaaaa'], [null, 'unknown']])
})

test('mineCorrections: a failed scan or bad JSON adds nothing; traceBites leaves correction rows as they are', async () => {
  const bad = correctionsEngine('not an array', '', {})
  expect(await mineCorrections(bad.$, WT)).toBe(0)
  const ok = correctionsEngine([{ line: '- 2026-12-05 WS2: one', sessions: [] }], '', {})
  expect(await mineCorrections(ok.$, WT)).toBe(1)
  expect(await traceBites(ok.$, WT)).toBe(0)
  expect((await loadLedger(ok.$, WT)).map(r => [r.session, r.origin])).toEqual([[null, 'unknown']])
})
