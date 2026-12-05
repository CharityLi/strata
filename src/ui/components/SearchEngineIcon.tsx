import React, { useEffect, useMemo, useState } from 'react'
import {
  engineColorFor,
  engineIconCandidates,
  engineShortFor,
  type SearchEngineItem,
} from '../../shared/search-engines.js'

interface SearchEngineIconProps {
  engine: Pick<SearchEngineItem, 'id' | 'label' | 'short' | 'color' | 'icon' | 'icons' | 'urlTemplate'>
  size?: number
}

/**
 * 搜索引擎真实网站图标组件：
 * 优先按候选顺序加载站点真实 favicon（不加色块底），仅在离线/全部候选加载失败时回退彩色首字徽标。
 */
export const SearchEngineIcon: React.FC<SearchEngineIconProps> = ({ engine, size = 16 }) => {
  const candidates = useMemo(
    () => engineIconCandidates(engine as SearchEngineItem),
    [engine.id, engine.icon, engine.urlTemplate, engine.icons?.join('|')],
  )
  const [idx, setIdx] = useState(0)

  useEffect(() => {
    setIdx(0)
  }, [candidates.join('|')])

  const src = candidates[idx]
  if (src) {
    return (
      <img
        src={src}
        alt={engine.label}
        referrerPolicy="no-referrer"
        draggable={false}
        style={{
          width: size,
          height: size,
          borderRadius: Math.max(3, Math.round(size * 0.22)),
          objectFit: 'contain',
          display: 'block',
          flex: 'none',
        }}
        onLoad={(e) => {
          if (e.currentTarget.naturalWidth === 0) setIdx((i) => i + 1)
        }}
        onError={() => setIdx((i) => i + 1)}
      />
    )
  }

  const short = engine.short || engineShortFor(engine.label)
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.26)),
        background: engine.color || engineColorFor(engine.label),
        color: '#fff',
        fontSize: short.length > 1 ? Math.max(8.5, Math.round(size * 0.5)) : Math.max(9.5, Math.round(size * 0.62)),
        fontWeight: 700,
        lineHeight: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        letterSpacing: '-0.02em',
        flex: 'none',
      }}
    >
      {short}
    </span>
  )
}
