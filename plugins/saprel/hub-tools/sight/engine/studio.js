'use strict';
// Studio: the live picture of a project's conductor plans for a human viewer, read from the plan's own files (no
// model calls): which parts exist and how they depend on each other, what each part is building and what counts as
// done (its brief's WORK and GATE lines), how far it got (its ledger's last verified step), what happened (the
// conductor log in plain words), and what is waiting on the user.
const fs = require('fs');
const path = require('path');
const { projectJobsDir, jobNames } = require('./jobs');

const read = p => { try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ms = s => { const t = Date.parse(s || ''); return Number.isNaN(t) ? null : t; };

// conductor status -> what a viewer should read
const STATUS = {
  done: 'done', running: 'running', queued: 'starting', pending: 'not started', waiting: 'waiting on you',
  'waiting-on': 'waiting for another part', blocked: 'blocked', escalated: 'needs you', failed: 'failed', stopped: 'stopped', held: 'held: brief needs fixing', debugging: 'being debugged',
  planned: 'planned: joins at the conductor\'s next tick', removed: 'removed from the plan',
};

// ---------------------------------------------------------------- the plan as it developed: one frame per event
// Replays the conductor log from the plan's start: which parts were in the plan and what state each was in after
// every event, for the Live scrubber. Parts named in a later "added" or "reopened" line join at that line; "removed"
// takes one out; all other parts are there from the start (logs before 2026-10-15 did not record mid-plan additions).
const EVENT_STATUS = { launch: 'running', done: 'done', interrupted: 'queued', kill: 'queued', blocked: 'blocked', unblocked: 'queued',
  escalate: 'escalated', refused: 'escalated', 'human-wait': 'waiting', decided: 'done', stopped: 'stopped', 'waiting-on': 'waiting-on',
  resume: 'queued', held: 'held', released: 'pending', debug: 'debugging', 'adopt-done': 'done' };
function frames(logFile, jobs, created, logText = null) {
  const text = logText != null ? logText : read(logFile) || '', ids = new Set(jobs.map(j => j.id)), lines = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| ([\w-]+) \| (\S+) \| (.*)$/.exec(l);
    if (m) lines.push({ t: m[1], action: m[2], id: m[3], raw: m[4] });
  }
  const named = l => l.action === 'reopened' ? (/new parts ([^(]+)/.exec(l.raw) || [, ''])[1].split(',').map(s => s.trim()).filter(Boolean)
    : (l.action === 'added' || l.action === 'removed') ? [l.id] : [];
  const later = new Set(lines.filter(l => l.action === 'added' || l.action === 'reopened').flatMap(named));
  const status = {}, present = new Set(), tries = {};
  for (const j of jobs) { status[j.id] = 'pending'; if (!later.has(j.id)) present.add(j.id); }
  const snap = (t, action, id, say, hit) => ({ t, action, id, say, hit, status: { ...status }, present: [...present], tries: { ...tries } });
  // log times are local wall-clock times: the start frame uses the same clock
  const local = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const out = [snap(created ? local(created) : (lines[0] || {}).t || '', 'start', '-',
    `The plan starts with ${present.size} part${present.size === 1 ? '' : 's'}`, [])];
  for (const l of lines) {
    let hit = [];
    if (l.action === 'added' || l.action === 'reopened') { for (const id of named(l)) if (ids.has(id)) { present.add(id); status[id] = 'pending'; hit.push(id); } }
    else if (l.action === 'removed') { if (ids.has(l.id)) { present.delete(l.id); status[l.id] = 'removed'; hit.push(l.id); } }
    else if (l.action === 'FINISHED') hit = ['-'];
    else if (l.action === 'rewired' && ids.has(l.id)) hit.push(l.id);
    else if (ids.has(l.id) && EVENT_STATUS[l.action]) {
      present.add(l.id);
      status[l.id] = EVENT_STATUS[l.action];
      if (l.action === 'launch') tries[l.id] = +((/run (\d+)/.exec(l.raw) || [])[1] || (tries[l.id] || 0) + 1);
      hit.push(l.id);
    } else if (l.action === 'launch' && /-unblock-\d+$/.test(l.id) && ids.has(l.id.replace(/-unblock-\d+$/, ''))) hit.push(l.id.replace(/-unblock-\d+$/, ''));
    if (!hit.length) continue;
    out.push(snap(l.t, l.action, l.id, sayLog(l.action, l.id, l.raw) || `${l.action}: ${clip(l.raw, 120)}`, hit.filter(x => x !== '-')));
  }
  return out;
}

// the part's own words: brief WORK / GATE lines, ledger last verified step and LEFT items, report user questions
function partFiles(cwd, job) {
  const abs = p => p && (path.isAbsolute(p) ? p : path.join(cwd, p));
  const brief = read(abs(job.brief)) || '';
  const line = key => { const m = new RegExp('^' + key + ':\\s*(.*)$', 'm').exec(brief); return m ? m[1] : ''; };
  const ledger = read(abs(job.ledger)) || '';
  const steps = [...ledger.matchAll(/last verified step[:\s]+(.*)/gi)].map(m => m[1]);
  const left = /^##\s*LEFT\b[^\n]*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(ledger);
  const report = job.session ? read(path.join(cwd, 'hub-tools', 'stage', 'roles', job.session + '.txt')) || '' : '';
  const lq = /^\W*user questions?\W*(.*)$/im.exec(report);
  const questions = lq && !/^none\b/i.test(lq[1].trim()) ? clip(lq[1], 300) : '';
  // the job file the brief cites, and a short title: the brief's TITLE line, else the first clause of its WORK line
  const jobKey = (/references\/jobs\/([\w-]+)\.md/.exec(brief) || [])[1] || '';
  const work = line('WORK') || line('TASK');
  const first = work.replace(/^\s*1\.\s*/, '').split(/\.\s|;\s|:\s(?=\d)|\s2\.\s/)[0];
  return {
    title: clip(line('TITLE') || first, 84), jobKey, jobName: namesFor(cwd)[jobKey] || '',
    work: clip(work, 320), gate: clip(line('GATE') || line('LINT') || line('CHECK'), 220),
    lastStep: clip(steps[steps.length - 1], 220),
    left: left ? left[1].split('\n').filter(l => /^\s*-\s+\S/.test(l)).map(l => clip(l.replace(/^\s*-\s+/, ''), 160)) : [],
    leadQuestions: questions,
  };
}

// columns: a part sits one column right of its deepest dependency
function depths(jobs) {
  const by = Object.fromEntries(jobs.map(j => [j.id, j])), memo = {};
  const d = (id, seen = new Set()) => {
    if (memo[id] != null) return memo[id];
    if (seen.has(id) || !by[id]) return 0;
    seen.add(id);
    return (memo[id] = Math.max(-1, ...(by[id].deps || []).map(x => d(x, seen))) + 1);
  };
  for (const j of jobs) j.depth = d(j.id);
  return jobs;
}

// one conductor log line in plain words; null for housekeeping lines
function sayLog(action, id, text) {
  const t = String(text || '');
  const run = (/run (\d+)/.exec(t) || [])[1], model = (/model (\w+)/.exec(t) || [])[1];
  switch (action) {
    case 'launch': return `${id} started${model ? ` on ${model[0].toUpperCase() + model.slice(1)}` : ''}${run && run !== '1' ? ` (try ${run})` : ''}`;
    case 'done': return `${id} finished${/ledger/.test(t) ? ' (counted done from its ledger)' : ''}${run && run !== '1' ? ` on try ${run}` : ''}`;
    case 'interrupted': return `${id} stopped before finishing: ${clip(t.replace(/\s*\(transcript [^)]*\)/g, '').replace(/;.*$/, ''), 110)}`;
    case 'kill': return `${id} was stopped by the conductor: ${clip(t.replace(/;.*$/, ''), 100)}`;
    case 'blocked': return `${id} is blocked: ${clip(t, 110)}`;
    case 'escalate': return `${id} needs you: ${clip(t, 110)}`;
    case 'human-wait': return `Waiting on you for ${id}: ${clip(t.replace(/^deps done; waiting on the user:\s*/, ''), 120)}`;
    case 'decided': return `You decided ${id}`;
    case 'unblocked': return `${id} was unblocked and will restart`;
    case 'unblocker-failed': case 'unblocker-blocked': return `The helper for ${id} could not clear its blocker`;
    case 'waiting-on': return `${id} is waiting for another part to release a file`;
    case 'stopped': return `${id} was stopped: ${clip(t, 100)}`;
    case 'error': case 'refused': return `Conductor problem: ${clip(t, 120)}`;
    case 'reopened': return 'The plan was reopened: new parts were added';
    case 'plan': return `The plan started: ${clip(t, 110)}`;
    case 'added': return /^gap: /.test(t) ? `${id} joined the plan: ${clip(t.slice(5), 110)}` : `${id} joined the plan${/deps? /.test(t) ? ` (${clip(t, 90)})` : ''}`;
    case 'removed': return `${id} was taken out of the plan`;
    case 'rewired': return `${id} now waits for different parts: ${clip(t, 90)}`;
    case 'held': return `${id} is held: its brief needs fixing before it starts (${clip(t.replace(/^brief check:\s*/, ''), 90)})`;
    case 'released': return `${id}'s brief passes the check now`;
    case 'brief-fixed': return `The brief checker fixed ${id}'s brief before it started`;
    case 'debug': return `A debugger is looking at why ${id} stopped`;
    case 'debug-verdict': return `Debugger on ${id}: ${clip(t.replace(/\s*\(debugger [^)]*\)$/, ''), 120)}`;
    case 'debug-failed': return `The debugger for ${id} did not finish; ${id} takes the usual path`;
    case 'flags': return null;
    case 'review': return /queued/.test(t) ? 'The efficiency engineer was hired to review the plan' : 'No efficiency review needed for this plan';
    case 'review-done': return 'The efficiency review is done: its proposals wait for you';
    case 'FINISHED': return `The plan finished: ${clip(t, 80)}`;
    default: return null;
  }
}

function logEvents(file, n = 40, logText = null) {
  const text = logText != null ? logText : read(file);
  if (!text) return [];
  const out = [];
  for (const l of text.split(/\r?\n/).slice(-400)) {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| ([\w-]+) \| (\S+) \| (.*)$/.exec(l);
    if (!m) continue;
    const say = sayLog(m[2], m[3], m[4]);
    if (say) out.push({ t: m[1], action: m[2], id: m[3], say, raw: clip(m[4], 400) });
  }
  return out.slice(-n).reverse();
}

// every conductor plan touched in the last `hours` (or not finished), newest first
function plans(cwd, { now = Date.now(), hours = 24 } = {}) {
  const dir = path.join(cwd || '', 'hub-tools', 'stage', 'conductor');
  if (!cwd) return [];
  const out = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => /^state-.+\.json$/.test(x)) : []) {
    const name = f.slice(6, -5), full = path.join(dir, f);
    const logFile = path.join(dir, name + '.log');
    const touched = Math.max(fs.statSync(full).mtimeMs, fs.existsSync(logFile) ? fs.statSync(logFile).mtimeMs : 0);
    let st; try { st = JSON.parse(read(full)); } catch { continue; }
    // the plan file itself (stairs.json): parts the coordinator added show at once, before the conductor's next tick
    // writes them into the state; parts taken out of it show as removed
    const stairsFile = st.plan ? (path.isAbsolute(st.plan) ? st.plan : path.join(cwd, st.plan)) : null;
    let stairs = null; try { stairs = stairsFile ? JSON.parse(read(stairsFile)) : null; } catch { stairs = null; }
    const sTouched = stairsFile && fs.existsSync(stairsFile) ? fs.statSync(stairsFile).mtimeMs : 0;
    if (now - Math.max(touched, sTouched) > hours * 3600000) continue;
    const stJobs = { ...(st.jobs || {}) }, planIds = stairs && Array.isArray(stairs.parts) ? new Set(stairs.parts.map(p => String(p.id))) : null;
    if (planIds) for (const p of stairs.parts) if (!stJobs[p.id]) stJobs[p.id] = { ...p, kind: 'part', type: p.type || 'session', status: 'planned', runs: 0 };
    if (planIds) for (const j of Object.values(stJobs)) if ((!j.kind || j.kind === 'part') && !planIds.has(String(j.id))) stJobs[j.id] = { ...j, status: 'removed', removedFrom: j.status };
    const jobs = depths(Object.values(stJobs).filter(j => !j.kind || j.kind === 'part').map(j => {
      const files = j.type === 'human-wait' ? { title: 'Your decision', jobKey: '', jobName: '', work: clip(j.question, 320), gate: '', lastStep: '', left: [], leadQuestions: '' } : partFiles(cwd, j);
      const start = ms(j.launched_at), end = ms(j.done_at || j.stopped_at);
      return {
        id: j.id, role: j.role || '', type: j.type, status: j.status, label: STATUS[j.status] || j.status, model: j.model || '',
        effort: j.effort || '', deps: j.deps || [], session: j.session || '', runs: j.runs || 0, interrupts: j.interrupts || 0,
        capMin: +j.max_minutes || null, capUsd: +j.budget_usd || null, started: start, ended: end,
        minutes: start ? Math.round(((end || now) - start) / 6000) / 10 : null, endKind: j.end_kind || '', reason: clip(j.last_reason, 240),
        waitingSince: ms(j.waiting_since), brief: j.brief || '', ledger: j.ledger || '', constraint: clip(j.constraint, 400), ...files,
      };
    }));
    const count = s => jobs.filter(j => j.status === s).length;
    const needs = [];
    for (const j of jobs) {
      if (j.status === 'waiting') needs.push({ kind: 'decision', id: j.id, text: j.question || j.work, since: j.waitingSince });
      if (j.status === 'escalated' || j.status === 'failed') needs.push({ kind: 'escalation', id: j.id, text: j.reason || 'it ran out of tries' });
      if (j.status === 'blocked') needs.push({ kind: 'blocked', id: j.id, text: j.reason });
      if (j.status === 'held') needs.push({ kind: 'blocked', id: j.id, text: j.reason || 'its brief failed the brief check' });
      if (j.status === 'done' && j.leadQuestions) needs.push({ kind: 'question', id: j.id, text: j.leadQuestions });
    }
    out.push({
      name, touched: Math.max(touched, sTouched), finished: ms(st.finished), created: ms(st.created), stairs: st.plan || '',
      frames: frames(logFile, jobs, ms(st.created)),
      counts: { total: jobs.filter(j => j.status !== 'removed').length, done: count('done'), running: count('running') + count('queued'), waiting: count('waiting'), blocked: count('blocked') + count('escalated') + count('failed') },
      jobs, needs, log: logEvents(logFile),
    });
  }
  const names = new Set(out.map(p => p.name));
  return [...out, ...plainPlans(cwd, { now, hours }).filter(p => !names.has(p.name))].sort((a, b) => b.touched - a.touched);
}

