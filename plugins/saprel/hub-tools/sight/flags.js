'use strict';
// Flags on a session's newest steps, with the corrective move for each: Saprel's sight, the automatic paths'
// replacement for Skill Forge's scripts/flag-now.js (same engine, same output; parity proved by test_parity.js).
// Usage: node flags.js <project folder> [--steps N | --minutes N] [--transcript file] [--json out.json]
//   --steps N     the window starts at the Nth-newest tool call (default 40)
//   --minutes N   the window starts N minutes before the transcript's last line
// Prints "flag-now: <transcript>, <steps> steps since <iso>, <n> flags", then one flag per line with its move.
// Exit 0 (also with flags: a report, not a gate); 2 on a usage error or no transcript.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const J = require('./engine/jobs');
const ST = require('./engine/studio');
const { correctiveMove } = require('./engine/corrections');

function newestTranscript(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).map(n => path.join(dir, n));
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] || null;
}

// the timestamps of every tool call, oldest first, and the transcript's last timestamp
async function callTimes(file) {
  const times = []; let last = null;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.timestamp) last = Date.parse(j.timestamp);
    const c = j.type === 'assistant' && j.message && j.message.content;
    if (Array.isArray(c) && c.some(p => p && p.type === 'tool_use') && j.timestamp) times.push(Date.parse(j.timestamp));
  }
  return { times, last };
}

async function main(argvIn) {
  const argv = [...argvIn], opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : null; };
  const jsonOut = opt('--json'), stepsArg = opt('--steps'), minutesArg = opt('--minutes'), transcriptArg = opt('--transcript');
  const [cwd] = argv;
  if (!cwd) { console.error('usage: node flags.js <project folder> [--steps N | --minutes N] [--transcript file] [--json out.json]'); return 2; }
  const PROJECTS = process.env.SIGHT_PROJECTS || process.env.SKILLFORGE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
  const file = transcriptArg || newestTranscript(ST.claudeProjectDir(PROJECTS, cwd));
  if (!file || !fs.existsSync(file)) { console.error(`no transcript for ${cwd} under ${PROJECTS}`); return 2; }
  const { times, last } = await callTimes(file);
  let from = null, steps = times.length;
  if (minutesArg) { from = (last || Date.now()) - Number(minutesArg) * 60000; steps = times.filter(t => t >= from).length; }
  else { const n = Number(stepsArg || 40); if (times.length > n) { from = times[times.length - n]; steps = n; } }
  const rules = ST.liveRules(cwd);
  const gateNames = [];
  try {
    for (const p of ST.plans(cwd, { hours: 24 * 365 })) if (p.kind === 'plain') for (const j of p.jobs || []) if (j.status === 'running' || j.status === 'pending') gateNames.push(...J.gateNamesOf(j.gate));
  } catch { /* no plans: the built-in gate names only */ }
  const run = await J.scanRun(file, { from, gateNames });
  const flags = ST.sessionFlags(run, { rules }).map(f => ({ ...f, move: correctiveMove(f.id) }));
  const since = from ? new Date(from).toISOString() : (run.start || '-');
  console.log(`flag-now: ${path.basename(file)}, ${steps} steps since ${since}, ${flags.length} flag${flags.length === 1 ? '' : 's'}`);
  for (const f of flags) console.log(`  [${f.fam}/${f.level}] ${f.id}: ${f.text}\n     move: ${f.move}`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ transcript: file, from, steps, peak: run.peak, calls: run.calls, flags }, null, 1));
  return 0;
}

if (require.main === module) main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error('ERR', e.stack); process.exit(1); });
module.exports = { main, newestTranscript, callTimes };
