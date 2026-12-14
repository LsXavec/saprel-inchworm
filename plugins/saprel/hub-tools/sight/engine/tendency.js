'use strict';
// Tendency matching (skill-evolve spec B6): a tendency is data, a JSON pattern; match(pattern, row) is the only
// matcher over ledger rows (engine/ledger.js rowFor), so a new detector costs no new code. Forge's own run flags
// (studio.flagsFor) are re-expressed as patterns in engine/tendencies/, and test/tendency.test.js holds the invariant:
// each gives the same hits as its code. Part size is not a pattern field: scoring matches by ledger.sizeOf.
//
// A pattern: { id, title, source?, when } where `when` is one condition:
//   { op: 'cycle', over: 'steps'|'seq', min }        jobs.topLoop's best loop repeats >= min times
//   { op: 'count>=', field, min }                     row.facts[field] >= min (a number)
//   { op: 'count>=', classes, min }                   entries of row.seq in classes >= min
//   { op: 'share>', of, gt, minSteps }                share of row.facts.kinds in `of` > gt, over >= minSteps steps
//   { op: 'groupCount', classes, run, min }           runs of >= `run` consecutive row.seq entries in classes >= min
//   { op: 'ngram', seq: [class x 2-5], min }          occurrences (overlapping) of seq, in order, in row.seq >= min
//   { all: [cond...] } | { any: [cond...] } | { not: cond }
// A class name ending in ':' matches by prefix ('read:' is read:range, read:whole and read:big).
const fs = require('fs');
const path = require('path');
const J = require('./jobs');

const OPS = {
  cycle: { over: v => v === undefined || v === 'steps' || v === 'seq', min: v => Number.isInteger(v) && v >= 2 },
  'count>=': { min: v => Number.isInteger(v) && v >= 1 },
  'share>': { of: v => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === 'string' && s), gt: v => typeof v === 'number' && v > 0 && v < 1, minSteps: v => Number.isInteger(v) && v >= 1 },
  groupCount: { classes: v => isClasses(v), run: v => Number.isInteger(v) && v >= 2, min: v => Number.isInteger(v) && v >= 1 },
  ngram: { seq: v => isClasses(v) && v.length >= 2 && v.length <= 5, min: v => Number.isInteger(v) && v >= 1 },
};
const isClasses = v => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === 'string' && s);

// [] when the condition is well formed; one message per fault, with its path in the pattern
function validateWhen(c, at = 'when') {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [`${at}: not an object`];
  const keys = Object.keys(c);
  for (const g of ['all', 'any']) if (g in c) {
    if (keys.length !== 1) return [`${at}: ${g} takes no other keys`];
    if (!Array.isArray(c[g]) || !c[g].length) return [`${at}.${g}: a non-empty list`];
    return c[g].flatMap((x, i) => validateWhen(x, `${at}.${g}[${i}]`));
  }
  if ('not' in c) return keys.length !== 1 ? [`${at}: not takes no other keys`] : validateWhen(c.not, `${at}.not`);
  const spec = OPS[c.op];
  if (!spec) return [`${at}.op: unknown op ${JSON.stringify(c.op)}`];
  const errs = [];
  if (c.op === 'count>=') {
    const has = ('field' in c) + ('classes' in c);
    if (has !== 1) errs.push(`${at}: count>= takes exactly one of field or classes`);
    if ('field' in c && !(typeof c.field === 'string' && c.field)) errs.push(`${at}.field: a facts key`);
    if ('classes' in c && !isClasses(c.classes)) errs.push(`${at}.classes: a non-empty list of tool classes`);
  }
  for (const [k, ok] of Object.entries(spec)) if (!ok(c[k])) errs.push(`${at}.${k}: bad value ${JSON.stringify(c[k])}`);
  const known = new Set(['op', ...Object.keys(spec), ...(c.op === 'count>=' ? ['field', 'classes'] : [])]);
  for (const k of keys) if (!known.has(k)) errs.push(`${at}.${k}: not a key of ${c.op}`);
  return errs;
}

function validatePattern(p) {
  if (!p || typeof p !== 'object') return ['pattern: not an object'];
  const errs = [];
  if (!(typeof p.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(p.id))) errs.push('id: lower-case words joined by -');
  if (!(typeof p.title === 'string' && p.title)) errs.push('title: a short sentence');
  for (const k of Object.keys(p)) if (!['id', 'title', 'source', 'when', 'retired'].includes(k)) errs.push(`${k}: not a pattern key`);
  // retired: the held-out score that sent it below the bar; the pattern still matches, the debugger stops raising it
  if (p.retired !== undefined && !(p.retired && typeof p.retired.at === 'string' && Number.isFinite(p.retired.precision) && typeof p.retired.evidence === 'string'))
    errs.push('retired: {at, precision, evidence}');
  return errs.concat(validateWhen(p.when));
}

