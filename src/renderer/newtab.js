(function () {
  'use strict';

  /* ---------------- 主题（跟随 Strata 主壳，不跟 macOS 系统） ----------------
     脚本在 body 末尾同步执行，先落 data-theme 再渲染，避免闪白/闪黑。
     主进程在 dom-ready 与设置更新时也会调用 window.__fxkSetThemeMode 实时同步。 */
  var THEME_KEY = 'fxk-theme-mode';
  var ENGINE_KEY = 'fxk-search-engine';
  var ENGINES_CACHE_KEY = 'fxk-search-engines-v2';
  var BUILTIN_ENGINES = [
    { id: 'bing', label: 'Bing（必应）', short: 'B', color: '#0ea5e9', icon: 'https://www.bing.com/favicon.ico', icons: ['https://www.bing.com/favicon.ico', 'https://cn.bing.com/favicon.ico'], urlTemplate: 'https://www.bing.com/search?q={q}', builtin: true },
    { id: 'google', label: 'Google', short: 'G', color: '#4285f4', icon: 'https://www.google.com/favicon.ico', icons: ['https://www.google.com/favicon.ico', 'https://www.google.com/s2/favicons?domain=google.com&sz=64'], urlTemplate: 'https://www.google.com/search?q={q}', builtin: true },
    { id: 'baidu', label: '百度', short: '度', color: '#2563eb', icon: 'https://www.baidu.com/favicon.ico', icons: ['https://www.baidu.com/favicon.ico'], urlTemplate: 'https://www.baidu.com/s?wd={q}', builtin: true },
    { id: 'duckduckgo', label: 'DuckDuckGo', short: 'D', color: '#de5833', icon: 'https://duckduckgo.com/favicon.ico', icons: ['https://duckduckgo.com/favicon.ico'], urlTemplate: 'https://duckduckgo.com/?q={q}', builtin: true },
    { id: 'sogou', label: '搜狗', short: '搜', color: '#f97316', icon: 'https://www.sogou.com/images/logo/new/favicon.ico', icons: ['https://www.sogou.com/images/logo/new/favicon.ico', 'https://www.sogou.com/favicon.ico'], urlTemplate: 'https://www.sogou.com/web?query={q}', builtin: true },
    { id: 'zhihu', label: '知乎', short: '知', color: '#0066ff', icon: 'https://static.zhihu.com/heifetz/favicon.ico', icons: ['https://static.zhihu.com/heifetz/favicon.ico', 'https://www.zhihu.com/favicon.ico'], urlTemplate: 'https://www.zhihu.com/search?type=content&q={q}', builtin: true },
    { id: 'github', label: 'GitHub', short: 'GH', color: '#334155', icon: 'https://github.githubassets.com/favicons/favicon.png', icons: ['https://github.githubassets.com/favicons/favicon.png', 'https://github.com/favicon.ico'], urlTemplate: 'https://github.com/search?q={q}', builtin: true },
    { id: 'bilibili', label: '哔哩哔哩', short: 'B站', color: '#fb7299', icon: 'https://www.bilibili.com/favicon.ico', icons: ['https://www.bilibili.com/favicon.ico', 'https://search.bilibili.com/favicon.ico'], urlTemplate: 'https://search.bilibili.com/all?keyword={q}', builtin: true },
    { id: 'perplexity', label: 'Perplexity', short: 'P', color: '#14b8a6', icon: 'https://www.perplexity.ai/favicon.ico', icons: ['https://www.perplexity.ai/favicon.ico'], urlTemplate: 'https://www.perplexity.ai/search?q={q}', builtin: true }
  ];
  var searchEngines = BUILTIN_ENGINES.slice();
  var currentEngineId = 'bing';

  function engineIconCandidates(eng) {
    var list = [];
    function push(v) {
      var s = String(v || '').trim();
      if (s && list.indexOf(s) === -1) list.push(s);
    }
    if (eng) {
      push(eng.icon);
      if (Array.isArray(eng.icons)) eng.icons.forEach(push);
      try {
        var u = new URL(String(eng.urlTemplate || '').replace(/\{q\}/g, 'test'));
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          push(u.origin + '/favicon.ico');
          var parts = u.hostname.split('.');
          if (parts.length > 2) {
            var root = parts.slice(-2).join('.');
            push('https://www.' + root + '/favicon.ico');
            push('https://' + root + '/favicon.ico');
          }
          push('https://www.google.com/s2/favicons?domain=' + encodeURIComponent(u.hostname) + '&sz=64');
        }
      } catch (e) {}
    }
    return list;
  }

  function paintEngineIcon(box, eng) {
    if (!box || !eng) return;
    var short = eng.short || (eng.label || '?').slice(0, 1);
    var paintFallback = function () {
      box.textContent = short;
      box.style.background = eng.color || '#0ea5e9';
      box.style.fontSize = short.length > 1 ? '9.5px' : '11px';
    };
    paintFallback();
    var srcs = engineIconCandidates(eng);
    if (!srcs.length) return;
    var i = 0;
    var tryNext = function () {
      if (i >= srcs.length) { paintFallback(); return }
      var src = srcs[i++];
      var img = document.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      img.draggable = false;
      img.addEventListener('load', function () {
        if (!img.naturalWidth) { tryNext(); return }
        box.textContent = '';
        box.style.background = 'transparent';
        box.appendChild(img);
      });
      img.addEventListener('error', tryNext);
      img.src = src;
    };
    tryNext();
  }

  function loadCachedEngines() {
    try {
      var raw = localStorage.getItem(ENGINES_CACHE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) searchEngines = parsed;
      }
    } catch (e) {}
    try {
      var savedId = localStorage.getItem(ENGINE_KEY);
      if (savedId) currentEngineId = savedId;
    } catch (e) {}
  }
  function saveCachedEngines() {
    try { localStorage.setItem(ENGINE_KEY, currentEngineId) } catch (e) {}
    try { localStorage.setItem(ENGINES_CACHE_KEY, JSON.stringify(searchEngines)) } catch (e) {}
  }
  function getActiveEngine() {
    for (var i = 0; i < searchEngines.length; i++) {
      if (searchEngines[i].id === currentEngineId) return searchEngines[i];
    }
    return searchEngines[0] || BUILTIN_ENGINES[0];
  }
  function renderEngineButton() {
    var eng = getActiveEngine();
    var badge = document.getElementById('engineBadge');
    var btn = document.getElementById('engineBtn');
    var inp = document.getElementById('q');
    if (badge) paintEngineIcon(badge, eng);
    if (btn) btn.title = '搜索引擎：' + eng.label + '（点击切换或自定义）';
    if (inp) inp.placeholder = '使用 ' + eng.label + ' 搜索，或输入网址直接打开';
  }
  function applyThemeMode(mode) {
    var m = mode === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = m;
    try { localStorage.setItem(THEME_KEY, m) } catch (e) {}
    return m;
  }
  function applySearchEngine(engineId) {
    currentEngineId = String(engineId || 'bing');
    saveCachedEngines();
    renderEngineButton();
    return currentEngineId;
  }
  function applySearchConfig(cfg) {
    if (cfg && Array.isArray(cfg.engines) && cfg.engines.length) {
      searchEngines = cfg.engines;
    }
    if (cfg && typeof cfg.activeId === 'string' && cfg.activeId) {
      currentEngineId = cfg.activeId;
    }
    saveCachedEngines();
    renderEngineButton();
    if (document.getElementById('engineMenu') && !document.getElementById('engineMenu').hidden) {
      renderEngineMenu();
    }
  }
  var bootTheme = 'light';
  try { bootTheme = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light' } catch (e) { bootTheme = 'light' }
  document.documentElement.dataset.theme = bootTheme;
  loadCachedEngines();
  window.__fxkSetThemeMode = applyThemeMode;
  window.__fxkSetSearchEngine = applySearchEngine;
  window.__fxkSetSearchConfig = applySearchConfig;

  var SC_KEY = 'fxk.newtab.shortcuts';
  var BG_KEY = 'fxk.newtab.bg';
  var IMG_KEY = 'fxk.newtab.bgimg';

  var DEFAULTS = [
    { name: '纷享销客', url: 'https://www.fxiaoke.com/', color: '#2f6ff5' },
    { name: 'Bing', url: 'https://www.bing.com/', color: '#0ea5e9' },
    { name: '百度', url: 'https://www.baidu.com/', color: '#2563eb' },
    { name: '飞牛 NAS', url: 'http://nas.local:5666', color: '#22c55e' },
    { name: 'DeepSeek', url: 'https://chat.deepseek.com/', color: '#6366f1' },
    { name: 'GitHub', url: 'https://github.com/', color: '#334155' }
  ];

  // 壁纸预设：扁平化口径（t49 ⑪）要求全仓零渐变，所以每套壁纸收敛成一个代表色。
  // 每套取原渐变的中间调，深浅关系（dark 标记）与命名保留，缩略图与背景同一个色值。
  // 如果鱼仔要保留渐变壁纸，把这里的 css 改回线性渐变即可 —— 这是本单唯一的「口径牺牲功能」处，
  // 已写进 reports/ui-fix-p2-2026-11-21.md 的待裁决清单。
  var PRESETS = [
    { id: 'aurora', name: '极光', dark: true, css: '#24306e' },
    { id: 'dawn', name: '晨曦', dark: false, css: '#f3c3b4' },
    { id: 'forest', name: '雾林', dark: true, css: '#155e4f' },
    { id: 'ink', name: '石墨', dark: true, css: '#171f2b' },
    { id: 'paper', name: '宣纸', dark: false, css: '#eef2f7' },
    { id: 'cyber', name: '赛博', dark: true, css: '#3f2269' }
  ];
  var COLORS = ['#0f172a', '#1f2937', '#334155', '#4c1d95', '#1e3a8a', '#134e4a', '#7c2d12', '#831843', '#f1f5f9', '#fdf6e3'];
  var ICO_COLORS = ['#2f6ff5', '#0ea5e9', '#8b5cf6', '#ec4899', '#f59e0b', '#22c55e', '#ef4444', '#14b8a6'];

  function $(id) { return document.getElementById(id); }
  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function uid() { return 's' + Math.random().toString(36).slice(2, 9); }
  var NON_WEB_FILE_EXTS = {
    txt:1,log:1,json:1,jsonc:1,yaml:1,yml:1,toml:1,xml:1,ini:1,conf:1,cfg:1,env:1,csv:1,tsv:1,sql:1,sqlite:1,db:1,md:1,markdown:1,
    doc:1,docx:1,xls:1,xlsx:1,ppt:1,pptx:1,pdf:1,png:1,jpg:1,jpeg:1,gif:1,webp:1,bmp:1,tiff:1,ico:1,heic:1,svg:1,
    mp3:1,mp4:1,m4a:1,mov:1,mkv:1,avi:1,flv:1,wav:1,flac:1,zip:1,tar:1,gz:1,tgz:1,bz2:1,xz:1,rar:1,'7z':1,
    dmg:1,pkg:1,iso:1,exe:1,msi:1,apk:1,ipa:1,deb:1,rpm:1,js:1,mjs:1,cjs:1,ts:1,tsx:1,jsx:1,css:1,scss:1,sass:1,less:1,html:1,htm:1,
    vue:1,svelte:1,astro:1,rb:1,go:1,java:1,kt:1,kts:1,swift:1,cpp:1,hpp:1,cs:1,php:1,lua:1,bat:1,cmd:1,ps1:1,lock:1,bak:1,tmp:1,swp:1,map:1,plist:1,icns:1,pem:1,crt:1,key:1
  };
  var LOCAL_TLDS = { local:1, lan:1, internal:1, home:1, arpa:1, localhost:1 };
  function isValidPort(p) {
    if (!/^\d{1,5}$/.test(p)) return false;
    var n = Number(p);
    return n >= 1 && n <= 65535;
  }
  function isValidIpv4(h) {
    var parts = h.split('.');
    if (parts.length !== 4) return false;
    for (var i = 0; i < 4; i++) {
      if (!/^\d{1,3}$/.test(parts[i])) return false;
      var n = Number(parts[i]);
      if (n < 0 || n > 255) return false;
    }
    return true;
  }
  function normalizeUrl(v) {
    var s = String(v || '').trim();
    if (!s || /\s/.test(s)) return '';
    if (/^(file|about|view-source):/i.test(s)) return s;
    if (/^https?:\/\/[^\s/]+/i.test(s)) return s;
    if (/^https?:/i.test(s)) return '';
    var slashIdx = s.search(/[/?#]/);
    var authority = slashIdx === -1 ? s : s.slice(0, slashIdx);
    var rest = slashIdx === -1 ? '' : s.slice(slashIdx);
    if (!authority) return '';
    var host = authority, port = '', isIpv6 = false;
    if (authority.charAt(0) === '[') {
      var m6 = /^(\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(authority);
      if (!m6 || (m6[2] && !isValidPort(m6[2]))) return '';
      host = m6[1]; port = m6[2] || ''; isIpv6 = true;
    } else {
      var ci = authority.lastIndexOf(':');
      if (ci !== -1) {
        host = authority.slice(0, ci);
        port = authority.slice(ci + 1);
        if (!host || !isValidPort(port)) return '';
      }
    }
    if (isIpv6 || /^localhost$/i.test(host) || isValidIpv4(host)) return 'http://' + s;
    if (host.indexOf('.') === -1) {
      if (port && /[a-z]/i.test(host) && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)) return 'http://' + s;
      return '';
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(host)) return '';
    var labels = host.split('.');
    var tld = labels[labels.length - 1].toLowerCase();
    if (!(/^[a-z]{2,24}$/.test(tld) || /^xn--[a-z0-9-]{2,}$/.test(tld))) return '';
    if (!port && !rest && NON_WEB_FILE_EXTS[tld]) return '';
    return (LOCAL_TLDS[tld] ? 'http://' : 'https://') + s;
  }
  function originOf(url) {
    try {
      var u = new URL(url);
      if (!u.origin || u.origin === 'null') return '';
      return u.origin;
    } catch (e) { return ''; }
  }
  function colorOf(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return ICO_COLORS[h % ICO_COLORS.length];
  }
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, '') } catch (e) { return '' } }
  function applyTone(dark) {
    document.body.classList.toggle('dark-bg', !!dark);
    document.body.classList.toggle('light-bg', !dark);
  }
  function sampleDark(src, cb) {
    var img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = function () {
      try {
        var cv = document.createElement('canvas');
        cv.width = 8; cv.height = 8;
        var ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, 8, 8);
        var d = ctx.getImageData(0, 0, 8, 8).data;
        var r = 0, g = 0, b = 0, n = 0;
        for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++ }
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / (n || 1);
        cb(lum < 146);
      } catch (e) { cb(true) }
    };
    img.onerror = function () { cb(true) };
    img.src = src;
  }
  function isDarkColor(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return true;
    var n = parseInt(m[1], 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
  }

  /* ---------------- IndexedDB（存背景大图 / 动图，localStorage 放不下） ---------------- */
  var dbP = null;
  function db() {
    if (!dbP) {
      dbP = new Promise(function (res, rej) {
        var r = indexedDB.open('fxk-newtab', 1);
        r.onupgradeneeded = function () { try { r.result.createObjectStore('kv') } catch (e) {} };
        r.onsuccess = function () { res(r.result) };
        r.onerror = function () { rej(r.error) };
      });
    }
    return dbP;
  }
  function kvSet(k, v) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction('kv', 'readwrite');
        t.objectStore('kv').put(v, k);
        t.oncomplete = function () { res(true) };
        t.onerror = function () { rej(t.error) };
      });
    });
  }
  function kvGet(k) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction('kv', 'readonly');
        var q = t.objectStore('kv').get(k);
        q.onsuccess = function () { res(q.result) };
        q.onerror = function () { rej(q.error) };
      });
    });
  }
  function kvDel(k) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction('kv', 'readwrite');
        t.objectStore('kv').delete(k);
        t.oncomplete = function () { res(true) };
        t.onerror = function () { rej(t.error) };
      });
    });
  }

  /* ---------------- 快捷入口数据 ---------------- */
  function loadShortcuts() {
    var arr = null;
    try {
      var raw = localStorage.getItem(SC_KEY);
      if (raw) arr = JSON.parse(raw);
    } catch (e) { arr = null; }
    if (!Array.isArray(arr) || !arr.length) return DEFAULTS.map(function (x) { return Object.assign({ id: uid() }, x) });
    var out = [];
    arr.forEach(function (x) {
      if (!x || !x.url) return;
      out.push({
        id: x.id || uid(),
        name: String(x.name || hostOf(x.url) || x.url),
        url: String(x.url),
        color: x.color || colorOf(String(x.name || x.url)),
        icon: x.icon || ''
      });
    });
    return out;
  }
  function saveShortcuts(list) {
    try { localStorage.setItem(SC_KEY, JSON.stringify(list)) } catch (e) {}
  }

  /* ---------------- 图标：自定义图片 → 站点 favicon → 首字色块 ---------------- */
  function makeIcon(item, size) {
    var box = node('div', 'tile-ico');
    if (size) { box.style.width = size + 'px'; box.style.height = size + 'px'; box.style.borderRadius = Math.round(size * 0.3) + 'px'; }
    var paintFallback = function (hint) {
      box.classList.remove('has-img');
      Array.prototype.slice.call(box.querySelectorAll('img')).forEach(function (n) { n.remove() });
      box.style.background = item.color || colorOf(item.name || item.url || '');
      box.textContent = String(hint || item.name || item.url || '?').trim().slice(0, 1).toUpperCase();
    };
    var srcs = [];
    if (item.icon) srcs.push(item.icon);
    var org = originOf(item.url);
    if (org) {
      srcs.push(org + '/favicon.ico');
      srcs.push('https://' + hostOf(item.url) + '/favicon.ico');
    }
    paintFallback();
    if (!srcs.length) return box;
    var i = 0;
    var tryNext = function () {
      if (i >= srcs.length) { paintFallback(); return }
      var src = srcs[i++];
      var img = node('img');
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      img.addEventListener('load', function () {
        if (!img.naturalWidth || img.naturalWidth < 8) { tryNext(); return }
        box.textContent = '';
        box.style.background = 'transparent';
        box.classList.add('has-img');
        Array.prototype.slice.call(box.querySelectorAll('img')).forEach(function (n) { if (n !== img) n.remove() });
        if (!img.parentNode) box.appendChild(img);
      });
      img.addEventListener('error', tryNext);
      img.src = src;
    };
    tryNext();
    return box;
  }

  /* ---------------- 快捷入口渲染 ---------------- */
  function renderShortcuts() {
    var grid = $('grid');
    if (!grid) return;
    grid.textContent = '';
    var list = loadShortcuts();
    list.forEach(function (item) {
      var a = node('a', 'tile');
      a.href = item.url;
      a.title = item.name + '\n' + item.url + '\n（右上角 ✎ 编辑 / × 删除）';
      a.appendChild(makeIcon(item, 34));
      a.appendChild(node('div', 'tile-name', item.name));

      var acts = node('div', 'tile-acts');
      var edit = node('button', 'tile-btn', '✎');
      edit.type = 'button';
      edit.title = '编辑这个入口';
      edit.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openEditor(item) });
      var del = node('button', 'tile-btn tile-del', '×');
      del.type = 'button';
      del.title = '移除这个入口';
      del.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var next = loadShortcuts().filter(function (x) { return x.id !== item.id });
        saveShortcuts(next);
        renderShortcuts();
        toast('已移除「' + item.name + '」');
      });
      acts.append(edit, del);
      a.appendChild(acts);
      grid.appendChild(a);
    });

    var add = node('a', 'tile tile-add');
    add.href = '#';
    var addIco = node('div', 'tile-ico', '+');
    addIco.style.background = 'transparent';
    addIco.style.border = '1.5px dashed #cbd5e1';
    addIco.style.color = '#94a3b8';
    add.append(addIco, node('div', 'tile-name', '添加入口'));
    add.addEventListener('click', function (ev) { ev.preventDefault(); openEditor(null) });
    grid.appendChild(add);
  }

  /* ---------------- 小提示 ---------------- */
  var toastTimer = null;
  function toast(msg) {
    var t = $('ntToast');
    if (!t) {
      t = node('div', 'nt-toast');
      t.id = 'ntToast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show') }, 2200);
  }

  /* ---------------- 通用弹层 ---------------- */
  function openMask(id) {
    closeMask(id);
    var mask = node('div', 'nt-mask');
    mask.id = id;
    document.body.appendChild(mask);
    requestAnimationFrame(function () { mask.classList.add('show') });
    mask.addEventListener('mousedown', function (ev) { if (ev.target === mask) closeMask(id) });
    return mask;
  }
  function closeMask(id) {
    var m = $(id);
    if (m) m.remove();
  }
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if ($('engineMenu') && !$('engineMenu').hidden) { closeEngineMenu(); return }
      if ($('ntEngineEditor')) { closeMask('ntEngineEditor'); return }
      if ($('ntEditor')) { closeMask('ntEditor'); return }
      if ($('ntBgPanel')) { closeMask('ntBgPanel'); return }
    }
  });

  /* ---------------- 添加 / 编辑入口 ---------------- */
  function openEditor(target) {
    var mask = openMask('ntEditor');
    var card = node('div', 'nt-card');
    card.appendChild(node('div', 'nt-title', target ? '编辑快捷入口' : '添加快捷入口'));

    var state = {
      name: target ? target.name : '',
      url: target ? target.url : '',
      icon: target ? (target.icon || '') : '',
      color: target ? (target.color || colorOf(target.name || target.url)) : ICO_COLORS[0]
    };

    var rowName = node('label', 'nt-row');
    rowName.appendChild(node('span', 'nt-label', '名称'));
    var inName = node('input', 'nt-input');
    inName.type = 'text';
    inName.placeholder = '例如：纷享销客 上海';
    inName.value = state.name;
    rowName.appendChild(inName);
    card.appendChild(rowName);

    var rowUrl = node('label', 'nt-row');
    rowUrl.appendChild(node('span', 'nt-label', '网址'));
    var inUrl = node('input', 'nt-input');
    inUrl.type = 'text';
    inUrl.placeholder = '例如：https://www.fxiaoke.com/';
    inUrl.value = state.url;
    rowUrl.appendChild(inUrl);
    card.appendChild(rowUrl);

    // 图标
    var icoRow = node('div', 'nt-row');
    icoRow.appendChild(node('span', 'nt-label', '图标'));
    var icoWrap = node('div', 'nt-ico-wrap');
    var preview = node('div', 'nt-ico-preview');
    var refreshPreview = function () {
      preview.textContent = '';
      preview.appendChild(makeIcon({ name: state.name || inName.value || '?', url: normalizeUrl(inUrl.value) || state.url, icon: state.icon, color: state.color }, 30));
    };
    var inIcon = node('input', 'nt-input');
    inIcon.type = 'text';
    inIcon.placeholder = '留空自动抓网站图标；也可粘贴图片地址 / data: 图片（支持 GIF）';
    inIcon.value = state.icon;
    inIcon.addEventListener('input', function () { state.icon = inIcon.value.trim(); refreshPreview() });
    var pickIco = node('button', 'nt-mini', '选择图片…');
    pickIco.type = 'button';
    var fileIco = node('input');
    fileIco.type = 'file';
    fileIco.accept = 'image/*';
    fileIco.style.display = 'none';
    pickIco.addEventListener('click', function () { fileIco.click() });
    fileIco.addEventListener('change', function () {
      var f = fileIco.files && fileIco.files[0];
      if (!f) return;
      if (f.size > 512 * 1024) { toast('图标请小于 512KB'); return }
      var fr = new FileReader();
      fr.onload = function () { state.icon = String(fr.result); inIcon.value = state.icon; refreshPreview() };
      fr.readAsDataURL(f);
      fileIco.value = '';
    });
    var clearIco = node('button', 'nt-mini', '清除');
    clearIco.type = 'button';
    clearIco.addEventListener('click', function () { state.icon = ''; inIcon.value = ''; refreshPreview() });
    icoWrap.append(preview, inIcon);
    icoRow.appendChild(icoWrap);
    var icoBtns = node('div', 'nt-ico-btns');
    icoBtns.append(pickIco, clearIco, fileIco);
    icoRow.appendChild(icoBtns);
    card.appendChild(icoRow);

    // 兜底底色
    var colorRow = node('div', 'nt-row');
    colorRow.appendChild(node('span', 'nt-label', '底色'));
    var sw = node('div', 'nt-swatches');
    ICO_COLORS.forEach(function (col) {
      var b = node('button', 'nt-swatch' + (col === state.color ? ' on' : ''));
      b.type = 'button';
      b.style.background = col;
      b.title = '抓不到图标时显示这个底色';
      b.addEventListener('click', function () {
        state.color = col;
        Array.prototype.slice.call(sw.children).forEach(function (x) { x.classList.remove('on') });
        b.classList.add('on');
        refreshPreview();
      });
      sw.appendChild(b);
    });
    colorRow.appendChild(sw);
    card.appendChild(colorRow);

    var hint = node('div', 'nt-hint', '留空自动读取网站图标，也可填图片地址。');
    card.appendChild(hint);

    var acts = node('div', 'nt-acts');
    var btnCancel = node('button', 'nt-btn', '取消');
    btnCancel.type = 'button';
    btnCancel.addEventListener('click', function () { closeMask('ntEditor') });
    var btnSave = node('button', 'nt-btn primary', target ? '保存' : '添加');
    btnSave.type = 'button';
    var save = function () {
      var u = normalizeUrl(inUrl.value || state.url);
      if (!u) { toast('网址看起来不对，请检查'); inUrl.focus(); return }
      var nm = String(inName.value || '').trim() || hostOf(u) || u;
      var list = loadShortcuts();
      if (target) {
        list = list.map(function (x) {
          if (x.id !== target.id) return x;
          return { id: x.id, name: nm, url: u, color: state.color, icon: state.icon };
        });
      } else {
        list.push({ id: uid(), name: nm, url: u, color: state.color || colorOf(nm), icon: state.icon });
      }
      saveShortcuts(list);
      renderShortcuts();
      closeMask('ntEditor');
      toast(target ? '已保存「' + nm + '」' : '已添加「' + nm + '」');
    };
    btnSave.addEventListener('click', save);
    inUrl.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); save() } });
    inName.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); inUrl.focus() } });
    acts.append(btnCancel, btnSave);
    if (target) {
      var btnDel = node('button', 'nt-btn danger', '删除');
      btnDel.type = 'button';
      btnDel.addEventListener('click', function () {
        saveShortcuts(loadShortcuts().filter(function (x) { return x.id !== target.id }));
        renderShortcuts();
        closeMask('ntEditor');
        toast('已删除「' + target.name + '」');
      });
      acts.insertBefore(btnDel, btnCancel);
    }
    card.appendChild(acts);

    mask.appendChild(card);
    refreshPreview();
    setTimeout(function () { (target ? inName : inName).focus() }, 40);
  }

  /* ---------------- 背景设置 ---------------- */
  function loadBg() {
    try {
      var raw = localStorage.getItem(BG_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.type) return null;
      return o;
    } catch (e) { return null; }
  }
  function saveBg(o) {
    if (!o) { try { localStorage.removeItem(BG_KEY) } catch (e) {} return }
    try { localStorage.setItem(BG_KEY, JSON.stringify(o)) } catch (e) {}
  }

  function applyBg() {
    var cfg = loadBg();
    var layer = $('bgLayer');
    var dim = $('bgDim');
    if (!layer || !dim) return;
    layer.textContent = '';
    layer.style.background = '';
    layer.style.filter = '';
    layer.classList.remove('blurred');
    var on = !!cfg;
    layer.classList.toggle('on', on);
    document.body.classList.toggle('has-bg', on);
    var darkBg = false;
    dim.style.opacity = '0';
    if (!on) { document.body.classList.remove('dark-bg'); document.body.classList.remove('light-bg'); return }

    var blur = Math.max(0, Math.min(30, Number(cfg.blur) || 0));
    var dimv = Math.max(0, Math.min(85, Number(cfg.dim) || 0));

    var paintMedia = function (src) {
      if (!src) return;
      var isVid = /^data:video\//i.test(src) || /\.(mp4|webm)(\?|#|$)/i.test(src);
      var media;
      if (isVid) {
        media = node('video', 'bg-media');
        media.autoplay = true; media.muted = true; media.loop = true; media.playsInline = true;
        media.setAttribute('muted', ''); media.setAttribute('playsinline', '');
        media.src = src;
        media.play && media.play().catch(function () {});
      } else {
        media = node('img', 'bg-media');
        media.alt = '';
        media.src = src;
        sampleDark(src, function (dark) { if (layer.contains(media)) applyTone(dark) });
      }
      layer.appendChild(media);
    };

    if (cfg.type === 'preset') {
      var p = null;
      for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === cfg.value) p = PRESETS[i];
      layer.style.background = (p || PRESETS[0]).css;
    } else if (cfg.type === 'color') {
      layer.style.background = cfg.value || '#0f172a';
    } else if (cfg.type === 'image') {
      if (cfg.url) paintMedia(cfg.url);
      else kvGet(IMG_KEY).then(function (data) { if (data) paintMedia(String(data)) }).catch(function () {});
    }
    darkBg = cfg.type === 'image' ? true : cfg.type === 'color' ? isDarkColor(cfg.value) : !!(p && p.dark);
    if (blur) { layer.style.filter = 'blur(' + blur + 'px)'; layer.classList.add('blurred') }
    dim.style.opacity = String(dimv / 100);
    if (on) applyTone(darkBg); else { document.body.classList.remove('dark-bg'); document.body.classList.remove('light-bg') }
  }

  function openBgPanel() {
    var mask = openMask('ntBgPanel');
    var card = node('div', 'nt-card nt-bg-card');
    var head = node('div', 'nt-title', '背景设置');
    card.appendChild(head);

    var cfg = loadBg() || {};
    var st = {
      type: cfg.type || '',
      value: cfg.value || '',
      url: cfg.url || '',
      blur: Number(cfg.blur) || 0,
      dim: typeof cfg.dim === 'number' ? cfg.dim : (cfg.type ? 0 : 0)
    };
    var apply = function () {
      if (!st.type) { saveBg(null); applyBg(); }
      else saveBg({ type: st.type, value: st.value, url: st.url, blur: st.blur, dim: st.dim });
    };

    // 预设渐变
    card.appendChild(node('div', 'nt-sub', '预设渐变'));
    var preGrid = node('div', 'nt-presets');
    PRESETS.forEach(function (p) {
      var b = node('button', 'nt-preset' + (st.type === 'preset' && st.value === p.id ? ' on' : ''));
      b.type = 'button';
      b.style.background = p.css;
      b.title = p.name;
      b.appendChild(node('span', 'nt-preset-nm', p.name));
      b.addEventListener('click', function () {
        st.type = 'preset'; st.value = p.id; st.url = '';
        apply(); applyBg(); syncOn();
      });
      preGrid.appendChild(b);
    });
    card.appendChild(preGrid);

    // 纯色
    card.appendChild(node('div', 'nt-sub', '纯色'));
    var colorRow = node('div', 'nt-swatches big');
    COLORS.forEach(function (col) {
      var b = node('button', 'nt-swatch big' + (st.type === 'color' && st.value === col ? ' on' : ''));
      b.type = 'button';
      b.style.background = col;
      b.addEventListener('click', function () {
        st.type = 'color'; st.value = col; st.url = '';
        apply(); applyBg(); syncOn();
      });
      colorRow.appendChild(b);
    });
    card.appendChild(colorRow);

    // 图片 / 动图
    card.appendChild(node('div', 'nt-sub', '自定义图片（支持 GIF / 动态 WebP / APNG，循环播放；也可选 MP4）'));
    var imgRow = node('div', 'nt-img-row');
    var pick = node('button', 'nt-btn', '选择图片或动图…');
    pick.type = 'button';
    var file = node('input');
    file.type = 'file';
    file.accept = 'image/*,video/mp4,video/webm';
    file.style.display = 'none';
    pick.addEventListener('click', function () { file.click() });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 24 * 1024 * 1024) { toast('图片请小于 24MB'); return }
      var fr = new FileReader();
      fr.onload = function () {
        kvSet(IMG_KEY, String(fr.result)).then(function () {
          st.type = 'image'; st.url = '';
          apply(); applyBg(); syncOn();
          toast('背景已更新：' + f.name);
        }).catch(function () { toast('保存背景失败') });
      };
      fr.readAsDataURL(f);
      file.value = '';
    });
    var urlIn = node('input', 'nt-input');
    urlIn.type = 'text';
    urlIn.placeholder = '或粘贴图片地址，如 https://…/bg.gif';
    urlIn.value = st.type === 'image' ? (st.url || '') : '';
    var urlGo = node('button', 'nt-mini', '使用该地址');
    urlGo.type = 'button';
    urlGo.addEventListener('click', function () {
      var v = String(urlIn.value || '').trim();
      if (!v) { toast('请填写图片地址'); return }
      st.type = 'image'; st.url = v;
      apply(); applyBg(); syncOn();
      toast('背景已更新');
    });
    imgRow.append(pick, file, urlIn, urlGo);
    card.appendChild(imgRow);

    // 模糊 / 暗化
    var mkSlider = function (label, key, min, max, unit) {
      var wrap = node('div', 'nt-slider');
      var lb = node('span', 'nt-label', label);
      var val = node('span', 'nt-val', String(st[key]) + unit);
      var inp = node('input');
      inp.type = 'range';
      inp.min = String(min); inp.max = String(max); inp.step = '1';
      inp.value = String(st[key]);
      inp.addEventListener('input', function () {
        st[key] = Number(inp.value);
        val.textContent = st[key] + unit;
        apply(); applyBg();
      });
      wrap.append(lb, inp, val);
      return wrap;
    };
    card.appendChild(mkSlider('模糊', 'blur', 0, 30, 'px'));
    card.appendChild(mkSlider('暗化', 'dim', 0, 85, '%'));

    var acts = node('div', 'nt-acts');
    var reset = node('button', 'nt-btn', '恢复默认背景');
    reset.type = 'button';
    reset.addEventListener('click', function () {
      st.type = ''; st.value = ''; st.url = ''; st.blur = 0; st.dim = 0;
      saveBg(null);
      kvDel(IMG_KEY).catch(function () {});
      applyBg(); syncOn();
      toast('已恢复默认背景');
    });
    var close = node('button', 'nt-btn primary', '完成');
    close.type = 'button';
    close.addEventListener('click', function () { closeMask('ntBgPanel') });
    acts.append(reset, close);
    card.appendChild(acts);

    function syncOn() {
      Array.prototype.slice.call(card.querySelectorAll('.nt-preset')).forEach(function (b, i) { b.classList.toggle('on', st.type === 'preset' && st.value === PRESETS[i].id) });
      Array.prototype.slice.call(card.querySelectorAll('.nt-swatch.big')).forEach(function (b, i) { b.classList.toggle('on', st.type === 'color' && st.value === COLORS[i]) });
      urlIn.value = st.type === 'image' && st.url ? st.url : urlIn.value;
    }

    mask.appendChild(card);
  }

  /* ---------------- 搜索引擎切换与自定义 ---------------- */
  function syncEnginesToHost(patch) {
    try {
      if (window.fxkNewtab && typeof window.fxkNewtab.setSearchConfig === 'function') {
        window.fxkNewtab.setSearchConfig(patch).then(function (res) {
          if (res && res.ok) applySearchConfig(res);
        }).catch(function () {});
      }
    } catch (e) {}
  }

  function normalizeEngineTpl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) {
      if (/^[a-z0-9.-]+(?::\d{1,5})?(?:\/|\?|$)/i.test(s)) s = 'https://' + s;
      else return '';
    }
    s = s.replace(/%s/gi, '{q}');
    try {
      var u = new URL(s.replace(/\{q\}/g, 'test'));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (!u.hostname) return '';
    } catch (e) { return ''; }
    return s;
  }

  function closeEngineMenu() {
    var m = $('engineMenu');
    if (m) m.hidden = true;
  }

  function renderEngineMenu() {
    var menu = $('engineMenu');
    if (!menu) return;
    menu.textContent = '';
    var list = node('div', 'engine-menu-list');
    var active = getActiveEngine();
    searchEngines.forEach(function (eng) {
      var isCur = eng.id === active.id;
      var row = node('div', 'engine-row' + (isCur ? ' active' : ''));
      var badge = node('span', 'search-engine-badge');
      paintEngineIcon(badge, eng);
      var main = node('div', 'engine-row-main');
      var nm = node('div', 'engine-row-name', eng.label);
      if (eng.id === 'bing') nm.appendChild(node('span', 'engine-row-tag', '默认'));
      else if (eng.custom) nm.appendChild(node('span', 'engine-row-tag custom', '自定义'));
      var h = hostOf(String(eng.urlTemplate || '').replace(/\{q\}/g, 'test')) || eng.urlTemplate;
      main.append(nm, node('div', 'engine-row-host', h));
      row.append(badge, main);
      if (eng.custom) {
        var del = node('button', 'engine-row-del', '×');
        del.type = 'button';
        del.title = '删除自定义搜索引擎';
        del.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var nextCustom = searchEngines.filter(function (x) { return x.custom && x.id !== eng.id });
          searchEngines = BUILTIN_ENGINES.concat(nextCustom);
          if (currentEngineId === eng.id) currentEngineId = 'bing';
          saveCachedEngines();
          renderEngineButton();
          renderEngineMenu();
          syncEnginesToHost({ customSearchEngines: nextCustom, searchEngine: currentEngineId });
          toast('已删除「' + eng.label + '」');
        });
        row.appendChild(del);
      }
      if (isCur) row.appendChild(node('span', 'engine-row-check', '✓'));
      row.addEventListener('click', function () {
        currentEngineId = eng.id;
        saveCachedEngines();
        renderEngineButton();
        closeEngineMenu();
        syncEnginesToHost({ searchEngine: eng.id });
        toast('已切换搜索引擎：' + eng.label);
        try { $('q').focus() } catch (e) {}
      });
      list.appendChild(row);
    });
    menu.appendChild(list);

    var foot = node('div', 'engine-foot');
    foot.appendChild(node('span', 'engine-row-host', '与地址栏实时同步'));
    var addBtn = node('button', 'link-btn', '+ 自定义引擎');
    addBtn.type = 'button';
    addBtn.addEventListener('click', function () {
      closeEngineMenu();
      openCustomEngineModal();
    });
    foot.appendChild(addBtn);
    menu.appendChild(foot);
  }

  function openCustomEngineModal() {
    var mask = openMask('ntEngineEditor');
    var card = node('div', 'nt-card');
    card.appendChild(node('div', 'nt-title', '添加自定义搜索引擎'));

    var r1 = node('label', 'nt-row');
    r1.appendChild(node('span', 'nt-label', '名称'));
    var inName = node('input', 'nt-input');
    inName.type = 'text';
    inName.placeholder = '例如：MDN / 掘金 / 站内搜索';
    r1.appendChild(inName);
    card.appendChild(r1);

    var r2 = node('label', 'nt-row');
    r2.appendChild(node('span', 'nt-label', '搜索地址'));
    var inTpl = node('input', 'nt-input');
    inTpl.type = 'text';
    inTpl.placeholder = '例如：https://developer.mozilla.org/zh-CN/search?q={q}';
    r2.appendChild(inTpl);
    card.appendChild(r2);

    card.appendChild(node('div', 'nt-hint', '使用 {q} 或 %s 代表搜索关键词；添加后将同步到顶部地址栏与设置。'));

    var acts = node('div', 'nt-acts');
    var cancel = node('button', 'nt-btn', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', function () { closeMask('ntEngineEditor') });
    var save = node('button', 'nt-btn primary', '添加并使用');
    save.type = 'button';
    var submit = function () {
      var nm = String(inName.value || '').trim().slice(0, 32);
      var tpl = normalizeEngineTpl(inTpl.value);
      if (!nm) { toast('请填写引擎名称'); inName.focus(); return }
      if (!tpl) { toast('请输入有效的 http/https 搜索地址模板'); inTpl.focus(); return }
      var item = {
        id: 'custom_' + Date.now().toString(36),
        label: nm,
        short: nm.slice(0, 1).toUpperCase(),
        color: colorOf(nm),
        urlTemplate: tpl,
        builtin: false,
        custom: true
      };
      var nextCustom = searchEngines.filter(function (x) { return x.custom }).concat([item]);
      searchEngines = BUILTIN_ENGINES.concat(nextCustom);
      currentEngineId = item.id;
      saveCachedEngines();
      renderEngineButton();
      closeMask('ntEngineEditor');
      syncEnginesToHost({ customSearchEngines: nextCustom, searchEngine: item.id });
      toast('已添加并切换到「' + nm + '」');
    };
    save.addEventListener('click', submit);
    inTpl.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); submit() } });
    inName.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); inTpl.focus() } });
    acts.append(cancel, save);
    card.appendChild(acts);
    mask.appendChild(card);
    setTimeout(function () { inName.focus() }, 40);
  }

  /* ---------------- 搜索 ---------------- */
  var searchComposing = false;
  function submitSearch(ev) {
    if (ev) ev.preventDefault();
    if (searchComposing) return;
    closeEngineMenu();
    var v = ($('q').value || '').trim();
    if (!v) return;
    var direct = normalizeUrl(v);
    if (direct && !/\s/.test(v)) { location.href = direct; return }
    var eng = getActiveEngine();
    var tpl = eng.urlTemplate || 'https://www.bing.com/search?q={q}';
    var enc = encodeURIComponent(v);
    location.href = tpl.indexOf('{q}') !== -1 ? tpl.replace(/\{q\}/g, enc) : (tpl + enc);
  }

  /* ---------------- 最近关闭 ---------------- */
  function readRecent() {
    try {
      var p = new URLSearchParams(location.search);
      var raw = p.get('recent');
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (x) { return x && /^https?:/i.test(x.url || '') }).slice(0, 8);
    } catch (e) { return [] }
  }
  function renderRecent() {
    var list = readRecent();
    var sec = $('recentSection');
    var box = $('recent');
    if (!sec || !box) return;
    if (!list.length) { sec.hidden = true; return }
    sec.hidden = false;
    box.textContent = '';
    list.forEach(function (it) {
      var a = node('a', 'recent-row');
      a.href = it.url;
      var main = node('div', 'recent-main');
      main.append(node('div', 'recent-title', it.title || it.url), node('div', 'recent-url', it.url));
      a.appendChild(main);
      box.appendChild(a);
    });
    $('btnClearRecent').addEventListener('click', function () {
      sec.hidden = true;
      box.textContent = '';
      try { history.replaceState(null, '', location.pathname) } catch (e) {}
    });
  }

  /* ---------------- 时钟 ---------------- */
  function tick() {
    var d = new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    if ($('clock')) $('clock').textContent = hh + ':' + mm;
    if ($('hello')) {
      var hr = d.getHours();
      var word = hr < 6 ? '夜深了' : hr < 12 ? '早上好' : hr < 18 ? '下午好' : '晚上好';
      $('hello').textContent = word + ' · ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
    }
  }

  /* ---------------- 启动 ---------------- */
  renderEngineButton();
  if ($('engineBtn')) {
    $('engineBtn').addEventListener('click', function (ev) {
      ev.stopPropagation();
      var menu = $('engineMenu');
      if (!menu) return;
      if (menu.hidden) {
        renderEngineMenu();
        menu.hidden = false;
      } else {
        menu.hidden = true;
      }
    });
  }
  document.addEventListener('mousedown', function (ev) {
    var menu = $('engineMenu');
    var btn = $('engineBtn');
    if (!menu || menu.hidden) return;
    if (menu.contains(ev.target) || (btn && btn.contains(ev.target))) return;
    closeEngineMenu();
  });
  $('q').addEventListener('compositionstart', function () { searchComposing = true });
  $('q').addEventListener('compositionend', function () { searchComposing = false });
  $('searchForm').addEventListener('submit', submitSearch);
  $('btnAdd').addEventListener('click', function () { openEditor(null) });
  $('btnBg').addEventListener('click', openBgPanel);
  document.addEventListener('keydown', function (ev) {
    if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'd' || ev.key === 'D')) { ev.preventDefault(); openEditor(null) }
  });
  renderShortcuts();
  renderRecent();
  applyBg();
  tick();
  setInterval(tick, 10000);
  setTimeout(function () { try { $('q').focus() } catch (e) {} }, 60);
  // 调试钩子
  window.__nt = { openEditor: openEditor, openBgPanel: openBgPanel, applyBg: applyBg, list: loadShortcuts, bg: loadBg };
})();
