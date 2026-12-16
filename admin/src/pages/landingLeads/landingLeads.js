// Landing Page Leads: labels, colours and the small pure helpers the page
// uses, kept here so they can be tested without a browser.

export const LEAD_STATUSES = [
  { value: 'new', label: 'New', color: 'info' },
  { value: 'contacted', label: 'Contacted', color: 'warning' },
  { value: 'interested', label: 'Interested', color: 'secondary' },
  { value: 'not_interested', label: 'Not Interested', color: 'default' },
  { value: 'converted', label: 'Converted', color: 'success' }
]

const STATUS_BY_VALUE = new Map(LEAD_STATUSES.map((s) => [s.value, s]))

export const statusMeta = (value) => STATUS_BY_VALUE.get(value) || { value, label: value || 'Unknown', color: 'default' }

export const EMI_FREQUENCY_LABELS = { daily: 'Daily', weekly: 'Weekly', bi_weekly: 'Bi-Weekly' }
export const emiFrequencyLabel = (v) => EMI_FREQUENCY_LABELS[v] || v || '—'

// The five summary cards, in order.
export const SUMMARY_CARDS = [
  { key: 'total', label: 'Total Leads' },
  { key: 'new', label: 'New Leads' },
  { key: 'contacted', label: 'Contacted Leads' },
  { key: 'interested', label: 'Interested Leads' },
  { key: 'converted', label: 'Converted Leads' }
]

export const money = (n) => (typeof n === 'number' && Number.isFinite(n) ? `₹${n.toLocaleString('en-IN')}` : '—')

export const tenureLabel = (m) => (m ? `${m} month${m === 1 ? '' : 's'}` : '—')

export const formatDateTime = (d) => (d
  ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '—')

export const formatDate = (d) => (d
  ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
  : '—')

export const formatBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

// The list/export query for the current filters: empty values left out, the
// page made 1-based for the API.
export const leadQuery = ({ search, status, from, to }, pagination) => {
  const q = {}
  const s = String(search || '').trim()
  if (s) q.search = s
  if (status) q.status = status
  if (from && DAY_RE.test(from)) q.from = from
  if (to && DAY_RE.test(to)) q.to = to
  if (pagination) {
    q.page = pagination.page + 1
    q.limit = pagination.pageSize
  }
  return q
}

// A user-facing message for a date range the API would refuse.
export const dateRangeError = (from, to) => (from && to && from > to ? 'The "To" date must be on or after the "From" date.' : '')

// A summary updated for one status change, without refetching.
export const summaryAfterStatusChange = (summary, from, to) => {
  if (!summary || from === to) return summary
  const next = { ...summary }
  if (typeof next[from] === 'number') next[from] = Math.max(0, next[from] - 1)
  if (typeof next[to] === 'number') next[to] += 1
  return next
}

// Downloads a Blob the browser already holds.
export const saveBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60 * 1000)
}
