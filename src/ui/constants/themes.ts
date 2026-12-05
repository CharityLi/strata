export interface ThemePreset {
  id: string
  name: string
  swatch: string
  accent: string
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'edge', name: '海盐雾蓝', swatch: '#dbe6ec', accent: '#0f6cbd' },
  { id: 'blue', name: '雾蓝', swatch: '#e1ebfa', accent: '#2563eb' },
  { id: 'cloud', name: '云白', swatch: '#eef1f5', accent: '#3b6fd4' },
  { id: 'cyan', name: '海盐青', swatch: '#dceff2', accent: '#1d8796' },
  { id: 'emerald', name: '薄荷', swatch: '#ddf2ea', accent: '#108a5f' },
  { id: 'sage', name: '灰绿', swatch: '#e3efe3', accent: '#4c7f5a' },
  { id: 'violet', name: '薰衣草', swatch: '#eae6fa', accent: '#7058cc' },
  { id: 'rose', name: '樱粉', swatch: '#f7e4eb', accent: '#c9527c' },
  { id: 'mauve', name: '藕荷', swatch: '#f1e4ef', accent: '#8f5f8d' },
  { id: 'amber', name: '奶油', swatch: '#f6ebd8', accent: '#b87a28' },
  { id: 'sand', name: '浅褐', swatch: '#f0e7de', accent: '#9a7459' },
  { id: 'graphite', name: '石墨', swatch: '#e4e8ee', accent: '#4f6075' },
]

export const CONTAINER_COLORS = [
  { name: '蓝', value: '#3b82f6' },
  { name: '紫', value: '#8b5cf6' },
  { name: '粉', value: '#ec4899' },
  { name: '橙', value: '#f59e0b' },
  { name: '青', value: '#06b6d4' },
  { name: '红', value: '#ef4444' },
  { name: '青绿', value: '#14b8a6' },
  { name: '亮紫', value: '#a855f7' },
]

export const GROUP_COLORS = [
  { name: '蓝', value: '#3b82f6' },
  { name: '紫', value: '#8b5cf6' },
  { name: '粉', value: '#ec4899' },
  { name: '橙', value: '#f59e0b' },
  { name: '青', value: '#06b6d4' },
  { name: '红', value: '#ef4444' },
]

const FALLBACK_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444']

export function containerColorOf (c?: { id?: string; color?: string } | null): string {
  if (!c) return FALLBACK_COLORS[0]
  if (c.color) return c.color
  let h = 0
  const id = c.id || ''
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length]
}

/** 按色块相对亮度自动决定分组文字用深墨色还是纯白色，保证对比度 */
export function inkForBg (hex?: string): string {
  const s = String(hex || '').replace('#', '')
  if (s.length !== 6) return '#ffffff'
  const r = parseInt(s.slice(0, 2), 16)
  const g = parseInt(s.slice(2, 4), 16)
  const b = parseInt(s.slice(4, 6), 16)
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luma > 0.62 ? '#111827' : '#ffffff'
}

export function applyThemeToDoc (mode: 'light' | 'dark', accent: string) {
  const root = document.documentElement
  root.dataset.mode = mode === 'dark' ? 'dark' : 'light'
  root.dataset.accent = accent || 'edge'
}

export {
  looksLikeUrl,
  normalizeInputUrl,
  displayUrl,
  isInternalErrorUrl,
  isInternalNewtabUrl,
  extractErrorTargetUrl,
} from '../../shared/url-input.js'

const LEADING_BADGE_RE = /^(?:\s*[(\[（【]\s*\d+\+?\s*[)\]）】]\s*)+/

export function cleanTabTitle (raw?: string, stripBadge = false): string {
  const s = String(raw || '').trim()
  if (!s || !stripBadge) return s
  const stripped = s.replace(LEADING_BADGE_RE, '').trim()
  return stripped || s
}

export function isGenericFxTitle (raw?: string): boolean {
  const clean = String(raw || '').replace(LEADING_BADGE_RE, '').trim()
  return !clean || /^(?:纷享销客|纷享|fxiaoke)$/i.test(clean)
}

export function formatBytes (n?: number): string {
  if (!n || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}
