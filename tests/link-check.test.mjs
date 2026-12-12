// ym-nav 测活 SPA 假 404 判定定向测试（node tests/link-check.test.mjs）
// 背景 issue #6：单页应用站客户端路由返回 HTTP 404 + 完整应用外壳，
// 浏览器可正常打开，只看状态码会误报失效。覆盖 scripts/link-check.mjs
// 与 functions/api/probe.js 两份 isSpaShell404 副本，口径必须一致。
import { isSpaShell404 as fromScript } from '../scripts/link-check.mjs';
import { isSpaShell404 as fromProbe } from '../functions/api/probe.js';

let pass = 0, failN = 0;
const chk = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { failN++; console.log('FAIL', name, extra); } };

// 仿 issue #6 实测外壳：Vue 挂载点、外链脚本、正常标题、脚本里含 chunk-404 字样
const shell = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
  '<title>example.com-全球主机测速平台</title>' +
  '<script src="/resource/vue-router.js"></script>' +
  '<link href="/static/css/app.css" rel="stylesheet"></head>' +
  '<body><div id="app"></div>' +
  '<script>var m={"chunk-4043449d":"9abe47db"};</script>' +
  '<script src="/static/js/app.js"></script>' +
  '<!-- ' + 'x'.repeat(1200) + ' --></body></html>';

for (const [label, fn] of [['link-check', fromScript], ['probe', fromProbe]]) {
  chk(`${label}: SPA 外壳 404 → 假 404`, fn(404, 'text/html; charset=utf-8', shell) === true);
  chk(`${label}: SPA 外壳 410 → 假 404`, fn(410, 'text/html', shell) === true);
  chk(`${label}: 200 不走此判定`, fn(200, 'text/html', shell) === false);
  chk(`${label}: 非 HTML 不算外壳`, fn(404, 'application/json', shell) === false);
  chk(`${label}: 正文太短不算外壳`, fn(404, 'text/html', '<html><title>x</title><div id="app"></div></html>') === false);
  // 真错误页：标题写明 404（哪怕带挂载点和脚本）
  chk(`${label}: 标题 404 的真错误页`, fn(404, 'text/html', shell.replace('example.com-全球主机测速平台', '404 Not Found')) === false);
  chk(`${label}: 标题页面不存在的真错误页`, fn(404, 'text/html', shell.replace('example.com-全球主机测速平台', '页面不存在')) === false);
  // 真错误页：正文可见错误字样
  chk(`${label}: 正文写明页面不存在`, fn(404, 'text/html', shell.replace('<div id="app"></div>', '<div id="app"><h1>页面不存在</h1></div>')) === false);
  chk(`${label}: 正文写明 Not Found`, fn(404, 'text/html', shell.replace('<div id="app"></div>', '<div id="app">404 Not Found</div>')) === false);
  // 无挂载点 / 无外链脚本 = 不是完整外壳
  chk(`${label}: 无挂载点不算外壳`, fn(404, 'text/html', shell.replace('id="app"', 'id="main"')) === false);
  chk(`${label}: 无外链脚本不算外壳`, fn(404, 'text/html', shell.replace(/<script src=[^>]+><\/script>/g, '')) === false);
  chk(`${label}: 无标题不算外壳`, fn(404, 'text/html', shell.replace(/<title>[^<]*<\/title>/, '')) === false);
  chk(`${label}: 空正文不算外壳`, fn(404, 'text/html', '') === false);
  // React / Next 挂载点同样认
  chk(`${label}: React root 外壳`, fn(404, 'text/html', shell.replace('id="app"', 'id="root"')) === true);
  chk(`${label}: Next __next 外壳`, fn(404, 'text/html', shell.replace('id="app"', 'id="__next"')) === true);
}

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
