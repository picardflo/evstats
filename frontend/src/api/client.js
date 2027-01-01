/**
 * Client API — EVSE Stats V2
 *
 * Toutes les requêtes vers le backend FastAPI passent par ce module.
 * Le baseURL "/api" est proxifié par Nginx (prod) ou Vite (dev) vers http://localhost:8000.
 *
 * En dev : proxy configuré dans vite.config.js
 * En prod : proxy configuré dans nginx.conf (evstats-api:8000)
 */

import axios from 'axios'

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
})


// ── Import ────────────────────────────────────────────────────────────────────

/**
 * Envoie un fichier .xlsx pour import.
 * @param {File} file - Fichier sélectionné par l'utilisateur
 * @returns {Promise<{filename, total_rows, new_rows, duplicate_rows}>}
 */
export async function importXlsx(file) {
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post('/import', form)
  return data
}


// ── Sessions ──────────────────────────────────────────────────────────────────

/**
 * Récupère une page de sessions avec filtres optionnels.
 * @param {Object} params - { page, page_size, end_status, start_date, end_date }
 * @returns {Promise<{total: number, items: Session[]}>}
 */
export async function fetchSessions(params) {
  const { data } = await api.get('/sessions', { params })
  return data
}

export async function patchSession(id, payload) {
  const { data } = await api.patch(`/sessions/${id}`, payload)
  return data
}

export async function deleteSession(id) {
  await api.delete(`/sessions/${id}`)
}

/**
 * Construit l'URL de téléchargement CSV avec les filtres actifs.
 * Utilisé directement dans un attribut href (pas de fetch).
 * @param {Object} params - { end_status, start_date, end_date, kind }
 * @returns {string} URL relative vers /api/sessions/export
 */
export function buildExportUrl(params = {}) {
  const q = new URLSearchParams()
  if (params.end_status) q.set('end_status', params.end_status)
  if (params.start_date) q.set('start_date', params.start_date)
  if (params.end_date)   q.set('end_date', params.end_date)
  if (params.kind)       q.set('kind', params.kind)
  return `/api/sessions/export?${q.toString()}`
}


// ── Stats ─────────────────────────────────────────────────────────────────────

/**
 * Récupère les agrégats journaliers.
 * @param {Object} params - { start_date, end_date } (optionnels)
 * @returns {Promise<DailyStats[]>}
 */
export async function fetchDailyStats(params) {
  const { data } = await api.get('/stats/daily', { params })
  return data
}

/**
 * Récupère les agrégats mensuels (toutes les sessions).
 * @returns {Promise<MonthlyStats[]>}
 */
export async function fetchMonthlyStats() {
  const { data } = await api.get('/stats/monthly')
  return data
}


// ── Historique imports ────────────────────────────────────────────────────────

/**
 * Récupère l'historique des imports (du plus récent au plus ancien).
 * @returns {Promise<ImportLog[]>}
 */
export async function fetchImports() {
  const { data } = await api.get('/imports')
  return data
}


// ── Configuration tarifaire ───────────────────────────────────────────────────

/**
 * Récupère les tarifs EDF actifs.
 * @returns {Promise<{price_hc: number, price_hp: number, updated_at: string}>}
 */
export async function fetchTariffConfig() {
  const { data } = await api.get('/config/tariff')
  return data
}

/**
 * Met à jour les tarifs EDF.
 * @param {{ price_hc: number, price_hp: number }} payload - Prix en €/kWh
 * @returns {Promise<TariffConfig>}
 */
export async function updateTariffConfig(payload) {
  const { data } = await api.put('/config/tariff', payload)
  return data
}

/**
 * Déclenche le recalcul des coûts sur toutes les sessions existantes.
 * Utile après un changement de tarif EDF.
 * @returns {Promise<{updated: number, price_hc: number, price_hp: number}>}
 */
export async function recalculateCosts() {
  const { data } = await api.post('/config/tariff/recalculate')
  return data
}

// ── Périodes tarifaires (V2) ──────────────────────────────────────────────────

export async function fetchTariffPeriods() {
  const { data } = await api.get('/config/tariff/periods')
  return data
}

export async function addTariffPeriod(payload) {
  const { data } = await api.post('/config/tariff/periods', payload)
  return data
}

export async function deleteTariffPeriod(id) {
  await api.delete(`/config/tariff/periods/${id}`)
}

// ── Règles HC/HP (V2) ────────────────────────────────────────────────────────

