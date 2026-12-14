import { atom, read, update } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { bite, EMPTY_JANITOR, PER_BITE, settle } from '../hooks/janitor'
import { CLI_FILES, HITS } from './replay-hits'

// The gate of docs/superpowers/specs/2026-12-04-saprel-learning.md: Saprel over this repo's real debug-leftover hits
// (tests/replay-hits.ts, made by .work/SL3/gen.mjs), with two planted real rot lines. His judgment is simulated: a
// planted line is rot (SWALLOW), every real hit is intended output (SLEEP INTENDED), the verdict his first live bite gave.

const WT = 'C:/repo-caterpillar'
const PLANTED = ['src/planted.js:3:debugger;', 'setup/skillforge/fixtures/replay/fix/gate.js:20:console.log(state)']
const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })

function world() {
  let hits = [...HITS, ...PLANTED]
  const kept = new Map<string, { value: unknown; version: number }>()
  const disk = new Map<string, string>()
  const spawns: unknown[] = []
  const cli = new Set(CLI_FILES)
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
        if (disk.has(p)) return disk.get(p)!
        const rel = p.startsWith(`${WT}/`) ? p.slice(WT.length + 1) : ''
        if (cli.has(rel)) return '#!/usr/bin/env node\nprocess.exit(0)\n'
        if (rel !== '') return 'export {}\n'
        throw new Error(`ENOENT ${p}`)
      },
      write: async (p: string, d: string) => void disk.set(p, d),
    },
    agent: { spawn: async (r: unknown) => (spawns.push(r), { agentId: `a${spawns.length}`, model: 'sonnet' }) },
    process: {
      run: async (argv: string[]) => {
        const isLog = argv.includes('grep') && argv.some(a => a.includes('console'))
        return { exitCode: isLog && hits.length > 0 ? 0 : 1, stdout: isLog ? hits.join('\n') : '', stderr: '' }
      },
    },
    session: { info: async () => ({ state: { status: 'idle' } }) },
    ui: { status: () => undefined, log: () => undefined, toast: () => undefined },
  }
  return {
    $: $ as never,
    spawns,
    disk,
    eat: (where: string) => (hits = hits.filter(h => !h.startsWith(`${where}:`))),
    /** Every remaining line one further down: tried (by path:line) no longer matches, as after an edit above them. */
    shift: () => (hits = hits.map(h => h.replace(/^([^:]+):(\d+):/, (_, f, n) => `${f}:${+n + 1}:`))),
    left: () => hits,
  }
}

/** A session from rest: bites until nothing is left; answers the bites it spawned. */
async function session(w: ReturnType<typeof world>): Promise<number> {
  const $ = w.$
  await update($, janitor, s => ({ ...EMPTY_JANITOR, mode: 'resting' as const, worktree: WT, bites: s.bites, wasted: s.wasted }))
  const before = w.spawns.length
  let said = await bite($, true)
  for (let n = 0; /^Biting/.test(said) && n < 200; n++) {
    const j = await read($, janitor)
    const lines = (j.meal ?? []).flatMap(f => {
      const isRot = PLANTED.some(p => p.startsWith(`${f.where}:`))
      if (isRot) w.eat(f.where)
      return isRot
        ? [`SNIFF ${f.kind} ${f.where}`, 'TASTE ROT', `BITE ${f.where} -1 +0`, 'CHECK PASS', 'SWALLOW abc1234']
        : [`SNIFF ${f.kind} ${f.where}`, 'TASTE NOROT INTENDED', 'SLEEP INTENDED']
    })
    const spawned = w.spawns.length
    await settle($, { agentId: j.agentId ?? '', text: lines.join('\n'), status: 'completed' })
    for (let i = 0; i < 100 && w.spawns.length === spawned; i++) await new Promise(r => setTimeout(r, 1))
    said = w.spawns.length > spawned ? 'Biting' : 'done'
  }
  return w.spawns.length - before
}

/** The design before this plan: no spared file, no free check, one agent per file of at most PER_BITE prey. */
function bitesBefore(hits: string[]): number {
  const perFile = new Map<string, number>()
  for (const h of hits) perFile.set(h.split(':')[0]!, (perFile.get(h.split(':')[0]!) ?? 0) + 1)
  return [...perFile.values()].reduce((a, n) => a + Math.ceil(n / PER_BITE), 0)
}

test('replay of this repo: fewer bites than before, both planted rot lines eaten, and none wasted on a second pass', async () => {
  const w = world()
  const before = bitesBefore([...HITS, ...PLANTED])
  const first = await session(w)
  const j1 = await read(w.$, janitor)
  expect(w.left().filter(h => PLANTED.includes(h))).toEqual([]) // the real rot is still eaten
  expect(j1.bites).toBe(first)
  expect(first).toBeLessThan(before)
  // Restart with every line moved: what he spared stays spared, so nothing costs a bite again.
  w.shift()
  const second = await session(w)
  expect(second).toBe(0)
  const j2 = await read(w.$, janitor)
  expect([before, first, j1.wasted, second, j2.bites]).toEqual(REPLAY)
})

// [bites before this plan per pass, bites in the first pass, of them wasted, bites in the second pass, bites in all].
// Measured 2026-12-04 on the generated hits (113 real + 2 planted, 35 files): the old design spends 39 bites on every
// pass (37 wasted); now 26 on the first pass (24 wasted: lines it must judge once) and 0 on every pass after.
// Re-pinned 2026-12-05 (user): was 25/23 before the SL3 review made shapes stricter (a wordless literal rides no rule).
const REPLAY = [39, 26, 24, 0, 26]
