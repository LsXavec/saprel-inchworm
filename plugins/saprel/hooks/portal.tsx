import type { ClientModule } from 'claude-code'

import { ART } from './caterpillar-art'

// Inside the wormhole, the hub of the entities: purple swirling walls, the caterpillar's
// head on the left, the inchworm on the right, the Silk between them, and what each
// says to the user. ↑/↓ scroll, Esc leaves.

/** One Silk line as the hub shows it: who said it, the line, its plain-English translation. */
export type HubSilk = { who: 'saprel' | 'inchworm'; line: string; english: string }

/** counts: rot found per kind (all of it, not only what is listed); eaten: bites committed.
 *  silk: the channel, oldest first (translated by register.tsx); worm: the inchworm's words. */
export type Props = {
  name: string
  counts: Record<string, number>
  eaten: number
  total: number
  branch: string
  silk: HubSilk[]
  worm: string
}
type State = { t: number; scroll: number }

const VOID = '#0d0014'
const PURPLES = ['#2a0a3d', '#4b1470', '#7a2bb0', '#b14dff', '#e0a8ff'] as const
const SPEECH = '#e0a8ff'
const SAY_DIM = '#9a6bc4'
const ROT = '#a3b52a'

// The caterpillar's head (same art as in the window), facing you.
// The frames live in caterpillar-art.ts (the viewer mod shows them live).
const PAL = ART.face.palette
const HEAD = ART.face.frames
const FACE_W = Math.max(...HEAD.map(f => f[0]?.length ?? 0))
// The inchworm (ART.inchworm), side view facing Saprel across the Silk.
const WORM = ART.inchworm
const WORM_W = Math.max(...WORM.frames.map(f => f[0]?.length ?? 0))
const WORM_SAY = '#ef9a9a'
const WORM_DIM = '#b56565'
// Below this many columns between the two heads, the hub shows Saprel alone in its top band.
const MIN_SILK_W = 16

// How it speaks of each kind of rot, one count at a time. The file lines stay out of
// sight: it tells you what it senses, not where (user 2026-12-04).
const ORDER = ['dead code', 'debug leftover', 'commented-out code', 'stale marker', 'skipped test']
const plural = (n: number, one: string, many: string) => (n === 1 ? `one ${one}` : `${n} ${many}`)
const SPEAK: Record<string, (n: number) => string> = {
  'dead code': n => `${plural(n, 'piece', 'pieces')} of dead code that nothing calls anymore`,
  'debug leftover': n => `${plural(n, 'debug leftover', 'debug leftovers')} still whispering into the logs`,
  'commented-out code': n => `${plural(n, 'block', 'blocks')} of old code wrapped in comments like a shroud`,
  'stale marker': n => `${plural(n, 'promise', 'promises')} written as TODOs and left to curdle`,
  'skipped test': n => `${plural(n, 'test', 'tests')} switched off, guarding nothing`,
}

function list(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** What it found, said as a creature that feels the rot: two short paragraphs at most. */
export function debrief(p: Props): string[] {
  const kept = `only on my own branch, "${p.branch}", so your files are never touched`
  const ate =
    p.eaten > 0
      ? `So far I have eaten ${p.eaten}, ${kept}. What I eat waits for your word: /caterpillar shows you how to keep it or throw it away.`
      : `I have eaten nothing yet. I take every piece I find, ${kept}.`
  const said = ORDER.filter(k => (p.counts[k] ?? 0) > 0).map(k => SPEAK[k]?.(p.counts[k] ?? 0) ?? '')
  if (p.total === 0 || said.length === 0)
    return [`Nothing rotten here... for now. But code always rots, eventually, and I will keep crawling.${p.eaten > 0 ? ` I have eaten ${p.eaten} so far.` : ''}`]
  return [
    `You came. I am ${p.name}. I crawled through every file in this place, and I can feel what is rotting in it: ${list(said)}. ${p.total === 1 ? 'It is' : `${p.total} things in all, and every one is`} real rot; I tasted the evidence before I named it.`,
    ate,
  ]
}

function hash(n: number): number {
  n = (n ^ 61) ^ (n >>> 16)
  n = n + (n << 3)
  n = n ^ (n >>> 4)
  n = Math.imul(n, 0x27d4eb2d)
  n = n ^ (n >>> 15)
  return n >>> 0
}

type Seg = { text: string; color?: string; backgroundColor?: string; bold?: boolean }
type Line = Seg[]

/** Adjacent segments of the same style, joined. */
function merge(line: Line): Line {
  const out: Line = []
  for (const s of line) {
    const last = out[out.length - 1]
    if (last && last.color === s.color && last.backgroundColor === s.backgroundColor && last.bold === s.bold)
      last.text += s.text
    else out.push({ ...s })
  }
  return out
}

function wrap(text: string, width: number, indent = ''): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if ((line + ' ' + word).trim().length > width - indent.length && line !== '') {
      out.push(indent + line)
      line = word
    } else line = line === '' ? word : `${line} ${word}`
  }
  if (line !== '') out.push(indent + line)
  return out
}

