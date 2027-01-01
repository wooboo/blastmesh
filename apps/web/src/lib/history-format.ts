import { NO_RECORD, UNSET } from '@/domain/history-timeline'

const HA_STATE_PALETTE = [
  '#2563eb', // blue
  '#16a34a', // green
  '#7c3aed', // violet
  '#0891b2', // cyan
  '#d97706', // amber
  '#db2777', // pink
  '#0d9488', // teal
  '#ea580c', // orange
] as const

export function colorForStateValue(key: string, value: string): string {
  if (value === UNSET || value === NO_RECORD) return 'var(--muted)'
  const lower = value.toLowerCase()
  if (key.includes('error')) return '#dc2626'
  if (lower === 'yes' || lower === 'true' || lower === 'ok' || lower === 'up') {
    return '#16a34a'
  }
  if (lower === 'no' || lower === 'false' || lower === 'down') {
    return '#dc2626'
  }
  if (lower === 'http' || lower === 'https') return '#2563eb'
  if (lower === 'icmp' || lower === 'ping') return '#0891b2'
  if (lower === 'tcp') return '#7c3aed'

  let hash = 0
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  }
  return HA_STATE_PALETTE[hash % HA_STATE_PALETTE.length]!
}

export function formatAxisStamp(ms: number, spanMs: number): string {
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay && spanMs < 24 * 60 * 60 * 1000) {
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: spanMs < 2 * 60 * 60 * 1000 ? '2-digit' : undefined,
    })
  }
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function parseLocalDateTimeInput(val: string): number | null {
  if (!val) return null
  const ms = Date.parse(val)
  return Number.isFinite(ms) ? ms : null
}

export function formatDuration(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ${sec % 60}s`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ${min % 60}m`
  const days = Math.floor(hr / 24)
  return `${days}d ${hr % 24}h`
}