/**
 * Récupère les règles HC/HP configurées.
 * @returns {Promise<{full_hc_days: number[], hc_windows: Object[], label: string, updated_at: string}>}
 */
export async function fetchTariffRule() {
  const { data } = await api.get('/config/tariff-rule')
  return data
}

/**
 * Met à jour les règles HC/HP.
 * @param {{ full_hc_days: number[], hc_windows: Object[], label: string }} payload
 */
export async function updateTariffRule(payload) {
  const { data } = await api.put('/config/tariff-rule', payload)
  return data
}

// ── Stats horaires (V2) ───────────────────────────────────────────────────────

export async function fetchHourlyStats() {
  const { data } = await api.get('/stats/hourly')
  return data
}

// ── Préconditionnement habitacle (v1.10.0) ───────────────────────────────────

/**
 * Règle de détection du préconditionnement (heures de départ programmées
 * dans les minuteries de climatisation de la voiture).
 * @returns {Promise<{enabled, departures, tolerance_min, max_duration_min, min_energy_kwh, max_energy_kwh, updated_at}>}
 */
export async function fetchPrecondRule() {
  const { data } = await api.get('/config/precond-rule')
  return data
}

export async function updatePrecondRule(payload) {
  const { data } = await api.put('/config/precond-rule', payload)
  return data
}

/**
 * Analyse l'historique et propose les créneaux récurrents détectés.
 * @returns {Promise<{candidates, clusters, suggested_departures}>}
 */
export async function analyzePrecondSlots() {
  const { data } = await api.get('/sessions/precond-analyze')
  return data
}

/**
 * Rejoue la règle sur tout l'historique.
 * @param {boolean} dryRun - true = simulation, rien n'est écrit en base
 */
export async function reclassifySessions(dryRun = false) {
  const { data } = await api.post('/sessions/reclassify', null, { params: { dry_run: dryRun } })
  return data
}

/**
 * Agrégats des sessions de préconditionnement.
 * @param {'month'|'day'} groupBy
 */
export async function fetchPrecondStats(groupBy = 'month') {
  const { data } = await api.get('/stats/precond', { params: { group_by: groupBy } })
  return data
}


// ── Alertes (V2) ─────────────────────────────────────────────────────────────

export async function fetchAlertConfig() {
  const { data } = await api.get('/alerts')
  return data
}

export async function updateAlertConfig(payload) {
  const { data } = await api.put('/alerts', payload)
  return data
}

export async function checkAlerts() {
  const { data } = await api.post('/alerts/check')
  return data
}

export async function testAwtrix(url) {
  const { data } = await api.post('/alerts/awtrix-test', { url })
  return data
}

// ── Horloges Awtrix NG (v1.9.0) ──────────────────────────────────────────────

export async function fetchAwtrixClocks() {
  const { data } = await api.get('/alerts/awtrix/clocks')
  return data
}

export async function createAwtrixClock(payload) {
  const { data } = await api.post('/alerts/awtrix/clocks', payload)
  return data
}

export async function updateAwtrixClock(id, payload) {
  const { data } = await api.put(`/alerts/awtrix/clocks/${id}`, payload)
  return data
}

export async function deleteAwtrixClock(id) {
  const { data } = await api.delete(`/alerts/awtrix/clocks/${id}`)
  return data
}

// ── Rapport PDF (V2) ──────────────────────────────────────────────────────────

/**
 * Construit l'URL de téléchargement du rapport PDF mensuel.
 * @param {number} year
 * @param {number} month
 */
export function buildPdfReportUrl(year, month) {
  return `/api/reports/monthly/${year}/${month}`
}

// ── Véhicules (V2) ───────────────────────────────────────────────────────────

export async function fetchVehicles() {
  const { data } = await api.get('/vehicles')
  return data
}

export async function createVehicle(payload) {
  const { data } = await api.post('/vehicles', payload)
  return data
}

export async function updateVehicle(id, payload) {
  const { data } = await api.put(`/vehicles/${id}`, payload)
  return data
}

export async function deleteVehicle(id) {
  await api.delete(`/vehicles/${id}`)
}

export async function setActiveVehicle(id) {
  const { data } = await api.post(`/vehicles/${id}/set-active`)
  return data
}

export async function uploadVehicleImage(id, file) {
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post(`/vehicles/${id}/image`, form)
  return data
}

/** URL directe vers l'image d'un véhicule (utilisé dans <img src=...>) */
export function vehicleImageUrl(id) {
  return `/api/vehicles/${id}/image`
}

