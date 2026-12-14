'use strict';
// The evidence ledger (skill-evolve spec B2/B6): one row per try of a finished plan part, appended by
// scripts/debug-part.js --ledger <file>. rowFor is the only writer of a row; validateRow the only schema; sizeOf the
// only part-size measure (built from non-cost inputs, so matching by size does not cancel the cost signal); keyOf the
// only row identity (rows are upserted by it, so the Stop hook and a backfill never duplicate a try).
const fs = require('fs');
const path = require('path');

const SCHEMA = {
  key: 'string', plan: 'string', part: 'string', try: 'number', run: 'string', start: 'string', role: 'string',
  status: 'string', skillVersion: 'number|null', model: 'string', effort: 'string', calls: 'number', minutes: 'number',
  usd: 'number', peak: 'number', gatePassed: 'boolean|null', reruns: 'number', guardRefusals: 'number',
  leadRejections: 'number', leadCorrections: 'number', size: 'string', facts: 'object', seq: 'array',
};
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;

// [] when the row has every field with its type and nothing else
function validateRow(row) {
  const errs = [];
  for (const [k, t] of Object.entries(SCHEMA)) if (!t.split('|').includes(typeOf(row[k]))) errs.push(`${k}: ${typeOf(row[k])}, want ${t}`);
  for (const k of Object.keys(row)) if (!(k in SCHEMA)) errs.push(`${k}: not in the schema`);
  if (row.seq && row.seq.some(s => typeof s !== 'string' || !s)) errs.push('seq: every entry a tool class');
  return errs;
}

// part size by files edited: xs 0, s 1, m 2-3, l 4-7, xl 8+
function sizeOf(facts) {
  const n = (facts && facts.filesEdited) || 0;
  return n === 0 ? 'xs' : n === 1 ? 's' : n <= 3 ? 'm' : n <= 7 ? 'l' : 'xl';
}

// the part's own gate: the last readable run scanRun marked `own` (it names J.partGateNames(part.gate) in the full
// command); null when none ran readably
function gatePassed(gates) {
  const own = (gates || []).filter(g => g.own && g.ok != null);
  return own.length ? own[own.length - 1].ok : null;
}
// gate runs that follow a failed run of the same command
function reruns(gates) {
  let n = 0;
  const failed = new Set();
  for (const g of gates || []) { if (failed.has(g.cmd)) n++; if (g.ok === false) failed.add(g.cmd); else failed.delete(g.cmd); }
  return n;
}

const keyOf = r => [r.plan, r.part, r.run, r.start].join('|');

// one dossier try (debug.js dossier tries[i], its run carrying facts) -> one row
function rowFor({ plan, part, t }) {
  const r = t.run, f = r.facts || {};
  const row = {
    plan: String(plan), part: String(part.id), try: t.n, run: String(r.id), start: String(r.start || ''),
    // sub: a subagent's transcript; headless: a claude -p run (a bench or replay) inside the part's window
    role: /^agent-/.test(String(r.id)) ? 'sub' : f.entrypoint === 'sdk-cli' ? 'headless' : 'main', status: String(part.status || ''),
    skillVersion: t.skillVersion == null ? null : +t.skillVersion, model: String(r.model || ''), effort: String(r.effort || ''),
    calls: r.calls || 0, minutes: r.minutes || 0, usd: Math.round((r.usd || 0) * 10000) / 10000, peak: r.peak || 0,
    gatePassed: gatePassed(f.gates), reruns: reruns(f.gates), guardRefusals: (f.hookBlocks || 0) + (f.hookRefusals || 0),
    leadRejections: f.leadRejections || 0, leadCorrections: f.corrections || 0, size: sizeOf(f),
    facts: { kinds: f.kinds || {}, steps: f.steps || [], polls: f.polls || 0, sedEdits: f.sedEdits || 0, maxVariants: f.maxVariants || 0,
      bigReads: f.bigReads || 0, bigShellReads: f.bigShellReads || 0, bigOutputs: f.bigOutputs || 0, filesEdited: f.filesEdited || 0, prompts: f.prompts || 0 },
    seq: (f.seq || []).filter(Boolean),
  };
  return { key: keyOf(row), ...row };
}

// rows for a dossier, finished parts only (a running part's try is partial; a blocked part with no end time has an
// open window that takes in every later session)
function rowsFor(d) {
  const p = d.part;
  if (!(p.status === 'done' || (p.status === 'blocked' && (p.ended || p.done)))) return [];
  return d.tries.filter(t => t.run).map(t => rowFor({ plan: d.plan, part: d.part, t }));
}

function read(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
}
// insert or replace by key; refuses a row that fails the schema; returns { added, replaced }
function upsert(file, rows) {
  for (const r of rows) { const e = validateRow(r); if (e.length) throw new Error(`ledger row ${r.key}: ${e.join('; ')}`); }
  const all = new Map(read(file).map(r => [r.key, r]));
  let added = 0, replaced = 0;
  for (const r of rows) { if (all.has(r.key)) replaced++; else added++; all.set(r.key, r); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [...all.values()].map(r => JSON.stringify(r)).join('\n') + (all.size ? '\n' : ''));
  return { added, replaced };
}

// a part's total over its main and sub rows
function totalFor(rows, plan, part) {
  const own = rows.filter(r => r.plan === plan && r.part === part);
  const sum = k => own.reduce((a, r) => a + (r[k] || 0), 0);
  return { rows: own.length, calls: sum('calls'), usd: Math.round(sum('usd') * 10000) / 10000, minutes: sum('minutes'),
    peak: Math.max(0, ...own.map(r => r.peak)) };
}

module.exports = { SCHEMA, validateRow, sizeOf, gatePassed, reruns, keyOf, rowFor, rowsFor, read, upsert, totalFor };
