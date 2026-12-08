// recall.mjs — 主动召回：回答之前先在记忆库里捞一遍，别靠「我想得起来」。
//
// 用法：
//   node tools/recall.mjs 双验证 补丁
//   node tools/recall.mjs 抖音 --limit=5      （也认 --limit 5 这种空格写法）
//   node tools/recall.mjs --root <目录> 关键词
//
// 干什么：
//   1. 读 <root>/anchors.md（锚点）与 <root>/index.md（路由表）
//   2. 按关键词给每个页面打分（锚点命中权重更高）
//   3. 打印前 N 条，带路径和一句话摘要
//   4. 把这次查了什么、命中没有，追加到 <root>/status/recall-log.jsonl
//
// 为什么记日志：命中率低说明锚点词没选对；「落空」本身也是信息（该补页了）。
// 注意：召回只覆盖记忆库，不覆盖本会话刚说过的话。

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

const OUT_DIR = path.join(ROOT, 'status');
const LOG = path.join(OUT_DIR, 'recall-log.jsonl');

// --limit=5 与 --limit 5 都认；空格写法要把后面那个数字抠出去，否则它会被当成关键词
const limitIdx = argv.indexOf('--limit');
let spaceLimit = null;
if (limitIdx >= 0) {
  const v = Number(argv[limitIdx + 1]);
  if (Number.isFinite(v) && v > 0) { spaceLimit = v; argv.splice(limitIdx, 2); }
}
const limitArg = argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : spaceLimit ?? 6;
const terms = argv.filter((a) => !a.startsWith('--')).map((t) => t.toLowerCase());

if (!terms.length) {
  console.log('用法: node tools/recall.mjs 关键词 [关键词2 …] [--limit=6] [--root <目录>]');
  process.exit(2);
}

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');

// 一行一条记录；把它拆成 { link, title, summary, source, weight }
function parseLines(text, source) {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('- ')) continue;

    // 锚点格式：- **标题** — 摘要 ｜ 锚点：a、b、c ｜ `path` ｜ 最后访问 …
    const a = line.match(/^-\s+\*\*(.+?)\*\*\s*—\s*(.*?)\s*｜\s*锚点：\s*(.*?)\s*｜\s*`([^`]+)`/);
    if (a) {
      out.push({
        title: a[1],
        link: a[4].replace(/\\/g, '/'),
        summary: a[2],
        keywords: a[3],
        source: 'anchor',
        salience: '',
        weight: line.includes('热锚') ? 'L4' : '',
        raw: line.toLowerCase(),
      });
      continue;
    }

    // index 格式：- [标题](链接) — 摘要 `salience:n`
    const m = line.match(/\[([^\]]+)\]\(([^)]+)\)(.*)$/);
    if (!m) continue;
    const rest = m[3] || '';
    const salience = (rest.match(/salience:(\d)/) || [])[1] || '';
    const weight = (rest.match(/`(L[0-4])`/) || [])[1] || '';
    out.push({
      title: m[1],
      link: m[2],
      summary: rest.replace(/`[^`]*`/g, '').replace(/`/g, '').replace(/^[—\-\s]+/, '').trim(),
      keywords: '',
      source,
      salience,
      weight,
      raw: line.toLowerCase(),
    });
  }
  return out;
}

const anchors = parseLines(read(path.join(ROOT, 'anchors.md')), 'anchor');
const indexRows = parseLines(read(path.join(ROOT, 'index.md')), 'index');

// 同一个页面可能在两处都出现：合并，锚点优先
const merged = new Map();
for (const row of [...anchors, ...indexRows]) {
  const key = row.link.replace(/^\.\//, '');
  const prev = merged.get(key);
  if (!prev) {
    merged.set(key, { ...row, key });
  } else if (row.source === 'anchor' && prev.source !== 'anchor') {
    merged.set(key, { ...row, key, summary: prev.summary || row.summary });
  }
}

const scored = [];
for (const row of merged.values()) {
  let score = 0;
  for (const t of terms) {
    if (row.raw.includes(t)) score += row.source === 'anchor' ? 3 : 2;
    if (row.title.toLowerCase().includes(t)) score += 2;
    if (row.keywords && row.keywords.toLowerCase().includes(t)) score += 2;
  }
  if (score > 0) scored.push({ ...row, score });
}
scored.sort((a, b) => b.score - a.score);

const top = scored.slice(0, limit);
const now = new Date();
console.log(`查询: ${terms.join(' + ')}    命中 ${scored.length} 页，显示 ${top.length}\n`);
if (!top.length) {
  console.log('（一条都没命中。要么换词，要么这页还不存在——该补页了。）\n');
}
for (const r of top) {
  const tag = [r.weight, r.salience ? `salience:${r.salience}` : '', r.source === 'anchor' ? '锚点' : '']
    .filter(Boolean)
    .join(' · ');
  console.log(`- ${r.title}${tag ? `（${tag}）` : ''}`);
  console.log(`  ${r.link}`);
  if (r.summary) console.log(`  ${r.summary.slice(0, 110)}`);
}

// 记账
try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rec = {
    t: now.toISOString(),
    q: terms,
    hit: scored.length,
    top: top.map((r) => r.key),
  };
  fs.appendFileSync(LOG, JSON.stringify(rec) + '\n', 'utf8');
} catch (e) {
  console.error('（召回日志没写进去：' + e.message + '）');
}
