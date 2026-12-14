import { read } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { atom } from 'claude-code'

import { connectedTop, connectRepo } from './connect'
import { readDrafts } from './drafts'
import { inchwormCommand, readInchworm, startInchworm, words } from './inchworm'
import { bite, biteReport, EMPTY_JANITOR, enterWormhole, NAME, openWormhole, registerJanitor, startJanitor } from './janitor'
import { EMPTY_SILK, translate } from './silk'
import { readTend } from './tend'
import { startTending, tendNow, tendReport, tendStatus } from './wormtend'

// The release's hooks module (worm-release WR2): Saprel the caterpillar and the inchworm, without the home
// workspace theme (desk pane, green chat restyle). The export script copies it to plugins/saprel/hooks/register.tsx;
// the live mod's register.tsx stays home. Edit this file, never the export output.

// The janitor's state, as janitor.ts keeps it (same key and shape).
const janitor = atom({ plugin: 'saprel', key: 'janitor' } as const, EMPTY_JANITOR, { shape: 'janitor-2' })
// The Silk channel, read only here (silk.ts `say()` is its one writer; same key and shape).
type Engine = EngineInterface
const silk = atom({ plugin: 'saprel', key: 'silk' } as const, EMPTY_SILK, { shape: 'silk-1' })
const WORMHOLE = 'wormhole'

// The repo this session's creatures were started in (once per session: their timers and commands register once).
let startedIn: string | null = null

/** Starts both creatures in a connected repo, once per session; false when they already run in another repo. */
async function startCreatures($: Engine, top: string): Promise<boolean> {
  if (startedIn !== null) return startedIn === top
  startedIn = top
  await startJanitor($, top)
  // The inchworm measures the work beside him (watch mode: it changes nothing).
  startInchworm($, top)
  // It tends what Saprel hands over (knobs), only while he rests with nothing edible.
  void startTending($, top).catch(error => $.ui.log(`inchworm: tend: ${String(error)}`, { to: 'debug' }))
  return true
}

/** At session start: the creatures wake only in a repo `/inchworm tend` connected. */
async function wakeIfConnected($: Engine, cwd: string): Promise<void> {
  const top = await connectedTop($, cwd)
  if (top) await startCreatures($, top)
}

/**
 * `/inchworm tend [repo]`: binds a repo (connect.js: worktrees, empty ledgers, test command), starts both creatures and
 * Saprel's first bite. In a connected repo with no repo named it tends one knob now, as before.
 */
async function tendCommand($: Engine, args: string, cwd: string): Promise<string> {
  const repo = args.replace(/^\s*tend\b/i, '').trim()
  if (repo === '' && (await connectedTop($, cwd)) !== null) return tendNow($)
  const c = await connectRepo($, repo === '' ? cwd : repo, cwd)
  if (!c.ok || c.top === null) return c.line
  if (!(await startCreatures($, c.top))) return `${c.line} They already work in ${startedIn} this session; open a session in ${c.top} to start them there.`
  return `${c.line} ${await bite($, true)}`
}

export const register: Register = on => {
  registerJanitor(on)
  // A bite or a tend finished: take its report so it doesn't land in the chat (one agent.report hook per mod).
  on('agent.report', async ($, e, next) => (await biteReport($, e)) ?? (await tendReport($, e)) ?? next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'wormhole',
      description: `${NAME} opens his wormhole in the window: /wormhole [enter]`,
    })
    await $.command.register({
      name: 'inchworm',
      description: 'The inchworm: /inchworm tend [repo] connects a repo (Saprel and the inchworm start there) or, connected, tends one knob now; /inchworm trial runs the replay trial of its open draft; /inchworm hold|release switches its tending',
    })
    const result = await next(e)
    // Repo lookup and worktree setup run in the background, never blocking startup; nothing starts unconnected.
    void wakeIfConnected($, e.cwd).catch(error => $.ui.log(`caterpillar: ${String(error)}`, { to: 'debug' }))

    return result
  })

  // The wormhole's crack, behind the window (fullscreen layout); nothing drawn while it is shut.
  on('ui.render', { component: 'Underlay' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const j = await read($, janitor)
    if (j.portalSince === 0) return next(e)
    const { Box, Client } = $.ui.resolve({ ...e, surface: 'terminal' as const })
    const portal = { since: j.portalSince, count: j.rot.length }

    return (
      <Box width="100%" height="100%">
        <Client key="rain" module="./underlay.tsx" props={{ busy: e.props.isWorking, portal }} width="100%" height="100%" />
      </Box>
    )
  })

  // The wormhole is open: a way in, just above the prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const j = await read($, janitor)
    if (j.portalSince === 0) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text color="#b14dff">◉ </Text>
        <Text color="#e0a8ff">{NAME} opened a wormhole: he found {j.rot.length} pieces of real rot </Text>
        <Button
          key="enter-wormhole"
          label="enter the wormhole"
          onPress={async () => {
            await enterWormhole($)
            await $.ui.open({ id: WORMHOLE, title: 'Wormhole', placement: 'full', closeOnEscape: true })
          }}
        />
      </Box>
    )
  })

  // /wormhole: it opens its little wormhole in the window; /wormhole enter steps inside.
  on('command.run', { command: 'wormhole' }, async ($, e) => {
    if (e.args.trim() === 'enter') {
      await enterWormhole($)
      void $.ui.open({ id: WORMHOLE, title: 'Wormhole', placement: 'full', closeOnEscape: true })
      return { text: 'You step into the wormhole...' }
    }
    await openWormhole($)
    return { text: `${NAME} tears open a wormhole, top right. /wormhole enter to step inside.` }
  })

  // /inchworm: its words; trial, tend, status, hold|release (as in the home mod).
  on('command.run', { command: 'inchworm' }, async ($, e) => {
    const a = e.args.trim().toLowerCase()
    if (a === 'tend' || a.startsWith('tend ')) return { text: await tendCommand($, e.args, e.cwd) }
    if (a === 'status') return { text: `${await inchwormCommand($, e.args)} ${await tendStatus($)}` }
    return { text: await inchwormCommand($, e.args) }
  })

  // Inside the wormhole: the caterpillar explains what it found.
  on('ui.render', { component: 'Pane', requestId: WORMHOLE }, async ($, e) => {
    const j = await read($, janitor)
    const counts: Record<string, number> = {}
    for (const r of j.rot) {
      const kind = r.split(' · ')[0] ?? ''
      counts[kind] = (counts[kind] ?? 0) + 1
    }
    const channel = (await read($, silk)).lines.map(l => ({ who: l.who, line: l.line, english: translate(l.line) }))
    const worm = words(await readInchworm($), (await readDrafts($)).open, await readTend($))
    const portalProps = { name: NAME, counts, eaten: j.eaten, total: j.rot.length, branch: 'caterpillar', silk: channel, worm }
    if (e.surface !== 'terminal') {
      const { Text } = $.ui.resolve(e)
      return <Text color="#e0a8ff">{NAME} found {j.rot.length} pieces of real rot. Open this in the terminal to step inside.</Text>
    }
    const { Box, Client } = $.ui.resolve({ ...e, surface: 'terminal' as const })

    return (
      <Box flexDirection="column" flexGrow={1}>
        <Client key="portal" module="./portal.tsx" props={portalProps} flexGrow={1} autoFocus />
      </Box>
    )
  })
}
