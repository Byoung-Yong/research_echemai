import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const articleRoot = path.join(root, 'article');
const htmlFiles = [path.join(root, 'index.html')];

for (const name of (await readdir(articleRoot)).sort()) {
  const p = path.join(articleRoot, name, 'index.html');
  if (existsSync(p)) htmlFiles.push(p);
}

const failures = [];
const localRefRe = /(?:href|src)=["']([^"']+)["']/g;
const titleRe = /<title>([\s\S]*?)<\/title>/i;
const jsonLdRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

function tagAttr(text, tagName, attrName, attrValue, wantedAttr) {
  const tagRe = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  for (const match of text.matchAll(tagRe)) {
    const tag = match[0];
    const attrRe = new RegExp(`${attrName}=["']([^"']+)["']`, 'i');
    const a = attrRe.exec(tag)?.[1];
    if (a !== attrValue) continue;
    const wantedRe = new RegExp(`${wantedAttr}=["']([^"']+)["']`, 'i');
    return wantedRe.exec(tag)?.[1] ?? null;
  }
  return null;
}

const titles = new Set();
for (const file of htmlFiles) {
  const text = await readFile(file, 'utf8');
  if (/\bWeek\s+\d+/i.test(text)) failures.push(`${file}: contains Week numbering`);

  const title = titleRe.exec(text)?.[1]?.replace(/&amp;/g, '&').trim();
  if (!title) failures.push(`${file}: missing title`);
  else if (titles.has(title)) failures.push(`${file}: duplicate title ${title}`);
  else titles.add(title);

  const description = tagAttr(text, 'meta', 'name', 'description', 'content');
  if (!description) failures.push(`${file}: missing meta description`);
  const canonical = tagAttr(text, 'link', 'rel', 'canonical', 'href');
  if (!canonical?.startsWith('https://research.echemai.com/')) failures.push(`${file}: missing/invalid canonical`);
  const robots = tagAttr(text, 'meta', 'name', 'robots', 'content') ?? '';
  if (!robots.includes('index') || !robots.includes('follow')) failures.push(`${file}: missing index/follow robots meta`);
  const favicon = tagAttr(text, 'link', 'rel', 'icon', 'href');
  if (favicon !== 'https://echemai.com/images/favicon.ico') failures.push(`${file}: missing EchemAI favicon reference`);

  const jsonBlocks = [...text.matchAll(jsonLdRe)].map(m => m[1].trim());
  if (!jsonBlocks.length) failures.push(`${file}: missing JSON-LD`);
  for (const block of jsonBlocks) {
    try { JSON.parse(block.replace(/&amp;/g, '&')); }
    catch (err) { failures.push(`${file}: invalid JSON-LD (${err.message})`); }
  }

  let m;
  localRefRe.lastIndex = 0;
  while ((m = localRefRe.exec(text))) {
    const ref = m[1];
    if (/^(?:https?:|mailto:|tel:|#|data:|javascript:)/i.test(ref)) continue;
    const clean = ref.split('#')[0].split('?')[0];
    if (!clean) continue;
    const abs = path.resolve(path.dirname(file), clean);
    let ok = existsSync(abs);
    if (ok) {
      try { if ((await stat(abs)).isDirectory()) ok = existsSync(path.join(abs, 'index.html')); } catch { ok = false; }
    }
    if (!ok) failures.push(`${file}: broken local reference ${ref}`);
  }
}

const index = await readFile(path.join(root, 'index.html'), 'utf8');
const nums = [...index.matchAll(/class=["']note-number["'][^>]*>\s*(\d+)\s*</g)].map(x => Number(x[1]));
const csv = await readFile(path.join(root, 'articles-2026.csv'), 'utf8');
const rows = csv.trim().split(/\r?\n/).slice(1).map(line => {
  const match = line.match(/^(\d+),(\d{4}-\d{2}-\d{2}),([^,]+),(.*),([^,]+)$/);
  if (!match) throw new Error('Invalid archive CSV row: ' + line);
  return { n: Number(match[1]), date: match[2], slug: match[3], doi: match[5] };
});
const chronological = [...rows].sort((a,b) => a.date.localeCompare(b.date) || a.n-b.n);
if (chronological.some((row,i) => row.n !== i+1 || row.slug.slice(0,3) !== String(i+1).padStart(3,'0'))) failures.push('note numbers must follow original paper publication dates and match URL prefixes');
if (rows.some((row,i) => row.n !== i+1)) failures.push('CSV rows must follow chronological note numbering');
const expected = Array.from({length: rows.length}, (_,i) => rows.length-i);
if (new Set(rows.map(row => row.n)).size !== rows.length || new Set(rows.map(row => row.doi.toLowerCase())).size !== rows.length || new Set(rows.map(row => row.slug)).size !== rows.length) failures.push('duplicate note number, DOI or slug in CSV');
if (JSON.stringify(nums) !== JSON.stringify(expected)) {
  failures.push(`index numbering/order is ${JSON.stringify(nums)}, expected ${JSON.stringify(expected)}`);
}
if (!index.includes('CollectionPage') || !index.includes('ItemList') || !index.includes('WebSite')) {
  failures.push('index structured data missing CollectionPage/ItemList/WebSite');
}

const articleDirs = (await readdir(articleRoot)).filter(n => /^\d{3}-/.test(n));
if (articleDirs.length !== rows.length) failures.push(`expected ${rows.length} article directories, found ${articleDirs.length}`);
if (JSON.stringify([...articleDirs].sort()) !== JSON.stringify(rows.map(row => row.slug).sort())) failures.push('article directories do not match CSV');

for (const dir of articleDirs) {
  const n = Number(dir.slice(0,3));
  const text = await readFile(path.join(articleRoot, dir, 'index.html'), 'utf8');
  if (!text.includes(`Research Note ${n}`)) failures.push(`${dir}: Research Note number mismatch`);
  if (!/"@type"\s*:\s*"BlogPosting"/.test(text)) failures.push(`${dir}: missing BlogPosting structured data`);
  if (!/"@type"\s*:\s*"BreadcrumbList"/.test(text)) failures.push(`${dir}: missing BreadcrumbList structured data`);
  const expectedPub = n === 33 ? '2026-12-02' : n >= 25 ? '2026-11-24' : n >= 19 ? '2026-10-01' : '2026-09-05';
  if (!new RegExp('"datePublished"\\s*:\\s*"' + expectedPub + '"').test(text)) failures.push(`${dir}: Research Note publication date mismatch`);
  const relatedCount = (text.match(/class=["']related-number["']/g) || []).length;
  if (relatedCount !== 3) failures.push(`${dir}: expected 3 related notes, found ${relatedCount}`);
}

const sitemap = await readFile(path.join(root, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map(m => m[1]);
if (locs.length !== rows.length + 1 || lastmods.length !== locs.length) failures.push('sitemap URL/date count does not match archive');
const expectedLocs = ['https://research.echemai.com/', ...[...rows].sort((a,b) => b.date.localeCompare(a.date) || b.n-a.n).map(row => 'https://research.echemai.com/article/' + row.slug + '/')];
if (JSON.stringify(locs) !== JSON.stringify(expectedLocs)) failures.push('sitemap URLs do not match archive order');
if (lastmods[0] !== '2026-12-02') failures.push('homepage sitemap lastmod must be 2026-12-02');
for (let i=1; i<locs.length; i++) {
  const row = rows.find(row => locs[i] === 'https://research.echemai.com/article/' + row.slug + '/');
  const date = row && (row.n === 33 ? '2026-12-02' : row.n >= 25 ? '2026-11-24' : row.n >= 19 ? '2026-10-01' : '2026-09-05');
  if (!date || lastmods[i] !== date) failures.push('sitemap lastmod mismatch: ' + locs[i]);
}

const robotsTxt = await readFile(path.join(root, 'robots.txt'), 'utf8');
if (!robotsTxt.includes('Sitemap: https://research.echemai.com/sitemap.xml')) failures.push('robots.txt sitemap URL mismatch');

const notFound = await readFile(path.join(root, '404.html'), 'utf8');
const notFoundRobots = tagAttr(notFound, 'meta', 'name', 'robots', 'content') ?? '';
if (notFoundRobots !== 'noindex,follow') failures.push('404.html must be noindex,follow');

if (failures.length) {
  console.error('QA failed:');
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}
console.log(`QA passed: ${htmlFiles.length} indexable HTML pages, ${articleDirs.length} articles, unique titles, Article/Breadcrumb JSON-LD, related-note links, sitemap dates, and local links valid.`);
