#!/usr/bin/env node
// prodoljay — send a prompt to Claude Code later.
//
//   hook          UserPromptSubmit: schedules "<prompt> /prodoljay <time> [flags]" without calling the model
//   list [--all]
//   cancel <id|all>
//   wait <id>   internal: detached helper that clears the input; for the same tab it also waits and delivers
//   run <id>    internal: waits inside a new tab or window, then runs claude there
//
// By default the prompt is typed into the same Ghostty terminal it was scheduled from (macOS).
// -t (new tab, Ghostty) and -w (new window) open the terminal right away, so nothing takes focus later,
// and start a new claude session in it at the scheduled time.
// Jobs live in ~/.claude/prodoljay/jobs/<id>/ (job.json, prompt.md, waiter.log).
// No dependencies; Node 18+.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const HOME = path.join(os.homedir(), '.claude', 'prodoljay');
const JOBS = path.join(HOME, 'jobs');
const POLL_MS = 15_000;
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

// ---------- helpers ----------

function fail(msg) {
  console.error(`prodoljay: ${msg}`);
  process.exit(1);
}

const jobDir = (id) => path.join(JOBS, id);
const jobFile = (id) => path.join(jobDir(id), 'job.json');

function loadJob(id) {
  return JSON.parse(fs.readFileSync(jobFile(id), 'utf8'));
}

function saveJob(job) {
  const tmp = `${jobFile(job.id)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2));
  fs.renameSync(tmp, jobFile(job.id));
}

function updateJob(id, patch) {
  const job = { ...loadJob(id), ...patch };
  saveJob(job);
  return job;
}

function allJobs() {
  if (!fs.existsSync(JOBS)) return [];
  return fs
    .readdirSync(JOBS)
    .filter((id) => fs.existsSync(jobFile(id)))
    .map(loadJob)
    .sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt));
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// A pending job whose waiter died (reboot, logout, killed) will never fire.
function effectiveStatus(job) {
  const starting = !job.waiterPid && Date.now() - Date.parse(job.createdAt) < 60_000;
  return job.status === 'pending' && !starting && !isAlive(job.waiterPid) ? 'lost' : job.status;
}

// Child processes start a fresh top-level claude session, so drop the nested-session marker they would inherit.
delete process.env.CLAUDECODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- time ----------

// Accepts: 00:15, 9:30, 9.30, 12:15 AM, 7pm, 2026-10-22 09:00, +2h, +90m, +1h30m, +20s, +20sec.
// A clock time already past today means tomorrow.
function parseTime(input, now = new Date()) {
  const s = String(input).trim().toLowerCase().replace(/\s+/g, ' ');

  const rel = s.match(/^\+ ?(?:(\d+) ?h)? ?(?:(\d+) ?m(?:in)?)? ?(?:(\d+) ?s(?:ec)?)?$/);
  if (rel && (rel[1] || rel[2] || rel[3])) {
    return new Date(now.getTime() + (((+rel[1] || 0) * 60 + (+rel[2] || 0)) * 60 + (+rel[3] || 0)) * 1000);
  }

  let date = null;
  let clock = s;
  const dated = s.match(/^(\d{4})-(\d{2})-(\d{2})[ t](.+)$/);
  if (dated) {
    date = [+dated[1], +dated[2] - 1, +dated[3]];
    clock = dated[4];
  }

  const m = clock.match(/^(\d{1,2})(?:[:.](\d{2}))? ?(am|pm|a\.m\.|p\.m\.)?$/);
  if (!m || (!m[2] && !m[3])) throw new Error(`can't parse time "${input}" (try 00:15, 12:15 AM, 7pm, +2h)`);
  let h = +m[1];
  const min = +(m[2] || 0);
  const ampm = m[3]?.[0];
  if (min > 59) throw new Error(`bad minutes in "${input}"`);
  if (ampm) {
    if (h < 1 || h > 12) throw new Error(`bad hour in "${input}"`);
    h = (h % 12) + (ampm === 'p' ? 12 : 0);
  } else if (h > 23) throw new Error(`bad hour in "${input}"`);

  const d = date ? new Date(date[0], date[1], date[2], h, min) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, min);
  if (d <= now) {
    if (date) throw new Error(`"${input}" is in the past`);
    d.setDate(d.getDate() + 1);
  }
  return d;
}

