#!/usr/bin/env node
// Finds Azure updates the model has not learned. Stages write JSONL to --out:
// collect -> candidates.jsonl, probe -> probed.jsonl, judge -> judged.jsonl, report -> report.md,
// stale -> stale.jsonl and stale.md for the existing one-liners.
// evals checks that full entries and evals/<slug> scenarios match, and syncs the experiment models.
/* global fetch */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const UPDATES_API = 'https://www.microsoft.com/releasecommunications/api/v2/azure';
const STATE = join(here, '..', 'state.json');
const REFERENCES = join(here, '..', '..', '..', '..', 'templates', 'skills', 'azure-functions', 'references');
const today = () => new Date().toISOString().slice(0, 10);
const readState = () => JSON.parse(readFileSync(STATE, 'utf8'));
const writeState = (state) => writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');

function parseArgs(argv) {
  const [stage, ...rest] = argv;
  const opts = { stage, out: 'refresh-out', concurrency: 4 };
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, '')] = rest[i + 1];
  opts.concurrency = Number(opts.concurrency);
  return opts;
}

const readJsonl = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const writeJsonl = (file, rows) => writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const stripHtml = (html) => (html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function fetchAzureUpdates(since, products) {
  const wanted = new Set(products);
  const rows = [];
  for (let skip = 0; ; skip += 100) {
    const url = `${UPDATES_API}?$top=100&$skip=${skip}&$orderby=created asc&$filter=modified ge ${since}T00:00:00Z`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Azure Updates API ${res.status} at skip=${skip}`);
    const page = (await res.json()).value;
    for (const u of page) {
      const hit = (u.products ?? []).filter((p) => wanted.has(p));
      if (hit.length === 0) continue;
      rows.push({
        id: `azupd-${u.id}`,
        source: 'azure-updates',
        date: (u.modified ?? u.created).slice(0, 10),
        status: (u.status ?? '').trim(),
        products: hit,
        title: u.title.trim(),
        summary: stripHtml(u.description).slice(0, 700),
        url: `https://azure.microsoft.com/updates?id=${u.id}`,
      });
    }
    if (page.length < 100) return rows;
  }
}

