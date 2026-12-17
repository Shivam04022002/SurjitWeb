import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider,
  FormControlLabel, IconButton, Stack, Switch, TextField, Tooltip, Typography
} from '@mui/material'
import { Add, DeleteOutline, Send } from '@mui/icons-material'
import { landingLeadService } from '../../services/landingLead.service'
import {
  MAX_NOTIFICATION_RECIPIENTS, normaliseRecipient, recipientErrors, notificationSettingsChanged, formatDateTime
} from './landingLeads'

// Landing Page Leads → Email Notifications. Opened only for Landing Page
// Leads EDIT; the server enforces that on every request regardless.
//
// The CMS's email provider (Microsoft 365) is configured on the API page and
// never shown here: this dialog sees only whether sending is set up.

const serverMessage = (err, fallback) => {
  const data = err?.response?.data
  return data?.errors?.[0]?.message || data?.message || fallback
}

const NotificationSettingsDialog = ({ open, onClose }) => {
  const [saved, setSaved] = useState(null)
  const [form, setForm] = useState({ enabled: false, recipients: [] })
  const [newRecipient, setNewRecipient] = useState('')
  const [newError, setNewError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [message, setMessage] = useState(null) // { severity, text }
  const [touched, setTouched] = useState(false)

  const apply = (settings) => {
    setSaved(settings)
    setForm({ enabled: !!settings.enabled, recipients: [...(settings.recipients || [])] })
    setTouched(false)
  }

  // The page mounts this dialog only while it is open, so it loads once.
  useEffect(() => {
    let cancelled = false
    landingLeadService.getNotificationSettings()
      .then((res) => { if (!cancelled) apply(res.data.settings) })
      .catch((err) => { if (!cancelled) setLoadError(serverMessage(err, 'Notification settings could not be loaded.')) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const errors = recipientErrors(form.recipients, form.enabled)
  const changed = notificationSettingsChanged(saved, form)
  const full = form.recipients.length >= MAX_NOTIFICATION_RECIPIENTS

  const edit = (next) => { setForm((f) => ({ ...f, ...next })); setMessage(null) }
  const setRecipient = (i, value) => { setTouched(true); edit({ recipients: form.recipients.map((r, j) => (j === i ? value : r)) }) }
  const removeRecipient = (i) => edit({ recipients: form.recipients.filter((_, j) => j !== i) })

  const addRecipient = () => {
    const email = normaliseRecipient(newRecipient)
    const check = recipientErrors([...form.recipients, email], form.enabled)
    const rowError = check.rows[check.rows.length - 1]
    if (full) { setNewError(`Add at most ${MAX_NOTIFICATION_RECIPIENTS} recipients`); return }
    if (rowError) { setNewError(email ? rowError : 'Enter an email address'); return }
    edit({ recipients: [...form.recipients, email] })
    setNewRecipient('')
    setNewError('')
  }

  const save = async () => {
    setTouched(true)
    if (!errors.valid) { setMessage({ severity: 'error', text: errors.form || 'Correct the highlighted addresses, then save.' }); return }
    setSaving(true)
    setMessage(null)
    try {
      const res = await landingLeadService.saveNotificationSettings({
        enabled: form.enabled,
        recipients: form.recipients.map(normaliseRecipient)
      })
      apply(res.data.settings)
      setMessage({ severity: 'success', text: res.data.settings.enabled ? 'Saved. Notifications are on.' : 'Saved. Notifications are off.' })
    } catch (err) {
      setMessage({ severity: 'error', text: serverMessage(err, 'The settings could not be saved.') })
    } finally {
      setSaving(false)
    }
  }

  const sendTest = async () => {
    setTesting(true)
    setMessage(null)
    try {
      const res = await landingLeadService.sendNotificationTest()
      const { result, settings } = res.data
      setSaved(settings)
      setMessage({ severity: result.ok ? 'success' : 'error', text: result.message })
    } catch (err) {
      setMessage({ severity: 'error', text: serverMessage(err, 'The test email could not be sent.') })
    } finally {
      setTesting(false)
    }
  }

  const testBlocked = changed ? 'Save your changes before sending a test email'
    : !saved?.recipients?.length ? 'Add and save at least one recipient first' : ''

  return (
    <Dialog open={open} onClose={saving || testing ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="lead-notifications-title">
      <DialogTitle id="lead-notifications-title">Email Notifications</DialogTitle>
      <DialogContent dividers>
        {loading && <Box sx={{ py: 4, textAlign: 'center' }}><CircularProgress /></Box>}
        {!loading && loadError && <Alert severity="error">{loadError}</Alert>}
        {!loading && !loadError && saved && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              Email these addresses when a new application is submitted on the campaign landing page.
              Emails contain the application summary and a link to open it here. Documents, Aadhaar, PAN
              and Udyam/GST details are never included.
            </Typography>

            {!saved.sendingConfigured && (
              <Alert severity="warning">
                Email sending is not set up yet, so nothing can be sent. An administrator with API Settings
                access must configure Microsoft 365 email on the API page. You can still save recipients now.
              </Alert>
            )}

            <FormControlLabel
              control={<Switch checked={form.enabled} onChange={(e) => edit({ enabled: e.target.checked })} />}
              label={form.enabled ? 'Notifications on' : 'Notifications off'}
            />

            <Box>
              <Typography variant="subtitle2" sx={{ mb: 1 }}>
                Recipients ({form.recipients.length}/{MAX_NOTIFICATION_RECIPIENTS})
              </Typography>
              <Stack spacing={1}>
                {form.recipients.length === 0 && (
                  <Typography variant="body2" color="text.secondary">No recipients yet.</Typography>
                )}
                {form.recipients.map((r, i) => (
                  <Stack key={i} direction="row" spacing={1} alignItems="flex-start">
                    <TextField
                      size="small" fullWidth type="email" value={r}
                      inputProps={{ 'aria-label': `Recipient ${i + 1}`, maxLength: 254 }}
                      onChange={(e) => setRecipient(i, e.target.value)}
                      error={touched && !!errors.rows[i]} helperText={touched ? errors.rows[i] || ' ' : ' '}
                    />
                    <Tooltip title="Remove">
                      <IconButton onClick={() => removeRecipient(i)} aria-label={`Remove recipient ${i + 1}`}><DeleteOutline /></IconButton>
                    </Tooltip>
                  </Stack>
                ))}
                <Stack direction="row" spacing={1} alignItems="flex-start">
                  <TextField
                    size="small" fullWidth type="email" placeholder="name@surjitfinance.com" value={newRecipient}
                    inputProps={{ 'aria-label': 'New recipient email', maxLength: 254 }}
                    disabled={full}
                    onChange={(e) => { setNewRecipient(e.target.value); setNewError('') }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRecipient() } }}
                    error={!!newError} helperText={newError || (full ? `The maximum is ${MAX_NOTIFICATION_RECIPIENTS} recipients` : ' ')}
                  />
                  <Button variant="outlined" startIcon={<Add />} onClick={addRecipient} disabled={full} sx={{ whiteSpace: 'nowrap', mt: '1px' }}>Add</Button>
                </Stack>
              </Stack>
              {errors.form && <Typography variant="caption" color="error">{errors.form}</Typography>}
            </Box>

            {message && <Alert severity={message.severity} onClose={() => setMessage(null)}>{message.text}</Alert>}

            <Divider />
            <Stack direction="row" spacing={2} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
              <Typography variant="caption" color="text.secondary">
                {saved.lastTest
                  ? `Last test: ${saved.lastTest.ok ? 'accepted' : 'failed'} · ${formatDateTime(saved.lastTest.at)}`
                  : 'No test email sent yet'}
              </Typography>
              <Tooltip title={testBlocked}>
                <span>
                  <Button variant="outlined" startIcon={testing ? <CircularProgress size={16} /> : <Send />}
                    onClick={sendTest} disabled={!!testBlocked || testing || saving}>
                    Send Test Email
                  </Button>
                </span>
              </Tooltip>
            </Stack>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving || testing}>Close</Button>
        <Button variant="contained" onClick={save} disabled={loading || !!loadError || saving || testing || !changed}
          startIcon={saving ? <CircularProgress size={16} color="inherit" /> : null}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  )
}

export default NotificationSettingsDialog
