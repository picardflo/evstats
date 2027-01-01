/**
 * Page Sessions — tableau paginé des sessions de charge.
 *
 * Filtres disponibles :
 *  - Statut de fin (Pull Plug / Fix Time / Power Down / Tous)
 *  - Type de session (Charge / Préconditionnement habitacle) — v1.10.0
 *  - Date début / Date fin (filtre sur start_time)
 *
 * Pagination : côté serveur (le backend ne retourne que la page demandée).
 * Les filtres réinitialisent la page à 0 pour éviter les pages vides.
 *
 * Export CSV : menu déroulant (v1.10.0). Chaque entrée est un lien direct vers
 * /api/sessions/export — le navigateur déclenche le téléchargement. Les choix
 * par type conservent les filtres de date et de statut actifs et ne remplacent
 * que le type ; « Tout l'historique » ignore tous les filtres.
 */
import React, { useState, useEffect, useCallback } from 'react'
import {
  Box, Typography, Paper, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TablePagination, Chip, TextField, MenuItem,
  Grid, CircularProgress, Alert, Button, Dialog, DialogTitle,
  DialogContent, DialogActions, IconButton, Tooltip,
  Menu, Divider, ListItemIcon, ListItemText,
} from '@mui/material'
import DownloadIcon from '@mui/icons-material/Download'
import WifiIcon from '@mui/icons-material/Wifi'
import AcUnitIcon from '@mui/icons-material/AcUnit'
import TimerOffIcon from '@mui/icons-material/TimerOff'
import LockIcon from '@mui/icons-material/Lock'
import BoltIcon from '@mui/icons-material/Bolt'
import FilterAltIcon from '@mui/icons-material/FilterAlt'
import InventoryIcon from '@mui/icons-material/Inventory'
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import EditIcon from '@mui/icons-material/Edit'
import DeleteIcon from '@mui/icons-material/Delete'
import { fetchSessions, buildExportUrl, patchSession, deleteSession } from '../api/client'

const STATUS_COLORS = {
  'Pull Plug': 'success',
  'Fix Time': 'info',
  'Power Down': 'warning',
}

const STATUS_OPTIONS = ['Tous', 'Pull Plug', 'Fix Time', 'Power Down']

// Type de session (v1.10.0) — voir backend/app/session_kind.py
const KIND_OPTIONS = [
  { value: 'Tous',    label: 'Tous les types' },
  { value: 'charge',  label: 'Charges' },
  { value: 'precond', label: 'Préconditionnement' },
]

function formatDuration(minutes) {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  return h > 0 ? `${h}h${m.toString().padStart(2, '0')}` : `${m}min`
}