async function fetchGithubReleases(since, repos) {
  const rows = [];
  for (const repo of repos) {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=50`, {
      headers: process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {},
    });
    if (!res.ok) throw new Error(`GitHub releases ${repo}: ${res.status}`);
    for (const r of await res.json()) {
      if (r.draft || r.published_at.slice(0, 10) < since) continue;
      rows.push({
        id: `gh-${repo}-${r.tag_name}`,
        source: 'github-release',
        date: r.published_at.slice(0, 10),
        status: r.prerelease ? 'Prerelease' : 'Release',
        products: [repo],
        title: `${repo} ${r.name || r.tag_name}`,
        summary: (r.body ?? '').replace(/\s+/g, ' ').slice(0, 700),
        url: r.html_url,
      });
    }
  }
  return rows;
}

function copilotLoader() {
  if (process.env.COPILOT_LOADER) return process.env.COPILOT_LOADER;
  const root = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
  return join(root, '@github', 'copilot', 'npm-loader.js');
}

// No tools, no MCP, no custom instructions, empty cwd: the answer reflects training data only.
function askModel(loader, model, prompt) {
  const cwd = mkdtempSync(join(tmpdir(), 'afrefresh-'));
  const args = [loader, '-p', prompt, '--available-tools', '--no-custom-instructions', '--disable-builtin-mcps', '--model', model, '-s'];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`copilot exit ${code}: ${err.slice(0, 500)}`))));
  });
}

function parseJsonLines(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(/\{.*\}/);
    if (!m) continue;
    try {
      rows.push(JSON.parse(m[0]));
    } catch {
      // The model occasionally emits a malformed line; that item is retried as missing.
    }
  }
  return rows;
}

async function runBatches(items, size, concurrency, buildPrompt, opts, merge) {
  const loader = copilotLoader();
  const batches = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  const results = new Map();
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < batches.length) {
      const batch = batches[next++];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const answers = parseJsonLines(await askModel(loader, opts.model, buildPrompt(batch)));
          for (const a of answers) if (batch[a.n - 1]) results.set(batch[a.n - 1].id, a);
          if (batch.every((it) => results.has(it.id))) break;
        } catch (e) {
          console.error(`batch failed (attempt ${attempt}): ${e.message}`);
        }
      }
      console.error(`${++done}/${batches.length} batches`);
    }
  }
  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  return items.map((it) => merge(it, results.get(it.id)));
}

const probePrompt = (batch) => `For each numbered Azure item below, write what you actually know about it from your training: what it is, its availability status, and one concrete detail. If you do not recognize the specific feature, write exactly UNKNOWN. Do not infer from the words in the title.
Output only JSON lines like {"n":1,"answer":"..."}.

${batch.map((it, i) => `${i + 1}. [${it.products.join(', ')}] ${it.title}`).join('\n')}`;

const judgePrompt = (batch) => `You review Azure update announcements against what a model said about them before seeing the announcement.
For each numbered item decide two things.
known: "known" if the model answer matches the announcement's substance and status, "partial" if it knows the feature but misses the new part (new status, new limit, new option) the announcement is about, "unknown" if the answer is UNKNOWN or wrong.
relevant: true only if the item would change how someone designs, builds, deploys, secures, or connects an Azure Functions app, including AI agent apps on Functions. Retirements of things a Functions app may use count. Pure portal UX, pricing-region rollouts, and unrelated service internals do not.
kind: "enhancement" if it adds a status, limit, or option to a feature or service the model already names; "new-concept" if it introduces a feature, service, or programming model the model cannot name; "retirement" if something is retired, deprecated, or replaced.
note: one sentence stating the new fact a model needs, or empty.
Output only JSON lines like {"n":1,"known":"unknown","relevant":true,"kind":"enhancement","note":"..."}.

${batch.map((it, i) => `${i + 1}. TITLE: ${it.title}\nSTATUS: ${it.status} (${it.date})\nANNOUNCEMENT: ${it.summary}\nMODEL ANSWER: ${it.answer}`).join('\n\n')}`;

// Full entries are `## Title` sections. One-liners are the `- YYYY-MM ...` lines under `## Recent enhancements`.
function readEntries() {
  const rows = [];
  for (const name of readdirSync(REFERENCES).filter((f) => /^recent-.*\.md$/.test(f)).sort()) {
    const product = name.replace(/^recent-|\.md$/g, '');
    let section;
    let body = [];
    const flush = () => {
      if (section && section !== 'Recent enhancements') {
        const text = body.join(' ');
        rows.push({ id: `${name}#${section}`, kind: 'full', file: name, products: [product], title: section, status: '', date: '', summary: text.slice(0, 700), url: '' });
      }
    };
    for (const line of readFileSync(join(REFERENCES, name), 'utf8').split('\n')) {
      const heading = line.match(/^## (.+)/);
      if (heading) {
        flush();
        section = heading[1].trim();
        body = [];
      } else if (section === 'Recent enhancements' && /^- \d{4}-\d{2}/.test(line)) {
        const text = line.slice(2).trim();
        rows.push({ id: `${name}#${text.slice(0, 80)}`, kind: 'one-liner', file: name, products: [product], title: text.replace(/https?:\/\/\S+/g, '').trim(), status: '', date: text.slice(0, 7), summary: text, url: '' });
      } else if (line.startsWith('- ')) {
        body.push(line.slice(2).trim());
      }
    }
    flush();
  }
  return rows;
}

async function probeAndJudge(rows, opts, model) {
  const o = { ...opts, model };
  const probed = await runBatches(rows, 25, o.concurrency, probePrompt, o, (it, a) => ({ ...it, answer: a?.answer ?? 'UNKNOWN (no answer)' }));
  return runBatches(probed, 12, o.concurrency, judgePrompt, o, (it, a) => ({ ...it, known: a?.known }));
}

function staleReport(rows, models) {
  const learned = rows.filter((r) => models.every((m) => r.known[m] === 'known'));
  return [
    '# Stale check',
    '',
    `Models: ${models.join(', ')}. One-liners checked: ${rows.length}. Known by every model: ${learned.length}.`,
    '',
    '## Delete: one-liners every model knows',
    '',
    ...learned.map((r) => `- ${r.file}: ${r.title}`),
    '',
  ].join('\n');
}

const EVALS = join(here, '..', 'evals');
const EXPERIMENTS = ['recent.experiment.yaml', 'advisor.experiment.yaml'].map((f) => join(EVALS, f));
const ADVISOR = join(here, '..', '..', '..', '..', 'templates', 'skills', 'azure-functions-advisor', 'SKILL.md');
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Vally cannot remove web tools, so without this line the no-skill arm finds the fact online.
const NO_WEB = 'Do not browse the web or fetch documentation. Answer from what you already know and from any skills you have.';
const subdirs = (dir) => readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

// Every full entry needs evals/<slug>/eval.yaml, and every scenario needs its entry.
// evals/advisor/ holds scenarios for the advisor, which must list every recent-*.md file.
function checkEvals(models) {
  const entries = new Map(readEntries().filter((r) => r.kind === 'full').map((r) => [slug(r.title), r]));
  const scenarios = subdirs(EVALS).filter((s) => s !== 'advisor');
  const missing = [...entries].filter(([s]) => !scenarios.includes(s)).map(([s, r]) => `${r.file}: ${r.title} -> evals/${s}/eval.yaml`);
  const orphans = scenarios.filter((s) => !entries.has(s)).map((s) => `evals/${s}`);
  const webAllowed = [...scenarios, ...subdirs(join(EVALS, 'advisor')).map((s) => `advisor/${s}`)].filter((s) => {
    const prompts = readFileSync(join(EVALS, s, 'eval.yaml'), 'utf8').match(/^\s*prompt: \|\r?\n.*$/gm) ?? [];
    return prompts.length === 0 || prompts.some((p) => !p.includes(NO_WEB));
  }).map((s) => `evals/${s}/eval.yaml`);
  const advisor = readFileSync(ADVISOR, 'utf8');
  const unlisted = readdirSync(REFERENCES).filter((f) => /^recent-.*\.md$/.test(f) && !advisor.includes(`../azure-functions/references/${f}`));
  for (const experiment of EXPERIMENTS) {
    const yaml = readFileSync(experiment, 'utf8')
      .replace(/(model:\s*\n\s*path: \/defaults\/model\s*\n\s*values: )\[[^\]]*\]/, `$1[${models.join(', ')}]`)
      .replace(/(baseline:\s*\n\s*model: ).*/, `$1${models[0]}`);
    writeFileSync(experiment, yaml);
  }
  return { entries: entries.size, scenarios: scenarios.length, missing, orphans, webAllowed, unlisted };
}

const KINDS = ['new-concept', 'retirement', 'enhancement'];
const RUNTIME_VERSION = /\b(Node\.js|Python|Java|\.NET|PowerShell)\s+\d/;

function report(rows) {
  const count = (pred) => rows.filter(pred).length;
  const runtime = rows.filter((r) => RUNTIME_VERSION.test(r.title));
  const keep = rows.filter((r) => r.relevant === true && (r.known === 'unknown' || r.known === 'partial') && !runtime.includes(r));
  const byProduct = new Map();
  for (const r of rows) {
    const p = r.products[0];
    const s = byProduct.get(p) ?? { total: 0, relevant: 0, keep: 0 };
    s.total++;
    if (r.relevant === true) s.relevant++;
    if (keep.includes(r)) s.keep++;
    byProduct.set(p, s);
  }
  const lines = [
    '# Refresh report',
    '',
    `Collected ${rows.length}. Relevant ${count((r) => r.relevant === true)}. Model unknown ${count((r) => r.known === 'unknown')}, partial ${count((r) => r.known === 'partial')}, known ${count((r) => r.known === 'known')}. Not judged ${count((r) => r.known === undefined)}.`,
    `Reference candidates (relevant and unknown or partial): ${keep.length}. Runtime version items left to the stack manifest: ${runtime.length}.`,
    '',
    '| Product | Collected | Relevant | Candidates |',
    '|---|---:|---:|---:|',
    ...[...byProduct].sort((a, b) => b[1].keep - a[1].keep || b[1].total - a[1].total).map(([p, s]) => `| ${p} | ${s.total} | ${s.relevant} | ${s.keep} |`),
    '',
    ...KINDS.flatMap((kind) => {
      const items = keep.filter((r) => (r.kind ?? 'enhancement') === kind);
      return [
        `## ${kind} (${items.length})`,
        '',
        ...items.sort((a, b) => a.products[0].localeCompare(b.products[0]) || b.date.localeCompare(a.date)).map((r) => `- **${r.title}** (${r.products[0]}, ${r.status}, ${r.date}, ${r.known}). ${r.note ?? ''} ${r.url}`),
        '',
      ];
    }),
  ];
  return lines.join('\n') + '\n';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const state = readState();
  if (opts.stage === 'evals') {
    const { entries, scenarios, missing, orphans, webAllowed, unlisted } = checkEvals(state.supportedModels);
    console.log(`${entries} full entries, ${scenarios} scenarios. Experiment models set to ${state.supportedModels.join(', ')}.`);
    if (missing.length) console.log(`Missing scenarios (${missing.length}):\n${missing.map((m) => `  ${m}`).join('\n')}`);
    if (orphans.length) console.log(`Scenarios without an entry, delete them (${orphans.length}):\n${orphans.map((o) => `  ${o}`).join('\n')}`);
    if (webAllowed.length) console.log(`Prompts must start with "${NO_WEB}" (${webAllowed.length}):\n${webAllowed.map((w) => `  ${w}`).join('\n')}`);
    if (unlisted.length) console.log(`Add to the azure-functions-advisor reference list (${unlisted.length}):\n${unlisted.map((u) => `  ${u}`).join('\n')}`);
    if (missing.length || orphans.length || webAllowed.length || unlisted.length) process.exitCode = 1;
    return;
  }
  mkdirSync(opts.out, { recursive: true });
  const file = (name) => join(opts.out, name);
  opts.model ??= state.supportedModels[0];
  if (opts.stage === 'collect') {
    const since = opts.since ?? state.collectedThrough;
    const watch = JSON.parse(readFileSync(join(here, '..', 'watchlist.json'), 'utf8'));
    const rows = [...(await fetchAzureUpdates(since, watch.azureUpdatesProducts)), ...(await fetchGithubReleases(since, watch.githubReleases))];
    writeJsonl(file('candidates.jsonl'), rows);
    writeState({ ...state, collectedThrough: today() });
    console.log(`collected ${rows.length} since ${since} -> ${file('candidates.jsonl')}; state.json collectedThrough=${today()}`);
  } else if (opts.stage === 'stale') {
    const models = opts.models ? opts.models.split(',') : state.supportedModels;
    let rows = readEntries().filter((r) => r.kind === 'one-liner').map((r) => ({ ...r, known: {} }));
    for (const model of models) {
      const judged = await probeAndJudge(rows, opts, model);
      rows = rows.map((r, i) => ({ ...r, known: { ...r.known, [model]: judged[i].known } }));
    }
    writeJsonl(file('stale.jsonl'), rows.map(({ summary: _s, ...r }) => r));
    writeFileSync(file('stale.md'), staleReport(rows, models));
    writeState({ ...state, lastStaleCheck: { date: today(), models } });
    console.log(`stale checked ${rows.length} one-liners on ${models.join(', ')} -> ${file('stale.md')}`);
  } else if (opts.stage === 'probe') {
    const rows = await runBatches(readJsonl(file('candidates.jsonl')), 25, opts.concurrency, probePrompt, opts, (it, a) => ({ ...it, answer: a?.answer ?? 'UNKNOWN (no answer)' }));
    writeJsonl(file('probed.jsonl'), rows);
    console.log(`probed ${rows.length} -> ${file('probed.jsonl')}`);
  } else if (opts.stage === 'judge') {
    const rows = await runBatches(readJsonl(file('probed.jsonl')), 12, opts.concurrency, judgePrompt, opts, (it, a) => ({ ...it, known: a?.known, relevant: a?.relevant, kind: a?.kind, note: a?.note }));
    writeJsonl(file('judged.jsonl'), rows);
    console.log(`judged ${rows.length} -> ${file('judged.jsonl')}`);
  } else if (opts.stage === 'report') {
    if (!existsSync(file('judged.jsonl'))) throw new Error('run judge first');
    writeFileSync(file('report.md'), report(readJsonl(file('judged.jsonl'))));
    console.log(`report -> ${file('report.md')}`);
  } else {
    throw new Error('usage: refresh.mjs <collect|probe|judge|report|stale|evals> --out <dir> [--since YYYY-MM-DD] [--model id] [--models a,b] [--concurrency n]');
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
