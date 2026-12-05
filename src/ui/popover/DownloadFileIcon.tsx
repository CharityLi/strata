import React, { useEffect, useState } from 'react'
import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Package,
  Presentation,
} from 'lucide-react'
import type { DownloadItem } from '../types/fxk'

export type FileKind =
  | 'word'
  | 'excel'
  | 'pdf'
  | 'ppt'
  | 'image'
  | 'installer'
  | 'archive'
  | 'video'
  | 'audio'
  | 'code'
  | 'other'

export interface FileVisual {
  kind: FileKind
  ext: string
  badge: string
  color: string
  bg: string
  border: string
  isImage: boolean
  previewable: boolean
}

const WORD_EXTS = new Set(['doc', 'docx', 'rtf', 'wps', 'odt'])
const EXCEL_EXTS = new Set(['xlsx', 'xls', 'xlsm', 'xlsb', 'csv', 'numbers', 'ods'])
const PDF_EXTS = new Set(['pdf'])
const PPT_EXTS = new Set(['ppt', 'pptx', 'key', 'odp'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'heic', 'ico', 'avif', 'tif', 'tiff'])
const INSTALLER_EXTS = new Set(['dmg', 'pkg', 'app', 'exe', 'msi', 'deb', 'rpm', 'apk'])
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'])
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', 'flv', 'm4v'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'])
const CODE_EXTS = new Set([
  'json', 'md', 'txt', 'js', 'ts', 'tsx', 'jsx', 'py', 'groovy', 'apl',
  'xml', 'yaml', 'yml', 'html', 'htm', 'css', 'sql', 'log', 'sh', 'ini', 'conf',
])

export function extractExt (filename?: string): string {
  const name = String(filename || '').trim()
  const idx = name.lastIndexOf('.')
  if (idx <= 0 || idx === name.length - 1) return ''
  return name.slice(idx + 1).toLowerCase()
}

