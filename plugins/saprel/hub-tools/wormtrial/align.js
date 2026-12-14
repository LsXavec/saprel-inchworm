'use strict';
// Seam S4 (plan workflow-speed WS3): the inchworm as frontal lobe. A workflow rule is judged by what it costs against
// what it catches. judgeRule(rule, records) -> { rule, verdict: aligned | misaligned | unmeasured, metric, cost,
// quality, line }.
//   rule     a sight anchor name (engine/debug.js A, e.g. 'habitsDigest'), or a finding: findingRule() maps a
//            Saprel/sight problem to the rule its first anchor cites.
//   records  per-part speed records as engine/speed.js planSpeed gives them ({ id, book, gateWaitMin, refusals,
//            hookCtx, ... }), each with optional `signals: [{ rule, kind: gateFail | correction | reviewFind }]`, the
//            quality signals tied to a rule in that part.
// Invariant: 'misaligned' only when the rule's cost is measured (some record carries its metric, total > 0) and no
// quality signal is tied to it. No metric for the rule, or no record carrying it: 'unmeasured'.
// wallFigure(vNResults, draftResults): worm-trial's second target, plan wall clock with gates held.

// what each rule costs, in WS1's measures: bookkeeping calls, gate wait minutes, hook refusals, hook context tokens
const COST = {
  caps: 'book', ledger: 'book', briefCaps: 'book', jobRow: 'book',
  gates: 'gateWaitMin', skillGate: 'gateWaitMin', habitsDigest: 'gateWaitMin', briefGate: 'gateWaitMin',
  guardRepeat: 'refusals', habitsEdit: 'refusals',
  readLess: 'hookCtx', habitsRead: 'hookCtx', briefShape: 'hookCtx',
};
const KINDS = ['gateFail', 'correction', 'reviewFind'];

/** The rule a sight/Saprel finding cites: its first anchor's name, else the first anchor its flag maps to. */
function findingRule(finding, anchors = {}) {
  if (!finding) return null;
  if (typeof finding === 'string') return finding;
  const a = (finding.anchors || [])[0];
  if (a && a.name) return a.name;
  const ids = anchors[finding.id] || [];
  return ids[0] || null;
}

function judgeRule(rule, records, cost = COST) {
  const name = findingRule(rule);
  const metric = name ? cost[name] || null : null;
  const recs = Array.isArray(records) ? records : [];
  const quality = Object.fromEntries(KINDS.map(k => [k, 0]));
  for (const r of recs) for (const s of r.signals || []) if (s && s.rule === name && s.kind in quality) quality[s.kind]++;
  const caught = KINDS.reduce((n, k) => n + quality[k], 0);
  const measured = metric ? recs.filter(r => Number.isFinite(r[metric])) : [];
  const total = Math.round(measured.reduce((n, r) => n + r[metric], 0) * 10) / 10;
  const q = KINDS.map(k => `${k} ${quality[k]}`).join(', ');
  let verdict, why;
  if (!metric) { verdict = caught ? 'aligned' : 'unmeasured'; why = 'no cost measure for this rule'; }
  else if (!measured.length) { verdict = caught ? 'aligned' : 'unmeasured'; why = `no record carries ${metric}`; }
  else if (caught) { verdict = 'aligned'; why = `cost ${metric} ${total} over ${measured.length} parts, caught ${caught}`; }
  else if (total > 0) { verdict = 'misaligned'; why = `cost ${metric} ${total} over ${measured.length} parts, caught nothing`; }
  else { verdict = 'aligned'; why = `cost ${metric} 0 over ${measured.length} parts`; }
  return { rule: name, verdict, metric, cost: metric && measured.length ? total : null, parts: measured.length, quality,
    line: `RULE ${name} ${verdict}: ${why} (${q})` };
}

const median = xs => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

/**
 * Wall clock, gates held: median over tasks of each task's median run ms, vN vs draft. null fields when a side has no
 * timed run (a baseline cached before runs were timed). held: the draft's gate passes are not fewer than vN's.
 */
function wallFigure(vN, draft) {
  // a sized trial can stop before the draft ran every task: both sides are compared on the (task, run) pairs the
  // draft ran
  const key = r => `${r.task}\u0000${r.run}`;
  const ran = new Set((draft || []).map(key));
  const same = (vN || []).filter(r => ran.has(key(r)));
  const side = rs => {
    const by = {};
    for (const r of rs) if (Number.isFinite(r.ms)) (by[r.task] = by[r.task] || []).push(r.ms);
    return median(Object.values(by).map(median));
  };
  const a = side(same), b = side(draft || []);
  const passes = rs => rs.filter(r => r.gatePassed).length;
  const held = passes(draft || []) >= passes(same);
  const savings = a > 0 && b !== null ? (a - b) / a : null;
  const line = savings === null ? 'wall unmeasured' : `wall ${(savings * 100).toFixed(1)} % (${Math.round(a / 1000)} s -> ${Math.round(b / 1000)} s)${held ? '' : ', gates not held'}`;
  return { ms: [a, b], savings, held, line };
}

module.exports = { COST, KINDS, findingRule, judgeRule, wallFigure };
