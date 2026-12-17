import api from './api'

const BASE = '/admin/landing-leads'

// Campaign landing-page leads. The CMS reviews leads, moves them between
// statuses and keeps internal remarks; applicant data is never edited here.
// Every request is checked by the server against the Landing Page Leads
// permission — what this page hides is a courtesy, not the control.

const getSummary = async () => (await api.get(`${BASE}/summary`)).data

const getLeads = async (params = {}) => (await api.get(BASE, { params })).data

const getLead = async (id) => (await api.get(`${BASE}/${id}`)).data

// Full Aadhaar and PAN (EDIT only; each reveal is logged by the server).
const revealIdentity = async (id) => (await api.get(`${BASE}/${id}/identity`)).data

// One document, decrypted and streamed by the server, returned as a Blob.
// Documents are never opened from a storage address.
const getDocument = async (id, type, { download = false } = {}) => {
  const response = await api.get(`${BASE}/${id}/documents/${type}`, {
    responseType: 'blob',
    params: download ? { download: 1 } : undefined
  })
  return response.data
}

const updateStatus = async (id, status) => (await api.patch(`${BASE}/${id}/status`, { status })).data

const updateRemarks = async (id, remarks) => (await api.patch(`${BASE}/${id}/remarks`, { remarks })).data

// CSV of the current filters (EDIT only). Fetched through the API client so an
// expired session is refreshed like any other request.
const exportCsv = async (params = {}) => {
  const response = await api.get(`${BASE}/export`, { params, responseType: 'blob' })
  return response.data
}

// Email notifications for new leads (Landing Page Leads EDIT only).
const getNotificationSettings = async () => (await api.get(`${BASE}/notification-settings`)).data

const saveNotificationSettings = async ({ enabled, recipients }) => (await api.put(`${BASE}/notification-settings`, { enabled, recipients })).data

// Sends the fixed test message to the saved recipients.
const sendNotificationTest = async () => (await api.post(`${BASE}/notification-settings/test`)).data

export const landingLeadService = {
  getSummary,
  getLeads,
  getLead,
  revealIdentity,
  getDocument,
  updateStatus,
  updateRemarks,
  exportCsv,
  getNotificationSettings,
  saveNotificationSettings,
  sendNotificationTest
}
