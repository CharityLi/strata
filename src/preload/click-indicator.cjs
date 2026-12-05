// 点击指示器 preload：任何点击都在落点画一圈波纹。
// 为什么放在这里而不是 Agent 驱动层：
//   driver 只能给它自己发的点击画光标（cursor.js），页面脚本触发的 el.click()、
//   网页自己的按钮逻辑、用户手动点击，它一概看不见。
//   preload 跑在页面里，能看到全部点击来源，画出来的指示才是"点击一定有反馈"。
// 隔离世界与页面共享 DOM，所以波纹元素对页面可见；样式放在 shadow root 里，不污染站点 CSS。
const { ipcRenderer } = require('electron')

let on = true
try { on = ipcRenderer.sendSync('fxk:click-ripple') !== false } catch (e) { /* 主进程没接就默认开 */ }

if (on) {
  const HOST_ID = '__fxk_click_ripple'
  const TTL = 560
  const CSS = [
    '.w{position:fixed;width:0;height:0;pointer-events:none;will-change:transform,opacity}',
    '.w i{position:absolute;border-radius:9999px;display:block}',
    '.w .f{width:26px;height:26px;left:-13px;top:-13px;background:radial-gradient(circle,rgba(56,189,248,.5),rgba(56,189,248,.14) 62%,transparent 74%);animation:fk-fill .5s ease-out forwards}',
    '.w .r{width:30px;height:30px;left:-15px;top:-15px;border:2px solid rgba(56,189,248,.9);animation:fk-ring .52s cubic-bezier(.2,.7,.3,1) forwards}',
    '@keyframes fk-fill{0%{transform:scale(.4);opacity:.9}100%{transform:scale(1.9);opacity:0}}',
    '@keyframes fk-ring{0%{transform:scale(.25);opacity:.95}70%{opacity:.5}100%{transform:scale(2.4);opacity:0}}',
  ].join('\n')

  let sr = null
  let lastDown = 0
  let lastX = 0
  let lastY = 0

  function ensure() {
    if (sr && sr.host && sr.host.isConnected) return sr
    let host = document.getElementById(HOST_ID)
    if (host && host.shadowRoot) {
      sr = host.shadowRoot
      return sr
    }
    host = document.createElement('div')
    host.id = HOST_ID
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483001'
    sr = host.attachShadow({ mode: 'open' })
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(CSS)
      sr.adoptedStyleSheets = [sheet]
    } catch (e) {
      const st = document.createElement('style')
      st.textContent = CSS
      sr.appendChild(st)
    }
    const parent = document.documentElement || document.body
    if (parent) parent.appendChild(host)
    return sr
  }

  /** el.click() 这类合成事件的 clientX/clientY 是 0，退回元素中心，否则波纹会画到左上角 */
  function point(e) {
    let x = e.clientX
    let y = e.clientY
    if (!x && !y) {
      const t = e.target
      if (t && t.getBoundingClientRect) {
        const r = t.getBoundingClientRect()
        if (r.width || r.height) {
          x = r.left + r.width / 2
          y = r.top + r.height / 2
        }
      }
    }
    return { x, y }
  }

  function paint(x, y) {
    if (!(x > 0) && !(y > 0)) return
    if (x < 0 || y < 0) return
    const root = ensure()
    const w = document.createElement('div')
    w.className = 'w'
    w.style.left = x + 'px'
    w.style.top = y + 'px'
    const f = document.createElement('i')
    f.className = 'f'
    const r = document.createElement('i')
    r.className = 'r'
    w.appendChild(f)
    w.appendChild(r)
    root.appendChild(w)
    setTimeout(() => { try { w.remove() } catch (e) { /* 页面已跳转 */ } }, TTL)
  }

  window.addEventListener('pointerdown', (e) => {
    if (e.button) return
    const p = point(e)
    lastDown = Date.now()
    lastX = p.x
    lastY = p.y
    paint(p.x, p.y)
  }, true)

  window.addEventListener('click', (e) => {
    const p = point(e)
    // pointerdown 已经画过同一处的，不再叠一层
    if (Date.now() - lastDown < 380 && Math.abs(p.x - lastX) < 6 && Math.abs(p.y - lastY) < 6) return
    paint(p.x, p.y)
  }, true)
}