const SWIRL_BLOCK = 6
const SWIRL_RUNS = 60
// The engine refuses a Client tree over 100000 characters, and every drawn cell is one
// character of it: a window bigger than this many cells is drawn in its top rows only.
const MAX_CELLS = 40000

/** The swirling wall of the wormhole: one row. */
function swirl(W: number, row: number, t: number): Line {
  const segs: Line = []
  // At most SWIRL_RUNS colour blocks a row: at 600 columns, 6-cell blocks made the four
  // swirl rows a third of the tree, and the hub's text pushed it over 90000 (IW4).
  const block = Math.max(SWIRL_BLOCK, Math.ceil(W / SWIRL_RUNS))
  for (let c = 0; c < W; c++) {
    // One colour per block of cells (the glyphs still vary per cell): each
    // colour change is a new Text, and a colour per cell overflowed the tree cap live.
    const b = Math.floor(c / block) * block
    const v = Math.sin(b / 3 + row * 1.7 - t / 3) + Math.sin(b / 7 - t / 5 + row)
    const i = Math.max(0, Math.min(4, Math.floor((v + 2) * 1.25)))
    const ch = ' .:*oO@'[Math.min(6, i + (hash(c * 7 + row + Math.floor(t / 4)) % 2))] ?? '.'
    segs.push({ text: ch, color: PURPLES[i] ?? '#4b1470', backgroundColor: VOID })
  }
  return segs
}

// ── entering: the screen cracks from its centre, then the hole opens ──
// The crack's shape and timing live in caterpillar-art.ts (ART.crack).
const CRACK = ART.crack
export const INTRO_TICKS = CRACK.crackTicks + CRACK.openTicks
const MOVE: Record<string, [number, number, string]> = {
  r: [1, 0, '-'],
  l: [-1, 0, '-'],
  u: [0, -1, '|'],
  d: [0, 1, '|'],
  e: [1, -1, '/'],
  z: [-1, 1, '/'],
  q: [-1, -1, '\\'],
  c: [1, 1, '\\'],
}

/** The crack's cells at tick t (0-based), `${col},${row}` -> drawn cell. */
function crackCells(W: number, H: number, t: number): Map<string, Seg> {
  const cx = Math.floor(W / 2)
  const cy = Math.floor(H / 2)
  const p = Math.min(1, (t + 1) / CRACK.crackTicks) ** 1.6
  const cells = new Map<string, Seg>()
  for (const branch of CRACK.branches) {
    const shown = Math.round(p * branch.length)
    let x = cx
    let y = cy
    for (let i = 0; i < shown; i++) {
      const m = MOVE[branch[i] ?? '']
      if (!m) continue
      x += m[0]
      y += m[1]
      if (x < 0 || x >= W || y < 0 || y >= H) break
      const isTip = p < 1 && i >= shown - 2
      const key = `${x},${y}`
      if (!isTip && cells.has(key)) continue
      cells.set(key, isTip ? { text: m[2], color: CRACK.tip, bold: true } : { text: m[2], color: CRACK.color })
    }
  }
  cells.set(`${cx},${cy}`, { text: '*', color: CRACK.core, bold: true })
  return cells
}

/** The whole screen while entering: crack, then a widening hole onto the swirl. */
function crackScreen(W: number, H: number, t: number): Line[] {
  const cells = crackCells(W, H, t)
  const cx = Math.floor(W / 2)
  const cy = Math.floor(H / 2)
  const k = t - CRACK.crackTicks // ticks into the opening, < 0 while cracking
  const R = Math.sqrt((W / 2) ** 2 + H ** 2) // cells are twice as tall as wide
  const radius = k < 0 ? -1 : ((k + 1) / CRACK.openTicks) * R
  const out: Line[] = []
  for (let r = 0; r < H; r++) {
    const line: Line = []
    for (let c = 0; c < W; c++) {
      const d = Math.sqrt((c - cx) ** 2 + ((r - cy) * 2) ** 2)
      let seg: Seg
      // Styles kept few so runs stay long: the engine refuses a tree over 100000
      // characters, and each style change is a new Text. Blank cells take the
      // crack's colour (a space shows none) so the crack merges into their runs;
      // the hole is one purple, its texture in the glyphs.
      if (d < radius - 1.5) {
        const ch = ' .:*oO'[1 + (hash(c * 31 + r * 7 + t) % 5)] ?? '.'
        seg = { text: ch, color: PURPLES[3], backgroundColor: VOID }
      } else if (d < radius) seg = { text: '@', color: PURPLES[4], backgroundColor: VOID }
      else seg = cells.get(`${c},${r}`) ?? { text: ' ', color: CRACK.color }
      line.push(seg)
    }
    out.push(merge(line))
  }
  return out
}

