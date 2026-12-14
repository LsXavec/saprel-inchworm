'use strict';
// A plan's speed record (workflow-speed seam S2): wall clock, sessions, and per part its minutes (from the plan's own
// clock stamps), tool calls split into work and bookkeeping, gate wait, hook context and hook refusals (from the
// transcript runs jobs.scanRun gives for the part's window).
// planSpeed(plan, runsByPart) -> { wallMin, sessions, parts: [{ id, min, sessions, calls, book, work, gateWaitMin,
//   hookCtx, refusals }] }
//   plan: a studio.plans() plain plan ({ created, finished, jobs: [{ id, started, ended }] }, times in ms)
//   runsByPart: { <part id>: [run, ...] }
// A subagent's transcript (id agent-*) is no session of its own; its calls count to the part.

const round1 = x => Math.round(x * 10) / 10;
const isSubagent = r => /^agent-/.test(String(r && r.id || ''));

// the run totals one record row carries
function totals(runs) {
  const sum = f => runs.reduce((n, r) => n + (+r[f] || 0), 0);
  return { calls: sum('toolCalls'), book: sum('bookCalls'), work: sum('workCalls'), gateWaitMin: round1(sum('gateWaitMs') / 60000),
    hookCtx: sum('hookContextTokens'), refusals: sum('hookRefusals') };
}

// planRuns (optional): the runs over the whole plan window (created..finished). A part's window ends at its done stamp
// and a session that only closed the previous part (handoff, commit, reload request) counts to no part, so the
// whole-plan scan adds `plan` (all calls) and `between` (plan less the parts: the paperwork between parts).
function planSpeed(plan, runsByPart = {}, planRuns = null) {
  const jobs = plan.jobs || [];
  const ends = jobs.map(j => j.ended).filter(Boolean);
  const starts = jobs.map(j => j.started).filter(Boolean);
  const from = plan.created || (starts.length ? Math.min(...starts) : null);
  const to = plan.finished || (ends.length ? Math.max(...ends) : null);
  const all = new Set();
  const parts = jobs.map(j => {
    const runs = runsByPart[j.id] || [];
    const sess = new Set(runs.filter(r => !isSubagent(r)).map(r => r.id));
    sess.forEach(s => all.add(s));
    return { id: j.id, min: j.started && j.ended ? round1((j.ended - j.started) / 60000) : null, sessions: sess.size, ...totals(runs) };
  });
  const out = { wallMin: from && to ? round1((to - from) / 60000) : null, sessions: all.size, parts };
  if (planRuns) {
    planRuns.filter(r => !isSubagent(r)).forEach(r => all.add(r.id));
    out.sessions = all.size;
    out.plan = totals(planRuns);
    const p = totals(parts.map(x => ({ toolCalls: x.calls, bookCalls: x.book, workCalls: x.work, gateWaitMs: x.gateWaitMin * 60000,
      hookContextTokens: x.hookCtx, hookRefusals: x.refusals })));
    out.between = Object.fromEntries(Object.keys(out.plan).map(k => [k, round1(out.plan[k] - p[k])]));
  }
  return out;
}

// the record as a few printed lines
function speedLines(name, s) {
  const tot = f => s.parts.reduce((n, p) => n + (+p[f] || 0), 0);
  const out = [`${name}: wall ${s.wallMin} min, sessions ${s.sessions}, part minutes ${round1(tot('min'))}, calls ${tot('calls')} (work ${tot('work')}, book ${tot('book')}), gate wait ${round1(tot('gateWaitMin'))} min, hook ctx ${tot('hookCtx')} tok, refusals ${tot('refusals')}`];
  const row = (k, t) => `  ${k}: calls ${t.calls} (work ${t.work}, book ${t.book}), gate wait ${t.gateWaitMin} min, hook ctx ${t.hookCtx}, refusals ${t.refusals}`;
  if (s.plan) out.push(row('whole plan', s.plan), row('between parts', s.between));
  for (const p of s.parts) out.push(`  ${p.id}: ${p.min == null ? '-' : p.min} min, sessions ${p.sessions}, calls ${p.calls} (work ${p.work}, book ${p.book}), gate wait ${p.gateWaitMin} min, hook ctx ${p.hookCtx}, refusals ${p.refusals}`);
  return out;
}

module.exports = { planSpeed, speedLines };