// ── Bornes EVSE / UDP (V2) ────────────────────────────────────────────────────

export async function fetchChargers() {
  const { data } = await api.get('/chargers')
  return data
}

export async function createCharger(payload) {
  const { data } = await api.post('/chargers', payload)
  return data
}

export async function updateCharger(id, payload) {
  const { data } = await api.put(`/chargers/${id}`, payload)
  return data
}

export async function deleteCharger(id) {
  await api.delete(`/chargers/${id}`)
}

/**
 * Teste la connexion UDP à une borne AVANT de l'enregistrer.
 * @param {{ ip: string, password: string }} payload
 * @returns {Promise<{ serial, src_port, voltage, current, power_w, is_charging }>}
 */
export async function testChargerPreSave(payload) {
  const { data } = await api.post('/chargers/test', payload, { timeout: 25000 })
  return data
}

/**
 * Teste la connexion UDP d'une borne enregistrée.
 * @param {number} id
 */
export async function testCharger(id) {
  const { data } = await api.post(`/chargers/${id}/test`, {}, { timeout: 25000 })
  return data
}

/**
 * Récupère le statut temps réel d'une borne (tension, courant, puissance).
 * @param {number} id
 * @returns {Promise<{ voltage, current, power_w, is_charging, last_seen }>}
 */
export async function fetchChargerStatus(id) {
  const { data } = await api.get(`/chargers/${id}/status`, { timeout: 25000 })
  return data
}

/**
 * Retourne le statut en cache de toutes les bornes (lu par le poller, pas de requête UDP).
 * @returns {Promise<{ [chargerId]: { voltage, current, power_w, is_charging, updated_at, error } }>}
 */
export async function fetchAllChargersLive() {
  const { data } = await api.get('/chargers/live')
  return data
}

/**
 * Retourne les sessions de charge actives avec énergie cumulée et durée.
 * @returns {Promise<Array<{ charger_id, energy_kwh, duration_minutes, voltage, current, power_w }>>}
 */
export async function fetchActiveCharges() {
  const { data } = await api.get('/chargers/active-charge')
  return data
}

export async function uploadChargerImage(id, file) {
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post(`/chargers/${id}/image`, form)
  return data
}

export function chargerImageUrl(id) {
  return `/api/chargers/${id}/image`
}

// ── Version ───────────────────────────────────────────────────────────────────

export async function fetchVersion() {
  const { data } = await api.get('/version')
  return data.version
}


// ── Maintenance de la base SQLite ─────────────────────────────────────────────

/**
 * État de la base : taille, espace récupérable, intégrité, lignes par table,
 * dates des dernières opérations de maintenance.
 */
export async function fetchDbStats() {
  const { data } = await api.get('/db/stats')
  return data
}

/** Compacte la base (VACUUM + PRAGMA optimize). 409 si le poller tient le verrou. */
export async function vacuumDb() {
  const { data } = await api.post('/db/vacuum')
  return data
}

/**
 * URL de téléchargement direct d'une sauvegarde.
 *
 * On laisse le navigateur télécharger plutôt que de passer par axios : pas de
 * blob à reconstituer en mémoire, et surtout pas de timeout de 30 s sur un
 * fichier qui peut faire plusieurs dizaines de mégaoctets avec les photos.
 */
export function dbBackupUrl(includeImages = false) {
  return `/api/db/backup${includeImages ? '?include_images=true' : ''}`
}

/** Valide une sauvegarde et résume son contenu, sans rien écrire côté serveur. */
export async function inspectDbBackup(file) {
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post('/db/restore/inspect', form, { timeout: 120000 })
  return data
}

/**
 * Restaure une sauvegarde. Le backend répond 202 puis s'arrête : le container
 * redémarre et l'API revient au bout de quelques secondes.
 */
export async function restoreDb(file, { confirm, restoreImages = true }) {
  const form = new FormData()
  form.append('file', file)
  form.append('confirm', confirm)
  form.append('restore_images', String(restoreImages))
  const { data } = await api.post('/db/restore', form, { timeout: 120000 })
  return data
}

/** Sonde /api/version jusqu'à ce que l'API réponde de nouveau (après restauration). */
export async function waitForApi({ timeoutMs = 90000, intervalMs = 1500 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const { data } = await api.get('/version', { timeout: 3000 })
      return data.version
    } catch {
      await new Promise((r) => setTimeout(r, intervalMs))
    }
  }
  throw new Error("L'API n'est pas revenue dans le délai imparti.")
}
