// review.mjs — 复习清单：哪些页该回看了。
//
// 用法：
//   node tools/review.mjs            # 只用默认阈值：热页 21 天 / 温页 60 天 / 冷页 90 天
//   node tools/review.mjs --all      # 所有页面都列出来
//   node tools/review.mjs --json     # 机器可读
//   node tools/review.mjs --root <目录>
//
// 干什么：按 salience + last_access 算出「到期」的页面，列标题、路径、摘要、年龄；
// 把这次检查写进 <root>/status/review-log.jsonl。只给清单，不自动改页——
// 挑哪几页真读、准就 touch、不准就改、过时就降级，是人（或 agent）的判断。

import fs from 'node:fs';
import path from 'node:path';

const SELF = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const argv = process.argv.slice(2);

const rootIdx = argv.indexOf('--root');
let ROOT = path.dirname(SELF);
if (rootIdx >= 0) {
  ROOT = path.resolve(argv[rootIdx + 1] || '');
  argv.splice(rootIdx, 2);
}

const ALL = argv.includes('--all');
const AS_JSON = argv.includes('--json');

const THRESHOLD = { 1: 21, 2: 60, 3: 90 };
const SKIP = new Set([
  'index.md', 'log.md', 'SOUL.md', 'MEMORY.md', 'BOOTSTRAP.md', 'anchors.md', '醒来先看这里.md',
]);
const OUT_DIR = path.join(ROOT, 'status');
const LOG = path.join(OUT_DIR, 'review-log.jsonl');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'status' || ent.name === 'raw' || ent.name === 'tools') continue;
      walk(p, out);
    } else if (/\.md$/i.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

const frontmatter = (text) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const mm = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (mm) fm[mm[1]] = mm[2].replace(/^["']|["']$/g, '').trim();
  }
  return fm;
};

const today = new Date();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const rows = [];
for (const file of walk(ROOT)) {
  if (SKIP.has(path.basename(file))) continue;
  const text = fs.readFileSync(file, 'utf8');
  const fm = frontmatter(text);
  const title = fm.title || path.basename(file, '.md');
  const sal = Number(fm.salience) || 2;
  const last = fm.last_access || fm.date || '';
  const lastDate = last ? new Date(last + 'T00:00:00') : null;
  const age = lastDate ? Math.floor((today - lastDate) / 86400000) : null;
  const limit = THRESHOLD[sal] ?? 60;
  const due = ALL || (age !== null && age > limit);
  if (!due) continue;
  rows.push({
    title,
    file: path.relative(ROOT, file).split(path.sep).join('/'),
    salience: sal,
    last: last || '（缺 last_access）',
    age,
    limit,
    summary: (fm.summary || '').slice(0, 80),
  });
}

rows.sort((a, b) => b.age - a.age);

if (AS_JSON) {
  console.log(JSON.stringify({ root: ROOT, checkedAt: ymd(today), due: rows.length, rows }, null, 2));
} else {
  console.log(`复习清单 — ${ymd(today)}   到期 ${rows.length} 页（热 21 天 / 温 60 天 / 冷 90 天）\n`);
  for (const r of rows) {
    const tag = r.age === null ? '无日期' : `${r.age} 天`;
    console.log(`- ${r.title}（salience:${r.salience} · ${tag}）`);
    console.log(`  ${r.file}`);
    if (r.summary) console.log(`  ${r.summary}`);
  }
  if (!rows.length) console.log('（没有到期的。想全看一遍加 --all。）');
}

try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), due: rows.length, files: rows.map((r) => r.file) }) + '\n', 'utf8');
} catch (e) {
  console.error('（复习日志没写进去：' + e.message + '）');
}
