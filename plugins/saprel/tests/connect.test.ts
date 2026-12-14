import { expect, test } from 'claude-code/testing'

import { EMPTY_JANITOR } from '../hooks/janitor'

// The release's connect (worm-release WR3): `/inchworm tend [repo]` asks connect.js (run from the plugin's own folder)
// to bind the repo, then starts Saprel and takes his first bite in its worktree; a refusal is said as connect.js said it.

type On = Parameters<Parameters<typeof test>[1]>[1]

/** Fakes git, connect.js (answering `connect`) and a grep that finds one piece of rot; records runs and spawns. */
function wire(on: On, connect: object) {
  const ran: { argv: string[]; cwd?: string }[] = []
  const spawned: { cwd?: string }[] = []
  let kept: { value: unknown; version: number } = { value: { shape: 'janitor-2', value: EMPTY_JANITOR }, version: 1 }
  on('state.get', (_, e, next) => ((e as { key: string }).key === 'janitor' ? ({ value: kept } as never) : next(e)))
  on('state.set', (_, e, next) => {
    if ((e as { key: string }).key !== 'janitor') return next(e)
    kept = { value: (e as { value: unknown }).value, version: kept.version + 1 }
    return { value: { isSet: true, version: kept.version } } as never
  })
  on('process.run', (_, e) => {
    const ev = e as { argv: string[]; cwd?: string }
    ran.push(ev)
    const a = ev.argv
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '' } }) as never
    if (a[0] === 'node' && a[1]?.endsWith('hub-tools/wormrelease/connect.js')) return out(JSON.stringify(connect), (connect as { ok: boolean }).ok ? 0 : 2)
    if (a.includes('--show-toplevel')) return out('C:/r')
    if (a.includes('--abbrev-ref')) return out('caterpillar')
    if (a.includes('grep')) return out('src/a.ts:3:console.log("x")')
    return out('', 1)
  })
  on('agent.spawn', (_, e) => {
    spawned.push(e as { cwd?: string })
    return { model: 'sonnet' } as never
  })
  on('session.info', () => ({ value: { state: { status: 'busy' } } }) as never)
  for (const ev of ['ui.status', 'ui.toast', 'ui.log', 'command.register', 'clock.after', 'clock.every'] as const) on(ev, () => ({ value: undefined }) as never)
  return { ran, spawned }
}

const tend = ($: { command: { run: (e: unknown) => Promise<unknown> } }, args: string) =>
  $.command.run({ command: 'inchworm', args, origin: { kind: 'composer' } } as never)

test('/inchworm tend <repo> connects through the plugin\'s own connect.js, then Saprel takes his first bite', async ($, on) => {
  const w = wire(on, { ok: true, top: 'C:/r', made: ['x'], kept: [], line: 'Connected C:/r: 13 made, 0 kept.' })
  const said = JSON.stringify(await tend($ as never, 'tend C:/r'))
  expect(said).toContain('Connected C:/r')
  const c = w.ran.find(r => r.argv[0] === 'node' && r.argv[1]?.endsWith('connect.js'))
  expect(c?.argv[2]).toBe('C:/r')
  // The script runs from the plugin's folder (an absolute path), never from the user's repo.
  expect(c?.argv[1]).toMatch(/^([A-Za-z]:)?\//)
  for (let i = 0; i < 40 && w.spawned.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  expect(w.spawned.length).toBe(1)
  expect(w.spawned[0]?.cwd).toBe('C:/r-caterpillar')
})

test('a refused connect is said as connect.js said it, and nothing starts', async ($, on) => {
  const w = wire(on, { ok: false, top: null, made: [], kept: [], line: 'Not a git repo: C:/plain. Run git init and commit once, then connect.' })
  const said = JSON.stringify(await tend($ as never, 'tend C:/plain'))
  expect(said).toContain('Not a git repo: C:/plain')
  expect(w.spawned.length).toBe(0)
  expect(w.ran.some(r => r.argv.includes('worktree'))).toBe(false)
})
