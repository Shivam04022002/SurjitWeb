import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Box, Button, Card, CardContent, Chip, CircularProgress, Container, IconButton, InputAdornment,
  MenuItem, Stack, TextField, Tooltip, Typography
} from '@mui/material'
import { DataGrid } from '@mui/x-data-grid'
import { Search, Visibility, FileDownload, Refresh, MailOutline } from '@mui/icons-material'
import { landingLeadService } from '../../services/landingLead.service'
import { usePermissions } from '../../hooks/usePermissions'
import Toast from '../../components/Toast'
import LeadDetailDialog from './LeadDetailDialog'
import NotificationSettingsDialog from './NotificationSettingsDialog'
import {
  LEAD_STATUSES, SUMMARY_CARDS, statusMeta, emiFrequencyLabel, money, tenureLabel, formatDateTime,
  leadQuery, dateRangeError, summaryAfterStatusChange, saveBlob
} from './landingLeads'

const EMPTY_FILTERS = { search: '', status: '', from: '', to: '' }

const SummaryCard = ({ label, value, active, onClick }) => (
  <Card variant="outlined" sx={{ flex: '1 1 160px', minWidth: 150, borderColor: active ? 'primary.main' : 'divider', borderWidth: active ? 2 : 1 }}>
    <CardContent component="button" type="button" onClick={onClick}
      sx={{ width: '100%', textAlign: 'left', border: 0, bgcolor: 'transparent', cursor: 'pointer', p: 2, '&:last-child': { pb: 2 }, font: 'inherit' }}
      aria-pressed={active}>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Typography variant="h4" fontWeight={700} sx={{ mt: 0.5 }}>{value ?? '—'}</Typography>
    </CardContent>
  </Card>
)

