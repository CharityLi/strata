import { webContents } from 'electron'

/**
 * 页签切到后台时的音频处理：静音 + 暂停（记位置），切回来从原位置播放并渐入。
 *
 * 2026-11-21 鱼仔：「抖音这种就是在后台就静音暂停，点开就恢复，同时该功能需要保留开关」。
 * 原来这里只做音量 ducking（压到 0 但保持播放），因为 2026-11-19 踩过两个坑：
 *  ① setAudioMuted(true) 直接关输出流，取消静音的瞬间缓冲一次性放出来 → 爆音；
 *  ② el.pause()/el.play() 会让抖音的 MediaSource + WebAudio 重建解码器，重建期间采样不连续 = 电音。
 * 那两条结论仍然成立，所以现在的顺序是刻意设计的：
 *   - 切走：**先** setAudioMuted(true) 立刻压住声音（跨域 iframe 里的播放器抓不到，只能靠整页静音），
 *     **再**在页面里把音量 90ms 渐到 0 后 pause（不直接 pause，避免截断采样出「咔」声）；
 *   - 切回：**先**解静音（此时元素仍处于暂停状态，不会出声），**再** play 并把音量从 0 渐入 260ms。
 *     渐入用 setInterval 而不是 rAF —— 后台页面的 rAF 被节流不跑，旧实现因此把音量停在 0。
 *   - 元素已经销毁 / 页签被冻结后重载：按 currentSrc 匹配不到就静默跳过，绝不抛错打断切页签。
 *
 * 关掉设置项 mediaPauseOnHide 时退回老行为：只静音，不碰播放状态（页面继续在后台播，只是听不见）。
 */

/** 页面内共用的音量渐变器（setInterval，后台也跑；同一元素重复调用会先清掉上一条） */
const RAMP = `function fxkRampTo(el, target, ms) {
  try { if (el.__fxkRamp) clearInterval(el.__fxkRamp) } catch (e) {}
  var from = typeof el.volume === 'number' ? el.volume : 1
  var t0 = Date.now()
  var id = setInterval(function () {
    var k = Math.min(1, (Date.now() - t0) / ms)
    try { el.volume = from + (target - from) * k } catch (e) {}
    if (k >= 1) { clearInterval(id); try { el.volume = target } catch (e) {} }
  }, 16)
  try { el.__fxkRamp = id } catch (e) {}
}`

/**
 * 在页面里收集所有 media 元素（连同一层同源 iframe，最多挖两层）。
 * 跨域 iframe 会抛 SecurityError，直接跳过——那部分只能靠 wc.setAudioMuted 兜底。
 */
const COLLECT = `function fxkParkDocs() {
  var docs = [document]
  try {
    var walk = function (d, depth) {
      if (depth > 2) return
      var frames = []
      try { frames = Array.prototype.slice.call(d.querySelectorAll('iframe')) } catch (e) { frames = [] }
      for (var i = 0; i < frames.length; i++) {
        try {
          var cd = frames[i].contentDocument
          if (cd) { docs.push(cd); walk(cd, depth + 1) }
        } catch (e) {}
      }
    }
    walk(document, 0)
  } catch (e) {}
  return docs
}`

/** 切到后台：记录在播的媒体并暂停。返回挂起的条数（0 = 页面里没有正在播的东西）。 */
const PARK = `(() => {
  ${RAMP}
  ${COLLECT}
  const st = (window.__fxkPark = window.__fxkPark || { list: [] })
  st.list = []
  const docs = fxkParkDocs()
  let n = 0
  for (const d of docs) {
    let els = []
    try { els = Array.prototype.slice.call(d.querySelectorAll('video,audio')) } catch (e) { els = [] }
    for (const el of els) {
      try {
        if (!el || el.ended || el.paused) continue
        st.list.push({
          src: String(el.currentSrc || el.src || ''),
          t: Number(el.currentTime) || 0,
          v: typeof el.volume === 'number' ? el.volume : 1,
        })
        // 先渐到 0 再 pause：直接 pause 会切断正在输出的采样，听起来是「咔」一声
        fxkRampTo(el, 0, 90)
        const pauseIt = function () { try { el.pause() } catch (e) {} }
        setTimeout(pauseIt, 100)
        n++
      } catch (e) {}
    }
  }
  return n
})()`

