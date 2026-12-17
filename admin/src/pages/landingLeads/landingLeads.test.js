import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LEAD_STATUSES, statusMeta, emiFrequencyLabel, SUMMARY_CARDS, money, tenureLabel,
  leadQuery, dateRangeError, summaryAfterStatusChange, formatBytes,
  recipientErrors, notificationSettingsChanged, normaliseRecipient, MAX_NOTIFICATION_RECIPIENTS
} from './landingLeads.js'

test('the five statuses match the server, in workflow order', () => {
  assert.deepEqual(LEAD_STATUSES.map((s) => s.value), ['new', 'contacted', 'interested', 'not_interested', 'converted'])
  assert.equal(statusMeta('not_interested').label, 'Not Interested')
  assert.equal(statusMeta('weird').label, 'weird')
})

test('summary cards are Total, New, Contacted, Interested, Converted', () => {
  assert.deepEqual(SUMMARY_CARDS.map((c) => c.key), ['total', 'new', 'contacted', 'interested', 'converted'])
})

test('labels and formatting', () => {
  assert.equal(emiFrequencyLabel('bi_weekly'), 'Bi-Weekly')
  assert.equal(money(150000), '₹1,50,000')
  assert.equal(money(undefined), '—')
  assert.equal(tenureLabel(6), '6 months')
  assert.equal(formatBytes(2048), '2 KB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB')
})

test('the query omits empty filters and converts the page to 1-based', () => {
  assert.deepEqual(leadQuery({ search: '  ', status: '', from: '', to: '' }, { page: 0, pageSize: 20 }), { page: 1, limit: 20 })
  assert.deepEqual(
    leadQuery({ search: ' Sunita ', status: 'new', from: '2026-12-01', to: '2026-12-11' }, { page: 2, pageSize: 50 }),
    { search: 'Sunita', status: 'new', from: '2026-12-01', to: '2026-12-11', page: 3, limit: 50 }
  )
  assert.deepEqual(leadQuery({ from: '01/12/2026' }), {})
})

test('a reversed date range is reported before asking the server', () => {
  assert.match(dateRangeError('2026-12-11', '2026-12-01'), /on or after/)
  assert.equal(dateRangeError('2026-12-01', '2026-12-11'), '')
  assert.equal(dateRangeError('', '2026-12-11'), '')
})

test('a status change moves one lead between summary counts', () => {
  const s = { total: 3, new: 2, contacted: 1, interested: 0, not_interested: 0, converted: 0 }
  assert.deepEqual(summaryAfterStatusChange(s, 'new', 'converted'), { ...s, new: 1, converted: 1 })
  assert.equal(summaryAfterStatusChange(s, 'new', 'new'), s)
  assert.equal(summaryAfterStatusChange(null, 'new', 'contacted'), null)
})

// ── Email notifications ──────────────────────────────────────────────────────

test('recipient rows: valid, invalid, empty and repeated addresses', () => {
  const r = recipientErrors(['ops@surjitfinance.com', 'not-an-email', '', 'OPS@surjitfinance.com ', 'a@b'], false)
  assert.deepEqual(r.rows, ['', 'Enter a valid email address', 'Enter an email address or remove this row', 'This address is already listed', 'Enter a valid email address'])
  assert.equal(r.valid, false)
  assert.equal(recipientErrors(['ops@surjitfinance.com', 'sales@surjitfinance.com'], true).valid, true)
})

test('turning notifications on needs a recipient; at most ten recipients', () => {
  assert.match(recipientErrors([], true).form, /at least one recipient/)
  assert.equal(recipientErrors([], false).valid, true)
  const eleven = Array.from({ length: MAX_NOTIFICATION_RECIPIENTS + 1 }, (_, i) => `r${i}@x.example`)
  assert.match(recipientErrors(eleven, false).form, /at most 10/)
})

test('unsaved changes are detected the way the server will store them', () => {
  const saved = { enabled: true, recipients: ['ops@surjitfinance.com'] }
  assert.equal(notificationSettingsChanged(saved, { enabled: true, recipients: [' OPS@SurjitFinance.com'] }), false)
  assert.equal(notificationSettingsChanged(saved, { enabled: false, recipients: ['ops@surjitfinance.com'] }), true)
  assert.equal(notificationSettingsChanged(saved, { enabled: true, recipients: ['ops@surjitfinance.com', 'b@x.example'] }), true)
  assert.equal(notificationSettingsChanged(saved, { enabled: true, recipients: ['other@surjitfinance.com'] }), true)
  assert.equal(notificationSettingsChanged(null, { enabled: false, recipients: [] }), true)
  assert.equal(normaliseRecipient('  A@B.Example '), 'a@b.example')
})
