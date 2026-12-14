// ─────────────────────────────────────────────────────────────────────────────
// A plugin config's keys (plan inchworm-tend IT3: a warning fix may change only keys the plugin's own default config has).
// The mod has no YAML library, so this reads the block-YAML subset Bukkit configs use: nested `key: value` maps by
// indentation, `- item` lists (an item's own deeper lines stay in the list's value), `|`/`>` block scalars, values
// that run on over deeper lines (long quotes, flow `{ }`), and comments. Anything else (a tab in the indentation, a
// line at a key's depth that is no key, item or comment) is an error, so a broken file is refused, never half-read.
// Measured on the server's plugins/**/*.yml: see .work/IT3/yamlprobe.mts.
// ─────────────────────────────────────────────────────────────────────────────

export type YamlKeys = { ok: true; keys: Map<string, string> } | { ok: false; error: string }

/** `key: value`; a plain key may hold a colon not followed by a space (`minecraft:lore:`). */
const KEY_RE = /^((?:"[^"]*"|'[^']*'|(?:[^\s#:'"\-{[]|-[^\s:#])(?:[^#:]|:(?=\S))*?))\s*:(?:\s+(.*))?$/

/** A value without its trailing comment (a `#` after a space, outside a leading quote). */
function stripComment(v: string): string {
  const q = v[0] === '"' || v[0] === "'" ? v[0] : ''
  let open = q !== ''
  for (let i = q ? 1 : 0; i < v.length; i++) {
    const c = v[i]!
    if (open) {
      if (c === q) open = false
    } else if (c === '#' && /\s/.test(v[i - 1] ?? ' ')) return v.slice(0, i).trimEnd()
  }
  return v.trimEnd()
}

const unquote = (k: string) => (/^(["']).*\1$/.test(k) ? k.slice(1, -1) : k).trim()

type Frame = { indent: number; path: string; scalar: boolean }

/** Every key path (`a.b.c`) with its value ('' for a map, `[...]` for a list), or why it does not parse. */
export function yamlKeys(text: string): YamlKeys {
  const keys = new Map<string, string>()
  const stack: Frame[] = []
  // Lines deeper than `owner.indent` belong to that key's value or list item: appended, never read as keys.
  // `plain`: an unquoted one-line value: a deeper key-shaped line under it is broken YAML (SnakeYAML refuses it).
  let runOn: { indent: number; path: string; plain?: boolean } | null = null
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n]!
    const body = raw.trim()
    const indent = raw.length - raw.trimStart().length
    if (runOn) {
      if (body === '' || indent > runOn.indent) {
        if (runOn.plain && KEY_RE.test(body)) return { ok: false, error: `line ${n + 1}: a key under a value` }
        if (body !== '') keys.set(runOn.path, `${keys.get(runOn.path)} ${body}`)
        continue
      }
      runOn = null
    }
    if (body === '' || body.startsWith('#') || body === '---' || body === '...') continue
    if (/^ *\t/.test(raw)) return { ok: false, error: `line ${n + 1}: a tab in the indentation` }
    const isItem = body === '-' || body.startsWith('- ')
    // A list may sit at its key's own depth (`key:` then `- a`), so an item keeps a key of equal indent open.
    while (stack.length > 0 && (stack[stack.length - 1]!.indent > indent || (!isItem && stack[stack.length - 1]!.indent === indent))) stack.pop()
    const top = stack[stack.length - 1]
    if (isItem) {
      if (!top) return { ok: false, error: `line ${n + 1}: a list item outside any key` }
      if (top.scalar) return { ok: false, error: `line ${n + 1}: a list item under a value` }
      const prev = keys.get(top.path) ?? ''
      const it = stripComment(body.slice(1).trim())
      keys.set(top.path, prev === '' ? `[${it}]` : `${prev}, [${it}]`)
      runOn = { indent, path: top.path }
      continue
    }
    const m = KEY_RE.exec(body)
    if (!m) return { ok: false, error: `line ${n + 1}: not a key, a list item or a comment` }
    if (top?.scalar) return { ok: false, error: `line ${n + 1}: a key under a value` }
    const path = top ? `${top.path}.${unquote(m[1]!)}` : unquote(m[1]!)
    const value = stripComment(m[2] ?? '')
    keys.set(path, /^[|>][-+0-9]*$/.test(value) ? '' : value)
    if (value !== '') runOn = { indent, path, plain: !/^["'{[|>&*!]/.test(value) }
    else stack.push({ indent, path, scalar: false })
  }
  return { ok: true, keys }
}

/** The keys `after` sets differently from `before` (added or changed leaves; a map's own entry is not a leaf). Removed keys are not listed. */
export function changedKeys(before: Map<string, string>, after: Map<string, string>): string[] {
  const parents = new Set<string>()
  for (const k of after.keys()) for (let i = k.indexOf('.'); i > 0; i = k.indexOf('.', i + 1)) parents.add(k.slice(0, i))
  return [...after].filter(([k, v]) => !parents.has(k) && before.get(k) !== v).map(([k]) => k)
}
