import { useEffect, useRef, useState } from 'react'
import {
  Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider,
  Grid, IconButton, MenuItem, Paper, Stack, TextField, Tooltip, Typography, Alert
} from '@mui/material'
import { Close, Visibility, VisibilityOff, Download, OpenInNew, Lock, Image as ImageIcon, PictureAsPdf } from '@mui/icons-material'
import { landingLeadService } from '../../services/landingLead.service'
import { fileErrorMessage, showFile } from '../../utils/privateFiles'
import {
  LEAD_STATUSES, statusMeta, emiFrequencyLabel, money, tenureLabel, formatDateTime, formatBytes, saveBlob
} from './landingLeads'

const Row = ({ label, children }) => (
  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }} sx={{ py: 0.75 }}>
    <Typography variant="body2" color="text.secondary" sx={{ width: { sm: 170 }, flexShrink: 0 }}>{label}</Typography>
    <Box sx={{ flex: 1, minWidth: 0, typography: 'body2', fontWeight: 500, overflowWrap: 'anywhere' }}>
      {children === undefined || children === null || children === '' ? '—' : children}
    </Box>
  </Stack>
)

const Section = ({ title, children }) => (
  <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
    <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1 }}>{title}</Typography>
    {children}
  </Paper>
)

// A document preview held in memory: images inline, PDFs in a frame.
const PreviewDialog = ({ preview, onClose }) => {
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url) }, [preview])
  if (!preview) return null
  const isPdf = preview.blob.type === 'application/pdf'
  return (
    <Dialog open onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
        <Typography variant="h6" component="span" noWrap>{preview.label}</Typography>
        <IconButton onClick={onClose} aria-label="Close preview"><Close /></IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ p: 0, bgcolor: 'grey.100', display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        {isPdf
          ? <Box component="iframe" title={preview.label} src={preview.url} sx={{ width: '100%', height: '75vh', border: 0, bgcolor: '#fff' }} />
          : <Box component="img" src={preview.url} alt={preview.label} sx={{ maxWidth: '100%', maxHeight: '75vh', objectFit: 'contain' }} />}
      </DialogContent>
      <DialogActions>
        {isPdf && <Button startIcon={<OpenInNew />} onClick={() => showFile(preview.blob, preview.fileName)}>Open in new tab</Button>}
        <Button startIcon={<Download />} onClick={() => saveBlob(preview.blob, preview.fileName)}>Download</Button>
        <Button variant="contained" onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  )
}

const DocumentRow = ({ doc, leadId, allowed, onPreview, onError }) => {
  const [busy, setBusy] = useState('')
  const open = async (mode) => {
    setBusy(mode)
    try {
      const blob = await landingLeadService.getDocument(leadId, doc.type, { download: mode === 'download' })
      if (mode === 'download') saveBlob(blob, doc.fileName)
      else onPreview({ blob, url: URL.createObjectURL(blob), label: doc.label, fileName: doc.fileName })
    } catch (err) {
      onError(fileErrorMessage(err?.response?.status, 'document'))
    } finally {
      setBusy('')
    }
  }
  const available = doc.status === 'recorded' || doc.status === 'available'
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ sm: 'center' }} sx={{ py: 1 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ width: { sm: 210 }, flexShrink: 0 }}>
        {doc.contentType === 'application/pdf' ? <PictureAsPdf fontSize="small" color="error" /> : <ImageIcon fontSize="small" color="primary" />}
        <Typography variant="body2" fontWeight={600}>{doc.label}</Typography>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {doc.fileName || '—'}{doc.fileType ? ` · ${doc.fileType}` : ''}{doc.size ? ` · ${formatBytes(doc.size)}` : ''}
      </Typography>
      {!available && <Chip size="small" color="error" label="Not in document storage" />}
      {available && !allowed && (
        <Tooltip title="Identity documents need Landing Page Leads edit access">
          <Chip size="small" icon={<Lock fontSize="small" />} label="Restricted" variant="outlined" />
        </Tooltip>
      )}
      {available && allowed && (
        <Stack direction="row" spacing={1}>
          <Button size="small" variant="outlined" disabled={!!busy} onClick={() => open('preview')}
            startIcon={busy === 'preview' ? <CircularProgress size={14} /> : <Visibility fontSize="small" />} aria-label={`Preview ${doc.label}`}>
            Preview
          </Button>
          <Button size="small" disabled={!!busy} onClick={() => open('download')}
            startIcon={busy === 'download' ? <CircularProgress size={14} /> : <Download fontSize="small" />} aria-label={`Download ${doc.label}`}>
            Download
          </Button>
        </Stack>
      )}
    </Stack>
  )
}

