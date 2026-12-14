# Saprel and the inchworm

Two creatures for Claude Code that work in the background while you do.

- **Saprel**, a caterpillar, fixes code rot your sessions leave behind: debug leftovers, dead or commented-out code,
  stale markers, skipped tests, a check that stays red run after run.
- **The inchworm** tends what deleting cannot fix: a timeout, run count or cap that nobody measured. She sizes it from
  stored data (logs, ledgers, past runs), or says which data would.

## Before you install

- They **spend tokens on their own**. Once a repo is connected, the first bite starts about 3 minutes after a session
  starts and the next follows when the last one finishes. Each bite is one Sonnet agent in the background.
  `/caterpillar hold` stops the bites; `/inchworm hold` stops the tending.
- They **commit to your repo**. Each works in its own git worktree (`<repo>-caterpillar`, `<repo>-wormtend`), and a
  fix lands in your tree only when your tests pass with it and none of its files has uncommitted changes.
- You need Claude Code with plugin hook modules, Node.js and git.

## Install

In Claude Code:

```
/plugin marketplace add LsXavec/saprel-inchworm
/plugin install saprel@saprel-inchworm
/plugin install inchworm@saprel-inchworm
```

`saprel` carries both creatures. `inchworm` adds the agent she tends with and depends on `saprel`.

## Connect a repo

Nothing runs until you connect a repo:

```
/inchworm tend [repo]
```

Without `repo` it takes the current folder. It makes the two worktrees (branches `caterpillar` and `worm-tend`), empty
ledgers under `<repo>/.work/`, keeps `.work/` out of git through `.git/info/exclude`, and takes the first bite. It
refuses a folder that is not a git repo, has no commit, or (the first time) has uncommitted changes. Running it again
is safe.

**Set a test command, or nothing lands.** It is taken from `package.json` when there is a real `test` script.
Otherwise write `<repo>/.work/saprel/test.json`:

```json
{ "argv": ["python", "-m", "pytest", "-q"] }
```

## Commands

| Command | What it does |
|---|---|
| `/caterpillar` | What Saprel is doing, how many bites, how much rot is left |
| `/caterpillar rot` | Lists the rot he found |
| `/caterpillar now` | Takes a bite now |
| `/caterpillar pause` / `resume` | Pauses him for this session |
| `/caterpillar hold` / `release` | He scans but takes no bites until released |
| `/inchworm` | Her words on what she sees |
| `/inchworm status` | Tally of verdicts and what waits for data |
| `/inchworm tend` | In a connected repo, tends one setting now |
| `/inchworm hold` / `release` | Switches her tending |
| `/inchworm evolve on` / `off` | Whether a trialled rule change may be written to a workflow skill (off by default) |
| `/inchworm trial` | Runs the replay trial of her open draft |
| `/wormhole` | Opens the inchworm's wormhole in the window |

A setting in your own files (hooks, settings, `CLAUDE.md`, skills) is never edited: it becomes a row in
`<repo>/.work/inchworm/queue.md` for you to decide.

## Limits of this release

- Rule drafting, `trial` and `evolve` work only in a repo that has `.claude/skills/lsx-workflow/SKILL.md`, the
  author's workflow skill, which is not included. In other repos the inchworm only tends settings. A trial runs
  `claude -p` many times and costs real money.
- Tested on Windows.

## License

See [LICENSE](LICENSE): a caterpillar-flavoured permissive license with MIT terms.
