import type { EngineInterface } from 'claude-code'

// ─────────────────────────────────────────────────────────────────────────────
// THE ONE WAY TO A SCRIPT the module runs, as released: the scripts ship inside this plugin at their repo-relative
// paths (hub-tools/...), so every one resolves from `$.plugin.root`, whatever folder the caller names as its base.
// The home twin joins `<base>/<rel>` instead (the scripts live in the home repo).
// ─────────────────────────────────────────────────────────────────────────────

/** Where the script `rel` runs from: inside this plugin (a bare engine with no plugin, as unit tests make: `<base>/<rel>`). */
export function toolPath($: EngineInterface, base: string, rel: string): string {
  let root = ''
  try {
    root = $.plugin.root // the engine's loader takes $.plugin only spelled whole like this
  } catch {
    root = ''
  }
  if (root) return `${root.split('\\').join('/')}/${rel}`
  return base ? `${base}/${rel}` : rel
}
