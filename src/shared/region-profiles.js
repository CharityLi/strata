/**
 * 容器地区环境预设（原生语言 / 时区 / 地理定位）。
 *
 * 设计原则：
 *   - 仅使用 Chromium / Electron 原生会话与 CDP 能力（Accept-Language、Intl/Date 时区、Locale、Geolocation），
 *     不向页面注入可被反作弊识别的 JS 原型篡改补丁；
 *   - 空字符串 '' 表示跟随本机系统默认（兼容所有既有容器，零行为变更）；
 *   - 主进程 ESM、渲染进程 TS/React 与 Node 单测共用同一份真源，避免预设漂移。
 */

export const REGION_PROFILES = Object.freeze([
  Object.freeze({
    id: 'us-west',
    shortLabel: 'US',
    badge: 'US',
    flag: '🇺🇸',
    label: '美国 · 洛杉矶（西岸）',
    defaultName: '美区容器',
    locale: 'en-US',
    acceptLanguages: 'en-US,en',
    timezone: 'America/Los_Angeles',
    geolocation: Object.freeze({ latitude: 34.0522, longitude: -118.2437, accuracy: 100 }),
  }),
  Object.freeze({
    id: 'us-east',
    shortLabel: 'US',
    badge: 'US',
    flag: '🇺🇸',
    label: '美国 · 纽约（东岸）',
    defaultName: '美区容器',
    locale: 'en-US',
    acceptLanguages: 'en-US,en',
    timezone: 'America/New_York',
    geolocation: Object.freeze({ latitude: 40.7128, longitude: -74.006, accuracy: 100 }),
  }),
  Object.freeze({
    id: 'jp',
    shortLabel: 'JP',
    badge: 'JP',
    flag: '🇯🇵',
    label: '日本 · 东京',
    defaultName: '日区容器',
    locale: 'ja-JP',
    acceptLanguages: 'ja-JP,ja,en-US,en',
    timezone: 'Asia/Tokyo',
    geolocation: Object.freeze({ latitude: 35.6762, longitude: 139.6503, accuracy: 100 }),
  }),
  Object.freeze({
    id: 'sg',
    shortLabel: 'SG',
    badge: 'SG',
    flag: '🇸🇬',
    label: '新加坡',
    defaultName: '新加坡容器',
    locale: 'en-SG',
    acceptLanguages: 'en-SG,en-US,en',
    timezone: 'Asia/Singapore',
    geolocation: Object.freeze({ latitude: 1.3521, longitude: 103.8198, accuracy: 100 }),
  }),
  Object.freeze({
    id: 'uk',
    shortLabel: 'UK',
    badge: 'UK',
    flag: '🇬🇧',
    label: '英国 · 伦敦',
    defaultName: '英区容器',
    locale: 'en-GB',
    acceptLanguages: 'en-GB,en',
    timezone: 'Europe/London',
    geolocation: Object.freeze({ latitude: 51.5074, longitude: -0.1278, accuracy: 100 }),
  }),
])

const BY_ID = new Map(REGION_PROFILES.map((p) => [p.id, p]))

const ALIASES = new Map([
  ['us', 'us-west'],
  ['usa', 'us-west'],
  ['us_west', 'us-west'],
  ['us_east', 'us-east'],
  ['jp-tokyo', 'jp'],
  ['sg-sin', 'sg'],
  ['gb', 'uk'],
  ['uk-london', 'uk'],
])

/** 归一化地区预设 ID；非法或空值统一返回 ''（跟随系统）。 */
export function normalizeRegionProfileId(raw) {
  const key = String(raw || '').trim().toLowerCase()
  if (!key || key === 'default' || key === 'system' || key === 'none') return ''
  const resolved = ALIASES.get(key) || key
  return BY_ID.has(resolved) ? resolved : ''
}

/** 按 ID 获取完整预设对象；未设置或无效时返回 null。 */
export function getRegionProfile(raw) {
  const id = normalizeRegionProfileId(raw)
  return id ? BY_ID.get(id) || null : null
}

/** 生成用于 UI 提示的一行摘要（如：en-US · America/Los_Angeles）。 */
export function formatRegionSummary(raw) {
  const p = getRegionProfile(raw)
  if (!p) return ''
  return `${p.label} · ${p.locale} · ${p.timezone}`
}
