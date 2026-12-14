import { expect, test } from 'claude-code/testing'

import { EMPTY_JANITOR } from '../hooks/janitor'

// The release's underlay (worm-release WR2; replaces the home mod's underlay test, whose rain is the home theme):
// nothing of the caterpillar's behind the window while his wormhole is shut, resting or eating; the crack once it opens.
for (const mode of ['resting', 'eating'] as const) {
  test(`the window shows nothing of the caterpillar while he is ${mode} with the wormhole shut`, async ($, on) => {
    const j = { ...EMPTY_JANITOR, mode, target: 'src/a.ts:3: console.log("x")', rot: ['src/a.ts:3: console.log("x")'] }
    on('state.get', () => ({ value: { value: { shape: 'janitor-2', value: j }, version: 1 } }))
    const ui = await $.ui.mount({
      plugin: 'saprel',
      component: 'Underlay',
      surface: 'terminal',
      props: { isWorking: false },
    } as never)
    expect((await ui.findAll({ type: 'Client' } as never)).length).toBe(0)
    await ui.unmount()
  })
}

test('an open wormhole draws its crack behind the window', async ($, on) => {
  const j = { ...EMPTY_JANITOR, portalSince: Date.now(), rot: ['src/a.ts:3: console.log("x")'] }
  on('state.get', () => ({ value: { value: { shape: 'janitor-2', value: j }, version: 1 } }))
  const ui = await $.ui.mount({
    plugin: 'saprel',
    component: 'Underlay',
    surface: 'terminal',
    props: { isWorking: false },
  } as never)
  await ui.resize({ columns: 120, rows: 40, in: 'rain' } as never)
  await ui.advance(3000)
  expect((await ui.findAll({ in: 'rain', type: 'Text' } as never)).length).toBeGreaterThan(0)
  await ui.unmount()
})
