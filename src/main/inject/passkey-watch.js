// 通行证（WebAuthn）主世界监测：preload 跑在 contextIsolation 的隔离世界，
// 改不到页面世界的 navigator.credentials，所以必须由主进程 executeJavaScript 注入到主世界。
// 只做一件事：把 WebAuthn 的结局写到 document.documentElement.dataset.fxkPk，
// 由 preload（隔离世界能读 DOM）轮询后 sendToHost 上报壳层。
// 2026-11-05 鱼仔 m18006：Apple ID「通过通行密钥登录」点了永远转圈，需要给替代方案。
(() => {
  try {
    if (window.__fxkPkWatching) return
    const c = navigator.credentials
    if (!c || typeof c.get !== 'function') return
    window.__fxkPkWatching = true
    const root = document.documentElement
    const mark = (v) => {
      try { root.dataset.fxkPk = v; root.dataset.fxkPkAt = String(Date.now()) } catch {}
    }
    // conditional（条件式自动填充）请求本来就长期挂起等用户选择，不算「点了没反应」
    const isConditional = (opt) => !!(opt && (opt.mediation === 'conditional' || (opt.publicKey && opt.publicKey.mediation === 'conditional')))
    const wrap = (kind, orig) => function (opt) {
      if (isConditional(opt)) { try { return orig.call(c, opt) } catch (e) { throw e } }
      let p
      try { p = orig.call(c, opt) } catch (e) { mark('fail:' + ((e && e.name) || 'Error')); throw e }
      if (!p || typeof p.then !== 'function') return p
      let settled = false
      const timer = setTimeout(() => { if (!settled) mark('hang:' + kind) }, 1500)
      p.then(
        (v) => { settled = true; clearTimeout(timer); mark('ok:' + kind); return v },
        (e) => { settled = true; clearTimeout(timer); mark('fail:' + ((e && e.name) || 'Error')) }
      )
      return p
    }
    c.get = wrap('get', c.get)
    if (typeof c.create === 'function') c.create = wrap('create', c.create)
    mark('ready')
  } catch (e) {}
})()
