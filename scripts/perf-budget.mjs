#!/usr/bin/env node
// perf-budget.mjs — 性能预算契约守卫（v2.2.0，借 CF-Navs 的 PERFORMANCE_CONTRACT 思路）
// 为什么用合成数据：真实配置在 KV 里（含私密分类），绝不能进公开仓跑 CI。
// 这里按「比现行规模再大一档」的合成配置（60 分类 / 400 链接，字段长度取
// 实测 p90 量级）模拟 /api/config 的管理端全量与公开端过滤后体积、图标请求数，
// 超预算 CI 直接红。预算上调必须有实测依据并同步改 docs/PERFORMANCE.md，
// 不许为了过 CI 随手放大——那等于把契约撕了。
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

// ---- 预算（改这里必须同步 docs/PERFORMANCE.md 并写明实测依据）----
const BUDGET = {
  adminRawKB: 96,      // 管理端 /api/config 全量 JSON（60 分类/400 链接合成规模）
  publicRawKB: 80,     // 公开端过滤私密后 JSON（同上规模的公开部分）
  publicGzipKB: 16,    // 公开端 gzip 后（Pages 实际传输口径）
  iconRequests: 300,   // 公开端图标请求数上限（按主机去重后；现行实测 259 个主机）
  indexHtmlKB: 104,    // 单文件前端体积（现行约 86KB，留约 20% 增长空间）
};

// ---- 合成配置：确定性生成，不含任何真实数据 ----
function syntheticConfig() {
  const sections = [];
  let linkSeq = 0;
  for (let s = 0; s < 60; s++) {
    const links = [];
    const n = s < 40 ? 7 : 6; // 40*7+20*6=400
    for (let i = 0; i < n; i++) {
      linkSeq++;
      // 主机按 280 个轮换（模拟同主机多链接），约 8% 链接自带 FA 图标不发图标请求
      const host = `site${linkSeq % 280}.example.com`;
      links.push({
        id: `link_${linkSeq.toString(36)}x${s}`,
        name: `示例网站名称${linkSeq}号`,          // 约实测 p90 长度
        nameEn: linkSeq % 7 === 0 ? `Example Site ${linkSeq}` : '',
        url: `https://${host}/path/to/page-${linkSeq}`,
        desc: '', badge: linkSeq % 4 === 0 ? '' : 'proxy',
        icon: linkSeq % 12 === 0 ? 'fa-solid fa-star' : '',
        color: '', private: s >= 52 && i === 0,     // 公开分类里混私密链接
      });
    }
    sections.push({
      id: `sec_${s}`, title: `分类标题${s}`, titleEn: '', icon: 'fa-solid fa-folder',
      accent: '#6366f1', layout: 'card', linkStyle: 'icon', style: 'vt',
      private: s >= 52, links,                      // 8 个私密分类（现行口径）
    });
  }
  return { version: 1, settings: { siteName: '我的导航', siteNameEn: 'My Nav', wallpaper: '', theme: 'auto', colsDesktop: 5, colsMobile: 3, showFrequent: true, openInNewTab: true }, sections };
}

// 与 functions/api/config.js 未登录过滤同口径（私密分类整段剔、私密链接逐条剔）
function publicView(config) {
  return { ...config, sections: config.sections.filter((s) => !s.private)
    .map((s) => ({ ...s, links: s.links.filter((l) => !l.private) })) };
}

const cfg = syntheticConfig();
const clicks = Object.fromEntries(
  cfg.sections.flatMap((s) => s.links).slice(0, 100).map((l, i) => [l.id, 100 - i]));
const adminJson = JSON.stringify({ config: cfg, clicks, authed: true, needsSetup: false });
const pub = publicView(cfg);
const pubClicks = Object.fromEntries(Object.entries(clicks)
  .filter(([id]) => pub.sections.some((s) => s.links.some((l) => l.id === id))));
const publicJson = JSON.stringify({ config: pub, clicks: pubClicks, authed: false, needsSetup: false });

// 图标请求数：无 FA 图标的公开链接，按主机去重（前端 v2.2.0 起图标地址只带
// 主机根地址，同主机多链接共用一个请求+浏览器缓存；此前带完整网址逐条请求）
const iconHosts = new Set();
let iconLinks = 0;
for (const s of pub.sections) for (const l of s.links) {
  if (l.icon) continue;
  iconLinks++;
  iconHosts.add(new URL(l.url).hostname);
}

const indexHtml = readFileSync(new URL('../index.html', import.meta.url));
const kb = (n) => Math.round(n / 1024 * 10) / 10;
const measured = {
  adminRawKB: kb(Buffer.byteLength(adminJson)),
  publicRawKB: kb(Buffer.byteLength(publicJson)),
  publicGzipKB: kb(gzipSync(publicJson).length),
  iconRequests: iconHosts.size,
  indexHtmlKB: kb(indexHtml.length),
};

// 结构守卫：图标必须懒加载 + 只带主机根地址（防回退到逐条完整网址请求）
const html = indexHtml.toString('utf8');
const structure = [
  ['图标懒加载 loading="lazy"', html.includes('data-fav') && html.includes('loading="lazy"')],
  ['图标地址按主机去重（iconOrigin）', html.includes('iconOrigin(l.url)')],
];

let fail = 0;
console.log('性能预算（合成规模 60 分类/400 链接，公开端 ' +
  `${pub.sections.length} 分类/${pub.sections.reduce((n, s) => n + s.links.length, 0)} 链接，图标链接 ${iconLinks} 条去重后 ${iconHosts.size} 个主机）`);
for (const [key, budget] of Object.entries(BUDGET)) {
  const ok = measured[key] <= budget;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${key}: 实测 ${measured[key]} / 预算 ${budget}`);
}
for (const [name, ok] of structure) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} 结构守卫：${name}`);
}
if (fail) {
  console.error(`\n性能预算超标 ${fail} 项：先优化再谈上调预算；上调必须有实测依据并同步 docs/PERFORMANCE.md。`);
  process.exit(1);
}
console.log('\n性能预算全部在契约内。');