// Live's plans: those touched in the window; when none was, the newest `keep` of any age, marked older, so a project
// that paused overnight still shows its plan map (my repo, 2026-10-18)
function livePlans(cwd, { now = Date.now(), hours = 24, keep = 3 } = {}) {
  const recent = plans(cwd, { now, hours });
  if (recent.length) return recent;
  return plans(cwd, { now, hours: 24 * 3650 }).slice(0, keep).map(p => ({ ...p, older: true }));
}

// ---------------------------------------------------------------- plain plans
// A plain session (the skill's default for a feature or a playtest batch) builds its parts in order in the user's own
// session and keeps them in hub-tools/stage/plain/<name>.json, outside the conductor's folder so the conductor and its
// scripts never pick it up: { name, folder, created, finished, parts: [{ id, title, work, gate, deps, status
// (pending|running|done|blocked|waiting|removed), started, done, commit, result, left, question, job, max_minutes }] }.
// Each part's work is the stretch of the user's transcripts between its started and done times.
const PLAIN_STATUS = new Set(['pending', 'running', 'done', 'blocked', 'waiting', 'removed']);
function plainPlans(cwd, { now = Date.now(), hours = 24 } = {}) {
  const dir = path.join(cwd || '', 'hub-tools', 'stage', 'plain');
  if (!cwd || !fs.existsSync(dir)) return [];
  const out = [], names = namesFor(cwd);
  const local = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const full = path.join(dir, f), touched = fs.statSync(full).mtimeMs;
    if (now - touched > hours * 3600000) continue;
    let pl; try { pl = JSON.parse(read(full)); } catch { continue; }
    if (!pl || !Array.isArray(pl.parts)) continue;
    const name = String(pl.name || f.slice(0, -5));
    const jobs = depths(pl.parts.filter(p => p && p.id != null).map(p => {
      const status = PLAIN_STATUS.has(p.status) ? p.status : 'pending', start = ms(p.started), end = ms(p.done);
      const lastStep = clip([p.result, p.commit ? `commit ${p.commit}` : ''].filter(Boolean).join(', '), 220);
      return {
        id: String(p.id), role: '', type: status === 'waiting' ? 'human-wait' : 'session', status, label: STATUS[status] || status,
        model: p.model || '', effort: p.effort || '', deps: (p.deps || []).map(String), session: '', runs: start ? 1 : 0, interrupts: 0,
        capMin: +p.max_minutes || 30, capUsd: null, started: start, ended: end,
        minutes: start ? Math.round(((end || now) - start) / 6000) / 10 : null, endKind: '', reason: clip(p.note, 240),
        waitingSince: status === 'waiting' ? start || touched : null, brief: '', ledger: '', constraint: '',
        title: clip(p.title || p.work, 84), jobKey: p.job || '', jobName: names[p.job] || '', work: clip(p.work || p.title, 320),
        gate: clip(p.gate, 220), lastStep, left: (p.left || []).map(x => clip(x, 160)), leadQuestions: status === 'done' ? clip(p.question, 300) : '',
        plain: true, commit: p.commit || '', question: clip(p.question, 300), added: ms(p.added) || null, why: clip(p.why, 200),
      };
    }));
    // each part also covers its lead-in: the stretch since the plan's previous event (its creation or another part's
    // done; a start is no boundary, that part is still working), at most 30 min of it. The first part's reading before
    // it starts, and a reloaded session's orientation before the next part, otherwise belong to no part.
    const created = ms(pl.created), marks = jobs.filter(j => j.status === 'done' && j.ended).map(j => ({ t: j.ended, id: j.id })).concat(created ? [{ t: created, id: null }] : []);
    // another part's done up to a minute after the start (one clock read stamps "done" and the next "started") means
    // no lead-in; the part's own done never counts
    for (const j of jobs.filter(x => x.started)) {
      const prev = Math.max(-Infinity, ...marks.filter(m => m.id !== j.id && m.t <= j.started + 60000).map(m => m.t));
      if (prev > -Infinity && prev < j.started) j.leadFrom = Math.max(prev, j.started - 30 * 60000);
    }
    // the plan's story, written as conductor log lines so Live's scrubber and log read it the same way
    const ev = [];
    for (const j of jobs) {
      // a part found mid-build (the skill stamps `added` and the gap in `why`) joins the map at that time
      if (j.added && created && j.added > created) ev.push([j.added, `${local(j.added)} | added | ${j.id} | ${j.why ? `gap: ${j.why}` : `deps ${j.deps.join(', ') || 'none'}`}`]);
      if (j.started) ev.push([j.started, `${local(j.started)} | launch | ${j.id} | plain session part`]);
      if (j.ended && j.status === 'done') ev.push([j.ended, `${local(j.ended)} | done | ${j.id} | ${j.lastStep || 'gate passed'}`]);
      if (j.status === 'blocked') ev.push([j.ended || j.started || touched, `${local(j.ended || j.started || touched)} | blocked | ${j.id} | ${j.reason || 'blocked'}`]);
    }
    if (ms(pl.finished)) ev.push([ms(pl.finished), `${local(ms(pl.finished))} | FINISHED | - | all parts done`]);
    const logText = ev.sort((a, b) => a[0] - b[0]).map(e => e[1]).join('\n');
    const count = s => jobs.filter(j => j.status === s).length;
    const needs = [];
    for (const j of jobs) {
      if (j.status === 'waiting') needs.push({ kind: 'decision', id: j.id, text: j.question || j.work, since: j.waitingSince });
      if (j.status === 'blocked') needs.push({ kind: 'blocked', id: j.id, text: j.reason });
      if (j.status === 'done' && j.leadQuestions) needs.push({ kind: 'question', id: j.id, text: j.leadQuestions });
    }
    out.push({
      // the skill writes "skill <name> v<N>" into the plan's notes at the start of a plan
      skillVersion: +((/\bskill\s+[\w-]+\s+v(\d+)\b/i.exec(String(pl.notes || '')) || [])[1]) || null,
      name, kind: 'plain', folder: pl.folder || '', touched, finished: ms(pl.finished), created: ms(pl.created),
      stairs: path.relative(cwd, full).replace(/\\/g, '/'), frames: frames(null, jobs, ms(pl.created), logText),
      counts: { total: jobs.filter(j => j.status !== 'removed').length, done: count('done'), running: count('running'), waiting: count('waiting'), blocked: count('blocked') },
      jobs, needs, log: logEvents(null, 40, logText),
    });
  }
  return out;
}

