import { expect, test } from 'claude-code/testing'

import { ART } from '../hooks/caterpillar-art'
import { EMPTY_JANITOR } from '../hooks/janitor'
import { debrief } from '../hooks/portal'
import { translate } from '../hooks/silk'

// A busy hub: a full Silk channel (40 lines, both speakers) and an inchworm that measured.
const TALK = ['SENSE dead-code 12', 'HEAR dead-code 12', 'CAUSE dead-code DRIFT', 'MEASURE 40 2', 'FLAG shell-read warn', 'FLAG gate-pipe over', 'DRAFT shell-read', 'WAIT HELD', 'HELD', 'SENSE debug-leftover 4']
const WHO: Record<string, 'saprel' | 'inchworm'> = { SENSE: 'saprel', HELD: 'saprel', HEAR: 'inchworm', CAUSE: 'inchworm', MEASURE: 'inchworm', FLAG: 'inchworm', DRAFT: 'inchworm', WAIT: 'inchworm' }
const SILK = Array.from({ length: 40 }, (_, i) => {
  const line = TALK[i % TALK.length]!
  return { who: WHO[line.split(' ')[0]!]!, line, at: 1000 + i }
})
const WORM_STATE = {
  mode: 'waiting',
  steps: 40,
  flags: [{ fam: 'shell', level: 'warn', id: 'shell-read', text: '3 cat calls read files' }],
  measuredAt: 1,
  blindWhy: '',
  heard: [],
  sensed: { 'dead-code': 12 },
}
const SHAPES: Record<string, [string, unknown]> = {
  silk: ['silk-1', { lines: SILK }],
  inchworm: ['inchworm-1', WORM_STATE],
  janitor: ['janitor-2', EMPTY_JANITOR],
  drafts: [
    'drafts-1',
    {
      seen: { 'shell-read': ['s1', 's2'] },
      judged: { 'shell-read': { verdict: 'true', rot: 2, seen: 2 } },
      open: { flag: 'shell-read', line: '- Read them (inchworm: shell-read)', sha: 'a'.repeat(40), hash: 'b'.repeat(40), at: 1 },
      drafted: ['- Read them (inchworm: shell-read)'],
      tree: 'C:/repo/.work/worm-tree',
      note: 'drafted shell-read',
    },
  ],
}
/** Answers each atom read with its shaped value (unknown atoms read as never written). */
const busyState = (_$: unknown, e: unknown) => {
  const key = /"key":"(\w+)"/.exec(JSON.stringify(e))?.[1] ?? ''
  const s = SHAPES[key]
  return { value: s ? { value: { shape: s[0], value: s[1] }, version: 1 } : { value: undefined, version: 0 } }
}

