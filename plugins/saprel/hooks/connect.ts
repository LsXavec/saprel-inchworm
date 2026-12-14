import type { EngineInterface } from 'claude-code'

import { toolPath } from './toolpath'

// ─────────────────────────────────────────────────────────────────────────────
// CONNECT, as released (worm-release WR3, seam 3): the plugin starts Saprel and the inchworm only in a repo bound by
// `/inchworm tend [repo]`. The binding itself (worktrees, empty ledgers, test command, the marker) is connect.js's,
// shipped in this plugin; this module only asks it and reads its marker. Release only: the home mod has no twin.
// ─────────────────────────────────────────────────────────────────────────────

type Engine = EngineInterface

export const CONNECT_JS = 'hub-tools/wormrelease/connect.js'
/** Written by connect.js once a repo is bound; the plugin starts its creatures where it finds one. */
export const MARKER = '.work/saprel/connect.json'

export type Connected = { ok: boolean; top: string | null; line: string }

/** The repo the session is in when it is connected, else null (no repo, or never connected, or a worker's checkout). */
export async function connectedTop($: Engine, cwd: string): Promise<string | null> {
  try {
    const r = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 30_000 })
    const top = r.stdout.trim()
    if (r.exitCode !== 0 || top === '') return null
    await $.fs.read(`${top}/${MARKER}`)
    return top
  } catch {
    return null
  }
}

/** Binds `repo` (connect.js); its one line says what it made, kept, or why it refused. */
export async function connectRepo($: Engine, repo: string, cwd: string): Promise<Connected> {
  try {
    const r = await $.process.run(['node', toolPath($, '', CONNECT_JS), repo], { cwd, timeoutMs: 120_000 })
    const last = r.stdout.trim().split('\n').pop() ?? ''
    const j = JSON.parse(last) as { ok?: boolean; top?: string | null; line?: string }
    return { ok: j.ok === true, top: j.top ?? null, line: String(j.line ?? `connect exited ${r.exitCode}`) }
  } catch (error) {
    return { ok: false, top: null, line: `Could not connect: ${String(error)}` }
  }
}
