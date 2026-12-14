'use strict';
// The inchworm's trial sizes itself (spec docs/superpowers/specs/2026-12-05-worm-saprel-loop.md, "Knob rot"): instead
// of paying every task x 3 runs whatever the draft, it runs the draft round by round (run 0 of every task, then run 1,
// then run 2) and stops as soon as no outcome of the runs left could change Forge's verdict. The median of 3 runs lies
// between the two seen, so after two rounds the bench statistic has exact bounds; passes have exact bounds at any time.
// A stop is only ever a NOSHIP that is already certain; a SHIP needs every run, so the verdict is the full trial's.
// The flag picks the order (its tasks first, where the draft should differ) and a held-out guard: the tasks the flag did
// not pick must hold passes on their first run, within vN's own spread. Choosing (the focus, from vN's cached runs) and
// judging (decide over the whole bench) never use the same tasks alone (checkPlan).
// Measured: .work/WS5/sizing-replay.json (sizing-replay.js over the stored v47/v48/v50 bench results, 2026-12-05).

/** Runs per task when undecided: the full trial's 3, the shape vN's stored results have (99 of 99 verdicts held by
 *  replay at 3, .work/WS5/sizing-replay.json; decide needs the same shape on both sides). */
const RUNS = 3;

/** Tasks in order of first appearance. */
const taskIds = results => [...new Set(results.map(r => r.task))];

/** The focus: tasks where `flag` fired in any of vN's cached runs; every task when there is no flag or it never fired. */
function planTrial(vNResults, flag) {
  const all = taskIds(vNResults);
  const fired = flag ? all.filter(t => vNResults.some(r => r.task === t && (r.mistakes || []).includes(flag))) : [];
  const plan = fired.length > 0 && fired.length < all.length
    ? { focus: fired, heldOut: all.filter(t => !fired.includes(t)), chosenBy: 'flag' }
    : { focus: all, heldOut: [], chosenBy: 'all' };
  checkPlan(plan, all);
  return plan;
}

/** Choosing and judging on different data: a focus picked by the flag must leave held-out tasks, disjoint and complete. */
function checkPlan(plan, all) {
  const overlap = plan.focus.filter(t => plan.heldOut.includes(t));
  if (overlap.length) throw new Error(`trial plan judges ${overlap.join(', ')} twice: focus and held-out overlap`);
  if (plan.chosenBy === 'flag' && plan.heldOut.length === 0) throw new Error('trial plan picked by the flag has no held-out task: it would judge only where it was built to win');
  const covered = [...plan.focus, ...plan.heldOut].sort().join(',');
  if (all && covered !== [...all].sort().join(',')) throw new Error(`trial plan does not cover the bench: ${covered}`);
}

const med = xs => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

/**
 * Exact bounds of the median of `runs` values when `seen` of them are known (calls are >= 0): the runs left all 0, or
 * all unbounded. For 3 runs: [0, Inf] with one seen, [low, high] of the two seen, the median itself with three.
 */
function medianBounds(seen, runs = RUNS) {
  if (seen.length >= runs) { const m = med(seen); return [m, m]; }
  const pad = v => [...seen, ...Array(runs - seen.length).fill(v)];
  return [med(pad(0)), med(pad(Infinity))];
}

/**
 * Whether the verdict is already a certain NOSHIP, from the draft rows so far: { certain, why }.
 * vN: its full cached rows; bar: Forge's minSavings; median: Forge's median.
 */
function certainNoShip(R, vN, draft, tasks, runs = RUNS) {
  if (vN.some(x => x.error)) return { certain: true, why: "vN's cached runs hold an error: decide never ships against them" };
  if (!vN.some(x => x.gatePassed)) return { certain: true, why: 'vN passed no gate: decide never ships against it' };
  const errs = draft.filter(x => x.error).length;
  if (errs) return { certain: true, why: `${errs} run(s) ended in an error` };
  const vNPasses = vN.filter(x => x.gatePassed).length;
  const left = tasks.length * runs - draft.length;
  const now = draft.filter(x => x.gatePassed).length;
  if (now + left < vNPasses) return { certain: true, why: `passes cannot reach vN's ${vNPasses}: ${now} with ${left} runs left` };
  const a = R.median(tasks.map(t => R.median(vN.filter(x => x.task === t).map(x => x.calls))));
  const lows = tasks.map(t => medianBounds(draft.filter(x => x.task === t).map(x => x.calls), runs)[0]);
  const bLow = R.median(lows);
  const best = a > 0 ? (a - bLow) / a : 0;
  if (best < R.BAR.minSavings) return { certain: true, why: `calls can fall at most ${(best * 100).toFixed(1)} %, the bar is ${R.BAR.minSavings * 100} %` };
  return { certain: false, why: '' };
}

/** The held-out guard: the tasks the flag did not pick, on their first run, pass at least as often as vN's worst run. */
function heldOutHolds(vN, draft, heldOut) {
  if (!heldOut.length) return { holds: true, why: '' };
  const runs = [...new Set(vN.map(x => x.run))];
  const vNWorst = Math.min(...runs.map(k => vN.filter(x => heldOut.includes(x.task) && x.run === k && x.gatePassed).length));
  const got = draft.filter(x => heldOut.includes(x.task) && x.run === 0 && x.gatePassed).length;
  return got >= vNWorst ? { holds: true, why: '' } : { holds: false, why: `held-out tasks passed ${got}, vN's worst run ${vNWorst}` };
}

/**
 * The sized trial. io.runDraft(task, run) returns one result row (as Forge's runOne); io.decide(vNRows, draftRows) is
 * Forge's decide; io.budgetFails() is true (or the reason, a string) when the draft cannot fit its char budget (then no
 * run is made); io.runs is vN's runs per task (default RUNS: decide needs the same shape on both sides).
 */
async function sizedTrial(R, vNResults, flag, io) {
  const plan = planTrial(vNResults, flag);
  const tasks = [...plan.focus, ...plan.heldOut];
  const runs = io.runs || RUNS;
  const draft = [];
  const out = (ship, why, d) => ({ ship, why, plan, decide: d, draft, draftRuns: draft.length, fullRuns: tasks.length * runs });
  const bf = io.budgetFails && io.budgetFails();
  if (bf) return out(false, `no run needed: ${typeof bf === 'string' ? bf : 'SKILL.md does not fit its char budget'}`, null);
  const c0 = certainNoShip(R, vNResults, draft, tasks, runs);
  if (c0.certain) return out(false, `no run needed: ${c0.why}`, null);
  for (let r = 0; r < runs; r++) {
    for (const t of tasks) {
      draft.push({ ...(await io.runDraft(t, r)), task: t, run: r });
      const c = certainNoShip(R, vNResults, draft, tasks, runs);
      if (c.certain) return out(false, `stopped after ${draft.length} runs: ${c.why}`, null);
    }
    if (r === 0) {
      const h = heldOutHolds(vNResults, draft, plan.heldOut);
      if (!h.holds) return out(false, `stopped after ${draft.length} runs: ${h.why}`, null);
    }
  }
  const d = io.decide(vNResults, draft);
  return out(d.ship, d.ship ? '' : d.reasons.join('; '), d);
}

module.exports = { RUNS, planTrial, checkPlan, medianBounds, certainNoShip, heldOutHolds, sizedTrial, taskIds };