function fmtWhen(d) {
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function fmtIn(ms) {
  if (ms <= 0) return 'now';
  if (ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
  const totalMin = Math.round(ms / 60_000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  return h ? `${h}h ${m}m` : `${m}m`;
}

// ---------- platform ----------

function findClaude() {
  const r = spawnSync(IS_WIN ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
  const found = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!IS_WIN) {
    if (!found[0]) throw new Error('claude not found in PATH');
    return { command: found[0], args: [] };
  }
  const exe = found.find((p) => p.toLowerCase().endsWith('.exe'));
  if (exe) return { command: exe, args: [] };
  // npm install: claude.cmd shim next to node_modules/@anthropic-ai/claude-code/cli.js
  for (const p of found) {
    const cli = path.join(path.dirname(p), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    if (fs.existsSync(cli)) return { command: process.execPath, args: [cli] };
  }
  throw new Error('claude not found in PATH');
}

// Keeps the machine from sleeping while process `pid` is alive. The display may still turn off.
function keepAwake(pid) {
  let child;
  if (IS_MAC) {
    child = spawn('caffeinate', ['-ims', '-w', String(pid)], { stdio: 'ignore' });
  } else if (IS_WIN) {
    const script = [
      `$t = Add-Type -Name K -Namespace PJ -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'`,
      `[void]$t::SetThreadExecutionState([uint32]2147483649)`, // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
      `Wait-Process -Id ${pid}`,
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true });
  } else {
    return;
  }
  child.on('error', (e) => console.error(`keep-awake unavailable: ${e.message}`));
  // The helper waits for `pid` to exit, so it must not keep this process running.
  child.unref();
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Runs an AppleScript; values go in as arguments, so they never need escaping.
function osascript(lines, ...args) {
  const script = ['on run argv', ...lines, 'end run'].flatMap((l) => ['-e', l]);
  const r = spawnSync('osascript', [...script, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`osascript failed: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
}

const ps = (pid, field) => spawnSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();

// The hook has no terminal of its own: the nearest ancestor that has one is claude.
function findClaudeTerminal() {
  if (!IS_MAC || process.env.TERM_PROGRAM !== 'ghostty') {
    throw new Error('sending to the same tab works only in Ghostty on macOS; add -w');
  }
  let pid = process.ppid;
  while (pid > 1 && ps(pid, 'tty').startsWith('?')) pid = Number(ps(pid, 'ppid'));
  if (!(pid > 1)) throw new Error('could not find the terminal of this session');
  const tty = `/dev/${ps(pid, 'tty')}`;
  const terminalId = osascript(['tell application "Ghostty" to return id of first terminal whose tty is (item 1 of argv)'], tty);
  return { claudePid: pid, tty, terminalId };
}

// Runs commands against the terminal the job was scheduled from, without focusing it. The pid check
// makes sure claude is still in the foreground, so nothing can ever reach a shell.
function inClaudeTerminal({ terminalId, tty, claudePid }, commands, ...args) {
  osascript(
    [
      'tell application "Ghostty"',
      'set t to first terminal whose id is (item 1 of argv)',
      'if (tty of t) is not (item 2 of argv) or ((pid of t) as text) is not (item 3 of argv) then error "claude is no longer running in that terminal"',
      ...commands,
      'end tell',
    ],
    terminalId, tty, String(claudePid), ...args,
  );
}

// Ctrl+S is Claude Code's prompt stash: it sets an unsent draft aside, and sending the prompt
// brings the draft back. It does nothing when the input and the stash are both empty.
function sendToTerminal(job, prompt) {
  inClaudeTerminal(
    job,
    [
      'send key "s" modifiers "control" to t',
      'delay 0.05',
      'input text (item 4 of argv) to t',
      'delay 0.05',
      'send key "enter" to t',
    ],
    prompt,
  );
}

// Claude Code puts a blocked message back into the input. Ctrl+U deletes from the cursor to the
// start of the line, so it is repeated enough times to cover wrapped and multiline messages.
function clearInput(job) {
  inClaudeTerminal(job, ['repeat (item 4 of argv) as integer times', 'send key "u" modifiers "control" to t', 'end repeat'], String(job.clearPresses));
}

// "🟣 17:00 first 16 words of the prompt": the tab title while waiting. It is a plain terminal title,
// not a name override, so title hooks (ghostty-tab-status) take the tab over on the next activity.
const titleSequence = (title) => `\x1b]2;${title.replace(/[\x00-\x1f\x7f]/g, '')}\x07`;

function jobTitle(job, prompt) {
  const at = new Date(job.runAt);
  const time = [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return `🟣 ${time} ${prompt.trim().split(/\s+/).slice(0, 16).join(' ')}`;
}

// Ghostty always selects what it creates, so the terminal the command came from is selected again.
function openInGhostty(job, line) {
  const create =
    job.target === 'tab'
      ? [
          'if homeWindow is not missing value then',
          'set newTab to new tab in homeWindow with configuration cfg',
          'else if (count of windows) > 0 then',
          'set newTab to new tab in front window with configuration cfg',
          'else',
          'set newTab to selected tab of (new window with configuration cfg)',
          'end if',
        ]
      : ['set newTab to selected tab of (new window with configuration cfg)'];
  osascript(
    [
      'tell application "Ghostty"',
      'set homeWindow to missing value',
      'repeat with w in windows',
      'repeat with candidate in tabs of w',
      'if (id of terminals of candidate) contains (item 3 of argv) then',
      'set homeWindow to contents of w',
      'set homeTab to contents of candidate',
      'end if',
      'end repeat',
      'end repeat',
      'set cfg to new surface configuration',
      'set initial working directory of cfg to (item 1 of argv)',
      'set initial input of cfg to (item 2 of argv) & linefeed',
      ...create,
      'if homeWindow is not missing value then',
      'select tab homeTab',
      'activate window homeWindow',
      'end if',
      'end tell',
    ],
    job.cwd, line, job.terminalId || '',
  );
}

function openTerminal(job) {
  const cmd = [process.execPath, SCRIPT, 'run', job.id];
  const line = cmd.map(shQuote).join(' ');
  if (IS_MAC && job.ghostty) {
    openInGhostty(job, line);
  } else if (IS_MAC) {
    osascript(['tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell'], line);
  } else if (IS_WIN) {
    const winLine = ['start', '"prodoljay"', ...cmd.map((s) => `"${s}"`)].join(' ');
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${winLine}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    throw new Error('opening a terminal is supported on macOS and Windows only');
  }
}

// ---------- commands ----------

function createJob(fields, prompt) {
  const id = randomBytes(3).toString('hex');
  fs.mkdirSync(jobDir(id), { recursive: true });
  fs.writeFileSync(path.join(jobDir(id), 'prompt.md'), prompt);
  const job = {
    id,
    status: 'pending',
    createdAt: new Date().toISOString(),
    preview: prompt.replace(/\s+/g, ' ').slice(0, 80),
    waiterPid: null,
    ...fields,
  };
  saveJob(job);
  return job;
}

// A same-tab job is waited for by this helper. A new tab or window waits by itself (`run`).
function startHelper(job) {
  const log = fs.openSync(path.join(jobDir(job.id), 'waiter.log'), 'a');
  const helper = spawn(process.execPath, [SCRIPT, 'wait', job.id], { detached: true, stdio: ['ignore', log, log], windowsHide: true });
  helper.unref();
  if (job.target === 'same') updateJob(job.id, { waiterPid: helper.pid });
}

const USAGE = 'usage: <prompt> /prodoljay <time> [-t | -w] [--dir path] [--effort level] [--safe]';
const COMMAND = /(?:^|\s)\/(?:prodoljay:)?prodoljay(?=\s|$)/g;

// Splits "<prompt> /prodoljay <time> [flags]". Returns null for any other message.
function splitCommand(text) {
  const match = [...text.matchAll(COMMAND)].pop();
  if (!match) return null;
  const prompt = text.slice(0, match.index).trim();
  const tail = text.slice(match.index + match[0].length).trim();
  // A mere mention of the command inside a longer message is left alone.
  if (prompt && (tail.includes('\n') || !/^(\+|\d|-|$)/.test(tail))) return null;
  return { prompt, tail };
}

function parseTail(tail) {
  const flags = {};
  const time = [];
  const tokens = (tail.match(/"[^"]*"|\S+/g) || []).map((t) => t.replace(/^"(.*)"$/, '$1'));
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '-t' || t === '-w' || t === '--safe') flags[t] = true;
    else if ((t === '--dir' || t === '--effort') && tokens[i + 1]) flags[t] = tokens[++i];
    else if (t.startsWith('-')) throw new Error(`unknown or incomplete option ${t}`);
    else time.push(t);
  }
  return { time: time.join(' '), flags };
}

function schedule({ prompt, tail }, sessionCwd, message) {
  if (!prompt || !tail) throw new Error(USAGE);
  const { time, flags } = parseTail(tail);
  const runAt = parseTime(time);

  if (flags['-t'] && flags['-w']) throw new Error('use either -t or -w');
  const target = flags['-t'] ? 'tab' : flags['-w'] ? 'window' : 'same';
  const ghostty = process.env.TERM_PROGRAM === 'ghostty';
  let fields;
  if (target === 'same') {
    const extra = ['--dir', '--effort', '--safe'].find((f) => flags[f]);
    if (extra) throw new Error(`${extra} needs -t or -w`);
    fields = { cwd: sessionCwd, ...findClaudeTerminal() };
  } else {
    if (target === 'tab' && !(IS_MAC && ghostty)) throw new Error('-t works only in Ghostty on macOS');
    const cwd = path.resolve(sessionCwd, (flags['--dir'] || '.').replace(/^~(?=\/|$)/, os.homedir()));
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`no such directory: ${cwd}`);
    // The originating terminal is only needed to clear the input, so a new session works without it.
    let origin = {};
    try {
      origin = findClaudeTerminal();
    } catch {}
    fields = { ...origin, cwd, ghostty, effort: flags['--effort'] || null, bypassPermissions: !flags['--safe'], claude: findClaude() };
  }

  const clearPresses = Math.min(200, message.split('\n').length * 2 + Math.ceil(message.length / 40));
  const draft = { target, runAt: runAt.toISOString(), clearPresses, ...fields };
  const job = createJob({ ...draft, title: jobTitle(draft, prompt) }, prompt);
  if (target !== 'same') {
    try {
      openTerminal(job);
    } catch (e) {
      updateJob(job.id, { status: 'failed', error: e.message });
      throw e;
    }
  }
  startHelper(job);
  const where = { same: 'this tab', tab: 'a new tab (already open, keep it)', window: 'a new window (already open, keep it)' }[target];
  // Claude Code prints its own yellow "blocked by hook" line above this; our colors replace yellow
  // below it, so the confirmation looks like the waiting screen instead of an error.
  const color = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
  return [
    color('1;38;5;141', `🟣 prodoljay → ${where}`),
    color('38;5;246', `Runs at ${fmtWhen(runAt)} (in ${fmtIn(runAt - Date.now())})`),
    color('1', `${job.preview}${prompt.length > 80 ? '…' : ''}`),
    color('38;5;246', `To cancel: /prodoljay-cancel ${job.id}`),
  ].join('\n');
}

// Blocking the message keeps it away from the model, so scheduling works with no usage limit left.
function cmdHook() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const text = String(input.prompt || '').trim();
  // Notifications and other generated messages start with a tag.
  const command = !text.startsWith('<') && splitCommand(text);
  if (!command) return;
  let reason;
  let scheduled = false;
  try {
    reason = schedule(command, input.cwd || process.cwd(), text);
    scheduled = true;
  } catch (e) {
    reason = `✗ prodoljay: nothing was scheduled. ${e.message}`;
  }
  // After an error the original message stays visible, so it can be copied and fixed.
  console.log(JSON.stringify({ decision: 'block', reason, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: scheduled } }));
}

function cmdList(showAll) {
  // By default only prompts that are still waiting to run; --all adds the history.
  const jobs = allJobs().filter((j) => showAll || j.status === 'pending');
  if (!jobs.length) return console.log('No scheduled prompts.');
  for (const j of jobs) {
    const runAt = new Date(j.runAt);
    const status = effectiveStatus(j);
    const when = status === 'pending' ? `${fmtWhen(runAt)} (in ${fmtIn(runAt - Date.now())})` : fmtWhen(runAt);
    console.log(`${j.id}  ${status.padEnd(9)} ${when}  → ${j.target}`);
    console.log(`        dir: ${j.cwd}`);
    console.log(`        prompt: ${j.preview}`);
    if (j.error) console.log(`        error: ${j.error}`);
  }
  if (jobs.some((j) => effectiveStatus(j) === 'lost')) console.log('\n"lost" = the waiting process is gone (closed tab, restart, logout); the prompt will not run. Schedule it again.');
}

function cmdCancel(target) {
  if (!target) fail('usage: cancel <id|all>');
  const jobs = allJobs().filter((j) => j.status === 'pending' && (target === 'all' || j.id.startsWith(target)));
  if (!jobs.length) fail(`no pending job matches "${target}" (a prompt that was already sent cannot be cancelled)`);
  for (const j of jobs) {
    updateJob(j.id, { status: 'cancelled', cancelledAt: new Date().toISOString() });
    if (j.target === 'same' && isAlive(j.waiterPid)) {
      try {
        process.kill(j.waiterPid);
      } catch {}
    }
    console.log(`Cancelled ${j.id}  (${fmtWhen(new Date(j.runAt))}: ${j.preview})`);
  }
}

// Waits until the run time; false if the job stopped being pending. Polls the wall clock instead of
// one long timer, so time spent asleep is accounted for.
async function waitForRunTime(id, pollMs, onTick) {
  for (;;) {
    const job = loadJob(id);
    if (job.status !== 'pending') return false;
    const left = Date.parse(job.runAt) - Date.now();
    if (left <= 0) return true;
    onTick?.(job, left);
    await sleep(Math.min(pollMs, left));
  }
}

async function cmdWait(id) {
  const job = loadJob(id);
  if (job.terminalId) {
    // No explicit delay: starting this process and osascript gives Claude Code time to restore the blocked message.
    try {
      clearInput(job);
    } catch (e) {
      console.error(`${new Date().toISOString()} could not clear the input: ${e.message}`);
    }
  }
  if (job.target !== 'same') return;
  // Claude Code owns the tab, so the title goes straight to its tty. Written after the input is cleared,
  // it lands after the title hooks of the blocked message. Any later activity replaces it.
  try {
    fs.writeFileSync(job.tty, titleSequence(job.title), { flag: 'r+' });
  } catch (e) {
    console.error(`${new Date().toISOString()} could not set the tab title: ${e.message}`);
  }
  keepAwake(process.pid);
  console.log(`${new Date().toISOString()} waiting for ${job.runAt}`);
  if (!(await waitForRunTime(id, POLL_MS))) return console.log(`${new Date().toISOString()} job is ${loadJob(id).status}, exiting`);
  try {
    sendToTerminal(job, fs.readFileSync(path.join(jobDir(id), 'prompt.md'), 'utf8'));
    updateJob(id, { status: 'sent', sentAt: new Date().toISOString() });
    console.log(`${new Date().toISOString()} delivered`);
  } catch (e) {
    updateJob(id, { status: 'failed', error: e.message });
    console.error(`${new Date().toISOString()} ${e.message}`);
  }
}

// Splits text into at most `max` lines no wider than `width`.
function wrapText(text, width, max) {
  const lines = [''];
  for (const word of text.trim().split(/\s+/).flatMap((w) => w.match(new RegExp(`.{1,${width}}`, 'gu')))) {
    const last = lines[lines.length - 1];
    if (last && last.length + word.length + 1 > width) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines.length > max ? [...lines.slice(0, max - 1), `${lines[max - 1].slice(0, width - 1)}…`] : lines;
}

// The waiting screen, centered. It is redrawn every second, so it also follows window resizes.
function drawCountdown(job, prompt, left) {
  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;
  const total = Math.ceil(left / 1000);
  const timer = [total / 3600, (total / 60) % 60, total % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
  const bold = (t) => [t, '1'];
  const dim = (t) => [t, '2'];
  const block = [
    bold('🟣 prodoljay'),
    [''],
    dim(`Runs at ${fmtWhen(new Date(job.runAt))}`),
    dim(`Starts in ${timer}`),
    [''],
    ...wrapText(prompt, Math.max(20, Math.min(cols - 8, 72)), Math.max(1, Math.min(6, rows - 10))).map(bold),
    [''],
    dim(`To cancel: /prodoljay-cancel ${job.id}`),
    ['Keep this tab open', '1;38;5;202'], // orange-red: closing it drops the prompt
  ].map(([text, style]) => {
    const pad = ' '.repeat(Math.max(0, Math.floor((cols - text.length) / 2)));
    return style ? `${pad}\x1b[${style}m${text}\x1b[0m` : `${pad}${text}`;
  });
  const top = Array(Math.max(0, Math.floor((rows - block.length) / 2))).fill('');
  // Cursor home, then each line is cleared as it is rewritten, which avoids flicker.
  process.stdout.write(`\x1b[H${[...top, ...block].map((l) => `\x1b[2K${l}`).join('\n')}\x1b[J`);
}

const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H';
const SHOW_CURSOR = '\x1b[?25h';

async function cmdRun(id) {
  const job = updateJob(id, { waiterPid: process.pid });
  const prompt = fs.readFileSync(path.join(jobDir(id), 'prompt.md'), 'utf8');
  process.chdir(job.cwd);
  keepAwake(process.pid);
  // Sets the tab title, hides the shell greeting and the launch command, and the cursor while waiting.
  process.stdout.write(`${titleSequence(job.title)}${CLEAR_SCREEN}\x1b[?25l`);
  const interrupt = () => {
    process.stdout.write(SHOW_CURSOR);
    process.exit(130);
  };
  process.once('SIGINT', interrupt);
  const due = await waitForRunTime(id, 1000, (j, left) => drawCountdown(j, prompt, left));
  process.off('SIGINT', interrupt);
  process.stdout.write(`${CLEAR_SCREEN}${SHOW_CURSOR}`);
  if (!due) {
    console.log(`prodoljay: job ${id} is ${loadJob(id).status}, nothing will run.`);
    // Only `run` gets here, so this closes a tab or window prodoljay opened itself, never the tab a same-tab job types into.
    if (job.ghostty) {
      try {
        osascript(['tell application "Ghostty" to close (first terminal whose tty is (item 1 of argv))'], `/dev/${ps(process.pid, 'tty')}`);
      } catch {}
    }
    return;
  }
  const args = [...job.claude.args];
  if (job.bypassPermissions) args.push('--permission-mode', 'bypassPermissions');
  if (job.effort) args.push('--effort', job.effort);
  args.push(prompt);
  updateJob(id, { status: 'running', startedAt: new Date().toISOString() });
  const child = spawn(job.claude.command, args, { stdio: 'inherit' });
  child.on('error', (e) => {
    updateJob(id, { status: 'failed', error: e.message });
    console.error(`prodoljay: ${e.message}`);
    process.exit(1);
  });
  child.on('exit', (code) => {
    updateJob(id, { status: code === 0 ? 'finished' : 'failed', exitCode: code, finishedAt: new Date().toISOString(), ...(code === 0 ? {} : { error: `claude exited with code ${code}` }) });
    process.exit(code ?? 0);
  });
}

// ---------- main ----------

const [command, arg] = process.argv.slice(2);
switch (command) {
  case 'hook':
    cmdHook();
    break;
  case 'list':
    cmdList(arg === '--all');
    break;
  case 'cancel':
    cmdCancel(arg);
    break;
  case 'wait':
    await cmdWait(arg);
    break;
  case 'run':
    await cmdRun(arg);
    break;
  default:
    console.log('usage: prodoljay.mjs hook | list [--all] | cancel <id|all>');
    process.exit(command ? 1 : 0);
}