/** 切回前台：按 currentSrc 找回元素，恢复播放位置与音量（渐入）。 */
const UNPARK = `(() => {
  ${RAMP}
  ${COLLECT}
  const st = window.__fxkPark
  if (!st || !st.list || !st.list.length) return 0
  const list = st.list
  st.list = []
  const docs = fxkParkDocs()
  const pool = []
  for (const d of docs) {
    try {
      const els = Array.prototype.slice.call(d.querySelectorAll('video,audio'))
      for (const el of els) pool.push(el)
    } catch (e) {}
  }
  const used = new Set()
  let n = 0
  for (const it of list) {
    let el = null
    try {
      if (it.src) {
        el = pool.find(function (x) {
          return !used.has(x) && String(x.currentSrc || x.src || '') === it.src
        }) || null
      }
      if (!el) el = pool.find(function (x) { return !used.has(x) && x.paused }) || null
    } catch (e) { el = null }
    if (!el) continue   // 元素已销毁 / 页面换过内容：静默跳过
    used.add(el)
    n++
    try {
      // 暂停期间 currentTime 本来就停着；只有页面重新拉流/换 src 时才需要回填
      const dur = Number(el.duration) || 0
      if (it.t > 0.2 && dur > it.t && Math.abs((Number(el.currentTime) || 0) - it.t) > 0.5) el.currentTime = it.t
    } catch (e) {}
    try { el.volume = 0 } catch (e) {}
    const start = function () {
      try { el.volume = 0 } catch (e) {}
      try {
        const p = el.play()
        if (p && p.catch) p.catch(function () {})   // 自动播放策略被拒：保持暂停，不抛
      } catch (e) {}
      fxkRampTo(el, it.v, 260)
    }
    try {
      if (el.paused) {
        // 后台被冻结过：元素真的停了，缓冲不够时立刻 play 会出电音，等 canplay 更稳
        if (el.readyState >= 3) start()
        else {
          const on = function () { try { el.removeEventListener('canplay', on) } catch (e) {}; start() }
          el.addEventListener('canplay', on)
          setTimeout(on, 1500)
        }
      } else {
        fxkRampTo(el, it.v, 260)
      }
    } catch (e) {}
  }
  return n
})()`

/**
 * 页签进入/离开后台。
 * @param {object} manager ContainerManager（用 tabWc 查 webContents）
 * @param {string} tabId
 * @param {boolean} parked true = 刚切到后台
 */
export function setTabParked(manager, tabId, parked) {
  const id = manager?.tabWc?.get(tabId)
  if (!id) return false
  let wc = null
  try { wc = webContents.fromId(id) } catch {}
  if (!wc || wc.isDestroyed()) return false
  const pauseOnHide = manager.readSettings?.().mediaPauseOnHide !== false
  const run = (script) => {
    try { return wc.executeJavaScript(script, true) } catch { return Promise.resolve(0) }
  }
  if (!pauseOnHide) {
    // 开关关掉：只静音、不碰播放状态（老行为：页面继续在后台播，只是听不见）
    try { wc.setAudioMuted(!!parked) } catch {}
    return true
  }
  if (parked) {
    // 先立刻静音兜底（跨域 iframe 里的播放器抓不到，只能整页静音压住），再进页面暂停
    try { wc.setAudioMuted(true) } catch {}
    run(PARK).catch(() => {})
  } else {
    // 先解静音（此时元素仍暂停，不会出声），再 play 并渐入
    try { wc.setAudioMuted(false) } catch {}
    run(UNPARK).catch(() => {})
  }
  return true
}
