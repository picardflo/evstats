/**
 * Page Paramètres — configuration des tarifs EDF.
 *
 * V2 : gestion complète de l'historique des périodes tarifaires.
 * Chaque période a une date d'entrée en vigueur, les coûts sont
 * recalculés avec le bon tarif selon la date de chaque session.
 *
 * Workflow utilisateur :
 *  1. "Ajouter une période" → renseigner date, HC, HP, libellé
 *  2. "Recalculer" → applique les bons tarifs historiques à toutes les sessions
 *  3. Supprimer une période si erreur de saisie
 *
 * v1.10.0 : section « Préconditionnement habitacle » — déclaration des heures
 * de départ programmées dans les minuteries de climatisation de la voiture,
 * détection automatique des créneaux récurrents, reclassement de l'historique.
 *
 * v1.11.0 : section « Maintenance de la base » — état SQLite, VACUUM,
 * sauvegarde téléchargeable et restauration. La restauration arrête le
 * processus backend après avoir répondu : le container redémarre et tout se
 * réinitialise par le lifespan normal, sans bascule d'engine à chaud.
 *
 * v1.10.6 : section « Qualité de la répartition HC/HP » — explique pourquoi le
 * découpage HC/HP de l'historique importé est estimé et non mesuré. Elle vit
 * ici, à côté des règles HC/HP qu'elle qualifie, plutôt que sur le Dashboard
 * où le pavé d'explication écrasait les chiffres qu'il devait seulement nuancer.
 */
