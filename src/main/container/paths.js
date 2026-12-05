import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 内置起始页（快捷入口网格 + 最近关闭）。仅作内部兜底页，新页签默认已改走 START_PAGE_URL。 */
export const NEWTAB_URL = pathToFileURL(path.join(__dirname, '../../renderer/newtab.html')).href

/**
 * 默认起始页（2026-12-02 鱼仔定：起始页整体替换为 limestart）。
 * 新页签、⌘T、分组内「新建空白页签」、新容器、关光页签后的兜底页统一用它。
 */
export const START_PAGE_URL = 'https://www.limestart.cn/'

/**
 * 判断一个地址是不是「空白新页签」的输入：空串、内置起始页（含旧版 ?recent= 尾巴）、
 * about:newtab、about:blank，以及 limestart 本身。统一收口，避免各处各写一份判断。
 */
export function isBlankTabUrl(url) {
  const u = String(url || '').trim()
  if (!u) return true
  if (u === START_PAGE_URL) return true
  if (u === NEWTAB_URL || u.startsWith(NEWTAB_URL + '?')) return true
  // 历史包路径（/Applications/Fx Browser.app/…、旧 FXK MultiContainer.app/…）里的内置起始页也算空白页，
  // 否则老数据里这些 file:// 地址会一直指着已经不存在的应用目录。
  if (/^file:\/\/.*\/renderer\/newtab\.html(?:\?|$)/i.test(u)) return true
  return u === 'about:newtab' || u === 'about:blank'
}

/** 新页签/兜底页最终打开的地址：空白输入一律落到固定的 limestart 起始页，其余原样返回。 */
export function resolveStartPageUrl(url) {
  const u = String(url || '').trim()
  return isBlankTabUrl(u) ? START_PAGE_URL : u
}
