# Saprel and the inchworm: what they do (for the user)

Written 2026-12-08 while plan `saprel-sight` is being built. The last part updates this page with measured numbers.
Status: **being built** (parts 1-4 below). Before that, everything here except "Sight" already runs.

## In one line each
- **Saprel** (the caterpillar) fixes what is already built: rot the work left behind.
- **The inchworm** improves how things get built: the workflow rules, before more is built on top.
- **Sight** (new) is the eyes they share: it reads the session transcripts. It replaces Skill Forge in everything
  automatic. Skill Forge was the manual window you opened; it stays as it is and nothing automatic needs it any more.

## Saprel, the fixer
What he eats: debug leftovers, dead code, commented-out code, stale markers, skipped tests, a check that stays red
run after run, a warning that comes back every server start, a spend setting nobody ever measured.
New with this plan: **a finished plan part with no proof it ran.** Every cycle he checks the parts done since his
last look and gives one verdict:
- *Missed*: the work did not happen. It goes in the handoff's open items for the next session.
- *Blind spot*: the work happened but Sight could not see it (today's build-step case). That is a bug in Sight,
  his own tool: he fixes it like any rot.
- *Noise*: not a problem. He remembers it and never spends a bite on it again.

How he fixes, with no one watching:
1. Works in his own copy of the repo (the `caterpillar` worktree), never in your files.
2. A fix lands in your tree only when the project's tests pass with it and none of its files is open/changed by you.
3. If a landed fix breaks a test later, it is reverted automatically and recorded as damage.
4. When he spares a false alarm, the next one like it is skipped for free; a learned skip rule is dropped the moment
   it would have hidden real rot.

When: inside the saprel mod in your session: first bite 3 min after the session starts, then a bite as soon
as the last one finishes (a check every 5 min). Each bite is one Sonnet agent in the background.
You see: the caterpillar panel and its Silk lines (what he ate, spared, or landed).

Also new (your note 10:51): **an instruction that still points at a retired tool** (Skill Forge once nothing
automatic uses it) is rot. Today's: CLAUDE.md 1 line, the workflow skill 11, LESSONS 11, the handoff note 6; they
are repointed in this plan, and any new one is caught from then on. History is kept, not rot: old session transcripts
are what Sight reads and how Saprel traces rot to the session that made it, and finished plans are the record.

## The inchworm, the improver
1. Watches each session's warning flags (repeated failures, wasted calls, broken workflow rules) as they happen.
2. Links them to Saprel's meals: every rot Saprel eats is traced to the commit, then the session, that made it.
3. A flag that came before real rot in 2+ sessions is a true warning: he drafts the smallest rule change (a
   removal when possible). A flag that never comes before rot is noise and stops counting.
4. A draft ships only through the replay trial: the same tasks rerun with old and new rules; it must use about 10 %
   fewer calls and keep every pass, on tasks it was not tuned on as well.
5. After shipping, if real sessions do not show less rot, the change is rolled back.

When: inside the same mod; at most one trial a day. It writes the live skill only while evolve is on
(`/inchworm evolve on`; `/inchworm status` shows the state and each shipped rule's rot per session).

### Its second job: tending what Saprel only nominates (plan `inchworm-tend`)
Two kinds of rot Saprel never eats, because deleting is not the fix: **a spend setting nobody measured** (a timeout,
a run count, a cap) and **a warning that comes back every server start**. The counter shows the split:
`91 rot found (0 Saprel's, 91 the inchworm's)`. When Saprel has nothing left to eat, the inchworm takes one at a time:
- *A setting*: one Sonnet agent in the inchworm's own copy (`-wormtend`) looks for stored data that sizes it (gate
  logs, ledgers, past runs). SIZED changes the value, CITED keeps it; either way a comment above it names the data
  file and the number, and it lands in your tree only if that number really is in that file and the tests pass.
  UNSIZED changes nothing and says which file would size it; it is tried again when that file appears, or in 7 days.
  A setting in your own files (hooks, settings, CLAUDE.md, the skill) is never edited: it becomes one row in
  `.work/inchworm/queue.md`.
- *A server warning*: the agent reads the plugin's config and the default in its jar and proposes a change; it lands
  as one commit in the server repo only if every changed key exists in the plugin's defaults and the file is
  unchanged since it was read. The server is never restarted by us: the fix is judged on the next ordinary start
  that finishes (warning gone = holds; still there or a new error = reverted). A vendor nag or a pinned version is
  accepted instead and no longer counted.

You see: Silk lines (TEND, SIZED, CITED, UNSIZED, QUEUED, FIXED, ACCEPT, HOLDS, REVERTED) and its words in the
wormhole ("I am tending ..."). `/inchworm status` adds the tally: counts per verdict, what waits for data, rows
waiting for you, warning fixes by state. `/inchworm tend` starts one now; `/inchworm hold` / `release` switch it
(released by default; Saprel's hold does not hold it).

## Sight, the shared eyes (this plan)
1. Copy Skill Forge's transcript reader, flag reader and replay bench into `hub-tools/sight/`, unchanged, and prove
   it gives the same answers as Skill Forge on every finished part of every plan and on the trial data.
2. Point everything automatic at it: the plan gate, the plans board, the inchworm's flags and trial. A test fails if
   anything automatic names Skill Forge again.
3. Fix today's blind spot in Sight: a session that ran the part's own check inside its window counts as a run.
   Proof: the build step now passes; a fake part marked done with no session behind it still fails.
4. Saprel's audit (above) goes live.

## Do they need a /clear?
No. Saprel and the inchworm run inside the mod in whatever session is open; a /clear or a new session restarts
their timers (first bite 3 min later) and loses nothing: their ledgers are files. Building this plan reloads the
session by itself between parts (the handoff hook), so you type nothing there either.
Only these need you: `/inchworm evolve on|off` (whether rule changes ship without you), `/inchworm hold|release`
(its tending), the queue rows it writes for your own files, and the mod is reloaded by
starting a new session after its code changes (the plan's last part says when).