import React, { useState, useEffect, useCallback } from 'react'
import {
  Box, Typography, Paper, TextField, Button, Alert, CircularProgress,
  Divider, Grid, Chip, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, IconButton, Dialog, DialogTitle, DialogContent,
  DialogActions, Checkbox, FormControlLabel, FormGroup, Switch, Tooltip,
  LinearProgress, Stack,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/Delete'
import RecyclingIcon from '@mui/icons-material/Recycling'
import SaveIcon from '@mui/icons-material/Save'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import AcUnitIcon from '@mui/icons-material/AcUnit'
import QueryStatsIcon from '@mui/icons-material/QueryStats'
import TimerOffIcon from '@mui/icons-material/TimerOff'
import StorageIcon from '@mui/icons-material/Storage'
import DownloadIcon from '@mui/icons-material/Download'
import CompressIcon from '@mui/icons-material/Compress'
import RestoreIcon from '@mui/icons-material/Restore'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import {
  fetchTariffConfig, fetchTariffPeriods, addTariffPeriod,
  deleteTariffPeriod, recalculateCosts, fetchTariffRule, updateTariffRule,
  fetchPrecondRule, updatePrecondRule, analyzePrecondSlots, reclassifySessions,
  fetchMonthlyStats,
  fetchDbStats, vacuumDb, dbBackupUrl, inspectDbBackup, restoreDb, waitForApi,
} from '../api/client'

const DAY_LABELS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']

function fmtTime(h, m) {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}
function parseTime(str) {
  const [h, m] = (str || '00:00').split(':').map(Number)
  return { h: isNaN(h) ? 0 : h, m: isNaN(m) ? 0 : m }
}

export default function Settings() {
  const [config, setConfig]         = useState(null)
  const [periods, setPeriods]       = useState([])
  const [loading, setLoading]       = useState(true)
  const [recalcLoading, setRecalcLoading] = useState(false)
  const [success, setSuccess]       = useState(null)
  const [error, setError]           = useState(null)

  // Formulaire nouvelle période tarifaire
  const [dialogOpen, setDialogOpen] = useState(false)
  const [newFrom, setNewFrom]       = useState('')
  const [newHc, setNewHc]           = useState('')
  const [newHp, setNewHp]           = useState('')
  const [newLabel, setNewLabel]     = useState('')
  const [addLoading, setAddLoading] = useState(false)

  // Règles HC/HP éditables
  const [rule, setRule]             = useState(null)
  const [editDays, setEditDays]     = useState([])
  const [editWindows, setEditWindows] = useState([])
  const [editLabel, setEditLabel]   = useState('')
  const [ruleLoading, setRuleLoading] = useState(false)
  // Formulaire ajout plage HC
  const [newWinStart, setNewWinStart] = useState('23:30')
  const [newWinEnd, setNewWinEnd]     = useState('07:30')

  const loadData = useCallback(async () => {
    try {
      const [cfg, ps, rl] = await Promise.all([
        fetchTariffConfig(), fetchTariffPeriods(), fetchTariffRule(),
      ])
      setConfig(cfg)
      setPeriods(ps)
      setRule(rl)
      setEditDays(rl.full_hc_days)
      setEditWindows(rl.hc_windows)
      setEditLabel(rl.label)
    } catch {
      setError('Impossible de charger la configuration')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const handleAdd = async () => {
    setAddLoading(true)
    setSuccess(null)
    setError(null)
    try {
      await addTariffPeriod({
        valid_from: newFrom,
        price_hc:   parseFloat(newHc) / 100,
        price_hp:   parseFloat(newHp) / 100,
        label:      newLabel,
      })
      setDialogOpen(false)
      setNewFrom(''); setNewHc(''); setNewHp(''); setNewLabel('')
      setSuccess('Période ajoutée. Pensez à recalculer les coûts.')
      loadData()
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors de l\'ajout')
    } finally {
      setAddLoading(false)
    }
  }

  const handleDelete = async (id) => {
    setSuccess(null); setError(null)
    try {
      await deleteTariffPeriod(id)
      setSuccess('Période supprimée.')
      loadData()
    } catch (e) {
      setError(e.response?.data?.detail || 'Erreur lors de la suppression')
    }
  }

  const handleRecalc = async () => {
    setRecalcLoading(true)
    setSuccess(null); setError(null)
    try {
      const result = await recalculateCosts()
      setSuccess(`${result.updated} sessions recalculées (HC/HP + coûts) avec règles et tarifs historiques.`)
    } catch {
      setError('Erreur lors du recalcul')
    } finally {
      setRecalcLoading(false)
    }
  }

  const handleSaveRule = async () => {
    setRuleLoading(true)
    setSuccess(null); setError(null)
    try {
      const saved = await updateTariffRule({
        full_hc_days: editDays,
        hc_windows:   editWindows,
        label:        editLabel,
      })
      setRule(saved)
      setSuccess('Règles HC/HP enregistrées. Pensez à recalculer HC/HP + coûts pour mettre à jour l\'historique.')
    } catch {
      setError('Erreur lors de la sauvegarde des règles')
    } finally {
      setRuleLoading(false)
    }
  }

  const toggleDay = (day) => {
    setEditDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
    )
  }

  const addWindow = () => {
    const s = parseTime(newWinStart)
    const e = parseTime(newWinEnd)
    setEditWindows(prev => [...prev, { start_h: s.h, start_m: s.m, end_h: e.h, end_m: e.m }])
  }

  const removeWindow = (idx) => {
    setEditWindows(prev => prev.filter((_, i) => i !== idx))
  }

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>

  return (
    <Box>
      <Typography variant="h5" fontWeight={700} gutterBottom>Paramètres</Typography>

      {success && <Alert severity="success" sx={{ mb: 2 }}>{success}</Alert>}
      {error   && <Alert severity="error"   sx={{ mb: 2 }}>{error}</Alert>}

      {/* Tarif actif */}
      {config && (
        <Paper sx={{ p: 2.5, borderRadius: 3, mb: 3, maxWidth: { sm: 500 } }}>
          <Typography variant="h6" fontWeight={600} gutterBottom>Tarif actif</Typography>
          <Box sx={{ display: 'flex', gap: 3 }}>
            <Box>
              <Typography variant="caption" color="text.secondary">HC</Typography>
              <Typography variant="h5" fontWeight={700} color="#00b4d8">
                {(config.price_hc * 100).toFixed(2)} <Typography component="span" variant="body2">c€/kWh</Typography>
              </Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">HP</Typography>
              <Typography variant="h5" fontWeight={700} color="#e85d04">
                {(config.price_hp * 100).toFixed(2)} <Typography component="span" variant="body2">c€/kWh</Typography>
              </Typography>
            </Box>
          </Box>
          <Typography variant="caption" color="text.secondary">
            Mis à jour le {new Date(config.updated_at).toLocaleString('fr-FR')}
          </Typography>
        </Paper>
      )}

      {/* Historique des périodes tarifaires */}
      <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
          <Box>
            <Typography variant="h6" fontWeight={600}>Historique des tarifs EDF</Typography>
            <Typography variant="body2" color="text.secondary">
              Chaque session utilise le tarif de sa période lors du recalcul.
            </Typography>
          </Box>
          <Button variant="contained" size="small" startIcon={<AddIcon />} onClick={() => setDialogOpen(true)}>
            Ajouter
          </Button>
        </Box>

        <TableContainer sx={{ overflowX: 'auto' }}>
          <Table size="small" sx={{ minWidth: 420 }}>
            <TableHead>
              <TableRow>
                <TableCell>En vigueur depuis</TableCell>
                <TableCell>Libellé</TableCell>
                <TableCell align="right">HC (c€/kWh)</TableCell>
                <TableCell align="right">HP (c€/kWh)</TableCell>
                <TableCell align="right"></TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {periods.map((p, i) => (
                <TableRow key={p.id} hover>
                  <TableCell>
                    {new Date(p.valid_from).toLocaleDateString('fr-FR')}
                    {i === 0 && <Chip label="actif" color="success" size="small" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{p.label || '—'}</TableCell>
                  <TableCell align="right" sx={{ color: '#00b4d8' }}>{(p.price_hc * 100).toFixed(2)}</TableCell>
                  <TableCell align="right" sx={{ color: '#e85d04' }}>{(p.price_hp * 100).toFixed(2)}</TableCell>
                  <TableCell align="right">
                    <IconButton size="small" color="error" onClick={() => handleDelete(p.id)} disabled={periods.length <= 1}>
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        <Divider sx={{ my: 2 }} />

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Button
            variant="outlined"
            color="warning"
            startIcon={recalcLoading ? <CircularProgress size={16} /> : <RecyclingIcon />}
            onClick={handleRecalc}
            disabled={recalcLoading}
          >
            Recalculer HC/HP + coûts
          </Button>
          <Typography variant="caption" color="text.secondary">
            Recalcule la répartition HC/HP et le coût de chaque session selon les règles et tarifs historiques actifs.
          </Typography>
        </Box>
      </Paper>

      {/* Règles HC/HP — éditables */}
      {rule && (
        <Paper sx={{ p: 3, borderRadius: 3 }}>
          <Typography variant="h6" fontWeight={600} gutterBottom>Règles HC/HP</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Configurez les jours et plages horaires classés Heures Creuses selon votre contrat.
            Après modification, utilisez "Recalculer HC/HP + coûts" pour mettre à jour l'historique.
          </Typography>

          {/* Libellé du contrat */}
          <TextField
            fullWidth size="small" label="Libellé du contrat"
            value={editLabel} onChange={e => setEditLabel(e.target.value)}
            placeholder="Ex: EDF HC/HP + Week-end + Mercredi"
            sx={{ mb: 2.5, maxWidth: { sm: 420 } }}
          />

          {/* Jours entièrement HC */}
          <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 0.5 }}>
            Jours entièrement en Heures Creuses
          </Typography>
          <FormGroup row sx={{ mb: 2.5 }}>
            {DAY_LABELS.map((label, idx) => (
              <FormControlLabel
                key={idx}
                control={
                  <Checkbox
                    size="small"
                    checked={editDays.includes(idx)}
                    onChange={() => toggleDay(idx)}
                    sx={{ color: '#00b4d8', '&.Mui-checked': { color: '#00b4d8' } }}
                  />
                }
                label={<Typography variant="body2">{label}</Typography>}
              />
            ))}
          </FormGroup>

          {/* Plages horaires HC */}
          <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
            Plages horaires Heures Creuses <Typography component="span" variant="caption" color="text.secondary">(sur les autres jours)</Typography>
          </Typography>

          {editWindows.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              Aucune plage définie — tous les instants seront classés HP.
            </Typography>
          )}

          {editWindows.map((w, idx) => (
            <Box key={idx} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.75 }}>
              <Chip
                label={`${fmtTime(w.start_h, w.start_m)} → ${fmtTime(w.end_h, w.end_m)}`}
                color="info" size="small"
              />
              <IconButton size="small" color="error" onClick={() => removeWindow(idx)}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Box>
          ))}

          {/* Ajout d'une plage */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
            <TextField
              size="small" type="time" label="Début HC" value={newWinStart}
              onChange={e => setNewWinStart(e.target.value)}
              InputLabelProps={{ shrink: true }} sx={{ width: 130 }}
            />
            <Typography variant="body2" color="text.secondary">→</Typography>
            <TextField
              size="small" type="time" label="Fin HC" value={newWinEnd}
              onChange={e => setNewWinEnd(e.target.value)}
              InputLabelProps={{ shrink: true }} sx={{ width: 130 }}
            />
            <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={addWindow}>
              Ajouter la plage
            </Button>
          </Box>

          <Divider sx={{ my: 2.5 }} />

          {/* Note Tempo */}
          <Box sx={{ display: 'flex', gap: 1, p: 1.5, borderRadius: 2, bgcolor: 'rgba(255,255,255,0.04)', mb: 2 }}>
            <InfoOutlinedIcon fontSize="small" sx={{ color: 'text.secondary', mt: 0.2, flexShrink: 0 }} />
            <Box>
              <Typography variant="subtitle2" fontWeight={600}>Tarif Tempo EDF — non supporté</Typography>
              <Typography variant="body2" color="text.secondary">
                Le tarif Tempo repose sur une <strong>couleur de jour</strong> (Bleu / Blanc / Rouge) publiée chaque
                soir par RTE pour le lendemain. Chaque couleur a ses propres plages HC/HP et tarifs.
                Intégrer le Tempo nécessiterait d'interroger l'API RTE en temps réel (ou de tenir un
                calendrier des couleurs à jour manuellement), et d'adapter le moteur de calcul pour
                gérer trois niveaux de prix. Cette évolution est identifiée en roadmap mais hors scope
                de la version actuelle.
              </Typography>
            </Box>
          </Box>

          <Button
            variant="contained"
            startIcon={ruleLoading ? <CircularProgress size={16} /> : <SaveIcon />}
            onClick={handleSaveRule}
            disabled={ruleLoading}
          >
            Enregistrer les règles
          </Button>
        </Paper>
      )}

      {/* Préconditionnement habitacle (v1.10.0) */}
      <SplitQualityInfo />

      <PrecondSettings />

      <DbMaintenance />

      {/* Dialog ajout période */}
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Nouvelle période tarifaire</DialogTitle>
        <DialogContent>
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid item xs={12}>
              <TextField fullWidth size="small" label="En vigueur depuis" type="date"
                InputLabelProps={{ shrink: true }} value={newFrom}
                onChange={(e) => setNewFrom(e.target.value)} />
            </Grid>
            <Grid item xs={6}>
              <TextField fullWidth size="small" label="HC (c€/kWh)" type="number"
                inputProps={{ step: '0.01' }} value={newHc}
                onChange={(e) => setNewHc(e.target.value)} helperText="Ex: 17.24" />
            </Grid>
            <Grid item xs={6}>
              <TextField fullWidth size="small" label="HP (c€/kWh)" type="number"
                inputProps={{ step: '0.01' }} value={newHp}
                onChange={(e) => setNewHp(e.target.value)} helperText="Ex: 23.05" />
            </Grid>
            <Grid item xs={12}>
              <TextField fullWidth size="small" label="Libellé (optionnel)" value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)} placeholder="Ex: Révision août 2026" />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)}>Annuler</Button>
          <Button variant="contained" onClick={handleAdd} disabled={addLoading || !newFrom || !newHc || !newHp}>
            {addLoading ? <CircularProgress size={16} /> : 'Ajouter'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}