const LandingLeadsPage = () => {
  const perms = usePermissions()
  const [summary, setSummary] = useState(null)
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [pagination, setPagination] = useState({ page: 0, pageSize: 20 })
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  // A notification email links to /landing-leads?lead=<id>: open that lead.
  // Only a database id is accepted; the server checks access as always.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedLead = searchParams.get('lead')
  const [openId, setOpenId] = useState(() => (/^[a-f0-9]{24}$/i.test(linkedLead || '') ? linkedLead : null))
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [toast, setToast] = useState({ open: false, message: '', severity: 'success' })

  const notify = useCallback((message, severity = 'success') => setToast({ open: true, message, severity }), [])
  const rangeError = dateRangeError(filters.from, filters.to)

  const loadSummary = useCallback(async () => {
    try {
      const res = await landingLeadService.getSummary()
      setSummary(res.data.summary)
    } catch {
      setSummary(null)
    }
  }, [])

  const loadLeads = useCallback(async () => {
    if (rangeError) return
    setLoading(true)
    try {
      const res = await landingLeadService.getLeads(leadQuery(filters, pagination))
      setRows(res.data.leads || [])
      setTotal(res.data.total || 0)
    } catch (err) {
      setRows([])
      setTotal(0)
      notify(err?.response?.data?.message || 'Leads could not be loaded.', 'error')
    } finally {
      setLoading(false)
    }
  }, [filters, pagination, rangeError, notify])

  useEffect(() => {
    let cancelled = false
    landingLeadService.getSummary()
      .then((res) => { if (!cancelled) setSummary(res.data.summary) })
      .catch(() => { if (!cancelled) setSummary(null) })
    return () => { cancelled = true }
  }, [])

  // Debounced, so typing in the search box is not a request per keystroke.
  useEffect(() => {
    const t = setTimeout(loadLeads, 300)
    return () => clearTimeout(t)
  }, [loadLeads])

  const setFilter = (key) => (e) => {
    setFilters((f) => ({ ...f, [key]: e.target.value }))
    setPagination((p) => ({ ...p, page: 0 }))
  }

  const filterByStatus = (key) => {
    setFilters((f) => ({ ...f, status: key === 'total' || f.status === key ? '' : key }))
    setPagination((p) => ({ ...p, page: 0 }))
  }

  const refresh = () => { loadSummary(); loadLeads() }

  const onUpdated = useCallback(({ _id, status, previousStatus }) => {
    setRows((prev) => {
      if (filters.status && status !== filters.status) return prev.filter((r) => r._id !== _id)
      return prev.map((r) => (r._id === _id ? { ...r, status } : r))
    })
    if (filters.status && status !== filters.status) setTotal((t) => Math.max(0, t - 1))
    setSummary((s) => summaryAfterStatusChange(s, previousStatus, status))
  }, [filters.status])

  const closeDetail = useCallback(() => {
    setOpenId(null)
    setSearchParams((p) => { if (!p.has('lead')) return p; const next = new URLSearchParams(p); next.delete('lead'); return next }, { replace: true })
  }, [setSearchParams])

  const exportCsv = async () => {
    setExporting(true)
    try {
      const blob = await landingLeadService.exportCsv(leadQuery(filters))
      saveBlob(blob, `landing-leads-${new Date().toISOString().slice(0, 10)}.csv`)
      notify('Export downloaded. It excludes Aadhaar, PAN, registration numbers and documents.')
    } catch (err) {
      notify(err?.response?.status === 403 ? 'You do not have permission to export leads.' : 'The export could not be created.', 'error')
    } finally {
      setExporting(false)
    }
  }

  // Sized to fit a 1440px screen with the sidebar open (about 1,080px of grid):
  // widths follow the values, headers may wrap onto two lines, and name and
  // city take the remaining space. On narrower screens the table scrolls
  // sideways and the Actions column stays pinned (see sx).
  const columns = [
    {
      // An inline span, so it is centred by the cell like every other value.
      field: 'leadId', headerName: 'Application ID', width: 146,
      renderCell: (p) => <Box component="span" sx={{ fontFamily: 'monospace', fontWeight: 600, fontSize: '0.8125rem' }}>{p.value}</Box>
    },
    {
      // Long names wrap onto a second line rather than being cut off.
      field: 'applicantName', headerName: 'Applicant Name', flex: 1, minWidth: 130,
      renderCell: (p) => (
        <Box sx={{ display: 'flex', alignItems: 'center', height: '100%' }}>
          <Box component="span" title={p.value} sx={{ whiteSpace: 'normal', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>
            {p.value}
          </Box>
        </Box>
      )
    },
    { field: 'mobile', headerName: 'Mobile Number', width: 104 },
    { field: 'city', headerName: 'City', flex: 0.6, minWidth: 90 },
    { field: 'loanAmount', headerName: 'Loan Amount', width: 100, renderCell: (p) => money(p.value) },
    { field: 'tenureMonths', headerName: 'Tenure', width: 84, renderCell: (p) => tenureLabel(p.value) },
    { field: 'emiFrequency', headerName: 'EMI Frequency', width: 96, renderCell: (p) => emiFrequencyLabel(p.value) },
    {
      // Date over time, so the column needs half the width of "11 Dec 2026, 12:15 pm".
      field: 'createdAt', headerName: 'Submission Date', width: 112,
      renderCell: (p) => {
        const [date, time] = formatDateTime(p.value).split(', ')
        return (
          <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', height: '100%', lineHeight: 1.35 }}>
            <span>{date}</span>
            {time && <Box component="span" sx={{ color: 'text.secondary', fontSize: '0.75rem' }}>{time}</Box>}
          </Box>
        )
      }
    },
    {
      field: 'status', headerName: 'Status', width: 124,
      renderCell: (p) => { const m = statusMeta(p.value); return <Chip size="small" label={m.label} color={m.color} /> }
    },
    {
      field: 'actions', headerName: 'Actions', width: 84, sortable: false, filterable: false, disableColumnMenu: true, resizable: false,
      align: 'center', headerAlign: 'center',
      renderCell: (p) => (
        <Tooltip title="View details">
          <IconButton size="small" onClick={() => setOpenId(p.row._id)} aria-label={`View ${p.row.leadId}`}>
            <Visibility fontSize="small" />
          </IconButton>
        </Tooltip>
      )
    }
  ]

  return (
    <Container maxWidth={false} sx={{ py: 3 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} justifyContent="space-between" alignItems={{ sm: 'center' }} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" fontWeight={700}>Landing Page Leads</Typography>
          <Typography variant="body2" color="text.secondary">Applications from the campaign page /campaign/loan-application</Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" startIcon={<Refresh />} onClick={refresh}>Refresh</Button>
          {perms.canEdit && (
            <Button variant="outlined" startIcon={<MailOutline />} onClick={() => setNotificationsOpen(true)}>
              Email Notifications
            </Button>
          )}
          {perms.canEdit && (
            <Tooltip title="Excludes Aadhaar, PAN, registration numbers and documents">
              <span>
                <Button variant="contained" startIcon={exporting ? <CircularProgress size={16} color="inherit" /> : <FileDownload />}
                  onClick={exportCsv} disabled={exporting || !!rangeError}>
                  Export CSV
                </Button>
              </span>
            </Tooltip>
          )}
        </Stack>
      </Stack>

      <Stack direction="row" flexWrap="wrap" useFlexGap spacing={2} sx={{ mb: 3 }}>
        {SUMMARY_CARDS.map((c) => (
          <SummaryCard key={c.key} label={c.label} value={summary?.[c.key]}
            active={c.key === 'total' ? !filters.status : filters.status === c.key}
            onClick={() => filterByStatus(c.key)} />
        ))}
      </Stack>

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2 }} useFlexGap flexWrap="wrap">
        <TextField size="small" placeholder="Search name, mobile or application ID…" value={filters.search} onChange={setFilter('search')}
          sx={{ minWidth: { md: 320 } }} inputProps={{ 'aria-label': 'Search leads' }}
          InputProps={{ startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }} />
        <TextField size="small" select label="Status" value={filters.status} onChange={setFilter('status')} sx={{ minWidth: 170 }}>
          <MenuItem value="">All statuses</MenuItem>
          {LEAD_STATUSES.map((s) => <MenuItem key={s.value} value={s.value}>{s.label}</MenuItem>)}
        </TextField>
        <TextField size="small" type="date" label="Submitted from" value={filters.from} onChange={setFilter('from')} InputLabelProps={{ shrink: true }} />
        <TextField size="small" type="date" label="Submitted to" value={filters.to} onChange={setFilter('to')} InputLabelProps={{ shrink: true }}
          error={!!rangeError} helperText={rangeError || ' '} />
        {(filters.search || filters.status || filters.from || filters.to) && (
          <Button onClick={() => { setFilters(EMPTY_FILTERS); setPagination((p) => ({ ...p, page: 0 })) }}>Clear filters</Button>
        )}
      </Stack>

      <DataGrid
        rows={rows}
        columns={columns}
        getRowId={(r) => r._id}
        loading={loading}
        rowCount={total}
        paginationMode="server"
        paginationModel={pagination}
        onPaginationModelChange={setPagination}
        pageSizeOptions={[10, 20, 50, 100]}
        disableRowSelectionOnClick
        disableColumnFilter
        disableColumnSorting
        autoHeight
        localeText={{ noRowsLabel: 'No leads match these filters' }}
        // Every column always rendered: column virtualization would otherwise
        // drop the pinned Actions column when it is scrolled out of range.
        // Pages hold at most 100 rows, so rendering them all is cheap.
        disableVirtualization
        // Two-line headers ("Mobile / Number") let columns size to their values.
        columnHeaderHeight={60}
        sx={{
          bgcolor: 'background.paper',
          '& .MuiDataGrid-columnHeaderTitle': { whiteSpace: 'normal', lineHeight: 1.25, fontWeight: 600 },
          // Pinned Actions column. The free DataGrid has no column pinning
          // (a Pro feature), so the header and cells are made sticky to the
          // right edge of the grid's own scroll area instead.
          '& .MuiDataGrid-columnHeader[data-field="actions"], & .MuiDataGrid-cell[data-field="actions"]': {
            position: 'sticky',
            right: 0,
            zIndex: 2,
            bgcolor: 'background.paper',
            borderLeft: 1,
            borderLeftColor: 'divider',
            boxShadow: '-6px 0 8px -6px rgba(0, 0, 0, 0.18)'
          },
          '& .MuiDataGrid-columnHeader[data-field="actions"]': { zIndex: 3 },
          // The last column's resize handle would poke 5px past the grid's
          // right edge and cause a needless sideways scroll.
          '& .MuiDataGrid-columnHeader[data-field="actions"] .MuiDataGrid-columnSeparator': { display: 'none' },
          '& .MuiDataGrid-row:hover .MuiDataGrid-cell[data-field="actions"]': {
            backgroundImage: (theme) => `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})`
          }
        }}
      />

      {perms.canEdit && notificationsOpen && <NotificationSettingsDialog open onClose={() => setNotificationsOpen(false)} />}
      {openId && <LeadDetailDialog key={openId} leadId={openId} onClose={closeDetail} onUpdated={onUpdated} notify={notify} />}

      <Toast open={toast.open} message={toast.message} severity={toast.severity} onClose={() => setToast((t) => ({ ...t, open: false }))} />
    </Container>
  )
}

export default LandingLeadsPage