// whether a session's stretch worked on a plain plan: it is no conductor part, and it ran the part's own gate in the
// window (scanRun's partGates; Saprel's sight SS3: a command-only part edits neither) or changed the plan file or a
// file in the plan's folder ("/c/x" and "C:\x" spellings compare equal)
function workedOnPlain(run, plan, cwd) {
  if (!run || !run.calls || /^stage-/.test(run.title || '')) return false;
  if (run.partGates > 0) return true;
  const norm = p => String(p || '').replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').toLowerCase();
  const planFile = norm(path.join(cwd || '', plan.stairs || '')), folder = plan.folder ? norm(plan.folder).replace(/\/$/, '') + '/' : null;
  // scanRun keeps paths inside the session's own folder relative to it
  const base = run.cwd ? norm(run.cwd).replace(/\/$/, '') + '/' : '';
  const abs = p => /^([a-z]:\/|\/)/.test(p) ? p : base + p;
  return Object.keys(run.files || {}).map(p => abs(norm(p))).some(p => p === planFile || (folder && p.startsWith(folder)));
}

// the ~/.claude/projects folder Claude Code keeps a working folder's sessions in (every character but letters and
// digits becomes "-"), matched without case like Windows paths; null when there is none
function claudeProjectDir(root, folder) {
  if (!root || !folder || !fs.existsSync(root)) return null;
  const want = String(folder).replace(/[\\/]+$/, '').replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  const hit = fs.readdirSync(root).find(n => n.toLowerCase() === want);
  return hit ? path.join(root, hit) : null;
}

