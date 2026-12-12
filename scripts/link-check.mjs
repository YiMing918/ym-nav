#!/usr/bin/env node
// link-check.mjs — 每周自动测活（GitHub Actions 定时跑，见 .github/workflows/link-check.yml）
// 拉公开端 /api/config 的链接逐条探活：404/410 记「疑似失效」，其余异常
// 记「无法判定」（与后台一键测活同口径，无法判定≠死了）。结果写 markdown
// 到 stdout 并在有疑似失效时以退出码 2 结束，工作流据此开 issue 留痕。
// 只测公开链接：私密分类/链接不下发到公开端，Actions 也拿不到——私密部分
// 仍靠后台一键测活（登录后全量）。绝不自动删链接：删收藏是站长的事，
// 自动化只负责发现+留痕。
const base = (process.env.NAV_SITE_URL || '').replace(/\/+$/, '');
if (!base) { console.log('未配置仓库 Secret NAV_SITE_URL，跳过自动测活。'); process.exit(0); }

const cfgRes = await fetch(base + '/api/config', { headers: { 'user-agent': 'ym-nav-link-check/1.0' } });
if (!cfgRes.ok) { console.error(`拉取公开配置失败 HTTP ${cfgRes.status}`); process.exit(1); }
const { config } = await cfgRes.json();
const links = (config.sections || []).flatMap((s) => (s.links || []).map((l) => ({ sec: s.title, ...l })));
console.log(`公开链接共 ${links.length} 条，开始测活…`);

const dead = [], unknown = [];
let alive = 0, idx = 0;
async function probe(l) {
  let u;
  try { u = new URL(l.url); } catch { unknown.push({ ...l, why: '网址格式不对' }); return; }
  // 跳过内网/本机地址：Actions 不该去探这类目标
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname) || u.hostname.endsWith('.local')) {
    unknown.push({ ...l, why: '内网/本机地址，未测' }); return;
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    let r;
    try {
      r = await fetch(l.url, { method: 'GET', redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'ym-nav-link-check/1.0 (+link check)' } });
      try { if (r.body) await r.body.cancel(); } catch { /* 忽略 */ }
    } finally { clearTimeout(timer); }
    if (r.status === 404 || r.status === 410) dead.push({ ...l, why: `HTTP ${r.status}` });
    else if (r.status >= 500) unknown.push({ ...l, why: `HTTP ${r.status}` });
    else alive++;
  } catch (e) {
    unknown.push({ ...l, why: e && e.name === 'AbortError' ? '超时 10s' : '连不上' });
  }
}
await Promise.all(Array.from({ length: 10 }, async () => {
  while (idx < links.length) await probe(links[idx++]);
}));

console.log(`\n测活完成：正常 ${alive} · 疑似失效 ${dead.length} · 无法判定 ${unknown.length}（共 ${links.length}）`);
if (dead.length) {
  console.log('\n## 疑似失效（明确 404/410，建议站长确认后删除或换址）\n');
  for (const l of dead) console.log(`- [${l.sec}] ${l.name} — ${l.url}（${l.why}）`);
}
if (unknown.length) {
  console.log(`\n## 无法判定（${unknown.length} 条，不等于死了，仅供参考）\n`);
  for (const l of unknown.slice(0, 30)) console.log(`- [${l.sec}] ${l.name} — ${l.url}（${l.why}）`);
  if (unknown.length > 30) console.log(`- …其余 ${unknown.length - 30} 条略`);
}
process.exit(dead.length ? 2 : 0);
