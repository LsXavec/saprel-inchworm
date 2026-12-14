'use strict';
// Job viewer: what each studio job actually did, read from Claude Code transcripts (no model calls).
// A run is one session. Headless studio runs are named stage-<job>-<plan>-<part> (custom-title); interactive
// sessions are grouped as "interactive". For each run: what it was given (start context, brief, skills), the steps it
// took (tool calls folded into kinds and runs), where its tokens went, and how it ended (PART DONE / BLOCKED / none).
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SCAN_VERSION = 12;   // 12: toolCalls/bookCalls/workCalls, hookContextTokens, gateWaitMs;7: copy/list commands are not gates; 8: bigOutputs; 9: bigShellReads; 10: rundigest summary decides gates; 11: sed -i before test/script names, piped gates per piece, >> appends to source files
const IMAGE_TOKENS = 1600;   // an image block in a tool result is billed as an image, not as its base64 text
const tokOf = s => Math.ceil(String(s || '').length / 4);

// fold one tool call into a step kind
function stepKind(name, input = {}) {
  const p = String(input.file_path || input.path || '');
  if (name === 'Read') return /\.(png|jpe?g|gif|webp)$/i.test(p) ? 'look at image' : 'read';
  if (name === 'Glob' || name === 'Grep') return 'search';
  if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') return 'edit';
  if (name === 'Write') return 'write';
  if (name === 'Skill') return 'load skill';
  if (name === 'SendMessage') return 'message';
  if (name === 'Monitor' || name === 'ScheduleWakeup') return 'wait/poll';
  if (name === 'Agent' || name === 'Task') return 'subagent';
  if (name === 'AskUserQuestion') return 'ask the user';
  if (name === 'WebFetch' || name === 'WebSearch') return 'web';
  if (/^mcp__/.test(name)) return /blender/i.test(name) ? 'blender' : 'mcp';
  if (name === 'Bash' || name === 'PowerShell') {
    // most commands start with cd "<project>" && ...: classify what follows
    const c = String(input.command || '').replace(/^\s*((cd|Set-Location|pushd)\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;|\n)\s*)+/i, '');
    const first = (c.trim().split(/[\s;|&(]/)[0] || '').toLowerCase();
    // Blender itself (blender.exe, bpy, headless -b), not scripts run on Blender's bundled python.exe
    if (/blender\.exe|\bbpy\b|blender_live|blender-live|(^|\s)-b\s+--factory/i.test(c)) return 'blender';
    // the server scripts themselves, not a file or doc that mentions a restart (next-restart.md)
    if (/\b(restart_server|send_console|stop_server)\b|(^|[\s;&])(\.\/)?run\.bat\b/i.test(c)) return 'server';
    // an inline script that reads a file and writes the same file back (node -e, python -c, PowerShell): an edit from
    // the shell, the same habit as sed -i; a script that only writes a new file is a generator
    if (/\bnode\s+(-e|--eval)\b|\bpython[\w.]*"?\s+(-I\s+)?-c\b|-Command\b|\bSet-Content\b/i.test(c)) {
      const arg = re => new Set([...c.matchAll(re)].map(m => m[1].replace(/^['"]|['"]$/g, '')));
      const reads = arg(/(?:readFileSync|Get-Content)\s*\(?\s*([^,)\s|]+)/g), writes = arg(/(?:writeFileSync|Set-Content|Out-File)\s*\(?\s*([^,)\s]+)/g);
      for (const m of c.matchAll(/(\w+)\.read_text\(/g)) reads.add(m[1]);
      for (const m of c.matchAll(/(\w+)\.write_text\(/g)) writes.add(m[1]);
      if ([...writes].some(w => reads.has(w))) return 'edit with sed';
    }
    // sed's own -i (in place), not a -i belonging to a later grep in the same command; before the build, test and
    // script names, so a sed -i on test_x.py or gen.py is still an edit
    if (/(^|[\s;&|(])sed\s+(-[a-zA-Z]*\s+|-e\s+\S+\s+)*-[a-zA-Z]*i[a-zA-Z]*\b/.test(c)) return 'edit with sed';
    // content appended to a source or doc file (>> or Add-Content), not a log or stderr (2>>)
    const SRC = /\.(md|py|js|ts|json|ps1|java|ya?ml|toml)\b/i;
    if ([...c.matchAll(/(?:(?:^|[^\d&])>>|\bAdd-Content\b(?:\s+-Path)?)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/gi)].some(m => SRC.test(m[1]))) return 'edit with sed';
    if (/\b(gradlew?|mvn|javac|compileJava|build\.gradle)\b/i.test(c)) return 'build';
    if (/\b(pytest|\.test\.ps1|test_|mutat|run_tests|npm test)\b/i.test(c)) return 'test';
    if (/\b(sleep|Start-Sleep|status\.ps1|tail -f|Get-Content .*-Wait)\b/i.test(c)) return 'wait/poll';
    if (/\bgit\b/.test(c)) return 'git';
    if (/\bpython|\.py\b/i.test(c)) return 'script';
    if (['grep', 'rg', 'find', 'ls', 'wc', 'select-string', 'get-childitem', 'dir', 'tree'].includes(first)) return 'search';
    if (['cat', 'head', 'tail', 'get-content', 'sed', 'awk', 'cut', 'type', 'less', 'jq'].includes(first)) return 'read';
    if (['date', 'get-date', 'time'].includes(first)) return 'clock';
    if (['mkdir', 'cp', 'mv', 'rm', 'copy-item', 'move-item', 'remove-item', 'new-item', 'touch'].includes(first)) return 'files';
    if (['get-ciminstance', 'get-process', 'tasklist', 'ps', 'stop-process', 'taskkill', 'kill'].includes(first)) return 'processes';
    if (/\.ps1\b/i.test(c)) return 'script';
    return 'shell';
  }
  return name.toLowerCase();
}

function resultTokens(content) {
  if (typeof content === 'string') return tokOf(content);
  if (!Array.isArray(content)) return tokOf(JSON.stringify(content || ''));
  let n = 0;
  for (const p of content) n += p && p.type === 'image' ? IMAGE_TOKENS : tokOf(p && p.text != null ? p.text : JSON.stringify(p));
  return n;
}

// a command that runs a check, and how its output reads
const GATE_CMD = /test\.ps1|cite_or_run|quicktest|mutant\.ps1|scriptmut|FxGate|gate_\w*\.py|check_\w*\.py|lint\w*\.py|simstats|launcher\.test|conductor\.test|spoff\.py|pytest|run_tests|\btest_\w+\.py|\w_test\.py|\w_mutants?\.py|\w_check\.py|\.test\.(js|ps1)\b|\bnpm (run )?test\b|\bnode --test\b/i;
const GATE_FAIL = /\b([1-9]\d* (failed|failures|errors?)|FAILED\b|FAIL\b|BUILD FAILED|exit(ed)? (with )?(code )?[1-9]|SURVIVED|Traceback)/;
const GATE_OK = /\b(PASS(ED)?\b|OK\b|exit(ed)? (with )?(code )?0\b|KILLED\b|BUILD SUCCESSFUL|\d+ passed|all (tests )?passed)/i;
function gateResult(text) {
  const t = String(text || '');
  // a rundigest summary line is the wrapped gate's own exit code and decides (later lines may be a grep of its log that
  // matches FAIL in expected test fixtures; same rule as hub-tools/integrity/flags.py)
  const rd = [...t.matchAll(/^rundigest: exit (-?\d+)\b/gm)].map(m => +m[1]);
  if (rd.length) return rd[rd.length - 1] === 0;
  const codes =[...t.matchAll(/\bexit(?:ed)?(?: with)?(?: code)?[ :=]*(-?\d+)\b/gi)].map(m => +m[1]);
  if (codes.length) return codes[codes.length - 1] === 0;
  return GATE_FAIL.test(t) ? false : GATE_OK.test(t) ? true : null;
}
// a command that only reads a check script (Get-Content test.ps1, grep in a README) is not running a check
const READ_ONLY_CMD = /^\s*(\$\w+\s*=\s*)?(get-content|cat|type|head|tail|grep|rg|select-string|ls|dir|find|wc|sed|awk|diff|cmp|echo|printf|less|tasklist|mkdir|cp|copy|copy-item|mv)\b/i;
// a gate runs when some piece of the command (split at && ; ||) names a gate and is not a read, list or copy of it:
// "mkdir x && cp gate_build.py x" is no gate, "cp a b && python gate_build.py" is
// names: the scripts a plain part's own `gate` field runs (gateNamesOf), gates there whatever they are called
const gateSegs = (cmd, names = []) => String(cmd || '').split(/&&|\|\||;|\r?\n/).filter(seg => !READ_ONLY_CMD.test(seg.split('|')[0])
  && (GATE_CMD.test(seg) || names.some(n => seg.toLowerCase().includes(n.toLowerCase()))));
function isGateCmd(cmd, names = []) { return gateSegs(cmd, names).length > 0; }
// what a plain part's gate is recognised by in a transcript: its scripts (gateNamesOf), or for a bare command gate
// ("cd x && export P=.. && cargo test -p a") its last piece's first two words ("cargo test")
function partGateNames(gate) {
  const names = gateNamesOf(gate);
  if (names.length) return names;
  const last = String(gate || '').split(/&&|;/).map(s => s.trim()).filter(Boolean).pop() || '';
  const w = last.split(/\s+/).slice(0, 2).join(' ');
  return w ? [w] : [];
}
// what marks a call as running a plain part's own gate (Saprel's sight, SS3): its gate names less the wrappers every
// gate shares (rundigest.py), else the wrapped command's names ("rundigest.py --name x -- claude plugin test .." ->
// "claude plugin"); a session that ran one in the part's window worked on the part. A bare command's key skips the
// interpreter, its path and flags ('"C:/py.exe" -I -m pytest tests' -> "pytest tests"): every command starts with those
const GATE_WRAPPERS = /^rundigest\.py$/i;
const LAUNCHER = /(\.exe|^(py|python[\d.]*|node|powershell|pwsh|bash|sh|cmd|env))$/i;
function ownGateKeys(gate) {
  const s = String(gate || ''), names = gateNamesOf(s).filter(n => !GATE_WRAPPERS.test(n));
  if (names.length) return names;
  const m = /rundigest\.py\b[\s\S]*?\s--\s+([\s\S]*)$/i.exec(s);
  // `--shell bash -- "<cmd>"` wraps the whole command in one quoted string
  const cmd = m ? m[1].replace(/^\s*"([^"]*)"\s*$|^\s*'([^']*)'\s*$/, '$1$2') : s;
  // a captured check ("n=$(cargo test -q ..)") is keyed by the command it captures
  const last = (cmd.split(/&&|;/).map(x => x.trim()).filter(Boolean).pop() || '').replace(/^\w+=\$\(/, '');
  const words = last.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  while (words.length && (/^["']/.test(words[0]) || /^-/.test(words[0]) || /^\w+=/.test(words[0]) || LAUNCHER.test(words[0].replace(/^.*[\\/]/, '')))) words.shift();
  return words.length ? [words.slice(0, 2).join(' ')] : [];
}
// whether a command runs one of `keys` (ownGateKeys) in a piece that is not a read, list, copy or git of it; a key
// matches whole ("plancheck.py" is not "test_plancheck.py", "npm test" is also "npm run test")
const RUN_READ_ONLY = /^\s*(git|get-item|get-childitem|gci|test-path|code|notepad|explorer|invoke-item|ii|start)\b/i;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const keyRe = n => new RegExp(n.toLowerCase() === 'npm test' ? '\\bnpm (run )?test\\b' : `(^|[^\\w.-])${esc(n)}(?![\\w-])`, 'i');
const runsKey = (cmd, keys) => keys.length > 0 && String(cmd || '').split(/&&|\|\||;|\r?\n/)
  .some(seg => { const head = seg.split('|')[0]; return !READ_ONLY_CMD.test(head) && !RUN_READ_ONLY.test(head) && keys.some(n => keyRe(n).test(seg)); });
function gateNamesOf(gate) {
  const s = String(gate || ''), out = [...new Set((s.match(/[\w.-]+\.(py|js|ps1|sh|cmd|bat)\b/gi) || []))];
  if (/\bnpm (run )?test\b/i.test(s)) out.push('npm test');
  return out;
}
// a gate whose output is piped into a filter: the pipe's exit code is the filter's, so the gate's own is lost
// (rundigest keeps it and prints `rundigest: exit N`); judged per piece, so rundigest on one gate covers only that one
function pipedGate(cmd, names = []) {
  return gateSegs(cmd, names).some(seg => !/rundigest/i.test(seg) && /\|\s*(tail|head|grep|select-object|select|findstr|sls|sort|more)\b/i.test(seg));
}
const PUBLISH_CMD = /pack\.cmd["']?\s+publish|relics reload|\bpublish\b.*pack|pack-pipeline[^\n]*publish/i;
const SERVER_CMD = /restart_server|send_console[^\n]*\b(stop|restart)\b|\brun\.bat\b/i;
const resultText = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => (p && p.text) || '').join('\n') : JSON.stringify(c || '');
const variantKey = p => path.basename(String(p)).replace(/[_-]?(v)?\d+(?=\.[a-z]+$)/i, '');

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : '';

// bookkeeping (workflow-speed S1): a call that keeps the plan's paperwork, not the part's work: reading or editing the
// plan file, HANDOFF/HANDOFF-log, PLANS.md, the lead queue or a reload request; plancheck, planboard, planfit; a clock
// read; a git add/commit that names the plan or the handoff. Every other tool call is work (work + book = tool calls).
const BOOK_FILE = /(^|[\\/])(HANDOFF(-log)?\.md|PLANS\.md|reload-request\.json|queue\.md)$|[\\/]stage[\\/]plain[\\/][^\\/]+\.json$/i;
const BOOK_CMD = /(^|[^\w])(plancheck|planboard|planfit)\.py\b|reload-request\.json/i;
function isBookCall(name, input = {}) {
  if (['Read', 'Edit', 'Write', 'MultiEdit'].includes(name)) return BOOK_FILE.test(String(input.file_path || ''));
  if (name !== 'Bash' && name !== 'PowerShell') return false;
  const c = String(input.command || '');
  if (stepKind(name, input) === 'clock' || BOOK_CMD.test(c)) return true;
  return /\bgit\b[^\n]*\b(add|commit)\b/.test(c) && /HANDOFF|stage[\\/]plain|PLANS\.md/i.test(c);
}
// total length (ms) of the union of [from, to] intervals: parallel gates wait once, never more than the window
function unionMs(iv) {
  let sum = 0, end = -Infinity;
  for (const [a, b] of [...iv].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    sum += b - Math.max(a, end); end = b;
  }
  return sum;
}

// The one tool-class vocabulary (ledger rows, the tendency matcher and the miner all read it): stepKind plus
// ':gate' for a check, ':big' for a whole read over 8k tokens or a shell output over 2k not through rundigest (the
// sizes bigReads / bigShellReads / bigOutputs count), ':range' / ':whole' for other reads. Decided when the result
// arrives; a call with no result keeps its stepKind (or ':gate').
function toolClass(k, u = {}, rt = 0) {
  if (u.gate) return k + ':gate';
  if ((k === 'read' && !u.ranged && rt > 8000) || (u.shell && !u.digest && rt > 2000)) return k + ':big';
  if (k === 'read') return u.ranged ? 'read:range' : 'read:whole';
  return k;
}
// a user correction: a typed prompt that opens with no / wrong / revert / undo right after a claim of done or pass;
// prompts typed by the reload hooks are not the user's
function isCorrection(prompt, lastText) {
  if (/^\s*(Reload:|<command-|\/)/.test(prompt) || /lsx-workflow reload/i.test(prompt)) return false;
  return /^\W*(no|wrong|revert|undo)\b/i.test(prompt) && /PART DONE|\bdone\b|\bpass(es|ed)?\b|\bgreen\b/i.test(lastText || '');
}

// one transcript file -> one run record; `from`/`to` (ms) keep only the lines in that window (a plain plan's part is
// a stretch of the user's session), while the session's own facts (title, entrypoint, folder) come from every line
// `partKeys` (ownGateKeys of a plain part's gate): calls in the window that ran the part's own gate count in partGates
async function scanRun(file, { subDir = null, timeline = false, from = null, to = null, gateNames = [], partKeys = [] } = {}) {
  const run = { id: path.basename(file, '.jsonl'), title: '', entrypoint: null, start: null, end: null, models: {}, calls: 0,
    tok: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, peak: 0, startCtx: 0, briefTokens: 0,
    spend: { start: 0, results: 0, conversation: 0 }, steps: [], kinds: {}, reads: 0, readTokens: 0, images: 0, edits: 0,
    hookBlocks: 0, skills: {}, outcome: 'none', lastText: '', prompts: 0, helpers: { runs: 0, tokens: 0 },
    files: {}, gates: [], gatePassed: false, imagesBeforeGate: 0, bigReads: [], bigOutputs: [], bigShellReads: [], serverCmds: 0, publishCmds: 0, sedEdits: 0,
    polls: 0, agents: 0, denials: 0, variants: {}, report: null, pipedGates: 0, partGates: 0,
    seq: [], hookRefusals: 0, leadRejections: 0, corrections: 0,
    toolCalls: 0, bookCalls: 0, workCalls: 0, hookContextTokens: 0, gateWaitMs: 0 };
  const gateSpans = [];        // [call time, result time] of each gate call (ms)
  const pending = new Map();   // tool_use id -> what it was, until its result arrives
  let lastCtx = 0;
  if (timeline) { run.timeline = []; run.ctxSeries = []; }
  const seen = new Set();
  let carriedResults = 0;
  const efforts = {};
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.entrypoint && !run.entrypoint) run.entrypoint = j.entrypoint;
    if (j.cwd && !run.cwd) run.cwd = j.cwd;
    if (j.type === 'permission-mode' && j.permissionMode) run.permissionMode = j.permissionMode;
    if (j.type === 'custom-title' && j.customTitle) run.title = j.customTitle;
    else if (j.type === 'ai-title' && j.aiTitle && !run.title) run.aiTitle = j.aiTitle;
    if ((from != null || to != null) && j.timestamp) {
      const t = Date.parse(j.timestamp);
      if ((from != null && t < from) || (to != null && t > to)) continue;
    }
    // effort can change mid-session (/effort): count it inside the window only, and report the level used most
    if (j.effort) efforts[j.effort] = (efforts[j.effort] || 0) + 1;
    if (j.timestamp) { if (!run.start || j.timestamp < run.start) run.start = j.timestamp; if (!run.end || j.timestamp > run.end) run.end = j.timestamp; }
    if (j.attachment && /block/i.test(j.attachment.type || '')) run.hookBlocks++;
    // text hooks add to the conversation (context guard, lesson recall): carried by every later call
    if (j.attachment && j.attachment.type === 'hook_additional_context') run.hookContextTokens += tokOf([].concat(j.attachment.content || '').join('\n'));
    if (j.type === 'user' && j.message && !j.isMeta) {
      const c = j.message.content;
      if (Array.isArray(c) && c.some(p => p && p.type === 'tool_result')) {
        for (const p of c) if (p && p.type === 'tool_result') {
          const rt = resultTokens(p.content);
          carriedResults += rt;
          const u = pending.get(p.tool_use_id);
          const txt = resultText(p.content);
          if (p.is_error && /denied|not allowed|blocked by|rejected/i.test(txt)) run.denials++;
          // a hook's refusal names the hook; any other refusal is the user's (permission prompt, classifier)
          if (p.is_error && /\bhook\b/i.test(txt)) run.hookRefusals++;
          else if (p.is_error && /denied|not allowed|rejected|doesn't want/i.test(txt)) run.leadRejections++;
          if (!u) continue;
          run.seq[u.at] = toolClass(u.k, u, rt);
          if (u.ev) u.ev.c = run.seq[u.at];
          if (u.gate) {
            const ok = gateResult(/^rundigest: exit -?\d+/m.test(txt) ? txt : txt.slice(-6000));
            run.gates.push({ cmd: u.brief, ok, own: u.own });
            if (ok) run.gatePassed = true;
            if (u.ev) u.ev.ok = ok;
            const t1 = Date.parse(j.timestamp || '');
            if (u.t != null && Number.isFinite(t1) && t1 >= u.t) gateSpans.push([u.t, t1]);
          }
          // a whole read of a big file (no range): it rides along in every later call
          if ((u.k === 'read') && !u.ranged && rt > 8000) run.bigReads.push({ path: u.brief, tokens: rt });
          // a command's output over about 8 KB printed into the conversation instead of going through rundigest
          // ... or file contents read through the shell (chained sed -n ranges, cat): a read, not a command to digest
          else if (u.shell && !u.digest && rt > 2000) (u.readish ? run.bigShellReads : run.bigOutputs).push({ cmd: u.brief, tokens: rt });
          pending.delete(p.tool_use_id);
        }
      } else {
        const t = textOf(c).trim();
        if (t && !/^<(local-command|command-|system-reminder|task-notification)/.test(t) && !/\[Request interrupted/.test(t)) {
          run.prompts++;
          if (isCorrection(t, run.lastText)) run.corrections++;
          if (!run.briefTokens) { run.briefTokens = tokOf(t); if (timeline) run.brief = t.slice(0, 40000); }
        }
      }
    }
    if (j.type === 'assistant' && j.message) {
      const m = j.message, id = m.id || j.uuid;
      if (m.usage && !seen.has(id)) {
        seen.add(id);
        const u = m.usage;
        const ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        run.calls++;
        run.tok.input += u.input_tokens || 0; run.tok.cacheWrite += u.cache_creation_input_tokens || 0;
        run.tok.cacheRead += u.cache_read_input_tokens || 0; run.tok.output += u.output_tokens || 0;
        run.models[m.model || '?'] = (run.models[m.model || '?'] || 0) + ctx + (u.output_tokens || 0);
        if (!run.startCtx) run.startCtx = ctx;
        lastCtx = ctx;
        if (timeline && j.timestamp) run.ctxSeries.push({ t: j.timestamp, ctx });
        if (ctx > run.peak) run.peak = ctx;
        // split this call's context: what every call starts with, tool output carried so far, and the rest
        // (the run's own messages and thinking carried forward); output tokens count as conversation
        const st = Math.min(run.startCtx, ctx), rs = Math.min(carriedResults, ctx - st);
        run.spend.start += st; run.spend.results += rs; run.spend.conversation += ctx - st - rs + (u.output_tokens || 0);
      }
      for (const p of m.content || []) {
        if (p.type === 'tool_use') {
          const k = stepKind(p.name, p.input || {});
          run.kinds[k] = (run.kinds[k] || 0) + 1;
          run.toolCalls++;
          if (isBookCall(p.name, p.input || {})) run.bookCalls++; else run.workCalls++;
          const last = run.steps[run.steps.length - 1];
          if (last && last.k === k) last.n++; else run.steps.push({ k, n: 1 });
          if (k === 'read') run.reads++;
          if (k === 'look at image') run.images++;
          if (k === 'edit' || k === 'write') run.edits++;
          if (k === 'load skill' && p.input && p.input.skill) run.skills[p.input.skill] = (run.skills[p.input.skill] || 0) + 1;
          const inp = p.input || {}, cmd = String(inp.command || '');
          const target = String(inp.file_path || inp.notebook_path || '');
          if ((k === 'edit' || k === 'write') && target) run.files[target] = (run.files[target] || 0) + 1;
          if (k === 'write' && target && /\.(py|ps1|js|sh)$/i.test(target)) { const vk = path.dirname(target) + '|' + variantKey(target); (run.variants[vk] = run.variants[vk] || new Set()).add(path.basename(target)); }
          if (k === 'edit with sed') run.sedEdits++;
          if (k === 'wait/poll') run.polls++;
          if (k === 'subagent') run.agents++;
          if (k === 'look at image' && !run.gatePassed) run.imagesBeforeGate++;
          if (cmd && SERVER_CMD.test(cmd)) run.serverCmds++;
          if (cmd && PUBLISH_CMD.test(cmd)) run.publishCmds++;
          const brief = String(target || inp.pattern || inp.skill || cmd || inp.description || '').replace(/\s+/g, ' ').slice(0, 160);
          const bare = cmd.replace(/^\s*((cd|Set-Location|pushd)\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;|\n)\s*)+/i, '').replace(/^\s*\$\w+\s*=\s*"[^"]*"\s*;\s*/, '');
          const gate = isGateCmd(bare, gateNames);
          if (gate && pipedGate(bare, gateNames)) run.pipedGates++;
          if (runsKey(bare, partKeys)) run.partGates++;
          const ev = timeline ? { t: j.timestamp, k: gate ? 'gate' : k, k0: k, b: brief, ctx: lastCtx } : null;
          if (ev) { ev.c = gate ? k + ':gate' : k; run.timeline.push(ev); }
          run.seq.push(gate ? k + ':gate' : k);
          // own: this run names the part's own gate (gateNames), judged on the whole command, not the clipped brief
          const t0 = Date.parse(j.timestamp || '');
          pending.set(p.id, { k, brief, gate, ev, at: run.seq.length - 1, t: Number.isFinite(t0) ? t0 : null, own: gate && gateNames.some(n => bare.toLowerCase().includes(n.toLowerCase())), ranged: inp.offset != null || inp.limit != null || /\b(head|tail|sed -n|grep)\b/.test(cmd),
            shell: p.name === 'Bash' || p.name === 'PowerShell', digest: /rundigest/.test(cmd),
            readish: !gate && /(^|[;&|]\s*)(sed\s+-n|cat|head|tail|get-content|type)\b/i.test(bare) });
        } else if (p.type === 'text' && p.text.trim()) run.lastText = p.text;
      }
    }
  }
  if (/PART DONE|ROUND DONE/.test(run.lastText)) run.outcome = 'done';
  else if (/PART BLOCKED|ROUND BLOCKED/.test(run.lastText)) run.outcome = 'blocked';
  // the studio's report file (<project>/hub-tools/stage/roles/<session name>.txt) when the transcript has no marker
  if (run.outcome === 'none' && run.title && run.cwd) {
    const rf = path.join(run.cwd, 'hub-tools', 'stage', 'roles', run.title + '.txt');
    if (fs.existsSync(rf)) {
      const t = fs.readFileSync(rf, 'utf8').slice(-3000);
      if (/PART DONE|ROUND DONE/.test(t)) { run.outcome = 'done'; run.outcomeFrom = 'report'; }
      else if (/PART BLOCKED|ROUND BLOCKED/.test(t)) { run.outcome = 'blocked'; run.outcomeFrom = 'report'; }
    }
  }
  run.lastText = run.lastText.slice(-400);
  run.gateWaitMs = unionMs(gateSpans);
  if (subDir && fs.existsSync(subDir)) for (const sf of fs.readdirSync(subDir).filter(f => f.endsWith('.jsonl'))) {
    const h = await scanRun(path.join(subDir, sf));
    run.helpers.runs++; run.helpers.tokens += total(h);
  }
  run.rounds = run.steps.filter(s => s.k === 'look at image').length;
  run.maxVariants = Math.max(0, ...Object.values(run.variants).map(v => v.size));
  const used = Object.entries(efforts).sort((a, b) => b[1] - a[1]);
  if (used.length) { run.effort = used[0][0]; run.efforts = efforts; }
  delete run.variants;
  if (run.cwd) {
    // file paths relative to the project
    const rel = {};
    for (const [p, n] of Object.entries(run.files)) { let r = p.replace(/\\/g, '/'); const c = run.cwd.replace(/\\/g, '/'); if (r.toLowerCase().startsWith(c.toLowerCase() + '/')) r = r.slice(c.length + 1); rel[r] = n; }
    run.files = rel;
  }
  if (run.title && run.cwd) {
    const rf = path.join(run.cwd, 'hub-tools', 'stage', 'roles', run.title + '.txt');
    if (fs.existsSync(rf)) {
      const t = fs.readFileSync(rf, 'utf8').trim(), ls = t.split(/\r?\n/);
      run.report = { lines: ls.length, marker: /PART (DONE|BLOCKED)|ROUND (DONE|BLOCKED)/.test(t), leadQuestions: /user questions/i.test(t),
        gateLine: /test\.ps1|exit (code )?\d|KILLED|PASS|FAIL|\d+ passed/i.test(t) };
    }
  }
  run.minutes = run.start && run.end ? Math.round((new Date(run.end) - new Date(run.start)) / 60000) : 0;
  return run;
}

const total = r => r.tok.input + r.tok.cacheWrite + r.tok.cacheRead + r.tok.output;

// stage-<job>-<plan>-<part> -> { job, plan, part }; interactive and unnamed sessions get their own groups
function jobOf(run, alias = {}) {
  const m = /^stage-([a-z0-9]+)-(.+)$/i.exec(run.title || '');
  if (m) {
    const key = m[1].toLowerCase(), rest = m[2].split('-');
    return { job: alias[key] || key, key, plan: rest[0], part: rest.slice(1).join('-') || rest[0] };
  }
  if (run.entrypoint === 'cli') return { job: 'interactive', key: 'interactive', plan: '', part: run.aiTitle || '' };
  return { job: 'unnamed headless', key: 'unnamed', plan: '', part: run.aiTitle || '' };
}

// roles.md: "## N. Name" sections with **Owns:**, **Reads:**, **Start prompt:**
function parseRoles(text) {
  const out = [];
  const parts = String(text || '').split(/\n(?=## \d+\. )/);
  for (const p of parts) {
    const h = /^## (\d+)\. ([^\n]+)/.exec(p);
    if (!h) continue;
    const field = k => { const m = new RegExp(`\\*\\*${k}:\\*\\*\\s*([^\\n]+)`).exec(p); return m ? m[1].trim() : ''; };
    out.push({ n: +h[1], name: h[2].replace(/\s+[—-]\s+(registered|hired|re-opened).*$/i, '').trim(), heading: h[2].trim(),
      owns: field('Owns'), reads: field('Reads'), start: field('Start prompt'), tokens: tokOf(p) });
  }
  return out;
}

// session-name prefixes in the server studio -> roles.md numbers (the ones with a clear match)
const MC_ROLE_KEYS = { creative: 1, design: 2, designer: 2, balance: 3, lore: 4, gameplay: 5, systems: 6, techart: 7, ta: 7,
  technical: 7, modeler: 8, '3d': 8, anim: 9, animator: 9, texture: 10, sound: 11, ui: 12, perf: 13, performance: 13, qa: 14,
  review: 15, code: 15, bedrock: 16, build: 17, release: 17, producer: 18, knowledge: 19, security: 20, fx: 21, tools: 22,
  skills: 23, optimizer: 25, georez: 25, efficiency: 28, gm: 29, cine: 30, camera: 32, research: 36, cq: 37, skilleval: 38,
  skillimprove: 39, frontier: 40 };

const EXPLORE = new Set(['read', 'search', 'shell', 'clock']);
// the most repeated loop in a run's folded steps: an n-step sequence (2-4) that recurs at least 3 times
function topLoop(steps) {
  const seq = steps.map(s => s.k);
  let best = null;
  for (let n = 2; n <= 4; n++) {
    const counts = new Map();
    for (let i = 0; i + n <= seq.length; i++) {
      const g = seq.slice(i, i + n);
      if (new Set(g).size < 2) continue;
      if (g.every(k => EXPLORE.has(k))) continue;   // reading around is reported as the exploring share, not as a loop
      const k = g.join(' → ');
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const [k, c] of counts) if (c >= 3 && (!best || c * n > best.times * best.n)) best = { loop: k, times: c, n };
  }
  return best;
}

// ---- v2 caps and the "working as intended" check
// session-name prefix -> job file of the mc-server-workflow skill (references/jobs/<file>.md)
const JOB_FILE = { gameplay: 'gameplay', ui: 'gameplay', fx: 'fx', modeler: 'modeler', '3d': 'modeler', anim: 'anim', animator: 'anim',
  techart: 'anim', ta: 'anim', technical: 'anim', sound: 'sound', cine: 'cine', camera: 'cine', design: 'design-lore-balance',
  designer: 'design-lore-balance', lore: 'design-lore-balance', balance: 'design-lore-balance', research: 'design-lore-balance',
  qa: 'qa', systems: 'systems-tools', tools: 'systems-tools', build: 'stage', release: 'stage', bedrock: 'stage',
  efficiency: 'efficiency', skilleval: 'skill-review', skillimprove: 'skill-review', skillq: 'skill-review', skills: 'skill-review',
  gm: 'gm-minutes', meet: 'gm-minutes' };
const DEFAULT_CAP = { min: 30, ctx: 200000, tok: 12e6, file: null };

// "cap 30 min / 200k / 12M" in each job file; the largest cap in a file wins (gameplay has item and content caps)
function parseCaps(dir) {
  const caps = {};
  if (!dir || !fs.existsSync(dir)) return caps;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.md'))) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    let best = null;
    for (const m of t.matchAll(/\b(?:cap|target)\s+(\d+)\s*min\s*\/\s*(\d+)k\s*\/\s*([\d.]+)M/gi)) {
      const c = { min: +m[1], ctx: +m[2] * 1000, tok: +m[3] * 1e6 };
      const isCap = /cap/i.test(m[0]);
      if (!best || (isCap && !best.isCap) || (isCap === best.isCap && c.tok > best.tok)) best = { ...c, isCap };
    }
    if (best) caps[f.replace(/\.md$/, '')] = { min: best.min, ctx: best.ctx, tok: best.tok, file: f };
  }
  return caps;
}
// a key with no MC prefix mapping is its own job file (lsx: references/jobs/flag-cleanup.md for job flag-cleanup)
function capFor(key, caps) { const file = JOB_FILE[key] || key; return (file && caps && caps[file]) || DEFAULT_CAP; }

// the project's own job files: <cwd>/.claude/skills/<skill>/references/jobs, the skill hub-tools/stage/WORKFLOW names first
function projectJobsDir(cwd) {
  const root = cwd ? path.join(cwd, '.claude', 'skills') : '';
  if (!root || !fs.existsSync(root)) return '';
  let named = '';
  try { named = fs.readFileSync(path.join(cwd, 'hub-tools', 'stage', 'WORKFLOW'), 'utf8').trim().split(/\s/)[0]; } catch { named = ''; }
  const skills = fs.readdirSync(root).sort((a, b) => (b === named) - (a === named) || a.localeCompare(b));
  return skills.map(s => path.join(root, s, 'references', 'jobs')).find(d => fs.existsSync(d)) || '';
}
// "# Job: anim (Animator #9)" -> { anim: 'Animator' }; a heading without a name in brackets gives the text after "Job:"
function jobNames(dir) {
  const out = {};
  if (!dir || !fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.md'))) {
    const h = /^#\s+(?:Job:\s*)?(.+)$/m.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!h) continue;
    const named = /\(([^)#]+?)\s*(?:#[^)]*)?\)/.exec(h[1]);
    out[f.replace(/\.md$/, '')] = (named ? named[1] : h[1]).trim();
  }
  return out;
}

const RULES = [
  ['time', 'Within its time cap'], ['context', 'Within its context cap'], ['tokens', 'Within its token cap'],
  ['gate', 'Ran a check and it passed'], ['ended', 'Ended with PART DONE or BLOCKED'], ['ops', 'No restart or publish of its own'],
  ['poll', 'No polling or sleep loops'], ['sed', 'Edited code with the Edit tool, not sed'], ['images', 'No images before the check passed'],
  ['reads', 'No whole reads of big files'], ['variants', 'No third throwaway script variant'], ['report', 'Report in the v2 format'],
];
// one run against its job's v2 workflow: each rule is true (kept), false (broken) or null (does not apply / unknown)
function conformance(run, cap) {
  run = { gates: [], bigReads: [], polls: 0, sedEdits: 0, images: 0, imagesBeforeGate: 0, maxVariants: 0, serverCmds: 0, publishCmds: 0, report: null, ...run };
  const headless = run.entrypoint !== 'cli';
  const total = (run.tok.input + run.tok.cacheWrite + run.tok.cacheRead + run.tok.output) || run.total || 0;
  const r = {
    time: headless ? run.minutes <= cap.min : null,
    context: run.peak <= cap.ctx,
    tokens: headless ? total <= cap.tok : null,
    // kept: a check passed and the last known result is not a failure; unknown: checks ran but printed no readable
    // result (output sent to a file); broken: no check ran, or the last readable result failed
    gate: !run.gates.length ? false
      : run.gates.filter(g => g.ok !== null).slice(-1).some(g => g.ok === false) ? false
      : run.gates.some(g => g.ok === true) ? true : null,
    ended: headless ? run.outcome !== 'none' : null,
    ops: headless ? run.serverCmds + run.publishCmds === 0 : null,
    poll: run.polls === 0,
    sed: run.sedEdits === 0,
    images: run.images ? run.imagesBeforeGate === 0 : null,
    reads: run.bigReads.length === 0,
    variants: run.maxVariants < 3,
    report: run.report ? run.report.marker && run.report.leadQuestions && run.report.lines <= 25 : (headless ? false : null),
  };
  const applied = Object.values(r).filter(v => v !== null);
  return { rules: r, kept: applied.filter(Boolean).length, of: applied.length, broken: Object.keys(r).filter(k => r[k] === false) };
}

// where in the project a file sits: plugin folder, hub-tools/<tool>, docs/<area>, or outside the project
function areaOf(rel) {
  const p = String(rel).replace(/\\/g, '/');
  if (/^[a-z]:\//i.test(p) || p.startsWith('/')) return /\/(Temp|tmp)\//i.test(p) ? 'scratch (outside)' : 'outside the project';
  const seg = p.split('/');
  if (seg[0] === 'docs' && seg[1] === 'superpowers' && seg[2] === 'stage') return 'docs/stage' + (seg[3] && seg.length > 4 ? '/' + seg[3] : '');
  if (seg[0] === 'hub-tools' || seg[0] === 'docs' || seg[0] === 'plugins') return seg.length > 2 ? seg[0] + '/' + seg[1] : seg[0];
  if (seg[0] === '.work') return 'part copies (.work)';
  return seg.length > 1 ? seg[0] : '(project root)';
}

function median(xs) { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }

function summarize(runs, roles = [], { caps = null } = {}) {
  const byN = new Map(roles.map(r => [r.n, r]));
  const jobs = new Map();
  for (const r of runs) {
    const j = jobOf(r);
    r.job = j.job; r.plan = j.plan; r.part = j.part; r.total = total(r);
    r.cap = capFor(j.key, caps); r.conf = conformance(r, r.cap);
    if (!jobs.has(j.job)) jobs.set(j.job, { job: j.job, keys: new Set(), runs: [] });
    const g = jobs.get(j.job); g.keys.add(j.key); g.runs.push(r);
  }
  const all = runs.reduce((n, r) => n + r.total + r.helpers.tokens, 0) || 1;
  const out = [];
  for (const g of jobs.values()) {
    const rs = g.runs, tokens = rs.reduce((n, r) => n + r.total + r.helpers.tokens, 0);
    const done = rs.filter(r => r.outcome === 'done');
    const spend = rs.reduce((a, r) => ({ start: a.start + r.spend.start, results: a.results + r.spend.results, conversation: a.conversation + r.spend.conversation }), { start: 0, results: 0, conversation: 0 });
    const kinds = {}; for (const r of rs) for (const [k, v] of Object.entries(r.kinds)) kinds[k] = (kinds[k] || 0) + v;
    const skills = {}; for (const r of rs) for (const [k, v] of Object.entries(r.skills)) skills[k] = (skills[k] || 0) + v;
    const models = {}; for (const r of rs) for (const [k, v] of Object.entries(r.models)) models[k] = (models[k] || 0) + v;
    // the typical run: among finished runs (or all), the one closest to the median cost
    const pool = done.length ? done : rs, med = median(pool.map(r => r.total));
    const typical = [...pool].sort((a, b) => Math.abs(a.total - med) - Math.abs(b.total - med))[0];
    // par: the run at the 25th percentile of finished runs by cost (the cheapest one is often a trivial part)
    const byCost = [...done].sort((a, b) => a.total - b.total);
    const cheapest = byCost.length ? byCost[Math.floor((byCost.length - 1) / 4)] : null;
    const loops = new Map();
    for (const r of rs) { const l = topLoop(r.steps); r.loop = l; if (l) { const e = loops.get(l.loop) || { loop: l.loop, runs: 0, times: [] }; e.runs++; e.times.push(l.times); loops.set(l.loop, e); } }
    const loop = [...loops.values()].sort((x, y) => y.runs - x.runs || median(y.times) - median(x.times))[0];
    const roleN = [...g.keys].map(k => MC_ROLE_KEYS[k]).find(Boolean);
    out.push({
      job: g.job, keys: [...g.keys], role: roleN ? byN.get(roleN) || null : null,
      runs: rs.length, done: done.length, blocked: rs.filter(r => r.outcome === 'blocked').length, none: rs.filter(r => r.outcome === 'none').length,
      tokens, share: tokens / all, perRun: Math.round(tokens / rs.length), perDone: done.length ? Math.round(tokens / done.length) : null,
      medianPeak: median(rs.map(r => r.peak)), over200k: rs.filter(r => r.peak > 200000).length, medianMinutes: median(rs.map(r => r.minutes)),
      medianStart: median(rs.map(r => r.startCtx)), medianBrief: median(rs.map(r => r.briefTokens)),
      spend, kinds, skills, models, images: rs.reduce((n, r) => n + r.images, 0), polls: kinds['wait/poll'] || 0,
      loop: loop ? { loop: loop.loop, runs: loop.runs, medianTimes: median(loop.times) } : null,
      cap: rs[0].cap, jobFile: rs[0].cap.file,
      rules: RULES.map(([id, label]) => { const v = rs.map(r => r.conf.rules[id]); return { id, label, kept: v.filter(x => x === true).length, broken: v.filter(x => x === false).length, na: v.filter(x => x === null).length }; }),
      conformance: (() => { const k = rs.reduce((n, r) => n + r.conf.kept, 0), o = rs.reduce((n, r) => n + r.conf.of, 0); return o ? k / o : null; })(),
      areas: (() => { const a = {}; for (const r of rs) for (const [p, n] of Object.entries(r.files || {})) { const k = areaOf(p); a[k] = (a[k] || 0) + n; } return a; })(),
      exploring: (() => { const all = Object.values(kinds).reduce((n, v) => n + v, 0) || 1; return [...EXPLORE].reduce((n, k) => n + (kinds[k] || 0), 0) / all; })(),
      hookBlocks: rs.reduce((n, r) => n + r.hookBlocks, 0), helpers: rs.reduce((n, r) => n + r.helpers.runs, 0),
      typical: typical ? { id: typical.id, title: typical.title, total: typical.total, steps: typical.steps, outcome: typical.outcome } : null,
      par: cheapest ? { id: cheapest.id, title: cheapest.title, total: cheapest.total } : null,
      first: rs.map(r => r.start).filter(Boolean).sort()[0] || null, last: rs.map(r => r.end).filter(Boolean).sort().slice(-1)[0] || null,
    });
  }
  out.sort((a, b) => b.tokens - a.tokens);
  return { jobs: out, total: all, runs: runs.length };
}

// scan a Claude Code project folder (~/.claude/projects/<dir>) with a per-file cache keyed by size and mtime
async function scanProject(dir, { cache = null, onProgress = null } = {}) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  // bump SCAN_VERSION when scanRun changes what it records, so cached runs are read again
  let old = cache && fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')) : { files: {} };
  if (old.version !== SCAN_VERSION) old = { files: {} };
  const next = { version: SCAN_VERSION, files: {} };
  const runs = [];
  let i = 0;
  for (const f of files) {
    const full = path.join(dir, f), st = fs.statSync(full), id = f.replace(/\.jsonl$/, '');
    const subDir = path.join(dir, id, 'subagents');
    const subSig = fs.existsSync(subDir) ? fs.readdirSync(subDir).length : 0;
    const key = `${st.size}:${st.mtimeMs}:${subSig}`;
    const hit = old.files[f] && old.files[f].key === key ? old.files[f].run : null;
    const run = hit || await scanRun(full, { subDir });
    next.files[f] = { key, run };
    runs.push(run);
    if (onProgress && (++i % 25 === 0 || i === files.length)) onProgress(i, files.length);
  }
  if (cache) { fs.mkdirSync(path.dirname(cache), { recursive: true }); fs.writeFileSync(cache, JSON.stringify(next)); }
  return runs;
}

module.exports = { isBookCall, unionMs, toolClass, isCorrection, partGateNames, parseCaps, capFor, projectJobsDir, jobNames, conformance, areaOf, RULES, JOB_FILE, gateResult, isGateCmd, gateNamesOf, ownGateKeys, pipedGate, topLoop, scanRun, scanProject, summarize, parseRoles, jobOf, stepKind, MC_ROLE_KEYS, total };