/** Pixel art as 4 rows of half blocks (8 px tall), `width` cells wide. */
function pixelRows(pal: Record<string, string>, frames: string[][], frame: number, width: number): Line[] {
  const px = frames[frame % frames.length] ?? frames[0] ?? []
  const rows: Line[] = []
  for (let y = 0; y < 4; y++) {
    const line: Line = []
    for (let x = 0; x < width; x++) {
      const a = pal[px[y * 2]?.[x] ?? '.']
      const b = pal[px[y * 2 + 1]?.[x] ?? '.']
      // Few styles, long runs (the tree cap): a blank takes its left neighbour's colour (a
      // space shows none) and a full block sits on the void, so both merge into runs.
      if (!a && !b) line.push({ text: ' ', color: line[line.length - 1]?.color, backgroundColor: VOID })
      else if (a && b) line.push(a === b ? { text: '█', color: a, backgroundColor: VOID } : { text: '▀', color: a, backgroundColor: b })
      else if (a) line.push({ text: '▀', color: a, backgroundColor: VOID })
      else line.push({ text: '▄', color: b ?? VOID, backgroundColor: VOID })
    }
    rows.push(line)
  }
  return rows
}

const headRows = (frame: number) => pixelRows(PAL, HEAD, frame, FACE_W)
const wormRows = (frame: number) => pixelRows(WORM.palette, WORM.frames, frame, WORM_W)

/** The hub's text as lines: Saprel's debrief, the inchworm's words, then the Silk with each
 *  line's translation dimmed beside it (wrapped under it when it does not fit). */
function script(p: Props, W: number): Line[] {
  const width = Math.max(10, Math.min(W - 2, 92))
  const blank: Line = [{ text: ' ', backgroundColor: VOID }]
  const head = (text: string, color: string): Line => [{ text: `  ${text}`, color, bold: true, backgroundColor: VOID }]
  const out: Line[] = []
  debrief(p).forEach((para, i) => {
    if (i > 0) out.push(blank)
    for (const l of wrap(para, width, '  ')) out.push([{ text: l, color: i === 0 ? SPEECH : SAY_DIM, backgroundColor: VOID }])
  })
  out.push(blank, head('the inchworm', WORM_SAY))
  for (const l of wrap(p.worm, width, '  ')) out.push([{ text: l, color: WORM_SAY, backgroundColor: VOID }])
  out.push(blank, head(`the Silk (${p.silk.length} ${p.silk.length === 1 ? 'line' : 'lines'})`, SAY_DIM))
  // A Silk row holds the line and its translation side by side, so it may be wider than prose.
  const silkW = Math.max(10, Math.min(W - 2, 140))
  if (p.silk.length === 0) out.push([{ text: '  quiet: neither has said anything yet.', color: SAY_DIM, backgroundColor: VOID }])
  for (const s of p.silk) {
    const said = `  ${s.who === 'saprel' ? 'S' : 'I'} ${s.line}`
    const color = s.who === 'saprel' ? SPEECH : WORM_SAY
    const dim = s.who === 'saprel' ? SAY_DIM : WORM_DIM
    if (said.length + 3 + s.english.length <= silkW) {
      out.push([
        { text: said, color, backgroundColor: VOID },
        { text: `   ${s.english}`, color: dim, backgroundColor: VOID },
      ])
    } else {
      for (const l of wrap(said.trim(), width, '  ')) out.push([{ text: l, color, backgroundColor: VOID }])
      for (const l of wrap(s.english, width, '      ')) out.push([{ text: l, color: dim, backgroundColor: VOID }])
    }
  }
  return out
}

/** The top band: Saprel's head and greeting, the last Silk lines between, the inchworm on the right.
 *  Every row is exactly W cells (one more wraps every row). */
