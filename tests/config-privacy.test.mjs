// 未登录 /api/config 不得下发站长兜底定位（城市+坐标），私密分类/链接同样过滤。
import { onRequestGet } from '../functions/api/config.js';
let fail = 0;
const chk = (name, ok, extra = '') => { console.log((ok ? 'ok  ' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : '')); if (!ok) fail++; };
const cfg = {
  version: 1,
  settings: { siteName: 'x', fallbackGeo: { lat: 31.23, lon: 121.47, city: '某市' } },
  sections: [
    { id: 'a', title: '公开', links: [{ id: '1', url: 'https://example.com' }, { id: '2', url: 'https://example.org', private: true }] },
    { id: 'b', title: '私密', private: true, links: [{ id: '3', url: 'https://example.net' }] },
  ],
};
const env = { NAV_KV: { get: async (k) => (k === 'site_config' ? JSON.stringify(cfg) : null) } };
const resp = await onRequestGet({ request: new Request('https://nav.example/api/config'), env });
const data = await resp.json();
chk('未登录 fallbackGeo 不下发', !('fallbackGeo' in (data.config.settings || {})));
chk('未登录私密分类不下发', data.config.sections.length === 1 && data.config.sections[0].id === 'a');
chk('未登录私密链接不下发', data.config.sections[0].links.length === 1);
chk('公开设置仍下发', data.config.settings.siteName === 'x');
process.exit(fail ? 1 : 0);