// The shop photo, shown inline (viewable with VIEW access).
const ShopImage = ({ leadId, doc }) => {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!doc || doc.status === 'unrecognised') return undefined
    let objectUrl = ''
    let cancelled = false
    landingLeadService.getDocument(leadId, 'shopImage')
      .then((blob) => { if (!cancelled) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) } })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [leadId, doc])
  if (failed) return <Typography variant="body2" color="text.secondary">The shop image could not be loaded.</Typography>
  if (!url) return <CircularProgress size={22} />
  return <Box component="img" src={url} alt="Shop" sx={{ width: '100%', maxWidth: 360, maxHeight: 240, objectFit: 'cover', borderRadius: 1.5, border: 1, borderColor: 'divider' }} />
}

const LeadDetailDialog = ({ leadId, onClose, onUpdated, notify }) => {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [identity, setIdentity] = useState(null)
  const [revealing, setRevealing] = useState(false)
  const [status, setStatus] = useState('')
  const [savingStatus, setSavingStatus] = useState(false)
  const [remarks, setRemarks] = useState('')
  const [savingRemarks, setSavingRemarks] = useState(false)
  const [preview, setPreview] = useState(null)
  // Callbacks from the page, read through refs so the load below depends on
  // the lead alone and never refetches because a parent re-rendered.
  const notifyRef = useRef(notify)
  const closeRef = useRef(onClose)
  useEffect(() => {
    notifyRef.current = notify
    closeRef.current = onClose
  }, [notify, onClose])

  // The page mounts this dialog afresh for each lead (key={leadId}), so the
  // initial state above is already "loading, nothing revealed".
  useEffect(() => {
    let cancelled = false
    landingLeadService.getLead(leadId)
      .then((res) => {
        if (cancelled) return
        setData(res.data)
        setStatus(res.data.lead.status)
        setRemarks(res.data.lead.remarks || '')
      })
      .catch((err) => {
        if (cancelled) return
        notifyRef.current(err?.response?.data?.message || 'This lead could not be opened.', 'error')
        closeRef.current()
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [leadId])

  const lead = data?.lead
  const access = data?.access || {}
  const docs = data?.documents || []
  const shopDoc = docs.find((d) => d.type === 'shopImage')

  const reveal = async () => {
    if (identity) { setIdentity(null); return }
    setRevealing(true)
    try {
      const res = await landingLeadService.revealIdentity(leadId)
      setIdentity(res.data)
    } catch (err) {
      notify(err?.response?.data?.message || 'Identity details could not be shown.', 'error')
    } finally {
      setRevealing(false)
    }
  }

  const saveStatus = async () => {
    if (!lead || status === lead.status) return
    setSavingStatus(true)
    try {
      const res = await landingLeadService.updateStatus(leadId, status)
      const updated = res.data.lead
      setData((d) => ({ ...d, lead: { ...d.lead, status: updated.status, statusHistory: updated.statusHistory, updatedAt: updated.updatedAt } }))
      onUpdated({ _id: leadId, status: updated.status, previousStatus: updated.previousStatus })
      notify(`Status changed to ${statusMeta(updated.status).label}`)
    } catch (err) {
      setStatus(lead.status)
      notify(err?.response?.data?.message || 'The status could not be changed.', 'error')
    } finally {
      setSavingStatus(false)
    }
  }

  const saveRemarks = async () => {
    setSavingRemarks(true)
    try {
      const res = await landingLeadService.updateRemarks(leadId, remarks)
      const updated = res.data.lead
      setRemarks(updated.remarks)
      setData((d) => ({ ...d, lead: { ...d.lead, remarks: updated.remarks, remarksUpdatedAt: updated.remarksUpdatedAt } }))
      notify('Remarks saved')
    } catch (err) {
      notify(err?.response?.data?.message || 'The remarks could not be saved.', 'error')
    } finally {
      setSavingRemarks(false)
    }
  }

  const meta = statusMeta(lead?.status)

  return (
    <>
      <Dialog open onClose={onClose} maxWidth="md" fullWidth scroll="paper" aria-labelledby="lead-detail-title">
        <DialogTitle id="lead-detail-title" sx={{ pr: 7 }}>
          {lead ? (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} justifyContent="space-between">
              <Box>
                <Typography variant="h6" component="span" display="block">{lead.applicantName}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>{lead.leadId}</Typography>
              </Box>
              <Chip label={meta.label} color={meta.color} size="small" sx={{ alignSelf: { xs: 'flex-start', sm: 'center' } }} />
            </Stack>
          ) : 'Lead details'}
          <IconButton onClick={onClose} aria-label="Close" sx={{ position: 'absolute', right: 12, top: 12 }}><Close /></IconButton>
        </DialogTitle>

        <DialogContent dividers>
          {loading || !lead ? (
            <Box sx={{ py: 8, display: 'grid', placeItems: 'center' }}><CircularProgress /></Box>
          ) : (
            <Stack spacing={2}>
              {!access.canEdit && (
                <Alert severity="info" icon={<Lock fontSize="inherit" />}>
                  You can view this lead. {lead.aadhaarMasked || lead.panMasked ? 'Full Aadhaar/PAN, identity documents' : 'Identity documents'}, status and remarks need Landing Page Leads edit access.
                </Alert>
              )}

              <Section title="Personal Details">
                <Row label="Name">{lead.applicantName}</Row>
                <Row label="Mobile"><a href={`tel:+91${lead.mobile}`}>+91 {lead.mobile}</a></Row>
                {/* Only leads submitted before Aadhaar/PAN numbers were dropped from the form have them. */}
                {(lead.aadhaarMasked || lead.panMasked) && (
                  <>
                    <Row label="Aadhaar">
                      <Stack direction="row" spacing={1} alignItems="center">
                        <span style={{ fontFamily: 'monospace' }}>{identity ? identity.aadhaarNumber : lead.aadhaarMasked}</span>
                        {access.canRevealIdentity && (
                          <Tooltip title={identity ? 'Hide' : 'Show full Aadhaar and PAN (logged)'}>
                            <span>
                              <IconButton size="small" onClick={reveal} disabled={revealing} aria-label={identity ? 'Hide identity numbers' : 'Show identity numbers'}>
                                {revealing ? <CircularProgress size={16} /> : identity ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                              </IconButton>
                            </span>
                          </Tooltip>
                        )}
                      </Stack>
                    </Row>
                    <Row label="PAN"><span style={{ fontFamily: 'monospace' }}>{identity ? identity.panNumber : lead.panMasked}</span></Row>
                  </>
                )}
                <Row label="City">{lead.city}</Row>
                <Row label="PIN Code">{lead.pinCode}</Row>
              </Section>

              <Section title="Loan Details">
                <Row label="Loan amount">{money(lead.loanAmount)}</Row>
                <Row label="Tenure">{tenureLabel(lead.tenureMonths)}</Row>
                <Row label="EMI frequency">{emiFrequencyLabel(lead.emiFrequency)}</Row>
              </Section>

              <Section title="Shop Details">
                <Row label="Shop name">{lead.shopName}</Row>
                {/* Only leads submitted before the registration number was dropped from the form have one. */}
                {lead.registrationNumber && (
                  <Row label={lead.registrationType === 'gst' ? 'GSTIN' : 'Udyam number'}>
                    <span style={{ fontFamily: 'monospace' }}>{lead.registrationNumber}</span>
                  </Row>
                )}
                <Row label="Shop image"><ShopImage leadId={leadId} doc={shopDoc} /></Row>
              </Section>

              <Section title="Documents">
                <Divider />
                {docs.map((d) => (
                  <Box key={d.type}>
                    <DocumentRow doc={d} leadId={leadId} allowed={!d.sensitive || access.canOpenSensitiveDocuments}
                      onPreview={setPreview} onError={(m) => notify(m, 'error')} />
                    <Divider />
                  </Box>
                ))}
              </Section>

              <Section title="Admin Actions">
                <Grid container spacing={2}>
                  <Grid item xs={12} md={5}>
                    <Stack direction="row" spacing={1} alignItems="flex-start">
                      <TextField select size="small" fullWidth label="Status" value={status}
                        onChange={(e) => setStatus(e.target.value)} disabled={!access.canEdit || savingStatus}>
                        {LEAD_STATUSES.map((s) => <MenuItem key={s.value} value={s.value}>{s.label}</MenuItem>)}
                      </TextField>
                      {access.canEdit && (
                        <Button variant="contained" onClick={saveStatus} disabled={savingStatus || status === lead.status} sx={{ height: 40, flexShrink: 0 }}>
                          {savingStatus ? <CircularProgress size={18} /> : 'Update'}
                        </Button>
                      )}
                    </Stack>
                    <Box sx={{ mt: 2 }}>
                      <Typography variant="caption" color="text.secondary" display="block">Submitted {formatDateTime(lead.createdAt)}</Typography>
                      <Typography variant="caption" color="text.secondary" display="block">Last updated {formatDateTime(lead.updatedAt)}</Typography>
                      {lead.statusHistory?.length > 1 && (
                        <Box sx={{ mt: 1 }}>
                          <Typography variant="caption" fontWeight={700} display="block">Status history</Typography>
                          {lead.statusHistory.slice(1).map((h, i) => (
                            <Typography key={i} variant="caption" color="text.secondary" display="block">
                              {statusMeta(h.from).label} → {statusMeta(h.to).label} · {formatDateTime(h.changedAt)}
                            </Typography>
                          ))}
                        </Box>
                      )}
                    </Box>
                  </Grid>
                  <Grid item xs={12} md={7}>
                    <TextField label="Internal remarks" multiline minRows={4} fullWidth value={remarks}
                      onChange={(e) => setRemarks(e.target.value.slice(0, 2000))} disabled={!access.canEdit || savingRemarks}
                      helperText={`${remarks.length}/2000 · visible to CMS staff only${lead.remarksUpdatedAt ? ` · last saved ${formatDateTime(lead.remarksUpdatedAt)}` : ''}`} />
                    {access.canEdit && (
                      <Box sx={{ mt: 1, textAlign: 'right' }}>
                        <Button variant="outlined" onClick={saveRemarks} disabled={savingRemarks || remarks === (lead.remarks || '')}>
                          {savingRemarks ? <CircularProgress size={18} /> : 'Save remarks'}
                        </Button>
                      </Box>
                    )}
                  </Grid>
                </Grid>
              </Section>

              <Section title="Consent & Source">
                <Row label="Consent">{lead.consent?.accepted ? `Accepted ${formatDateTime(lead.consent.acceptedAt)} (${lead.consent.version})` : 'Not recorded'}</Row>
                <Row label="Campaign">{[lead.source?.utmSource, lead.source?.utmMedium, lead.source?.utmCampaign].filter(Boolean).join(' / ')}</Row>
                <Row label="Referrer">{lead.source?.referrerHost}</Row>
              </Section>
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={onClose}>Close</Button>
        </DialogActions>
      </Dialog>
      <PreviewDialog preview={preview} onClose={() => setPreview(null)} />
    </>
  )
}

export default LeadDetailDialog