function band(p: Props, W: number, t: number): Line[] {
  const head = headRows(t < 40 ? Math.floor(t / 2) : 1)
  const greeting = ['psst...', `I am ${p.name}.`, 'come closer.', `${p.total} rotten things.`]
  const mid = W - 2 - FACE_W - 3 - 2 - WORM_W - 2
  const withWorm = mid >= MIN_SILK_W
  // The inchworm steps through its frames slowly (one frame per 3 ticks).
  const worm = withWorm ? wormRows(Math.floor(t / 3)) : []
  const last = p.silk.slice(-4)
  const fit = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s.padEnd(n))
  return head.map((h, i) => {
    if (!withWorm)
      return [
        { text: '  ', backgroundColor: VOID },
        ...h,
        { text: '   ', backgroundColor: VOID },
        { text: fit(greeting[i] ?? '', W - 5 - FACE_W), color: i === 3 ? ROT : SPEECH, bold: i < 2, backgroundColor: VOID },
      ]
    // The middle: Saprel's greeting while the Silk is quiet, else its last 4 lines.
    const s = last[i]
    const text = last.length === 0 ? (greeting[i] ?? '') : s ? s.line : ''
    const color = last.length === 0 ? (i === 3 ? ROT : SPEECH) : s?.who === 'inchworm' ? WORM_SAY : SPEECH
    const align = s?.who === 'inchworm' ? (x: string) => fit(x, mid).trimEnd().padStart(mid) : (x: string) => fit(x, mid)
    return [
      { text: '  ', backgroundColor: VOID },
      ...h,
      { text: '   ', backgroundColor: VOID },
      { text: align(text), color, bold: last.length === 0 && i < 2, backgroundColor: VOID },
      { text: '  ', backgroundColor: VOID },
      ...(worm[i] ?? []),
      { text: '  ', backgroundColor: VOID },
    ]
  })
}

const Portal: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements

  if (surface.state === undefined) {
    let t = 0
    let scroll = 0
    surface.every(150, () => {
      t++
      surface.setState({ t, scroll })
    })
    surface.onKey(k => {
      if (k.key === 'down' || k.key === 'j') scroll++
      else if (k.key === 'up' || k.key === 'k') scroll = Math.max(0, scroll - 1)
      else if (k.key === 'pagedown' || k.key === ' ') scroll += 10
      else if (k.key === 'pageup') scroll = Math.max(0, scroll - 10)
      else return
      surface.setState({ t, scroll })
    })
    surface.setState({ t: 0, scroll: 0 })
  }

  const W = Math.max(40, surface.columns || 80)
  const H = Math.max(14, Math.min(surface.rows || 24, Math.floor(MAX_CELLS / W)))
  // One Text per run of same-styled cells: the engine refuses a tree over 100000 characters.
  const draw = (line: Line) => (
    <Text>
      {merge(line).map(s => (
        <Text
          {...(s.color ? { color: s.color } : {})}
          {...(s.backgroundColor ? { backgroundColor: s.backgroundColor } : {})}
          {...(s.bold ? { bold: true } : {})}
        >
          {s.text}
        </Text>
      ))}
    </Text>
  )

  // Stepping in: the screen cracks from the centre, then opens (skipped with reduced motion).
  const raw = surface.state?.t ?? 0
  if (!surface.isMotionReduced && raw < INTRO_TICKS) {
    return <Box flexDirection="column">{crackScreen(W, H, raw).map(l => draw(l))}</Box>
  }
  const t = surface.isMotionReduced ? 0 : raw - INTRO_TICKS

  // Saprel's head talks (jaw) for a while, then rests; the inchworm keeps measuring.
  const top = band(props, W, t)

  const body = script(props, W)
  const room = Math.max(1, H - 2 - 4 - 1 - 2 - 1)
  const maxScroll = Math.max(0, body.length - room)
  const scroll = Math.min(surface.state?.scroll ?? 0, maxScroll)
  const shown = body.slice(scroll, scroll + room)
  while (shown.length < room) shown.push([{ text: ' ', backgroundColor: VOID }])

  const footer = ` ${maxScroll > 0 ? '↑/↓ scroll · ' : ''}Esc leaves the wormhole `
  const pad = (line: Line): Line => {
    const len = line.reduce((n, s) => n + s.text.length, 0)
    return len < W ? [...line, { text: ' '.repeat(W - len), backgroundColor: VOID }] : line
  }

  return (
    <Box flexDirection="column">
      {draw(swirl(W, 0, t))}
      {draw(swirl(W, 1, t))}
      {top.map(l => draw(pad(l)))}
      {draw(pad([{ text: ' ', backgroundColor: VOID }]))}
      {shown.map(l => draw(pad(l)))}
      {draw(pad([{ text: footer, color: SAY_DIM, backgroundColor: VOID }]))}
      {draw(swirl(W, 2, t))}
      {draw(swirl(W, 3, t))}
    </Box>
  )
}

export default Portal