const inClasses = (classes, s) => classes.some(c => c.endsWith(':') ? s.startsWith(c) || s === c.slice(0, -1) : s === c);

function test1(c, row) {
  if (c.all) return c.all.every(x => test1(x, row));
  if (c.any) return c.any.some(x => test1(x, row));
  if (c.not) return !test1(c.not, row);
  const f = row.facts || {}, seq = row.seq || [];
  switch (c.op) {
    case 'cycle': {
      const l = J.topLoop(c.over === 'seq' ? seq.map(k => ({ k })) : f.steps || []);
      return !!l && l.times >= c.min;
    }
    case 'count>=':
      return (c.field ? +(f[c.field] || 0) : seq.filter(s => inClasses(c.classes, s)).length) >= c.min;
    case 'share>': {
      const kinds = f.kinds || {}, steps = Object.values(kinds).reduce((a, b) => a + b, 0);
      const part = c.of.reduce((a, k) => a + (kinds[k] || 0), 0);
      return steps >= c.minSteps && part / steps > c.gt;
    }
    case 'groupCount': {
      let groups = 0, len = 0;
      for (const s of seq.concat([null])) {
        if (s !== null && inClasses(c.classes, s)) { len++; continue; }
        if (len >= c.run) groups++;
        len = 0;
      }
      return groups >= c.min;
    }
    case 'ngram': {
      let n = 0;
      for (let i = 0; i + c.seq.length <= seq.length; i++) if (c.seq.every((k, j) => inClasses([k], seq[i + j]))) n++;
      return n >= c.min;
    }
  }
  throw new Error(`tendency: unknown op ${c.op}`);
}

// true when the ledger row shows the tendency; a malformed pattern throws (validate once, match many)
function match(pattern, row) {
  const errs = validatePattern(pattern);
  if (errs.length) throw new Error(`tendency ${pattern && pattern.id}: ${errs.join('; ')}`);
  return test1(pattern.when, row);
}

// every *.json pattern in a folder, each validated; a bad file throws with its name
function load(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => {
    const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), errs = validatePattern(p);
    if (errs.length) throw new Error(`${f}: ${errs.join('; ')}`);
    return p;
  });
}

// Forge's own run flags as patterns (the invariant's subject)
const HAND_DIR = path.join(__dirname, 'tendencies');
const handFlags = () => load(HAND_DIR);
const retiredIds = (dir = HAND_DIR) => load(dir).filter(p => p.retired).map(p => p.id);

// a ledger row as the run studio.flagsFor reads (the oracle's input): counts become lists of that length
function runOf(row) {
  const f = row.facts || {}, list = n => Array.from({ length: n || 0 }, () => ({ tokens: 0 }));
  return { kinds: f.kinds || {}, steps: f.steps || [], polls: f.polls || 0, sedEdits: f.sedEdits || 0,
    maxVariants: f.maxVariants || 0, bigReads: list(f.bigReads), bigShellReads: list(f.bigShellReads),
    bigOutputs: list(f.bigOutputs), loop: J.topLoop(f.steps || []), peak: 0, minutes: 0, gates: null };
}

// held-out split by plan: one stable hash of the plan name, so every try of a plan lands on the same side. Bit 16,
// not bit 0: FNV's odd multiply keeps bit 0 the xor of every char code's low bit (the name's parity, SE3)
function sideOf(plan) {
  let h = 2166136261;
  for (const ch of String(plan)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return (h >>> 16) & 1 ? 'held' : 'train';
}

const median = xs => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

// score a pattern on the held-out half: a hit is costly when its calls are >= (1 + excess) x the median calls of
// training rows of the same size. Promotable at precision >= minPrecision with >= minHits held-out hits; fewer hits
// is 'not enough data' (nothing is retired before it is scored).
function score(pattern, rows, { excess = 0.10, minPrecision = 0.8, minHits = 10 } = {}) {
  const train = rows.filter(r => sideOf(r.plan) === 'train'), held = rows.filter(r => sideOf(r.plan) === 'held');
  const bySize = {};
  for (const r of train) (bySize[r.size] = bySize[r.size] || []).push(r.calls);
  const med = Object.fromEntries(Object.entries(bySize).map(([k, v]) => [k, median(v)]));
  const hits = held.filter(r => med[r.size] != null && match(pattern, r));
  const costly = hits.filter(r => r.calls >= (1 + excess) * med[r.size]);
  const precision = hits.length ? costly.length / hits.length : null;
  const ratio = hits.length ? median(hits.map(r => r.calls / med[r.size])) : null;
  const verdict = hits.length < minHits ? 'not enough data' : precision >= minPrecision ? 'keep' : 'retire';
  return { id: pattern.id, train: train.length, held: held.length, hits: hits.length, costly: costly.length, precision, ratio, verdict };
}

module.exports = { OPS, validatePattern, match, load, handFlags, retiredIds, HAND_DIR, runOf, sideOf, score, median };