/**
 * Section « Qualité de la répartition HC/HP » (v1.10.6).
 *
 * La borne Morec horodate le BRANCHEMENT et le DÉBRANCHEMENT, pas la charge :
 * sa colonne « Durée de charge » vaut exactement (fin - début) sur 494/494
 * enregistrements de l'export. Comme la voiture a une minuterie calée juste
 * après le début des heures creuses, l'énergie des sessions importées est
 * étalée sur des heures de soirée où rien ne se consommait.
 *
 * Conséquence : leur coût est un majorant et leur part HC un minorant.
 * L'ÉNERGIE, elle, est exacte — vérifiée au centième contre les agrégats
 * calculés par la borne. D'où le conseil : comparer les périodes en kWh.
 *
 * Rien n'est corrigé : la vraie fenêtre de charge historique est perdue, une
 * reconstruction ne serait plus une mesure. On se contente de le signaler.
 */
function SplitQualityInfo() {
  const [stats, setStats] = useState(null)

  useEffect(() => {
    fetchMonthlyStats()
      .then(setStats)
      .catch(() => setStats([]))     // section informative : un échec la masque
  }, [])

  if (!stats || stats.length === 0) return null

  const total = stats.reduce((a, r) => a + r.energy_kwh, 0)
  const est   = stats.reduce((a, r) => a + (r.estimated_kwh || 0), 0)
  const nEst  = stats.reduce((a, r) => a + (r.estimated_sessions || 0), 0)
  if (est <= 0.01 || total <= 0) return null

  const pct = (est / total) * 100
  const mesuré = stats.filter((r) => (r.estimated_kwh || 0) === 0).map((r) => r.month)
  const premierMesuré = mesuré.length > 0 ? mesuré.sort()[0] : null

  return (
    // mt (et non mb) : le bloc « Règles HC/HP » qui précède n'a pas de marge
    // basse, c'est au suivant de poser l'écart — même convention que
    // PrecondSettings, sinon les deux cartes se touchent.
    <Paper sx={{ p: 3, borderRadius: 3, mt: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <TimerOffIcon sx={{ color: '#f59e0b' }} />
        <Typography variant="h6" fontWeight={600}>Qualité de la répartition HC/HP</Typography>
      </Box>

      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Les règles ci-dessus ne s'appliquent correctement que si l'on sait <em>quand</em> la
        voiture a réellement tiré du courant. Ce n'est pas le cas sur tout l'historique.
      </Typography>

      <Grid container spacing={2} sx={{ mb: 2 }}>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Énergie estimée</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: '#f59e0b' }}>
            {est.toFixed(0)} <Typography component="span" variant="body2" color="text.secondary">kWh</Typography>
          </Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Part de l'historique</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: '#f59e0b' }}>
            {pct.toFixed(0)} <Typography component="span" variant="body2" color="text.secondary">%</Typography>
          </Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Sessions concernées</Typography>
          <Typography variant="h6" fontWeight={700}>{nEst}</Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Mesuré depuis</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: '#06d6a0' }}>
            {premierMesuré || '—'}
          </Typography>
        </Grid>
      </Grid>

      <Divider sx={{ my: 2 }} />

      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Pourquoi.</strong> La borne horodate le branchement et le débranchement,
        pas la charge : sa durée déclarée vaut exactement (fin − début) sur la totalité de
        l'export. Comme la voiture attend la minuterie calée après le début des heures
        creuses, l'énergie des sessions importées est étalée sur des heures de soirée où
        rien ne se consommait.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Effet.</strong> Sur ces sessions, le coût est un <strong>majorant</strong> et
        la part HC un <strong>minorant</strong>. Biais mesuré à <strong>+4,7 %</strong> en
        recalculant 128 sessions récentes sur leur vraie fenêtre de charge. Les sessions
        captées en direct par le poller UDP ne sont pas concernées.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Ce qui reste exact.</strong> L'énergie, partout — vérifiée au centième contre
        les agrégats calculés par la borne elle-même. C'est donc en <strong>kWh</strong>, et
        non en euros, qu'il faut comparer deux périodes à cheval sur {premierMesuré || 'la bascule'}.
      </Typography>
      <Typography variant="body2" color="text.secondary">
        <strong>Pourquoi on ne corrige pas.</strong> La vraie fenêtre de charge historique est
        perdue : la borne ne donne que branchement et débranchement. Toute correction serait
        une reconstruction, pas une mesure, et remplacerait un biais connu et borné par un
        chiffre faussement précis.
      </Typography>
    </Paper>
  )
}


