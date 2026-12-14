import type { ClientModule } from 'claude-code'

import { ART } from './caterpillar-art'

// Faint matrix rain behind the whole window. Everything shows only in blank
// cells, so it never covers the chat. The caterpillar no longer lives here
// (parked top-left it bled through the gaps of Claude's logo); it only shows
// its head through the wormhole.
// portal: the caterpillar opened a wormhole to show you what it found
// (since: when, ms; count: how many findings).
type Props = {
  busy: boolean
  portal?: { since: number; count: number } | null
}

const PORTAL_PURPLES = ['#2a0a3d', '#4b1470', '#7a2bb0', '#b14dff', '#e0a8ff'] as const
const PORTAL_VOID = '#0d0014'
type State = { t: number }
type Cell = { ch: string; color?: string; backgroundColor?: string; bold?: boolean }

const SHADES = ['#06301a', '#0a4a22', '#0f6b2c', '#1fa340'] as const
const GLYPHS = '0123456789ABCDEF<>{}[]=+*#$%&@/\\|;:~^'

// ── the head in the wormhole, as pixel art: two pixels per text cell (half blocks) ──
// The frames live in caterpillar-art.ts (the viewer mod shows them live).
const PAL = ART.palette
const BUG_FRAMES = ART.crawl
const BUG_W = Math.max(...BUG_FRAMES.map(f => f[0]?.length ?? 0))

/** One text cell of the bug from its top and bottom pixels. */
function bugCell(top: string, bottom: string): Cell | null {
  const a = PAL[top]
  const b = PAL[bottom]
  if (!a && !b) return null
  if (a && b) return a === b ? { ch: '█', color: a } : { ch: '▀', color: a, backgroundColor: b }
  return a ? { ch: '▀', color: a } : { ch: '▄', color: b }
}

function hash(n: number): number {
  n = (n ^ 61) ^ (n >>> 16)
  n = n + (n << 3)
  n = n ^ (n >>> 4)
  n = Math.imul(n, 0x27d4eb2d)
  n = n ^ (n >>> 15)
  return n >>> 0
}

const pick = (s: string, n: number) => s[n % s.length] ?? ' '
const keyOf = (c: Cell) => `${c.color ?? ''}|${c.backgroundColor ?? ''}|${c.bold ? 1 : 0}`

const Rain: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements

  if (surface.state === undefined) {
    let t = 0
    surface.every(140, () => {
      t++
      surface.setState({ t })
    })
    surface.setState({ t: 0 })
  }

  const t = surface.isMotionReduced ? 0 : (surface.state?.t ?? 0)
  const W = Math.max(1, surface.columns || 80)
  const H = Math.max(1, surface.rows || 24)

  // ── the wormhole: top-right, where the window is usually blank ──
  const portal = props.portal ?? null
  const age = portal ? Math.max(0, Date.now() - portal.since) : 0
  const prx = 13
  const pry = 5
  const pcx = W - prx - 3
  const pcy = pry + 1
  const hasPortal = portal !== null && W >= 60 && H >= pry * 2 + 4
  const opened = Math.min(1, age / 2500) // it tears open over 2.5 s
  const emerged = Math.max(0, Math.min(1, (age - 2500) / 2000)) // then the head pushes through
  const headPx = BUG_FRAMES[Math.floor(age / 500) % BUG_FRAMES.length] ?? BUG_FRAMES[0] ?? []
  // Facing left, out toward you: mirror the head (its last 15 px become the first).
  const headAt = (x: number, y: number) => headPx[y]?.[BUG_W - 1 - x] ?? '.'
  const headLeft = pcx - 7
  const headTop = pcy - 2
  const headShown = Math.round(emerged * 15) // columns pushed through so far

  const bubble =
    age > 4500
      ? [
          '╭─────────────────────────────────╮',
          '│ psst...                         │',
          '│ come and see what I found.      │',
          `│ ${`${portal?.count ?? 0} pieces of real rot.`.padEnd(31)} │`,
          '│ ↓ enter the wormhole, below ↓   │',
          '╰──────────────────────────────╮  │',
          '                               ╰──╯',
        ]
      : []
  const bubbleX = pcx - prx - 36
  const bubbleY = pcy - 3

  function portalCell(c: number, r: number): Cell | null {
    if (!hasPortal) return null
    // Speech bubble, to the left of the portal.
    const by = r - bubbleY
    const bx = c - bubbleX
    if (bubbleX >= 0 && by >= 0 && by < bubble.length) {
      const ch = bubble[by]?.[bx]
      if (ch !== undefined && ch !== ' ') {
        return { ch, color: by >= 1 && by <= 4 && ch !== '│' ? '#e0a8ff' : '#b14dff' }
      }
    }
    // The head, pushing through from the portal's centre.
    const hx = c - headLeft
    const hy = r - headTop
    if (hx >= 0 && hx < 15 && hy >= 0 && hy < 4 && hx < headShown) {
      const cell = bugCell(headAt(hx, hy * 2), headAt(hx, hy * 2 + 1))
      if (cell) return cell
    }
    // The swirl.
    const dx = (c - pcx) / prx
    const dy = (r - pcy) / pry
    const d = Math.sqrt(dx * dx + dy * dy)
    if (d > opened) return null
    if (d < 0.45 * opened) return { ch: ' ', backgroundColor: PORTAL_VOID }
    const angle = Math.atan2(dy, dx)
    const spin = d * 4 - age / 600 + angle / Math.PI
    const ring = Math.floor((spin - Math.floor(spin)) * 5)
    const rim = d > opened - 0.12
    return {
      ch: rim ? '@' : (' .:*oO'[ring + 1] ?? 'o'),
      color: rim ? (PORTAL_PURPLES[4] ?? '#e0a8ff') : (PORTAL_PURPLES[ring] ?? '#7a2bb0'),
      backgroundColor: PORTAL_VOID,
    }
  }

  const rows = []
  for (let r = 0; r < H; r++) {
    const runs: { key: string; cell: Cell; text: string }[] = []

    for (let c = 0; c < W; c++) {
      let cell: Cell = { ch: ' ' }
      const port = portalCell(c, r)
      if (port) {
        cell = port
      } else if (hash(c + 4441) % 4 === 0) {
        const speed = 1 + (hash(c + 101) % 3) + (props.busy ? 1 : 0)
        const period = H + 10 + (hash(c + 7) % H)
        const trail = 4 + (hash(c + 13) % 8)
        const head = (Math.floor((t * speed) / 3) + hash(c + 29)) % period
        const d = head - r
        let shade = -1
        if (d === 0) shade = 3
        else if (d > 0 && d < trail) shade = d < trail / 3 ? 2 : d < (trail * 2) / 3 ? 1 : 0
        if (shade >= 0) {
          cell = {
            ch: pick(GLYPHS, hash(c * 131 + r * 17 + Math.floor(t / (3 + (c % 4))))),
            color: SHADES[shade],
          }
        }
      }

      const key = keyOf(cell)
      const last = runs[runs.length - 1]
      if (last && last.key === key) last.text += cell.ch
      else runs.push({ key, cell, text: cell.ch })
    }

    rows.push(
      <Text>
        {runs.map(run =>
          run.key === '||0' ? (
            <Text>{run.text}</Text>
          ) : (
            <Text
              {...(run.cell.color ? { color: run.cell.color } : {})}
              {...(run.cell.backgroundColor ? { backgroundColor: run.cell.backgroundColor } : {})}
            >
              {run.text}
            </Text>
          ),
        )}
      </Text>,
    )
  }

  return <Box flexDirection="column">{rows}</Box>
}

export default Rain
