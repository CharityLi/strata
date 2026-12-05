// 站点补丁：少数站点在桌面端会故意把「下载 / 跳转」做成扫码海报，
// 这里按域名在页面主世界（document-start）注入一小段纠正脚本。
// 原则：只补「该给的跳转」，不改站点的其它行为 —— 站点自己的埋点/复制码照常跑。
import { ipcMain } from 'electron'
import { FIREFOX_UA, FIREFOX_APP_VERSION, isGoogleAccountsUrl } from './container/ua.js'

const GOOGLE_AUTH_FIREFOX_JS = `(() => {
  if (window.__fxkGoogleAuthFx) return;
  window.__fxkGoogleAuthFx = 1;
  try {
    const navProto = Object.getPrototypeOf(navigator);
    const def = (k, v) => {
      try { Object.defineProperty(navProto, k, { get: () => v, configurable: true }); } catch {}
      try { Object.defineProperty(navigator, k, { get: () => v, configurable: true }); } catch {}
    };
    def('userAgent', ${JSON.stringify(FIREFOX_UA)});
    def('appVersion', ${JSON.stringify(FIREFOX_APP_VERSION)});
    def('vendor', '');
    def('userAgentData', undefined);
  } catch {}
})();`

/** maclub.net：夸克 / UC / 迅雷 / 123 在站内是 type:"qrcode"，桌面点下去只弹扫码海报，
 *  而它的 /appstore/dl/<id>/free 接口其实已经把网盘直链返回了（只是没被用来跳转）。
 *  这里缓存那份响应，点渠道时额外把网页版打开，并把提取码写进剪贴板。 */
const MACLUB = String.raw`(function () {
  if (window.__fxkMaclubFix) return;
  window.__fxkMaclubFix = 1;
  var cache = {};
  var MAP = [['夸克', 'quark'], ['UC', 'uc'], ['迅雷', 'xunlei'], ['123', '123'], ['百度', 'baidu'], ['阿里', 'alipan'], ['天翼', '189'], ['移动', '139'], ['115', '115'], ['蓝奏', 'lanzou'], ['微云', 'weiyun']];

  function eat(url, txt) {
    if (!url || !/\/appstore\/dl\//.test(url)) return;
    try {
      var j = JSON.parse(txt);
      var arr = (j && j.data) || [];
      if (!Array.isArray(arr)) return;
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i];
        if (it && it.provider) cache[it.provider] = { url: it.url, code: it.code };
      }
    } catch (e) {}
  }

  var of = window.fetch;
  if (of) {
    window.fetch = function (input) {
      var u = typeof input === 'string' ? input : ((input && input.url) || '');
      var p = of.apply(this, arguments);
      try {
        if (/\/appstore\/dl\//.test(u) && p && p.then) {
          p.then(function (r) {
            try { r.clone().text().then(function (t) { eat(u, t); }, function () {}); } catch (e) {}
          }, function () {});
        }
      } catch (e) {}
      return p;
    };
  }

  var xo = XMLHttpRequest.prototype.open;
  var xs = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { this.__fxkU = u; } catch (e) {}
    return xo.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    try {
      var self = this;
      self.addEventListener('load', function () { eat(self.__fxkU, self.responseText); });
    } catch (e) {}
    return xs.apply(this, arguments);
  };

  function providerOf(txt) {
    for (var i = 0; i < MAP.length; i++) {
      if (txt.indexOf(MAP[i][0]) === 0) return MAP[i][1];
    }
    return null;
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var btn = t.closest('button, a, [role="button"]');
    if (!btn) return;
    var txt = String(btn.textContent || '').replace(/\s+/g, '');
    if (!/(网盘|云盘)/.test(txt)) return;
    var prov = providerOf(txt);
    if (!prov) return;
    var hit = cache[prov];
    if (!hit || !hit.url) return;
    // 等站点自己的点击逻辑跑完（记录下载、复制提取码、弹海报），再把网页版打开
    setTimeout(function () {
      try { window.open(hit.url, '_blank'); } catch (err) {}
      try { if (hit.code && navigator.clipboard) navigator.clipboard.writeText(hit.code).catch(function () {}); } catch (err) {}
      try {
        var c = document.querySelector('button[aria-label="Close modal"], button[aria-label="Close"], button[aria-label="close"]');
        if (c) c.click();
      } catch (err) {}
    }, 260);
  }, false);
})();`

const PATCHES = [
  {
    id: 'maclub-netdisk',
    test: (href) => /^https?:\/\/(?:[a-z0-9-]+\.)*maclub\.net(?::\d+)?\//i.test(href),
    code: MACLUB,
  },
]

/** 当前地址命中哪些补丁（preload 在 document-start 同步取） */
export function siteFixList(href, ctx = {}) {
  const u = String(href || '')
  if (!/^https?:/i.test(u)) return []
  const list = PATCHES.filter((p) => {
    try { return p.test(u) } catch { return false }
  }).map((p) => ({ id: p.id, code: p.code }))
  if (ctx.googleAuthFirefox && isGoogleAccountsUrl(u)) {
    list.push({ id: 'google-auth-firefox-ua', code: GOOGLE_AUTH_FIREFOX_JS })
  }
  return list
}

export function registerSiteFixIpc({ ipcMain, isGoogleAuthFirefoxEnabled, isEmbeddedMainTabWc }) {
  ipcMain.on('fxk:site-fix', (e, payload) => {
    const wcId = e && e.sender ? e.sender.id : 0
    const googleAuthFirefox = !!(
      typeof isGoogleAuthFirefoxEnabled === 'function' &&
      isGoogleAuthFirefoxEnabled() &&
      typeof isEmbeddedMainTabWc === 'function' &&
      isEmbeddedMainTabWc(wcId)
    )
    e.returnValue = siteFixList(payload && payload.href, { googleAuthFirefox })
  })
}