function toLocalDatetimeInput(isoStr) {
  if (!isoStr) return ''
  const d = new Date(isoStr)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function Sessions() {
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(20)
  const [endStatus, setEndStatus] = useState('Tous')
  const [kind, setKind] = useState('Tous')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [data, setData] = useState({ total: 0, items: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Edit dialog
  const [editSession, setEditSession] = useState(null)
  const [editEnergy, setEditEnergy] = useState('')
  const [editStart, setEditStart] = useState('')
  const [editEnd, setEditEnd] = useState('')
  const [editKind, setEditKind] = useState('auto')
  const [saving, setSaving] = useState(false)

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)

  // Menu d'export CSV
  const [exportAnchor, setExportAnchor] = useState(null)

  // Filtres actuellement affichés, réutilisés par les entrées du menu d'export.
  const activeFilters = {
    end_status: endStatus !== 'Tous' ? endStatus : undefined,
    start_date: startDate || undefined,
    end_date:   endDate   || undefined,
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = { page: page + 1, page_size: rowsPerPage }
      if (endStatus !== 'Tous') params.end_status = endStatus
      if (kind !== 'Tous') params.kind = kind
      if (startDate) params.start_date = startDate
      if (endDate) params.end_date = endDate
      const d = await fetchSessions(params)
      setData(d)
    } catch {
      setError('Impossible de charger les sessions')
    } finally {
      setLoading(false)
    }
  }, [page, rowsPerPage, endStatus, kind, startDate, endDate])

  useEffect(() => { load() }, [load])
  useEffect(() => { setPage(0) }, [endStatus, kind, startDate, endDate])

  const openEdit = (s) => {
    setEditSession(s)
    setEditEnergy(String(s.energy_kwh))
    setEditStart(toLocalDatetimeInput(s.start_time))
    setEditEnd(toLocalDatetimeInput(s.end_time))
    // 'auto' = la session suit la règle de détection automatique
    setEditKind(s.kind_locked ? s.kind : 'auto')
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const payload = {}
      const newEnergy = parseFloat(editEnergy)
      if (!isNaN(newEnergy) && newEnergy !== editSession.energy_kwh) payload.energy_kwh = newEnergy
      // PAS de `new Date(...).toISOString()` : le backend stocke des
      // horodatages NAIFS en heure locale, et la valeur d'un champ
      // `datetime-local` est déjà exactement cette forme. Convertir en UTC
      // retirait une heure en hiver et deux en été, à chaque enregistrement.
      //
      // Et on n'envoie que ce qui a CHANGÉ, comme pour l'énergie juste au
      // dessus : le champ est à la minute, donc un envoi inutile tronquerait
      // les secondes d'une session qu'on ne voulait pas toucher.
      if (editStart && editStart !== toLocalDatetimeInput(editSession.start_time))
        payload.start_time = editStart
      if (editEnd && editEnd !== toLocalDatetimeInput(editSession.end_time))
        payload.end_time = editEnd
      // 'auto' relâche le verrou → la règle reprend la main sur cette session
      if (editKind === 'auto') payload.kind_locked = false
      else                     payload.kind = editKind
      await patchSession(editSession.id, payload)
      setEditSession(null)
      load()
    } catch {
      setError('Erreur lors de la sauvegarde')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await deleteSession(deleteTarget.id)
      setDeleteTarget(null)
      load()
    } catch {
      setError('Erreur lors de la suppression')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2, flexWrap: 'wrap', gap: 1 }}>
        <Typography variant="h5" fontWeight={700}>Sessions de charge</Typography>
        <Button
          variant="outlined"
          size="small"
          startIcon={<DownloadIcon />}
          endIcon={<ArrowDropDownIcon />}
          onClick={(e) => setExportAnchor(e.currentTarget)}
        >
          Export CSV
        </Button>
        <Menu
          anchorEl={exportAnchor}
          open={!!exportAnchor}
          onClose={() => setExportAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        >
          <MenuItem
            component="a" download="sessions.csv"
            href={buildExportUrl({ ...activeFilters, kind: kind !== 'Tous' ? kind : undefined })}
            onClick={() => setExportAnchor(null)}
          >
            <ListItemIcon><FilterAltIcon fontSize="small" /></ListItemIcon>
            <ListItemText
              primary="Sessions affichées"
              secondary="Tous les filtres actifs"
              secondaryTypographyProps={{ variant: 'caption' }}
            />
          </MenuItem>
          <Divider />
          <MenuItem
            component="a" download="sessions-charges.csv"
            href={buildExportUrl({ ...activeFilters, kind: 'charge' })}
            onClick={() => setExportAnchor(null)}
          >
            <ListItemIcon><BoltIcon fontSize="small" sx={{ color: '#ffd60a' }} /></ListItemIcon>
            <ListItemText
              primary="Charges uniquement"
              secondary="Hors préconditionnement"
              secondaryTypographyProps={{ variant: 'caption' }}
            />
          </MenuItem>
          <MenuItem
            component="a" download="sessions-preconditionnement.csv"
            href={buildExportUrl({ ...activeFilters, kind: 'precond' })}
            onClick={() => setExportAnchor(null)}
          >
            <ListItemIcon><AcUnitIcon fontSize="small" sx={{ color: '#a855f7' }} /></ListItemIcon>
            <ListItemText
              primary="Préconditionnement uniquement"
              secondary="Chauffage / dégivrage habitacle"
              secondaryTypographyProps={{ variant: 'caption' }}
            />
          </MenuItem>
          <Divider />
          <MenuItem
            component="a" download="sessions-completes.csv"
            href={buildExportUrl({})}
            onClick={() => setExportAnchor(null)}
          >
            <ListItemIcon><InventoryIcon fontSize="small" /></ListItemIcon>
            <ListItemText
              primary="Tout l'historique"
              secondary="Sans aucun filtre"
              secondaryTypographyProps={{ variant: 'caption' }}
            />
          </MenuItem>
        </Menu>
      </Box>

      {/* Filtres */}
      <Paper sx={{ p: 2, mb: 3, borderRadius: 3 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={6} md={3}>
            <TextField
              select fullWidth size="small" label="Statut fin"
              value={endStatus} onChange={(e) => setEndStatus(e.target.value)}
            >
              {STATUS_OPTIONS.map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}
            </TextField>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <TextField
              select fullWidth size="small" label="Type"
              value={kind} onChange={(e) => setKind(e.target.value)}
            >
              {KIND_OPTIONS.map((k) => <MenuItem key={k.value} value={k.value}>{k.label}</MenuItem>)}
            </TextField>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <TextField
              fullWidth size="small" label="Date début" type="date"
              InputLabelProps={{ shrink: true }}
              value={startDate} onChange={(e) => setStartDate(e.target.value)}
            />
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <TextField
              fullWidth size="small" label="Date fin" type="date"
              InputLabelProps={{ shrink: true }}
              value={endDate} onChange={(e) => setEndDate(e.target.value)}
            />
          </Grid>
        </Grid>
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      <Paper sx={{ borderRadius: 3 }}>
        <TableContainer sx={{ overflowX: 'auto' }}>
          <Table size="small" sx={{ minWidth: 600 }}>
            <TableHead>
              <TableRow>
                <TableCell>Début</TableCell>
                <TableCell>Fin</TableCell>
                <TableCell align="right">Durée</TableCell>
                <TableCell align="right">Énergie (kWh)</TableCell>
                <TableCell align="right">HC (kWh)</TableCell>
                <TableCell align="right">HP (kWh)</TableCell>
                <TableCell align="right">Coût (€)</TableCell>
                <TableCell>Statut</TableCell>
                <TableCell align="center">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={9} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              ) : data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                    Aucune session trouvée
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((s) => (
                  <TableRow key={s.id} hover>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {new Date(s.start_time).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {new Date(s.end_time).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                    </TableCell>
                    <TableCell align="right">{formatDuration(s.duration_minutes)}</TableCell>
                    <TableCell align="right">{s.energy_kwh.toFixed(2)}</TableCell>
                    <TableCell align="right" sx={{ color: '#00b4d8' }}>{s.hc_kwh.toFixed(2)}</TableCell>
                    <TableCell align="right" sx={{ color: '#e85d04' }}>{s.hp_kwh.toFixed(2)}</TableCell>
                    <TableCell align="right" sx={{ color: '#06d6a0', fontWeight: 600 }}>
                      {s.cost_eur.toFixed(3)}
                    </TableCell>
                    <TableCell>
                      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                        <Chip
                          label={s.end_status}
                          color={STATUS_COLORS[s.end_status] || 'default'}
                          size="small" variant="outlined"
                        />
                        {s.source === 'udp' && (
                          <Chip
                            icon={<WifiIcon sx={{ fontSize: '12px !important' }} />}
                            label="UDP" size="small"
                            sx={{
                              bgcolor: 'rgba(0,180,216,0.12)', color: '#00b4d8',
                              border: '1px solid rgba(0,180,216,0.4)',
                              fontWeight: 600, fontSize: '0.65rem',
                            }}
                          />
                        )}
                        {s.source === 'xlsx' && (
                          <Tooltip title={
                            "Répartition HC/HP estimée, pas mesurée. La borne horodate le "
                            + "branchement et le débranchement, pas la charge : l'énergie est "
                            + "étalée sur toute la fenêtre, y compris les heures de soirée où "
                            + "la voiture attendait la minuterie de 23h41. L'énergie, elle, est "
                            + "exacte. Le coût affiché est un majorant (biais mesuré : +4,7 %)."
                          }>
                            <Chip
                              icon={<TimerOffIcon sx={{ fontSize: '12px !important' }} />}
                              label="HC/HP estimée" size="small"
                              sx={{
                                bgcolor: 'rgba(245,158,11,0.12)', color: '#f59e0b',
                                border: '1px solid rgba(245,158,11,0.40)',
                                fontWeight: 600, fontSize: '0.65rem',
                              }}
                            />
                          </Tooltip>
                        )}
                        {s.kind === 'precond' && (
                          <Tooltip title={s.kind_locked
                            ? 'Préconditionnement habitacle — type forcé manuellement'
                            : 'Préconditionnement habitacle (chauffage / dégivrage avant départ)'}>
                            <Chip
                              icon={<AcUnitIcon sx={{ fontSize: '12px !important' }} />}
                              label="Précond." size="small"
                              deleteIcon={<LockIcon sx={{ fontSize: '11px !important' }} />}
                              onDelete={s.kind_locked ? () => {} : undefined}
                              sx={{
                                bgcolor: 'rgba(124,58,237,0.14)', color: '#a855f7',
                                border: '1px solid rgba(168,85,247,0.45)',
                                fontWeight: 600, fontSize: '0.65rem',
                                '& .MuiChip-deleteIcon': { color: '#a855f7', cursor: 'default' },
                              }}
                            />
                          </Tooltip>
                        )}
                        {s.kind === 'charge' && s.kind_locked && (
                          <Tooltip title="Charge — type forcé manuellement">
                            <Chip
                              icon={<LockIcon sx={{ fontSize: '11px !important' }} />}
                              label="Charge" size="small" variant="outlined"
                              sx={{ fontWeight: 600, fontSize: '0.65rem', color: 'text.secondary' }}
                            />
                          </Tooltip>
                        )}
                      </Box>
                    </TableCell>
                    <TableCell align="center">
                      <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                        {s.source === 'udp' && (
                          <Tooltip title="Modifier">
                            <IconButton size="small" onClick={() => openEdit(s)}>
                              <EditIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        <Tooltip title="Supprimer">
                          <IconButton size="small" color="error" onClick={() => setDeleteTarget(s)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <TablePagination
          component="div"
          count={data.total}
          page={page}
          onPageChange={(_, p) => setPage(p)}
          rowsPerPage={rowsPerPage}
          onRowsPerPageChange={(e) => { setRowsPerPage(+e.target.value); setPage(0) }}
          rowsPerPageOptions={[20, 50, 100]}
          labelRowsPerPage="Lignes :"
          labelDisplayedRows={({ from, to, count }) => `${from}–${to} sur ${count}`}
        />
      </Paper>

      {/* Dialog édition */}
      <Dialog open={!!editSession} onClose={() => setEditSession(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Modifier la session</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '16px !important' }}>
          <TextField
            label="Début" type="datetime-local"
            InputLabelProps={{ shrink: true }}
            value={editStart}
            onChange={(e) => setEditStart(e.target.value)}
            fullWidth size="small"
          />
          <TextField
            label="Fin" type="datetime-local"
            InputLabelProps={{ shrink: true }}
            value={editEnd}
            onChange={(e) => setEditEnd(e.target.value)}
            fullWidth size="small"
          />
          <TextField
            label="Énergie (kWh)" type="number"
            inputProps={{ step: '0.01', min: '0' }}
            value={editEnergy}
            onChange={(e) => setEditEnergy(e.target.value)}
            fullWidth size="small"
          />
          <TextField
            select label="Type de session"
            value={editKind}
            onChange={(e) => setEditKind(e.target.value)}
            fullWidth size="small"
            helperText={editKind === 'auto'
              ? 'Déterminé par la règle de détection (Paramètres)'
              : 'Type forcé : la règle ne modifiera plus cette session'}
          >
            <MenuItem value="auto">Automatique</MenuItem>
            <MenuItem value="charge">Charge</MenuItem>
            <MenuItem value="precond">Préconditionnement</MenuItem>
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditSession(null)}>Annuler</Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? 'Sauvegarde...' : 'Enregistrer'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog confirmation suppression */}
      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Supprimer la session ?</DialogTitle>
        <DialogContent>
          {deleteTarget && (
            <Typography>
              {new Date(deleteTarget.start_time).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
              {' → '}
              {new Date(deleteTarget.end_time).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
              {' · '}{deleteTarget.energy_kwh.toFixed(2)} kWh
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>Annuler</Button>
          <Button variant="contained" color="error" onClick={handleDelete} disabled={deleting}>
            {deleting ? 'Suppression...' : 'Supprimer'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