const PANE = {
  plugin: 'saprel',
  component: 'Pane',
  requestId: 'wormhole',
  surface: 'terminal',
  props: {
    title: 'Wormhole',
    isFocused: true,
    bodyColumns: 120,
    placement: 'full',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('/wormhole opens the little wormhole in the window, and his head pushes through', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const ran = await $.command.run({ command: 'wormhole', args: '', origin: { kind: 'composer' } } as never)
  expect(JSON.stringify(ran)).toMatch(/Saprel tears open a wormhole/)
  const ui = await $.ui.mount({
    plugin: 'saprel',
    component: 'Underlay',
    surface: 'terminal',
    props: { isWorking: false },
  } as never)
  await ui.resize({ columns: 120, rows: 40, in: 'rain' } as never)
  await ui.advance(5000)
  // The tear and the head go by the wall clock (Date.now), not the frame clock
  // advance moves, so this proves the wormhole opened, not how far the head is out.
  const rim = await ui.findAll({ in: 'rain', type: 'Text', text: /@/ })
  expect(rim.length).toBeGreaterThan(0)
  await ui.unmount()
})

const CRACK = /[-|/\\]/
type El = { text: string; children: unknown[] }
// The screen's rows, top to bottom: the Texts whose children are Texts (runs), not strings.
const screenRows = (els: El[]) => els.filter(e => e.children.some(ch => typeof ch !== 'string')).map(e => e.text)
const countCrack = (rows: string[]) => rows.reduce((n, r) => n + [...r].filter(ch => CRACK.test(ch)).length, 0)

test('stepping in, the centre of the screen cracks first, then opens into the swirl', async $ => {
  const ui = await $.ui.mount(PANE)
  // 150 ms ticks: 10 of cracking, 5 of opening (ART.crack), then the wormhole itself.
  await ui.advance(300)
  const rows = screenRows(await ui.findAll({ in: 'portal', type: 'Text' }))
  expect(rows.length).toBeGreaterThan(20)
  const mid = rows[Math.floor(rows.length / 2)] ?? ''
  const cx = Math.floor(mid.length / 2)
  expect(mid[cx]).toBe('*')
  // crack glyphs right beside the centre, nothing of the wormhole yet
  expect(CRACK.test(mid.slice(cx - 3, cx + 4))).toBe(true)
  expect((await ui.findAll({ in: 'portal', type: 'Text', text: /[@O█▀▄]|Esc leaves/ })).length).toBe(0)
  const early = countCrack(rows)

  await ui.advance(900) // tick ~8: still cracking, and further out
  const late = countCrack(screenRows(await ui.findAll({ in: 'portal', type: 'Text' })))
  expect(late).toBeGreaterThan(early * 2)
  expect((await ui.findAll({ in: 'portal', type: 'Text', text: /@/ })).length).toBe(0)

  await ui.advance(450) // tick ~11: the hole is opening, its rim and the swirl show
  expect((await ui.findAll({ in: 'portal', type: 'Text', text: /@/ })).length).toBeGreaterThan(0)

  await ui.advance(1500) // past the intro: the head and its words
  expect((await ui.findAll({ in: 'portal', type: 'Text', text: /Esc leaves the wormhole/ })).length).toBeGreaterThan(0)
  expect((await ui.findAll({ in: 'portal', type: 'Text', text: /[█▀▄]/ })).length).toBeGreaterThan(0)
  await ui.unmount()
})

// Claude Code refuses a Client tree serializing to more than 100000 characters
// (the user saw it live: the opening swirl drew one Text per cell).
// Live (2026-12-04) the user's big window passed it once the swirl began: the size grew
// with the window, so every frame is checked up to 600x160 and well past the intro.
for (const [cols, lines] of [[120, 40], [320, 90], [480, 130], [600, 160]] as const) {
  test(`every frame, crack to wormhole, stays under the 100000-character tree cap at ${cols}x${lines}`, async ($, on) => {
    on('state.get', busyState as never) // the busy hub: both entities and a full Silk
    const ui = await $.ui.mount(PANE)
    await ui.resize({ columns: cols, rows: lines, in: 'portal' } as never)
    let worst = 0
    let worstTick = -1
    for (let tick = 0; tick < 90; tick++) {
      const root = (await ui.findAll({ in: 'portal', type: 'Box' }))[0]
      // The tree as drawn: type, props, children. FoundElement's `text` repeats every
      // descendant's text at each level, which the engine's tree does not hold.
      const size = JSON.stringify(root ?? null, (k, v) => (k === 'text' ? undefined : v)).length
      if (size > worst) {
        worst = size
        worstTick = tick
      }
      await ui.advance(150)
    }
    console.log(`TREE ${cols}x${lines} worst ${worst} chars at tick ${worstTick}`)
    expect(worst).toBeGreaterThan(1000)
    expect(worst).toBeLessThan(90000)
    await ui.unmount()
  })
}

// A row one cell wider than the window wraps, so the head's rows came out with a gap
// between each (user saw it live 2026-12-04).
// The busy hub too, at a width where the inchworm is shown and one where it is not.
for (const [cols, busy] of [[120, false], [120, true], [50, true], [600, true]] as const) {
  test(`no row of the crack or the wormhole is wider than the window (${cols} cols${busy ? ', busy hub' : ''})`, async ($, on) => {
    if (busy) on('state.get', busyState as never)
    const ui = await $.ui.mount(PANE)
    await ui.resize({ columns: cols, rows: 40, in: 'portal' } as never)
    let widest = 0
    let narrowest = Infinity
    for (let tick = 0; tick < 60; tick++) {
      for (const row of screenRows(await ui.findAll({ in: 'portal', type: 'Text' }))) {
        widest = Math.max(widest, [...row].length)
        narrowest = Math.min(narrowest, [...row].length)
      }
      await ui.advance(150)
    }
    console.log(`ROWS ${cols}${busy ? ' busy' : ''} widest ${widest} narrowest ${narrowest}`)
    expect(widest).toBe(cols)
    expect(narrowest).toBe(cols)
    await ui.unmount()
  })
}

// IW4: the hub shows both entities side by side, the Silk between them with each line's
// translation, Saprel's debrief and the inchworm's words.
test('the hub shows both heads, the Silk with translations, and both voices', async ($, on) => {
  on('state.get', busyState as never)
  const ui = await $.ui.mount(PANE)
  await ui.resize({ columns: 120, rows: 60, in: 'portal' } as never)
  await ui.advance(3000) // past the crack intro
  const root = (await ui.findAll({ in: 'portal', type: 'Box' }))[0]
  const tree = JSON.stringify(root ?? null, (k, v) => (k === 'text' ? undefined : v))
  const rows = screenRows(await ui.findAll({ in: 'portal', type: 'Text' }))
  // Saprel's head (its body green) and the inchworm (its red body), on the same top-band rows.
  expect(tree).toContain(ART.face.palette.h!)
  expect(tree).toContain(ART.inchworm.palette.r!)
  const bandRow = rows.findIndex(r => /[█▀▄]/.test(r))
  expect(bandRow).toBeGreaterThan(-1)
  const both = rows.slice(bandRow, bandRow + 4).filter(r => /[█▀▄]/.test(r.slice(0, 20)) && /[█▀▄]/.test(r.slice(-30)))
  expect(both.length).toBeGreaterThan(0)
  // Between the heads: the last Silk lines.
  expect(rows.slice(bandRow, bandRow + 4).join('\n')).toContain('SENSE debug-leftover 4')
  const all = rows.join('\n')
  // Both voices: Saprel's debrief opening and the inchworm's words.
  expect(all).toMatch(/the inchworm/)
  expect(all).toContain('I measured the last 40 steps of the work')
  expect(all.replace(/\s+/g, ' ')).toContain('I drafted one skill rule for shell-read')
  expect(all).toMatch(/the Silk \(40 lines\)/)
  // Silk lines with their translations beside them (or wrapped just under, when long).
  for (const line of ['HEAR dead-code 12', 'CAUSE dead-code DRIFT']) {
    const at = rows.findIndex(r => r.includes(line))
    expect(at).toBeGreaterThan(-1)
    const english = translate(line)
    expect(english.length).toBeGreaterThan(0)
    expect(rows.slice(at, at + 4).join(' ').replace(/\s+/g, ' ')).toContain(english)
  }
  expect(rows.find(r => r.includes('HEAR dead-code 12') && r.includes(translate('HEAR dead-code 12')))).toBeDefined()
  await ui.unmount()
})

test('a narrow hub shows Saprel alone in its band and still fits', async ($, on) => {
  on('state.get', busyState as never)
  const ui = await $.ui.mount(PANE)
  await ui.resize({ columns: 50, rows: 40, in: 'portal' } as never)
  await ui.advance(3000)
  const root = (await ui.findAll({ in: 'portal', type: 'Box' }))[0]
  const tree = JSON.stringify(root ?? null, (k, v) => (k === 'text' ? undefined : v))
  expect(tree).toContain(ART.face.palette.h!)
  expect(tree).not.toContain(ART.inchworm.palette.r!)
  await ui.unmount()
})

// The user (2026-12-04): a conscious, well-spoken debrief of counts, two paragraphs at
// most, no file paths or code lines.
test('the debrief speaks the counts in at most two paragraphs, with no file lines', () => {
  const said = debrief({
    name: 'Saprel',
    counts: { 'dead code': 12, 'debug leftover': 4, 'commented-out code': 7, 'stale marker': 3, 'skipped test': 1 },
    eaten: 9,
    total: 27,
    branch: 'caterpillar',
    silk: [],
    worm: '',
  })
  console.log(`DEBRIEF\n${said.join('\n\n')}`)
  expect(said.length).toBeLessThanOrEqual(2)
  const all = said.join(' ')
  for (const n of ['I am Saprel', '12 pieces of dead code', '4 debug leftovers', '7 blocks', '3 promises', 'one test', '27 things', 'eaten 9'])
    expect(all).toContain(n)
  expect(all).not.toMatch(/\w+\.(ts|tsx|js|py|rs):\d+/)
  expect(debrief({ name: 'Saprel', counts: {}, eaten: 0, total: 0, branch: 'caterpillar', silk: [], worm: '' })[0]).toMatch(/Nothing rotten/)
})

test('inside the wormhole the caterpillar head is drawn', async $ => {
  const ui = await $.ui.mount(PANE)
  await ui.advance(3000) // past the crack intro
  const blocks = await ui.findAll({ in: 'portal', type: 'Text', text: /[█▀▄]/ })
  expect(blocks.length).toBeGreaterThan(0)
  await ui.unmount()
})