/**
 * Section « Préconditionnement habitacle » (v1.10.0).
 *
 * La Nissan LEAF dispose de deux minuteries de climatisation ; l'heure qu'on y
 * règle est l'heure de FIN du cycle (« heure de départ »), par pas de 10 min.
 * On recopie ici ces heures : la détection compare la fin de chaque session
 * à ces créneaux, à la tolérance près.
 *
 * L'avance de déclenchement n'étant pas documentée par Nissan et variant avec
 * le froid, le bouton « Analyser l'historique » permet de régler les créneaux
 * sur les données réelles plutôt que de mémoire.
 */
function PrecondSettings() {
  const [rule, setRule]         = useState(null)
  const [newDeparture, setNewDeparture] = useState('05:50')
  const [saving, setSaving]     = useState(false)
  const [msg, setMsg]           = useState(null)
  const [err, setErr]           = useState(null)

  const [analysis, setAnalysis]       = useState(null)
  const [analyzing, setAnalyzing]     = useState(false)
  const [reclassifying, setReclassifying] = useState(false)
  const [preview, setPreview]         = useState(null)   // résultat du dry-run

  useEffect(() => {
    fetchPrecondRule().then(setRule).catch(() => setErr('Impossible de charger la règle de préconditionnement'))
  }, [])

  const patch = (changes) => setRule((r) => ({ ...r, ...changes }))

  const addDeparture = () => {
    if (!/^\d{2}:\d{2}$/.test(newDeparture)) return
    if (rule.departures.includes(newDeparture)) return
    patch({ departures: [...rule.departures, newDeparture].sort() })
  }

  const removeDeparture = (dep) =>
    patch({ departures: rule.departures.filter((d) => d !== dep) })

  const handleSave = async () => {
    setSaving(true); setErr(null); setMsg(null); setPreview(null)
    try {
      const saved = await updatePrecondRule({
        enabled:          rule.enabled,
        departures:       rule.departures,
        tolerance_min:    Number(rule.tolerance_min),
        max_duration_min: Number(rule.max_duration_min),
        min_energy_kwh:   Number(rule.min_energy_kwh),
        max_energy_kwh:   Number(rule.max_energy_kwh),
      })
      setRule(saved)
      setMsg('Règle enregistrée. Lancez « Reclasser l\u2019historique » pour l\u2019appliquer aux sessions existantes.')
    } catch (e) {
      setErr(e?.response?.data?.detail || 'Erreur lors de l\u2019enregistrement')
    } finally {
      setSaving(false)
    }
  }

  const handleAnalyze = async () => {
    setAnalyzing(true); setErr(null); setMsg(null)
    try {
      setAnalysis(await analyzePrecondSlots())
    } catch {
      setErr('Erreur lors de l\u2019analyse de l\u2019historique')
    } finally {
      setAnalyzing(false)
    }
  }

  const applySuggested = () => {
    patch({ departures: [...analysis.suggested_departures] })
    setMsg('Créneaux détectés appliqués — pensez à enregistrer la règle.')
  }

  // Deux temps : simulation, puis écriture après confirmation.
  const handleReclassify = async (confirmed) => {
    setReclassifying(true); setErr(null); setMsg(null)
    try {
      const res = await reclassifySessions(!confirmed)
      if (confirmed) {
        setPreview(null)
        setMsg(`Historique reclassé : ${res.changed} changement(s), ${res.precond} session(s) de préconditionnement au total.`)
      } else {
        setPreview(res)
      }
    } catch {
      setErr('Erreur lors du reclassement')
    } finally {
      setReclassifying(false)
    }
  }

  if (!rule) return null

  return (
    <Paper sx={{ p: 3, borderRadius: 3, mt: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
        <AcUnitIcon sx={{ color: '#a855f7' }} />
        <Typography variant="h6" fontWeight={600}>Préconditionnement habitacle</Typography>
        <Box sx={{ flexGrow: 1 }} />
        <FormControlLabel
          control={
            <Switch
              checked={rule.enabled}
              onChange={(e) => patch({ enabled: e.target.checked })}
              sx={{ '& .Mui-checked': { color: '#a855f7' }, '& .Mui-checked + .MuiSwitch-track': { bgcolor: '#a855f7' } }}
            />
          }
          label={<Typography variant="body2">{rule.enabled ? 'Activée' : 'Désactivée'}</Typography>}
        />
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
        Les sessions courtes du matin correspondent au chauffage/dégivrage de l&apos;habitacle programmé
        dans la voiture. Recopiez ici les <strong>heures de départ</strong> réglées dans les minuteries de
        climatisation : le cycle s&apos;arrête à cette heure, c&apos;est donc la <strong>fin</strong> de session
        qui sert de repère.
      </Typography>

      {/* Créneaux déclarés */}
      <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>
        Heures de départ programmées
        <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
          (la voiture en accepte deux, par pas de 10 min)
        </Typography>
      </Typography>

      {rule.departures.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Aucun créneau — aucune session ne sera classée en préconditionnement.
        </Typography>
      ) : (
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 1 }}>
          {rule.departures.map((dep) => (
            <Chip
              key={dep} label={dep} onDelete={() => removeDeparture(dep)}
              sx={{
                bgcolor: 'rgba(124,58,237,0.14)', color: '#a855f7',
                border: '1px solid rgba(168,85,247,0.45)', fontWeight: 600,
                '& .MuiChip-deleteIcon': { color: '#a855f7' },
              }}
            />
          ))}
        </Box>
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
        <TextField
          size="small" type="time" label="Heure de départ" value={newDeparture}
          onChange={(e) => setNewDeparture(e.target.value)}
          inputProps={{ step: 600 }}
          InputLabelProps={{ shrink: true }} sx={{ width: 150 }}
        />
        <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={addDeparture}>
          Ajouter le créneau
        </Button>
      </Box>

      <Divider sx={{ my: 2.5 }} />

      {/* Garde-fous */}
      <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1.5 }}>
        Critères de reconnaissance
      </Typography>
      <Grid container spacing={2} sx={{ mb: 1 }}>
        <Grid item xs={6} sm={3}>
          <TextField
            fullWidth size="small" type="number" label="Tolérance (min)"
            value={rule.tolerance_min} onChange={(e) => patch({ tolerance_min: e.target.value })}
            inputProps={{ min: 0, step: 1 }}
            helperText="Écart admis sur la fin"
          />
        </Grid>
        <Grid item xs={6} sm={3}>
          <TextField
            fullWidth size="small" type="number" label="Durée max (min)"
            value={rule.max_duration_min} onChange={(e) => patch({ max_duration_min: e.target.value })}
            inputProps={{ min: 1, step: 5 }}
            helperText="2 h via l'appli NissanConnect"
          />
        </Grid>
        <Grid item xs={6} sm={3}>
          <TextField
            fullWidth size="small" type="number" label="Énergie min (kWh)"
            value={rule.min_energy_kwh} onChange={(e) => patch({ min_energy_kwh: e.target.value })}
            inputProps={{ min: 0, step: 0.1 }}
          />
        </Grid>
        <Grid item xs={6} sm={3}>
          <TextField
            fullWidth size="small" type="number" label="Énergie max (kWh)"
            value={rule.max_energy_kwh} onChange={(e) => patch({ max_energy_kwh: e.target.value })}
            inputProps={{ min: 0, step: 0.5 }}
            helperText="Une vraie charge fait 7 kWh+"
          />
        </Grid>
      </Grid>

      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center', mt: 2 }}>
        <Button
          variant="contained"
          startIcon={saving ? <CircularProgress size={16} /> : <SaveIcon />}
          onClick={handleSave} disabled={saving}
        >
          Enregistrer la règle
        </Button>
        <Button
          variant="outlined"
          startIcon={analyzing ? <CircularProgress size={16} /> : <QueryStatsIcon />}
          onClick={handleAnalyze} disabled={analyzing}
        >
          Analyser l&apos;historique
        </Button>
        <Button
          variant="outlined" color="secondary"
          startIcon={reclassifying ? <CircularProgress size={16} /> : <RecyclingIcon />}
          onClick={() => handleReclassify(false)} disabled={reclassifying}
        >
          Reclasser l&apos;historique
        </Button>
      </Box>

      {msg && <Alert severity="success" sx={{ mt: 2 }} onClose={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert severity="error" sx={{ mt: 2 }} onClose={() => setErr(null)}>{err}</Alert>}

      {/* Confirmation du reclassement (dry-run) */}
      {preview && (
        <Alert
          severity={preview.changed > 0 ? 'warning' : 'info'}
          sx={{ mt: 2 }}
          action={preview.changed > 0 && (
            <Button size="small" variant="contained" onClick={() => handleReclassify(true)} disabled={reclassifying}>
              Appliquer
            </Button>
          )}
        >
          {preview.changed > 0
            ? `${preview.changed} session(s) changeraient de type — ${preview.precond} seraient classées en préconditionnement.`
            : 'Aucun changement : l\u2019historique correspond déjà à la règle.'}
          {preview.locked_skipped > 0 && ` ${preview.locked_skipped} session(s) au type forcé seront préservées.`}
        </Alert>
      )}

      {/* Créneaux détectés dans l'historique */}
      {analysis && (
        <Box sx={{ mt: 2.5 }}>
          <Divider sx={{ mb: 2 }} />
          <Typography variant="subtitle2" fontWeight={600} gutterBottom>
            Créneaux détectés — {analysis.candidates} session(s) courte(s) analysée(s)
          </Typography>
          {analysis.clusters.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Aucun créneau récurrent trouvé (il en faut au moins 3 à la même heure).
              Élargissez les plafonds d&apos;énergie ou de durée si vos sessions sortent des critères.
            </Typography>
          ) : (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Fin (arrondie)</TableCell>
                      <TableCell align="right">Sessions</TableCell>
                      <TableCell align="right">Moyenne (kWh)</TableCell>
                      <TableCell align="right">Durée moy.</TableCell>
                      <TableCell>Période observée</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {analysis.clusters.map((c) => (
                      <TableRow key={c.departure} hover>
                        <TableCell>
                          <Chip
                            label={c.departure} size="small"
                            color={analysis.suggested_departures.includes(c.departure) ? 'secondary' : 'default'}
                            variant={analysis.suggested_departures.includes(c.departure) ? 'filled' : 'outlined'}
                          />
                        </TableCell>
                        <TableCell align="right">{c.sessions}</TableCell>
                        <TableCell align="right">{c.avg_energy_kwh.toFixed(2)}</TableCell>
                        <TableCell align="right">{Math.round(c.avg_duration_min)} min</TableCell>
                        <TableCell sx={{ color: 'text.secondary', fontSize: '0.78rem' }}>
                          {new Date(c.first_seen).toLocaleDateString('fr-FR')} → {new Date(c.last_seen).toLocaleDateString('fr-FR')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {analysis.suggested_departures.length > 0 && (
                <Tooltip title="Remplace les créneaux déclarés par ceux détectés">
                  <Button size="small" variant="outlined" sx={{ mt: 1.5 }} onClick={applySuggested}>
                    Appliquer les créneaux détectés ({analysis.suggested_departures.join(', ')})
                  </Button>
                </Tooltip>
              )}
            </>
          )}
        </Box>
      )}

      {/* Angle mort connu */}
      <Box sx={{ display: 'flex', gap: 1, p: 1.5, borderRadius: 2, bgcolor: 'rgba(255,255,255,0.04)', mt: 2.5 }}>
        <InfoOutlinedIcon fontSize="small" sx={{ color: 'text.secondary', mt: 0.2, flexShrink: 0 }} />
        <Typography variant="body2" color="text.secondary">
          Les matins où la voiture <strong>charge encore</strong> à l&apos;heure du préconditionnement, celui-ci
          s&apos;ajoute à la session de charge en cours et n&apos;apparaît pas séparément. Les totaux de
          préconditionnement sont donc un plancher, pas une mesure exhaustive.
        </Typography>
      </Box>
    </Paper>
  )
}


// ── Maintenance de la base SQLite (v1.11.0) ──────────────────────────────────

const RESTORE_CONFIRM = 'RESTAURER'

function fmtBytes(n) {
  if (n == null) return '—'
  if (n < 1024) return `${n} o`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} Ko`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} Mo`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} Go`
}

function fmtWhen(iso) {
  if (!iso) return 'jamais'
  const d = new Date(iso)
  return isNaN(d) ? iso : d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
}

function DbMaintenance() {
  const [stats, setStats]     = useState(null)
  const [busy, setBusy]       = useState(null)   // 'vacuum' | 'restore' | null
  const [msg, setMsg]         = useState(null)   // { severity, text }
  const [dialogOpen, setDialogOpen] = useState(false)

  const load = useCallback(() => {
    fetchDbStats().then(setStats).catch(() => setStats(null))
  }, [])
  useEffect(() => { load() }, [load])

  async function handleVacuum() {
    setBusy('vacuum'); setMsg(null)
    try {
      const r = await vacuumDb()
      setMsg({
        severity: r.reclaimed_bytes > 0 ? 'success' : 'info',
        text: r.reclaimed_bytes > 0
          ? `Base compactée : ${fmtBytes(r.reclaimed_bytes)} récupérés (${fmtBytes(r.before_bytes)} → ${fmtBytes(r.after_bytes)}) en ${r.duration_ms} ms.`
          : `Base déjà compacte : rien à récupérer (${r.duration_ms} ms).`,
      })
      load()
    } catch (e) {
      // 409 = le poller tient le verrou d'écriture ; ce n'est pas une erreur grave.
      setMsg({
        severity: e?.response?.status === 409 ? 'warning' : 'error',
        text: e?.response?.data?.detail || 'Échec du compactage.',
      })
    } finally {
      setBusy(null)
    }
  }

  if (!stats) return null

  const sessions = stats.tables?.chargingsession ?? 0

  return (
    // mt et non mb : même convention que les cartes précédentes de la page.
    <Paper sx={{ p: 3, borderRadius: 3, mt: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <StorageIcon sx={{ color: '#06b6d4' }} />
        <Typography variant="h6" fontWeight={600}>Maintenance de la base</Typography>
        {!stats.integrity_ok && (
          <Chip size="small" color="error" icon={<WarningAmberIcon />} label="Intégrité en défaut" />
        )}
      </Box>

      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Toute l'application tient dans un seul fichier SQLite. Les sauvegardes produites ici
        sont des instantanés cohérents, pris pendant que le poller écrit.
      </Typography>

      <Grid container spacing={2} sx={{ mb: 2 }}>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Taille de la base</Typography>
          <Typography variant="h6" fontWeight={700}>{fmtBytes(stats.file_bytes)}</Typography>
          <Typography variant="caption" color="text.secondary">
            {sessions} session{sessions > 1 ? 's' : ''}
          </Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Espace récupérable</Typography>
          <Typography variant="h6" fontWeight={700}
            sx={{ color: stats.vacuum_recommended ? '#f59e0b' : 'text.primary' }}>
            {fmtBytes(stats.free_bytes)}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {stats.free_pct} % du fichier
          </Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Photos téléversées</Typography>
          <Typography variant="h6" fontWeight={700}>{fmtBytes(stats.images_bytes)}</Typography>
          <Typography variant="caption" color="text.secondary">
            {stats.images_count} fichier{stats.images_count > 1 ? 's' : ''}
          </Typography>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Typography variant="caption" color="text.secondary">Dernière sauvegarde</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: '#06d6a0' }}>
            {stats.last_backup ? fmtWhen(stats.last_backup).split(' ')[0] : '—'}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            depuis cette page
          </Typography>
        </Grid>
      </Grid>

      {msg && <Alert severity={msg.severity} sx={{ mb: 2 }} onClose={() => setMsg(null)}>{msg.text}</Alert>}
      {busy && <LinearProgress sx={{ mb: 2 }} />}

      <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
        <Button variant="contained" startIcon={<DownloadIcon />}
          href={dbBackupUrl(false)} disabled={!!busy}>
          Télécharger la base
        </Button>
        <Button variant="outlined" startIcon={<DownloadIcon />}
          href={dbBackupUrl(true)} disabled={!!busy}>
          Base + photos (.zip)
        </Button>
        <Tooltip title={stats.vacuum_recommended
          ? `${fmtBytes(stats.free_bytes)} de pages libres : le compactage vaut le coup.`
          : `Seulement ${fmtBytes(stats.free_bytes)} de pages libres — le compactage est possible, mais ne changera presque rien.`}>
          <span>
            <Button variant="outlined" startIcon={<CompressIcon />}
              onClick={handleVacuum} disabled={!!busy}
              color={stats.vacuum_recommended ? 'warning' : 'primary'}>
              Optimiser (VACUUM)
              {stats.vacuum_recommended && (
                <Chip size="small" color="warning" label="recommandé" sx={{ ml: 1 }} />
              )}
            </Button>
          </span>
        </Tooltip>
        <Box sx={{ flexGrow: 1 }} />
        <Button variant="outlined" color="error" startIcon={<RestoreIcon />}
          onClick={() => setDialogOpen(true)} disabled={!!busy}>
          Restaurer…
        </Button>
      </Stack>

      <Divider sx={{ my: 2 }} />

      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Sauvegarde.</strong> L'instantané passe par l'API de sauvegarde en ligne de
        SQLite, pas par une copie de fichier : il est cohérent même si une charge est en
        cours d'enregistrement. Le ZIP ajoute les photos de bornes et de véhicules, plus un
        manifeste (version, date, empreinte SHA-256).
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Ça ne remplace pas le cron.</strong> <code>scripts/backup.sh</code> reste la
        sauvegarde périodique sur la VM ; celle-ci est la sauvegarde ponctuelle, récupérée
        sur son poste avant une manœuvre risquée.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Compactage.</strong> Supprimer des sessions laisse des pages libres dans le
        fichier ; <code>VACUUM</code> le reconstruit sans elles. Sur une base de cette taille
        le gain est généralement négligeable — le chiffre ci-dessus dit s'il y a lieu.
      </Typography>
      <Typography variant="body2" color="text.secondary">
        <strong>Restauration.</strong> La base courante est d'abord copiée dans
        {' '}<code>backups/pre_restore_*.sqlite3</code> — c'est l'annulation. L'API s'arrête
        ensuite pour redémarrer proprement : quelques secondes d'indisponibilité, le temps
        que Docker relance le container.
      </Typography>

      <RestoreDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onBusy={setBusy}
        onDone={(m) => { setMsg(m); load() }}
      />
    </Paper>
  )
}

/**
 * Restauration en deux temps : on inspecte d'abord le fichier sans rien écrire,
 * on montre ce qu'il contient, et seulement ensuite on autorise l'écrasement.
 * Voir ce qu'on s'apprête à remplacer est la moitié utile de la fonction.
 */
function RestoreDialog({ open, onClose, onBusy, onDone }) {
  const [file, setFile]         = useState(null)
  const [info, setInfo]         = useState(null)
  const [error, setError]       = useState(null)
  const [confirm, setConfirm]   = useState('')
  const [restoreImages, setRestoreImages] = useState(true)
  const [phase, setPhase]       = useState('idle')   // idle | inspecting | ready | restoring | waiting

  function reset() {
    setFile(null); setInfo(null); setError(null); setConfirm(''); setPhase('idle')
  }

  async function handlePick(e) {
    const f = e.target.files?.[0]
    e.target.value = ''            // permet de re-sélectionner le même fichier
    if (!f) return
    setFile(f); setInfo(null); setError(null); setConfirm(''); setPhase('inspecting')
    try {
      setInfo(await inspectDbBackup(f))
      setPhase('ready')
    } catch (err) {
      setError(err?.response?.data?.detail || 'Fichier illisible.')
      setPhase('idle')
    }
  }

  async function handleRestore() {
    setPhase('restoring'); onBusy('restore'); setError(null)
    try {
      const r = await restoreDb(file, { confirm, restoreImages })
      setPhase('waiting')
      const version = await waitForApi()
      onDone({
        severity: 'success',
        text: `${r.sessions} session(s) restaurées — API revenue en v${version}. `
            + `Annulation possible depuis ${r.safety_snapshot || 'l’instantané préalable'}.`,
      })
      reset(); onClose()
    } catch (err) {
      setError(err?.response?.data?.detail || err.message || 'Échec de la restauration.')
      setPhase('ready')
    } finally {
      onBusy(null)
    }
  }

  const locked = phase === 'restoring' || phase === 'waiting'

  return (
    <Dialog open={open} onClose={locked ? undefined : () => { reset(); onClose() }} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <RestoreIcon color="error" /> Restaurer une sauvegarde
      </DialogTitle>
      <DialogContent>
        <Alert severity="warning" sx={{ mb: 2 }}>
          La base courante sera remplacée. Une copie part dans
          {' '}<code>backups/pre_restore_*.sqlite3</code> avant toute écriture, et l'API
          redémarre ensuite.
        </Alert>

        <Button variant="outlined" component="label" disabled={locked} sx={{ mb: 2 }}>
          {file ? file.name : 'Choisir un fichier .sqlite3 ou .zip'}
          <input type="file" hidden accept=".sqlite3,.db,.zip" onChange={handlePick} />
        </Button>

        {phase === 'inspecting' && <LinearProgress sx={{ mb: 2 }} />}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {info && (
          <Box sx={{ mb: 2 }}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>Contenu du fichier</Typography>
            <Table size="small">
              <TableBody>
                <TableRow>
                  <TableCell>Sessions</TableCell>
                  <TableCell align="right"><strong>{info.sessions}</strong></TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Période couverte</TableCell>
                  <TableCell align="right">
                    {info.first_session ? `${info.first_session.slice(0, 10)} → ${info.last_session.slice(0, 10)}` : '—'}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Taille</TableCell>
                  <TableCell align="right">{fmtBytes(info.file_bytes)}</TableCell>
                </TableRow>
                {info.manifest && (
                  <TableRow>
                    <TableCell>Produite par</TableCell>
                    <TableCell align="right">
                      v{info.manifest.app_version} · {fmtWhen(info.manifest.created_at)}
                    </TableCell>
                  </TableRow>
                )}
                {info.missing_tables?.length > 0 && (
                  <TableRow>
                    <TableCell>Schéma</TableCell>
                    <TableCell align="right">
                      <Tooltip title={info.missing_tables.join(', ')}>
                        <span>{info.missing_tables.length} table(s) à créer au redémarrage</span>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>

            {info.has_images && (
              <FormControlLabel
                sx={{ mt: 1 }}
                control={<Checkbox checked={restoreImages} disabled={locked}
                  onChange={(e) => setRestoreImages(e.target.checked)} />}
                label="Restaurer aussi les photos contenues dans l'archive"
              />
            )}

            <TextField
              fullWidth size="small" sx={{ mt: 2 }} disabled={locked}
              label={`Saisir ${RESTORE_CONFIRM} pour confirmer`}
              value={confirm} onChange={(e) => setConfirm(e.target.value)}
            />
          </Box>
        )}

        {phase === 'waiting' && (
          <Alert severity="info" icon={<CircularProgress size={18} />}>
            Base remplacée. Redémarrage de l'API en cours…
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => { reset(); onClose() }} disabled={locked}>Annuler</Button>
        <Button variant="contained" color="error" onClick={handleRestore}
          disabled={locked || !info || confirm !== RESTORE_CONFIRM}>
          Restaurer et redémarrer
        </Button>
      </DialogActions>
    </Dialog>
  )
}