export function getFileVisual (filename?: string): FileVisual {
  const ext = extractExt(filename)
  if (WORD_EXTS.has(ext)) {
    return {
      kind: 'word',
      ext,
      badge: ext === 'docx' ? 'DOCX' : 'DOC',
      color: '#2563EB',
      bg: 'rgba(37, 99, 235, 0.10)',
      border: 'rgba(37, 99, 235, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (EXCEL_EXTS.has(ext)) {
    return {
      kind: 'excel',
      ext,
      badge: ext === 'csv' ? 'CSV' : ext === 'xls' ? 'XLS' : 'XLSX',
      color: '#15803D',
      bg: 'rgba(21, 128, 61, 0.10)',
      border: 'rgba(21, 128, 61, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (PDF_EXTS.has(ext)) {
    return {
      kind: 'pdf',
      ext,
      badge: 'PDF',
      color: '#DC2626',
      bg: 'rgba(220, 38, 38, 0.10)',
      border: 'rgba(220, 38, 38, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (PPT_EXTS.has(ext)) {
    return {
      kind: 'ppt',
      ext,
      badge: ext === 'pptx' ? 'PPTX' : 'PPT',
      color: '#EA580C',
      bg: 'rgba(234, 88, 12, 0.10)',
      border: 'rgba(234, 88, 12, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (IMAGE_EXTS.has(ext)) {
    return {
      kind: 'image',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#7C3AED',
      bg: 'rgba(124, 58, 237, 0.10)',
      border: 'rgba(124, 58, 237, 0.22)',
      isImage: true,
      previewable: true,
    }
  }
  if (INSTALLER_EXTS.has(ext)) {
    return {
      kind: 'installer',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#4F46E5',
      bg: 'rgba(79, 70, 229, 0.10)',
      border: 'rgba(79, 70, 229, 0.22)',
      isImage: false,
      previewable: false,
    }
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return {
      kind: 'archive',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#B45309',
      bg: 'rgba(180, 83, 9, 0.10)',
      border: 'rgba(180, 83, 9, 0.22)',
      isImage: false,
      previewable: false,
    }
  }
  if (VIDEO_EXTS.has(ext)) {
    return {
      kind: 'video',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#E11D48',
      bg: 'rgba(225, 29, 72, 0.10)',
      border: 'rgba(225, 29, 72, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (AUDIO_EXTS.has(ext)) {
    return {
      kind: 'audio',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#C026D3',
      bg: 'rgba(192, 38, 211, 0.10)',
      border: 'rgba(192, 38, 211, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  if (CODE_EXTS.has(ext)) {
    return {
      kind: 'code',
      ext,
      badge: ext.toUpperCase().slice(0, 4),
      color: '#0284C7',
      bg: 'rgba(2, 132, 199, 0.10)',
      border: 'rgba(2, 132, 199, 0.22)',
      isImage: false,
      previewable: true,
    }
  }
  return {
    kind: 'other',
    ext,
    badge: ext ? ext.toUpperCase().slice(0, 4) : '',
    color: '#64748B',
    bg: 'rgba(100, 116, 139, 0.10)',
    border: 'rgba(100, 116, 139, 0.20)',
    isImage: false,
    previewable: false,
  }
}

export function isPreviewableFile (filename?: string): boolean {
  return getFileVisual(filename).previewable
}

// 缩略图内存缓存（按 id:savePath 缓存，避免列表刷新时闪烁）
const thumbCache = new Map<string, string | null>()

interface DownloadFileIconProps {
  item: DownloadItem
  isStalled?: boolean
  onPreview?: () => void
}

function KindGlyph ({ kind, color }: { kind: FileKind; color: string }) {
  const props = { size: 15, strokeWidth: 1.8, style: { color } }
  switch (kind) {
    case 'word':
      return <FileText {...props} />
    case 'excel':
      return <FileSpreadsheet {...props} />
    case 'pdf':
      return <FileText {...props} />
    case 'ppt':
      return <Presentation {...props} />
    case 'image':
      return <FileImage {...props} />
    case 'installer':
      return <Package {...props} />
    case 'archive':
      return <FileArchive {...props} />
    case 'video':
      return <FileVideo {...props} />
    case 'audio':
      return <FileAudio {...props} />
    case 'code':
      return <FileCode2 {...props} />
    default:
      return <File {...props} />
  }
}

export const DownloadFileIcon: React.FC<DownloadFileIconProps> = ({ item, isStalled, onPreview }) => {
  const visual = getFileVisual(item.filename)
  const deleted = item.state === 'completed' && item.exists === false
  const canLoadThumb = visual.isImage && item.state === 'completed' && !deleted
  const cacheKey = `${item.id}:${item.savePath || ''}`

  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    canLoadThumb && thumbCache.has(cacheKey) ? (thumbCache.get(cacheKey) ?? null) : null,
  )

  useEffect(() => {
    if (!canLoadThumb) {
      setThumbUrl(null)
      return
    }
    if (thumbCache.has(cacheKey)) {
      setThumbUrl(thumbCache.get(cacheKey) ?? null)
      return
    }
    let cancelled = false
    void window.fxk.downloadThumb?.(item.id).then((res) => {
      if (cancelled) return
      const url = res?.ok && res.dataUrl ? res.dataUrl : null
      thumbCache.set(cacheKey, url)
      setThumbUrl(url)
    }).catch(() => {
      if (!cancelled) setThumbUrl(null)
    })
    return () => { cancelled = true }
  }, [canLoadThumb, cacheKey, item.id])

  const clickable = !!(onPreview && visual.previewable && item.state === 'completed' && !deleted)

  const boxStyle: React.CSSProperties = {
    width: 32,
    height: 32,
    borderRadius: 7,
    flex: 'none',
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    background: deleted
      ? 'rgba(148, 163, 184, 0.12)'
      : isStalled
        ? 'rgba(220, 38, 38, 0.10)'
        : visual.bg,
    border: `1px solid ${deleted ? 'rgba(148, 163, 184, 0.25)' : isStalled ? 'rgba(220, 38, 38, 0.28)' : visual.border}`,
    opacity: deleted ? 0.55 : 1,
    cursor: clickable ? 'pointer' : undefined,
    marginTop: 1,
  }

  const handleClick = (e: React.MouseEvent) => {
    if (!clickable) return
    e.stopPropagation()
    onPreview?.()
  }

  if (thumbUrl) {
    return (
      <div
        style={boxStyle}
        title="点击预览图片"
        onClick={handleClick}
      >
        <img
          src={thumbUrl}
          alt={item.filename}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </div>
    )
  }

  const glyphColor = deleted ? 'var(--text-tertiary)' : isStalled ? 'var(--danger)' : visual.color

  return (
    <div
      style={boxStyle}
      title={clickable ? '点击快速预览' : undefined}
      onClick={handleClick}
    >
      <KindGlyph kind={visual.kind} color={glyphColor} />
      {visual.badge && (
        <span
          style={{
            fontSize: 7.5,
            fontWeight: 700,
            lineHeight: 1,
            letterSpacing: '-0.02em',
            marginTop: 2,
            color: glyphColor,
            userSelect: 'none',
          }}
        >
          {visual.badge}
        </span>
      )}
    </div>
  )
}
