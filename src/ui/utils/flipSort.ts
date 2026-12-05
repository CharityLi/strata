export const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
export const FLIP_DURATION = 210
export const SETTLE_DURATION = 200
export const DRAG_THRESHOLD_PX = 5

const activeFlipAnims = new WeakMap<Element, Animation>()

export interface LayoutBox {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
  midX: number
  midY: number
}

export interface SettleSpec {
  id: string
  fromLeft: number
  fromTop: number
  fromScale?: number
}

/**
 * 捕获当前屏幕视觉坐标（包含进行中的 FLIP 动画），用于可打断的丝滑重排动画。
 */
export function captureFlipRects(
  root: HTMLElement | null,
  selector: string,
  idAttr: string,
): Map<string, DOMRect> {
  const map = new Map<string, DOMRect>()
  if (!root) return map
  const nodes = root.querySelectorAll<HTMLElement>(selector)
  for (const el of nodes) {
    const id = el.getAttribute(idAttr)
    if (!id) continue
    const r = el.getBoundingClientRect()
    if (r.width > 0.5 || r.height > 0.5) {
      map.set(id, r)
    }
  }
  return map
}

/**
 * 在 React 提交新顺序后的 useLayoutEffect 中调用：
 * 1) 对发生位移的兄弟节点播放 GPU 加速的 translate3d FLIP 让位动画；
 * 2) 对刚松手落位的目标节点播放从浮层落点滑入槽位的 settle 动画。
 */
export function playFlipAnimations(
  root: HTMLElement | null,
  selector: string,
  idAttr: string,
  before: Map<string, DOMRect> | null,
  opts?: {
    skipIds?: Set<string>
    settle?: SettleSpec | null
    duration?: number
  },
): void {
  if (!root) return
  if ((!before || before.size === 0) && !opts?.settle) return
  const duration = opts?.duration ?? FLIP_DURATION
  const nodes = root.querySelectorAll<HTMLElement>(selector)

  for (const el of nodes) {
    const id = el.getAttribute(idAttr)
    if (!id) continue

    const isSettle = !!(opts?.settle && opts.settle.id === id)
    if (!isSettle && opts?.skipIds?.has(id)) continue

    const running = activeFlipAnims.get(el)
    if (running) {
      try { running.cancel() } catch {}
      activeFlipAnims.delete(el)
    }

    const after = el.getBoundingClientRect()
    if (after.width < 0.5 && after.height < 0.5) continue

    if (isSettle && opts?.settle) {
      const dx = opts.settle.fromLeft - after.left
      const dy = opts.settle.fromTop - after.top
      const scale = opts.settle.fromScale ?? 1.028
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(scale - 1) < 0.005) continue
      const prevZ = el.style.zIndex
      el.style.zIndex = '8'
      try {
        const anim = el.animate(
          [
            { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scale})` },
            { transform: 'translate3d(0px, 0px, 0) scale(1)' },
          ],
          { duration: SETTLE_DURATION, easing: FLIP_EASING },
        )
        activeFlipAnims.set(el, anim)
        const cleanup = () => {
          if (activeFlipAnims.get(el) === anim) activeFlipAnims.delete(el)
          el.style.zIndex = prevZ
        }
        anim.onfinish = cleanup
        anim.oncancel = cleanup
      } catch {
        el.style.zIndex = prevZ
      }
      continue
    }

    const prev = before?.get(id)
    if (!prev) continue
    const dx = prev.left - after.left
    const dy = prev.top - after.top
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue

    try {
      const anim = el.animate(
        [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0px, 0px, 0)' },
        ],
        { duration, easing: FLIP_EASING },
      )
      activeFlipAnims.set(el, anim)
      const cleanup = () => {
        if (activeFlipAnims.get(el) === anim) activeFlipAnims.delete(el)
      }
      anim.onfinish = cleanup
      anim.oncancel = cleanup
    } catch {}
  }
}

/**
 * 计算元素在滚动/定位容器内的纯布局几何位置（不受 transform / FLIP 动画影响），
 * 保证命中检测在动画进行中绝对不抖动、不来回振荡。
 */
export function layoutBoxInContainer(el: HTMLElement, container: HTMLElement): LayoutBox {
  let left = 0
  let top = 0
  let cur: HTMLElement | null = el
  let reached = false

  while (cur) {
    if (cur === container) {
      reached = true
      break
    }
    left += cur.offsetLeft
    top += cur.offsetTop
    const next = cur.offsetParent as HTMLElement | null
    if (!next) break
    if (next !== container && !container.contains(next)) break
    cur = next
  }

  if (!reached) {
    const er = el.getBoundingClientRect()
    const cr = container.getBoundingClientRect()
    left = er.left - cr.left + container.scrollLeft
    top = er.top - cr.top + container.scrollTop
  }

  const width = el.offsetWidth
  const height = el.offsetHeight
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    midX: left + width / 2,
    midY: top + height / 2,
  }
}

let clickSuppressTimer: number | null = null
let clickSuppressInstalled = false

function onSuppressedClick(e: MouseEvent) {
  e.stopPropagation()
  e.preventDefault()
  clearClickSuppression()
}

function clearClickSuppression() {
  if (clickSuppressTimer !== null) {
    window.clearTimeout(clickSuppressTimer)
    clickSuppressTimer = null
  }
  if (clickSuppressInstalled) {
    window.removeEventListener('click', onSuppressedClick, true)
    clickSuppressInstalled = false
  }
}

/** 刚完成一次拖拽排序后，拦截随后自动派发的那一次 click，避免误触发点击/切换。 */
export function suppressNextClick(ms = 240): void {
  clearClickSuppression()
  clickSuppressInstalled = true
  window.addEventListener('click', onSuppressedClick, true)
  clickSuppressTimer = window.setTimeout(clearClickSuppression, ms)
}

export function setBodyDragging(active: boolean): void {
  document.body.classList.toggle('is-dragging', active)
}
