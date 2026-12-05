import React, { useEffect, useMemo, useState } from 'react'
import { Globe } from 'lucide-react'

interface FavIconProps {
  url?: string
  favicon?: string
  hostIcons?: Record<string, string>
  size?: number
}

function hostOf (url?: string): string {
  try { return new URL(url || '').hostname.toLowerCase() } catch { return '' }
}

function originFaviconOf (url?: string): string {
  try {
    const u = new URL(url || '')
    if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.origin}/favicon.ico`
  } catch {}
  return ''
}

export const FavIcon: React.FC<FavIconProps> = ({ url, favicon, hostIcons, size = 14 }) => {
  const candidates = useMemo(() => {
    const list: string[] = []
    const push = (v?: string) => {
      if (v && !list.includes(v)) list.push(v)
    }
    push(favicon)
    const h = hostOf(url)
    if (h && hostIcons?.[h]) push(hostIcons[h])
    push(originFaviconOf(url))
    return list
  }, [url, favicon, hostIcons])

  const [idx, setIdx] = useState(0)
  useEffect(() => { setIdx(0) }, [candidates.join('|')])

  const src = candidates[idx]
  if (src) {
    return (
      <img
        src={src}
        alt=""
        style={{ width: size, height: size, borderRadius: 3, objectFit: 'contain', flex: 'none', display: 'block' }}
        onLoad={(e) => { if (e.currentTarget.naturalWidth === 0) setIdx((i) => i + 1) }}
        onError={() => setIdx((i) => i + 1)}
      />
    )
  }

  const letter = (hostOf(url).replace(/^www\./, '')[0] || '').toUpperCase()
  if (letter) {
    return (
      <span className="fav-letter-ico" style={{ width: size, height: size, fontSize: Math.max(9, size - 4) }}>
        {letter}
      </span>
    )
  }
  return <Globe size={size} strokeWidth={1.6} style={{ flex: 'none', color: 'var(--text-tertiary)' }} />
}
