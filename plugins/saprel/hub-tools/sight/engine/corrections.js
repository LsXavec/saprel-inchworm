'use strict';
// The corrective move for each flag studio.flagsFor can raise: what the session does next to clear it. Shown by
// scripts/flag-now.js beside each live flag (plan lsx-studio part live-flag-stop, 2026-10-21); the the home repo flag
// guard (hub-tools/hooks/flag_guard.py) denies the four shell-pattern flags before the command runs with the same move.

const RUNDIGEST = '<py> -I hub-tools/rundigest/rundigest.py --name <what> -- <command>';

const MOVES = {
  // limits
  'tries': 'stop retrying the part as it is: read the last try\'s failure, change the brief or split the part, then relaunch',
  'time': 'land what is green now, write HANDOFF.md with the rest as LEFT, and hand off',
  'time-near': 'finish the current step only; land what is green and hand the rest on as LEFT',
  'context-cap': 'finish or stop the current step, write HANDOFF.md (under 2 KB) and reload or /clear',
  'context': 'plan the handoff: make no new edit to a file you have not gated green; gate, land, write HANDOFF.md',
  'cost': 'stop and report the spend; the user decides whether the part continues',
  'cost-near': 'finish the current step only and report the spend with the result',
  'par': 'stop exploring: name the one file and function the step needs, read that range, make the change, gate',
  // extra work
  'big-output': 'rerun the command through rundigest and read its exit line and tail: ' + RUNDIGEST,
  'big-read': 'grep -n for the name you need, then Read with offset and limit (at most 80 lines per range)',
  'shell-read': 'grep -n first, then read at most 80 lines per range (sed -n A,Bp or Read with offset and limit); several ranges in one message',
  'loop': 'change something before running it again (the command, the code or the setup), or report what blocks you',
  'explore': 'stop reading around: take the brief\'s line ranges, make the change, run the gate',
  'poll': 'no waiting or polling steps: run what you need in the foreground with a timeout and read its result once',
  'sed': 'use the Edit tool (one Edit with replace_all for a repeated replace); Write only a new short file; a long generated file comes from a short script under .work/<part>/',
  'no-gate': 'run the part\'s gate command now (as the plan\'s gate field names it) through rundigest, then mark done with its result line',
  'gate-pipe': 'rerun the gate alone through rundigest (never into tail, grep or head): ' + RUNDIGEST,
  'variants': 'stop at the third variant: note the finding in LESSONS.md or the handoff and change approach',
  // model
  'model-plan': 'relaunch on the model the plan names; do not change the model inside the session',
  'haiku-long': 'hand off: write HANDOFF.md and relaunch with a fresh context (Haiku bills 5x past 100K)',
  'haiku-build': 'move the build to the planned model (Opus); keep Haiku for classification, routing and extraction',
  'fable': 'relaunch on Opus unless the user chose Fable for this part',
  'effort': 'relaunch at the effort the skill or job file names (medium); never change the effort inside the session',
};

function correctiveMove(id) { return MOVES[id] || 'see the flag text; no stored move for this flag'; }

module.exports = { MOVES, correctiveMove };