// the stretch of a transcript a plain part covers: [started, done or now], or null when the part has not started
function plainWindow(part, now = Date.now()) {
  return part.started ? { from: (part.leadFrom || part.started) - 1000, to: (part.ended || now) + 1000 } : null;
}

// other Claude Code projects (~/.claude/projects/<dir>) with a session working in the last `minutes`, newest first:
// a handoff can start the next session in another folder, and Live watches one project. File times only, no reads.
function elsewhere(root, { exclude = '', now = Date.now(), minutes = 5 } = {}) {
  if (!root || !fs.existsSync(root)) return [];
  const skip = path.resolve(exclude || root).toLowerCase(), since = now - minutes * 60000, out = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || /AppData-Local-Temp/i.test(e.name)) continue;
    const dir = path.join(root, e.name);
    if (path.resolve(dir).toLowerCase() === skip) continue;
    let n = 0, newest = 0;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const m = fs.statSync(path.join(dir, f)).mtimeMs;
        if (m >= since) { n++; newest = Math.max(newest, m); }
      }
    } catch { continue; }
    if (n) out.push({ dir, name: e.name, sessions: n, idleSec: Math.round((now - newest) / 1000) });
  }
  return out.sort((a, b) => a.idleSec - b.idleSec);
}

// what the user has to run or answer outside the plans: open LEAD-RUNS rows and the coordinator's handoff next step
function leadNotes(cwd) {
  const stage = path.join(cwd || '', 'docs', 'superpowers', 'stage');
  const out = { runs: [], next: '', handoffAt: null };
  const lr = read(path.join(stage, 'LEAD-RUNS.md'));
  // LEAD-RUNS.md does not record when a row was run, so these are "may already be done": the newest few, file time attached
  if (lr) out.runsAt = fs.statSync(path.join(stage, 'LEAD-RUNS.md')).mtimeMs;
  if (lr) out.runs = lr.split(/\r?\n/).filter(l => /^\|\s*\*\*/.test(l) && !/\b(done|ran|applied|closed)\b/i.test(l.split('|').slice(-2).join('|')))
    .map(l => clip(l.replace(/\*\*/g, '').replace(/`/g, '').replace(/^\|\s*/, '').replace(/\s*\|\s*$/, '').replace(/\s*\|\s*/g, ' — '), 260)).slice(-6);
  const hf = path.join(stage, 'HANDOFF.md'), h = read(hf);
  if (h) {
    out.handoffAt = fs.statSync(hf).mtimeMs;
    const m = /^#+\s*Next( step)?s?\b[^\n]*\n([\s\S]*?)(?=^#+\s|$(?![\s\S]))/im.exec(h) || /^\W*Next( step)?:?\s*(.+)$/im.exec(h);
    out.next = m ? clip(m[2], 400) : '';
  }
  return out;
}

// one transcript step in plain words (k = stepKind or 'gate', b = its file, pattern or command)
function sayStep(e) {
  const b = String(e.b || '');
  const cmd = b.replace(/^\s*((cd|Set-Location|pushd)\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*)+/i, '');
  // a tool's own path argument (may hold spaces: "server"), else the last file name a shell command mentions
  const isPath = /^([a-z]:[\\/]|\/|\.{0,2}[\w-]+[\\/])/i.test(b) && !/(&&|\|\||;|\s-{1,2}\w)/.test(b);
  const file = isPath ? path.basename(b.replace(/\\/g, '/')) : ((cmd.match(/[\w.-]+\.[a-z][\w]{0,5}\b/gi) || []).filter(x => !/^\d/.test(x)).slice(-1)[0] || '');
  const named = (/--name\s+([\w.-]+)/.exec(cmd) || [])[1];
  const script = (/([\w.-]+\.(py|ps1|sh|js|cmd|bat))\b/i.exec(cmd) || [])[1];
  switch (e.k) {
    case 'gate': return `Ran the check ${named || script || clip(cmd, 50)}${e.ok === true ? ': passed' : e.ok === false ? ': FAILED' : ''}`;
    case 'read': return file ? `Read ${file}` : `Read ${clip(cmd, 50)}`;
    case 'search': return `Searched ${clip(cmd.replace(/^(grep|rg|ls|find)\s+(-\S+\s+)*/, ''), 50) || 'the code'}`;
    case 'edit': return `Edited ${file || 'a file'}`;
    case 'write': return `Wrote ${file || 'a file'}`;
    case 'edit with sed': return 'Edited a file from the shell (sed -i or a rewrite script)';
    case 'build': return 'Built the code';
    case 'test': return `Ran tests${script ? ` (${script})` : ''}`;
    case 'blender': return `Worked in Blender${script ? ` (${script})` : ''}`;
    case 'look at image': return `Looked at ${file || 'an image'}`;
    case 'load skill': return `Loaded the ${b} skill`;
    case 'script': return `Ran ${script || 'a script'}`;
    case 'server': return 'Touched the server';
    case 'wait/poll': return 'Waited';
    case 'subagent': return 'Sent a helper agent';
    case 'ask the user': return 'Asked you a question';
    case 'git': return 'Used git';
    default: return clip(`${e.k}${b ? ': ' + b : ''}`, 70);
  }
}

// the phase a running part is in, from its last few steps
function phaseOf(timeline) {
  const last = (timeline || []).slice(-6).map(e => e.k);
  if (!last.length) return 'starting up';
  if (last.includes('gate') || last.includes('test')) return 'checking its work';
  if (last.some(k => k === 'edit' || k === 'write' || k === 'edit with sed' || k === 'build' || k === 'blender')) return 'building';
  if (last.includes('look at image')) return 'looking at renders';
  return 'reading up';
}

// ---------------------------------------------------------------- flags: what a watcher should notice on a part
// the mc-server-workflow job files, by the name a brief cites (references/jobs/<key>.md)
const JOB_NAMES = {
  gameplay: 'Gameplay engineer', fx: 'FX artist', modeler: '3D modeler', anim: 'Animator', sound: 'Sound designer', cine: 'Cinematics',
  'design-lore-balance': 'Design, lore and balance', qa: 'QA', 'systems-tools': 'Systems and tools', stage: 'Build and release',
  efficiency: 'Efficiency review', 'skill-review': 'Skill review', 'gm-minutes': 'Meeting minutes',
};
// these names first (MC headings like "build / release (#17)" read worse), then the project's own job files' headings
const namesFor = cwd => ({ ...jobNames(projectJobsDir(cwd)), ...JOB_NAMES });
// list prices per million tokens (Anthropic model docs, cached in the claude-api skill): input, cache read, output.
// Cache writes are priced at 2x input (1 h cache). Haiku 5.5 bills prompts over 100K tokens at 5x.
const PRICE = { opus: [4, 0.20, 20], sonnet: [2, 0.20, 10], haiku: [0.10, 0.01, 0.50], fable: [10, 0.25, 50] };
const family = m => (/fable|mythos/i.exec(m || '') && 'fable') || (/opus/i.exec(m || '') && 'opus') || (/sonnet/i.exec(m || '') && 'sonnet') || (/haiku/i.exec(m || '') && 'haiku') || '';
const EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'];

function mainModel(run) {
  const e = Object.entries(run.models || {}).filter(([k]) => k && k !== '?' && k !== '<synthetic>').sort((a, b) => b[1] - a[1]);
  return e.length ? e[0][0] : '';
}
// list-price estimate of one run; Haiku's long-prompt tier applied to the whole run once its context passed 100K
function usd(run) {
  const p = PRICE[family(mainModel(run))];
  if (!p || !run.tok) return null;
  const x = family(mainModel(run)) === 'haiku' && run.peak > 100000 ? 5 : 1;
  return x * (run.tok.input * p[0] + run.tok.cacheWrite * p[0] * 2 + run.tok.cacheRead * p[1] + run.tok.output * p[2]) / 1e6;
}

// one part (from plans) and its newest run (scanRun record, or null) -> flags
//   { fam: 'limit' | 'work' | 'model', level: 'over' | 'warn', text, source }
// thresholds: the project's integrity rulebook (hub-tools/integrity/rules.json) when it has one, else these defaults.
// rules.workflow === false (projectRules: no hub-tools/stage/WORKFLOW) keeps only the general flags: context, big reads,
// shell edits, loops and the model docs; rundigest, polling, exploring, script variants and job-file effort are the
// workflow's own rules and never were in force there.
const DEFAULT_RULES = { limits: { context_warn: 150000, context_cap: 200000, cap_warn_share: 0.75, tries_warn: 2, tries_over: 3 },
  extra_work: { par_multiple: 2, loop_times: 5, explore_share: 0.5, explore_min_steps: 15, script_variants: 3, read_lines_max: 80 } };
function flagsFor(part, run, { par = null, rules = null } = {}) {
  const general = !!rules && rules.workflow === false, rule = general ? 'general rule' : 'workflow v2 rule';
  const L = { ...DEFAULT_RULES.limits, ...((rules && rules.limits) || {}) }, W = { ...DEFAULT_RULES.extra_work, ...((rules && rules.extra_work) || {}) };
  if (rules && rules.par_tokens && rules.par_tokens[part.jobKey]) par = rules.par_tokens[part.jobKey];
  const out = [], add = (fam, level, text, source, id) => out.push({ id, fam, level, text, source });
  const k = n => n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  const ord = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
  if (part.runs >= L.tries_warn) add('limit', part.runs >= L.tries_over ? 'over' : 'warn', part.status === 'running' ? `on its ${ord(part.runs)} try` : `needed ${part.runs} tries to finish`, 'the conductor log', 'tries');
  if (!run) return out;
  const live = part.status === 'running', mins = live ? part.minutes || run.minutes : run.minutes;
  if (part.capMin && mins > part.capMin) add('limit', 'over', `ran ${Math.round(mins)} min, past its ${part.capMin} min cap`, 'the plan', 'time');
  else if (part.capMin && live && mins >= L.cap_warn_share * part.capMin) add('limit', 'warn', `at ${Math.round(mins)} of ${part.capMin} min`, 'the plan', 'time-near');
  if (run.peak >= L.context_cap) add('limit', 'over', `context reached ${k(run.peak)}, past the ${k(L.context_cap)} cap`, general ? 'context limits' : 'workflow v2 caps', 'context-cap');
  else if (run.peak >= L.context_warn) add('limit', 'warn', `context reached ${k(run.peak)}: past ${k(L.context_warn)} a part should land what is green and hand off`, general ? 'context limits' : 'workflow v2 caps', 'context');
  const cost = usd(run);
  if (cost != null && part.capUsd && cost > part.capUsd) add('limit', 'over', `about $${cost.toFixed(2)} at list price, past its $${part.capUsd} cap`, 'the plan', 'cost');
  else if (cost != null && part.capUsd && cost >= L.cap_warn_share * part.capUsd) add('limit', 'warn', `about $${cost.toFixed(2)} of its $${part.capUsd} cap`, 'the plan', 'cost-near');

  const total = run.tok ? run.tok.input + run.tok.cacheWrite + run.tok.cacheRead + run.tok.output : 0;
  if (par && total > W.par_multiple * par) add('work', 'warn', `used ${(total / par).toFixed(1)}x the tokens of this job's usual finished part (${k(total)} against ${k(par)})`, "this job's history", 'par');
  if (!general && (run.bigOutputs || []).length) add('work', 'warn', `printed ${run.bigOutputs.length} big command output${run.bigOutputs.length > 1 ? 's' : ''} instead of sending ${run.bigOutputs.length > 1 ? 'them' : 'it'} through rundigest`, 'workflow v2 rule', 'big-output');
  if ((run.bigReads || []).length) add('work', 'warn', `read ${run.bigReads.length} big file${run.bigReads.length > 1 ? 's' : ''} whole instead of a line range`, rule, 'big-read');
  const sr = run.bigShellReads || [];
  if (sr.length) add('work', 'warn', `read about ${k(sr.reduce((a, x) => a + x.tokens, 0))} tokens of files in ${sr.length} big shell read${sr.length > 1 ? 's' : ''} (chained sed -n ranges or cat); grep -n first and read at most ${W.read_lines_max} lines per range`, rule, 'shell-read');
  if (run.loop && run.loop.times >= W.loop_times) add('work', 'warn', `repeated "${run.loop.loop}" ${run.loop.times} times`, rule, 'loop');
  const steps = Object.values(run.kinds || {}).reduce((a, b) => a + b, 0), looking = (run.kinds.read || 0) + (run.kinds.search || 0);
  if (!general && steps >= W.explore_min_steps && looking / steps > W.explore_share) add('work', 'warn', `${Math.round(100 * looking / steps)}% of its ${steps} steps were reading and searching`, 'workflow v2: briefs give line ranges', 'explore');
  if (!general && run.polls) add('work', 'warn', `${run.polls} waiting or polling steps`, 'workflow v2 rule', 'poll');
  if (run.sedEdits) add('work', 'warn', `${run.sedEdits} edit${run.sedEdits > 1 ? 's' : ''} from the shell (sed -i, a >> append, or a node -e, python or PowerShell rewrite) instead of the Edit tool`, rule, 'sed');
  // a plain part's done is the user's own claim: it needs a check inside its window (the plan's gate field names it)
  if (part.plain && part.status === 'done' && Array.isArray(run.gates) && !run.gates.length) {
    const named = require('./jobs').gateNamesOf(part.gate).length > 0;
    add('work', 'warn', named ? 'marked done, but no check ran in its window' : `marked done with no recognisable check in its window; its gate field ("${clip(part.gate, 80)}") names no command, and the plan format asks for the exact gate command`, rule, 'no-gate');
  }
  if (!general && run.pipedGates) add('work', 'warn', `ran ${run.pipedGates} check${run.pipedGates > 1 ? 's' : ''} piped through a filter (tail, grep, head): the pipe's exit code is the filter's, so the check's own was lost; rundigest keeps it`, 'workflow v2 rule', 'gate-pipe');
  if (!general && run.maxVariants >= W.script_variants) add('work', 'warn', `wrote ${run.maxVariants} variants of the same throwaway script`, 'workflow v2 rule', 'variants');

  const m = family(mainModel(run)), planned = family(part.model);
  if (m && planned && m !== planned) add('model', 'warn', `ran on ${m}; the plan says ${planned}`, 'the plan and job file', 'model-plan');
  if (m === 'haiku' && run.peak > 100000) add('model', 'over', `Haiku bills every call over 100K tokens at 5x ($0.50/$2.50 instead of $0.10/$0.50); context reached ${k(run.peak)}`, 'Anthropic model docs: Haiku 5.5 pricing', 'haiku-long');
  // code edits only: a stager writing release notes on Haiku is not building (same rule as hub-tools/integrity/flags.py)
  const codeEdits = run.files ? Object.entries(run.files).filter(([p]) => /\.(java|py|js|ts|ps1|sh|kt|gradle|cs|cpp|c|h|lua|mjs)$/i.test(p)).reduce((a, [, n]) => a + n, 0) : (run.edits || 0);
  if (m === 'haiku' && codeEdits >= 3) add('model', 'warn', `edited code ${codeEdits} times; Haiku is documented for classification, routing, extraction and sub-agent tasks`, 'Anthropic model docs: Haiku 5.5', 'haiku-build');
  if (m === 'fable') add('model', 'warn', 'ran on Fable, documented for the most demanding reasoning, at $10/$50 per million tokens (2.5x Opus)', 'Anthropic model docs: Fable 5.1', 'fable');
  const ran = EFFORT.indexOf(run.effort), want = EFFORT.indexOf(part.effort || 'medium');
  // a plain plan's part has no job file: its effort is the skill's (frontmatter and model line)
  const says = part.plain && !part.jobKey ? 'the skill says' : 'the job file says';
  if (!general && ran >= 0 && want >= 0 && ran > want) add('model', 'warn', `ran at ${run.effort} effort; ${says} ${part.effort || 'medium'}${m === 'opus' ? ' (Opus 5.5 defaults to medium: effort is its only control)' : ''}`, part.plain && !part.jobKey ? 'the skill and Anthropic model docs' : 'the job file and Anthropic model docs', 'effort');
  // rules.retired (liveRules): flags whose pattern scored below the bar on held-out tries are not raised
  const retired = (rules && Array.isArray(rules.retired)) ? rules.retired : [];
  return retired.length ? out.filter(f => !retired.includes(f.id)) : out;
}

// The user's own (interactive) session: no plan, so no caps, tries, job par or planned model. It gets the context
// limits, the extra-work rules and the model guidance, against the project's medium-effort default.
// the project's rulebook plus whether it runs under the workflow at all (hub-tools/stage/WORKFLOW)
function projectRules(cwd) {
  const on = !!cwd && fs.existsSync(path.join(cwd, 'hub-tools', 'stage', 'WORKFLOW'));
  let rules = null;
  try { if (on) rules = JSON.parse(read(path.join(cwd, 'hub-tools', 'integrity', 'rules.json'))); } catch { rules = null; }
  return { ...(rules || {}), workflow: on };
}
// the rules the debugger and flag views run with: the rulebook plus, under the workflow, the retired hand flags
// (engine/tendencies/<id>.json with a retired score); a rulebook's own retired list wins
function liveRules(cwd) {
  const r = projectRules(cwd);
  return r.workflow && !Array.isArray(r.retired) ? { ...r, retired: require('./tendency').retiredIds() } : r;
}

function sessionFlags(run, { rules = null } = {}) {
  return flagsFor({ status: 'running', runs: 1, effort: 'medium' }, run, { rules });
}

module.exports = { plans, livePlans, plainPlans, plainWindow, workedOnPlain, claudeProjectDir, elsewhere, leadNotes, sayStep, sayLog, phaseOf, partFiles, depths, logEvents, flagsFor, sessionFlags, projectRules, liveRules, usd, mainModel, family, JOB_NAMES, STATUS };
