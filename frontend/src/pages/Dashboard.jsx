/**
 * Page Dashboard — vue synthétique des sessions de charge.
 *
 * Structure :
 *  - Toggle de vue : 30 jours / Journalier / Mensuel
 *  - KPI Cards : sessions, énergie, HC, HP, coût, économies
 *    → tendances ↑↓ vs mois précédent (vue mensuelle uniquement)
 *  - Camembert HC/HP + graphique barres empilées HC/HP
 *  - Graphique coût réel + économies empilées
 *  - Graphique durée de charge
 *  - Bloc préconditionnement habitacle (v1.10.0)
 *  - Tableau classement des mois (vue mensuelle uniquement)
 *
 * Données : fetchDailyStats() + fetchMonthlyStats() chargés une seule fois,
 * le filtrage "30 jours" est fait côté client.
 */
import React, { useState, useEffect, useCallback, useMemo } from 'react'
import {
  Box, Typography, Grid, Paper, ToggleButtonGroup, ToggleButton,
  CircularProgress, Alert, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, Tooltip as MuiTooltip, IconButton, MenuItem, TextField,
} from '@mui/material'
import TrendingUpIcon from '@mui/icons-material/TrendingUp'
import TrendingDownIcon from '@mui/icons-material/TrendingDown'
import TrendingFlatIcon from '@mui/icons-material/TrendingFlat'
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  CartesianGrid, Legend, PieChart, Pie, Cell,
} from 'recharts'
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import BoltIcon from '@mui/icons-material/Bolt'
import EvStationIcon from '@mui/icons-material/EvStation'
import TimerOffIcon from '@mui/icons-material/TimerOff'
import AcUnitIcon from '@mui/icons-material/AcUnit'
import { fetchDailyStats, fetchMonthlyStats, fetchHourlyStats, checkAlerts, buildPdfReportUrl, fetchAllChargersLive, fetchActiveCharges, fetchPrecondStats } from '../api/client'

// Plages HC/HP pour le fond du graphique horaire (lun-ven hors mer)
const HC_HOURS = new Set([0,1,2,3,4,5,6,7,23]) // 23h30→07h30 approximé à l'heure

const COLORS = { hc: '#00b4d8', hp: '#e85d04', cost: '#06d6a0', energy: '#ffd60a', savings: '#a855f7', precond: '#a855f7' }

// Libellé "2026-01" → "janv. 2026"
function formatMonthLabel(period) {
  const [y, m] = period.split('-')
  if (!m) return period
  const label = new Date(Number(y), Number(m) - 1, 1)
    .toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })
  return label.replace('.', '')
}

function Trend({ current, previous, unit = '', invert = false, note = 'Mois précédent' }) {
  if (previous === 0 || current === previous) return <TrendingFlatIcon sx={{ fontSize: 18, color: 'text.secondary', verticalAlign: 'middle' }} />
  const pct = ((current - previous) / previous * 100).toFixed(1)
  const up = current > previous
  const good = invert ? !up : up
  return (
    <MuiTooltip title={`${note} : ${previous.toFixed(2)}${unit} (${up ? '+' : ''}${pct}%)`}>
      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', ml: 0.5 }}>
        {up
          ? <TrendingUpIcon sx={{ fontSize: 18, color: good ? '#06d6a0' : '#e85d04', verticalAlign: 'middle' }} />
          : <TrendingDownIcon sx={{ fontSize: 18, color: good ? '#06d6a0' : '#e85d04', verticalAlign: 'middle' }} />}
        <Typography component="span" variant="caption" sx={{ color: good ? '#06d6a0' : '#e85d04', ml: 0.3 }}>
          {up ? '+' : ''}{pct}%
        </Typography>
      </Box>
    </MuiTooltip>
  )
}

function StatCard({ label, value, unit, color = 'primary.main', sub, trend }) {
  return (
    <Paper sx={{ p: 2.5, borderRadius: 3 }}>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
        <Typography variant="h4" fontWeight={700} color={color}>
          {value}
          <Typography component="span" variant="body1" color="text.secondary" sx={{ ml: 0.5 }}>{unit}</Typography>
        </Typography>
        {trend}
      </Box>
      {sub && <Typography variant="caption" color="text.secondary">{sub}</Typography>}
    </Paper>
  )
}

const CustomTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null
  return (
    <Paper sx={{ p: 1.5, borderRadius: 2, minWidth: 160 }}>
      <Typography variant="body2" fontWeight={700} gutterBottom>{label}</Typography>
      {payload.map((p) => (
        <Box key={p.name} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
          <Typography variant="body2" color={p.fill}>{p.name}</Typography>
          <Typography variant="body2">{typeof p.value === 'number' ? p.value.toFixed(2) : p.value}</Typography>
        </Box>
      ))}
    </Paper>
  )
}

const PieTooltip = ({ active, payload }) => {
  if (!active || !payload?.length) return null
  const p = payload[0]
  return (
    <Paper sx={{ p: 1.5, borderRadius: 2 }}>
      <Typography variant="body2" color={p.payload.fill} fontWeight={700}>{p.name}</Typography>
      <Typography variant="body2">{p.value.toFixed(1)} kWh ({p.payload.pctLabel}%)</Typography>
    </Paper>
  )
}

const renderCustomLabel = ({ cx, cy, midAngle, innerRadius, outerRadius, percent }) => {
  const RADIAN = Math.PI / 180
  const r = innerRadius + (outerRadius - innerRadius) * 0.5
  const x = cx + r * Math.cos(-midAngle * RADIAN)
  const y = cy + r * Math.sin(-midAngle * RADIAN)
  return (
    <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={14} fontWeight={700}>
      {`${(percent * 100).toFixed(1)}%`}
      {/* percent vient de Recharts (0→1), ne pas confondre avec pieData.pctLabel */}
    </text>
  )
}

function InfoTooltip({ text }) {
  return (
    <MuiTooltip title={text} arrow placement="top">
      <IconButton size="small" sx={{ ml: 0.5, color: 'text.secondary', p: 0.3, verticalAlign: 'middle' }}>
        <InfoOutlinedIcon sx={{ fontSize: 16 }} />
      </IconButton>
    </MuiTooltip>
  )
}

// Filtre les 30 derniers jours
function last30Days(dailyData) {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - 30)
  return dailyData.filter((d) => new Date(d.date) >= cutoff)
}

export default function Dashboard() {
  const [view, setView] = useState('monthly')
  const [allDaily, setAllDaily] = useState([])
  const [allMonthly, setAllMonthly] = useState([])
  const [hourly, setHourly] = useState([])
  const [precond, setPrecond] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [yearFilter, setYearFilter] = useState('all')
  const [liveStatuses, setLiveStatuses] = useState({})  // { chargerId: status }
  const [activeChargeDetails, setActiveChargeDetails] = useState([])  // sessions en cours avec énergie+durée

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [daily, monthly, hourlyData, precondData] = await Promise.all([
        fetchDailyStats(), fetchMonthlyStats(), fetchHourlyStats(), fetchPrecondStats('month'),
      ])
      setAllDaily(daily)
      setAllMonthly(monthly)
      setHourly(hourlyData)
      setPrecond(precondData)
      // Vérification silencieuse des alertes
      checkAlerts().catch(() => {})
    } catch {
      setError('Impossible de charger les données')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Poll du statut des bornes toutes les 30s
  useEffect(() => {
    const refresh = () => fetchAllChargersLive()
      .then(d => setLiveStatuses(Object.fromEntries(Object.entries(d).map(([k, v]) => [parseInt(k), v]))))
      .catch(() => {})
    refresh()
    const id = setInterval(refresh, 30000)
    return () => clearInterval(id)
  }, [])

  const activeCharges = Object.values(liveStatuses).filter(s => s.is_charging)

  // Poll des sessions actives toutes les 5s (énergie + durée temps réel)
  useEffect(() => {
    const refresh = () => fetchActiveCharges().then(setActiveChargeDetails).catch(() => {})
    refresh()
    const id = setInterval(refresh, 5000)
    return () => clearInterval(id)
  }, [])

  const data = view === 'daily'
    ? allDaily
    : view === '30d'
      ? last30Days(allDaily)
      : allMonthly

  const totals = data.reduce(
    (acc, d) => ({
      energy: acc.energy + d.energy_kwh,
      cost: acc.cost + d.cost_eur,
      duration: acc.duration + d.duration_minutes,
      hc: acc.hc + d.hc_kwh,
      hp: acc.hp + d.hp_kwh,
      sessions: acc.sessions + d.sessions,
      savings: acc.savings + (d.savings_eur || 0),
      estimated: acc.estimated + (d.estimated_kwh || 0),
    }),
    { energy: 0, cost: 0, duration: 0, hc: 0, hp: 0, sessions: 0, savings: 0, estimated: 0 }
  )

  // Part de l'énergie dont la répartition HC/HP est estimée plutôt que mesurée
  // (sessions importées du XLSX — la borne horodate le branchement, pas la charge).
  // Le coût affiché est alors un majorant. Voir has_estimated_split() côté API.
  const estimatedPct = totals.energy > 0 ? (totals.estimated / totals.energy) * 100 : 0
  const hasEstimated = totals.estimated > 0.01

  // Tendances mois-à-mois — comparaison à PÉRIODE ÉGALE.
  //
  // Comparer un mois courant partiel à un mois précédent complet affichait
  // -96 % chaque 1er du mois (un jour de janvier contre tout décembre), ce qui
  // faisait croire à un effondrement là où il ne s'était rien passé. On compare
  // donc les N premiers jours du mois courant aux N premiers jours du mois
  // précédent — et en-dessous de TREND_MIN_DAYS on n'affiche rien du tout,
  // parce qu'à 2 ou 3 jours la comparaison est honnête mais dénuée de sens
  // pour un foyer qui ne charge pas tous les jours.
  const TREND_MIN_DAYS = 7
  const monthTrend = useMemo(() => {
    if (allMonthly.length < 2) return null
    const curr = allMonthly[allMonthly.length - 1]
    const prev = allMonthly[allMonthly.length - 2]
    const [cy, cm] = curr.month.split('-').map(Number)
    const today = new Date()
    const isCurrentCalendarMonth = today.getFullYear() === cy && today.getMonth() + 1 === cm
    const daysInCurr = new Date(cy, cm, 0).getDate()          // cm non décalé = dernier jour du mois
    const elapsed = isCurrentCalendarMonth ? today.getDate() : daysInCurr

    // Mois révolu : comparaison pleine, rien à découper.
    if (elapsed >= daysInCurr) return { curr, prev, partial: false, elapsed: daysInCurr }
    if (elapsed < TREND_MIN_DAYS) return null

    const prevRows = allDaily.filter((d) =>
      d.date.startsWith(prev.month) && Number(d.date.slice(8, 10)) <= elapsed)
    if (prevRows.length === 0) return null

    const partialPrev = prevRows.reduce((a, d) => ({
      sessions:    a.sessions    + d.sessions,
      energy_kwh:  a.energy_kwh  + d.energy_kwh,
      cost_eur:    a.cost_eur    + d.cost_eur,
      savings_eur: a.savings_eur + (d.savings_eur || 0),
    }), { sessions: 0, energy_kwh: 0, cost_eur: 0, savings_eur: 0 })

    return { curr, prev: partialPrev, partial: true, elapsed }
  }, [allMonthly, allDaily])

  const trendNote = monthTrend?.partial
    ? `${monthTrend.elapsed} premiers jours du mois précédent`
    : 'Mois précédent'

  const avgCostPerSession = totals.sessions > 0 ? totals.cost / totals.sessions : 0
  const avgKwhPerSession = totals.sessions > 0 ? totals.energy / totals.sessions : 0
  const effectiveCostPerKwh = totals.energy > 0 ? totals.cost / totals.energy : 0
  const hcPct = totals.energy > 0 ? (totals.hc / totals.energy) * 100 : 0
  const hpPct = 100 - hcPct

  const pieData = [
    { name: 'HC', value: totals.hc, fill: COLORS.hc, pctLabel: hcPct.toFixed(1) },
    { name: 'HP', value: totals.hp, fill: COLORS.hp, pctLabel: hpPct.toFixed(1) },
  ]

  // Agrégation par année (toujours calculé sur toutes les données mensuelles)
  const yearlyStats = useMemo(() => {
    const map = {}
    allMonthly.forEach((row) => {
      const y = row.month.split('-')[0]
      if (!map[y]) map[y] = { year: y, sessions: 0, energy_kwh: 0, hc_kwh: 0, hp_kwh: 0, cost_eur: 0, savings_eur: 0, estimated_kwh: 0 }
      map[y].sessions    += row.sessions
      map[y].energy_kwh  += row.energy_kwh
      map[y].hc_kwh      += row.hc_kwh
      map[y].hp_kwh      += row.hp_kwh
      map[y].cost_eur    += row.cost_eur
      map[y].savings_eur += (row.savings_eur || 0)
      map[y].estimated_kwh += (row.estimated_kwh || 0)
    })
    return Object.values(map).sort((a, b) => b.year - a.year)
  }, [allMonthly])

  const years = yearlyStats.map((y) => y.year)

  // Mois filtrés par l'année sélectionnée
  const filteredMonthly = useMemo(() =>
    yearFilter === 'all' ? allMonthly : allMonthly.filter((r) => r.month.startsWith(yearFilter)),
  [allMonthly, yearFilter])

  const xKey = view === 'monthly' ? 'month' : 'date'

  const formatXAxis = (val) => {
    if (view === 'monthly') {
      const [y, m] = val.split('-')
      return new Date(+y, +m - 1).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })
    }
    return new Date(val).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
  }

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>
  if (error) return <Alert severity="error">{error}</Alert>

  const showTrend = view === 'monthly' && monthTrend

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3, flexWrap: 'wrap', gap: 1 }}>
        <Typography variant="h5" fontWeight={700}>Dashboard</Typography>
        <ToggleButtonGroup value={view} exclusive onChange={(_, v) => v && setView(v)} size="small">
          <ToggleButton value="30d">30 jours</ToggleButton>
          <ToggleButton value="daily">Journalier</ToggleButton>
          <ToggleButton value="monthly">Mensuel</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {/* Bannière charge en cours (alimentée par le poller UDP) */}
      {activeCharges.length > 0 && (
        <Paper sx={{
          p: 2, mb: 3, borderRadius: 3,
          border: '1px solid #06d6a0',
          background: 'linear-gradient(90deg, rgba(6,214,160,0.08) 0%, rgba(6,214,160,0.02) 100%)',
          display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap',
        }}>
          <EvStationIcon sx={{ color: '#06d6a0', fontSize: 28 }} />
          <Box sx={{ flex: 1 }}>
            <Typography variant="body1" fontWeight={700} color="#06d6a0">
              Charge en cours
            </Typography>
            {activeCharges.map((s, i) => {
              const detail = activeChargeDetails[i]
              const durMin = detail ? Math.floor(detail.duration_minutes) : null
              const durStr = durMin != null
                ? durMin >= 60
                  ? `${Math.floor(durMin / 60)}h${String(durMin % 60).padStart(2, '0')}`
                  : `${durMin}min`
                : null
              return (
                <Typography key={i} variant="body2" color="text.secondary">
                  {s.voltage != null ? `${s.voltage} V` : '—'} ·{' '}
                  {s.current != null ? `${s.current} A` : '—'} ·{' '}
                  <b style={{ color: '#fff' }}>{s.power_w != null ? `${(s.power_w / 1000).toFixed(2)} kW` : '—'}</b>
                  {detail && (
                    <>
                      {' · '}
                      <b style={{ color: '#06d6a0' }}>{detail.energy_kwh.toFixed(3)} kWh</b>
                      {durStr && <> · {durStr}</>}
                    </>
                  )}
                </Typography>
              )
            })}
          </Box>
          <BoltIcon sx={{
            color: '#06d6a0', fontSize: 32,
            animation: 'pulse 1.5s ease-in-out infinite',
            '@keyframes pulse': {
              '0%, 100%': { opacity: 1 },
              '50%': { opacity: 0.3 },
            },
          }} />
        </Paper>
      )}

      {data.length === 0 ? (
        <Alert severity="info">Aucune donnée. Importez un fichier XLSX pour commencer.</Alert>
      ) : (
        <>
          {/* KPI Cards */}
          <Grid container spacing={2} sx={{ mb: 3 }}>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="Sessions" value={totals.sessions} unit="" color="text.primary"
                trend={showTrend && <Trend current={monthTrend.curr.sessions} previous={monthTrend.prev.sessions} note={trendNote} />}
              />
            </Grid>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="Énergie" value={totals.energy.toFixed(1)} unit="kWh" color={COLORS.energy}
                sub={`~${avgKwhPerSession.toFixed(1)} kWh/session`}
                trend={showTrend && <Trend current={monthTrend.curr.energy_kwh} previous={monthTrend.prev.energy_kwh} unit=" kWh" note={trendNote} />}
              />
            </Grid>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="HC" value={totals.hc.toFixed(1)} unit="kWh" color={COLORS.hc}
                sub={`${hcPct.toFixed(1)}% de l'énergie`}
              />
            </Grid>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="HP" value={totals.hp.toFixed(1)} unit="kWh" color={COLORS.hp}
                sub={`${hpPct.toFixed(1)}% de l'énergie`}
              />
            </Grid>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="Coût total" value={totals.cost.toFixed(2)} unit="€" color={COLORS.cost}
                sub={`${avgCostPerSession.toFixed(2)} €/session · ${(effectiveCostPerKwh * 100).toFixed(2)} c€/kWh`}
                trend={showTrend && <Trend current={monthTrend.curr.cost_eur} previous={monthTrend.prev.cost_eur} unit=" €" invert note={trendNote} />}
              />
            </Grid>
            <Grid item xs={6} sm={4} md={2}>
              <StatCard label="Économies vs 100% HP" value={totals.savings.toFixed(2)} unit="€" color={COLORS.savings}
                sub={`grâce aux HC/Week-end/Mer`}
                trend={showTrend && <Trend current={monthTrend.curr.savings_eur} previous={monthTrend.prev.savings_eur} unit=" €" note={trendNote} />}
              />
            </Grid>
          </Grid>

          {/* Avertissement : répartition HC/HP estimée sur une partie de la période.
              La borne horodate le branchement et le débranchement, pas la charge ;
              l'énergie est exacte, seule la ventilation HC/HP (et donc le coût) est
              un majorant. Affiché seulement si la période affichée est concernée. */}
          {hasEstimated && (
            <Paper sx={{
              p: 2, mb: 3, borderRadius: 3,
              border: '1px solid rgba(245,158,11,0.45)',
              background: 'linear-gradient(90deg, rgba(245,158,11,0.07) 0%, rgba(245,158,11,0.02) 100%)',
              display: 'flex', alignItems: 'flex-start', gap: 1.5,
            }}>
              <TimerOffIcon sx={{ color: '#f59e0b', fontSize: 22, mt: '2px' }} />
              <Box>
                <Typography variant="body2" fontWeight={700} color="#f59e0b">
                  Répartition HC/HP estimée sur {estimatedPct.toFixed(0)} % de l'énergie affichée
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  Les sessions importées de la borne ({totals.estimated.toFixed(0)} kWh) sont
                  horodatées du branchement au débranchement, pas sur la charge réelle :
                  l'énergie est étalée sur des heures de soirée où la voiture attendait la
                  minuterie de 23h41. L'énergie et les kWh sont exacts — le coût et la part HP
                  sont des <strong>majorants</strong> (biais mesuré : +4,7 %). Les sessions UDP,
                  postérieures à avril 2026, sont mesurées. Comparer les périodes en kWh.
                </Typography>
              </Box>
            </Paper>
          )}

          {/* Répartition HC/HP + graphique énergie */}
          <Grid container spacing={3} sx={{ mb: 3 }}>
            <Grid item xs={12} md={4}>
              <Paper sx={{ p: 3, borderRadius: 3, height: '100%', display: 'flex', flexDirection: 'column' }}>
                <Typography variant="h6" fontWeight={600} gutterBottom>Répartition HC / HP</Typography>
                <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
                  <ResponsiveContainer width="100%" height={220}>
                    <PieChart>
                      <Pie data={pieData} cx="50%" cy="50%" outerRadius={95} dataKey="value" labelLine={false} label={renderCustomLabel}>
                        {pieData.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
                      </Pie>
                      <Tooltip content={<PieTooltip />} />
                    </PieChart>
                  </ResponsiveContainer>
                  <Box sx={{ display: 'flex', gap: 3, mt: 1 }}>
                    {pieData.map((entry) => (
                      <Box key={entry.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <Box sx={{ width: 12, height: 12, borderRadius: '50%', bgcolor: entry.fill }} />
                        <Typography variant="body2" color="text.secondary">{entry.name} — {entry.pctLabel}%</Typography>
                      </Box>
                    ))}
                  </Box>
                  <Typography variant="body2" color={COLORS.savings} sx={{ mt: 2, fontWeight: 600 }}>
                    Économie totale : {totals.savings.toFixed(2)} €
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    vs facturation 100% HP
                  </Typography>
                </Box>
              </Paper>
            </Grid>

            <Grid item xs={12} md={8}>
              <Paper sx={{ p: 3, borderRadius: 3 }}>
                <Typography variant="h6" fontWeight={600} gutterBottom>Consommation HC / HP (kWh)</Typography>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                    <XAxis dataKey={xKey} tickFormatter={formatXAxis} tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} unit=" kWh" width={70} />
                    <Tooltip content={<CustomTooltip />} />
                    <Legend />
                    <Bar dataKey="hc_kwh" name="HC" stackId="a" fill={COLORS.hc} radius={[0, 0, 0, 0]} />
                    <Bar dataKey="hp_kwh" name="HP" stackId="a" fill={COLORS.hp} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Paper>
            </Grid>
          </Grid>

          {/* Coût + Économies */}
          <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
              <Typography variant="h6" fontWeight={600}>Coût réel vs économies réalisées (€)</Typography>
              <InfoTooltip text="Coût réel = ce que tu as payé · Économies = gain vs 100% HP · Total de la barre = ce qu'aurait coûté la même énergie sans contrat HC (100% HP)" />
            </Box>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey={xKey} tickFormatter={formatXAxis} tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit=" €" width={60} />
                <Tooltip content={<CustomTooltip />} />
                <Legend />
                <Bar dataKey="cost_eur" name="Coût réel €" fill={COLORS.cost} radius={[0, 0, 0, 0]} stackId="a" />
                <Bar dataKey="savings_eur" name="Économies €" fill={COLORS.savings} radius={[4, 4, 0, 0]} stackId="a" />
              </BarChart>
            </ResponsiveContainer>
          </Paper>

          {/* Durée */}
          <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
            <Typography variant="h6" fontWeight={600} gutterBottom>Durée de charge (min)</Typography>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey={xKey} tickFormatter={formatXAxis} tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit=" min" width={70} />
                <Tooltip content={<CustomTooltip />} />
                <Bar dataKey="duration_minutes" name="Durée (min)" fill="#7c3aed" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Paper>

          {/* Graphique fréquence horaire */}
          {hourly.length > 0 && (
            <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                <Typography variant="h6" fontWeight={600}>Fréquence des charges par heure de début</Typography>
                <InfoTooltip text="Les barres bleues correspondent aux Heures Creuses (approximation lun-ven hors mer, 23h30→07h30). Mercredi et week-end sont 100% HC. Les barres oranges sont des Heures Pleines." />
              </Box>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={hourly} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                  <XAxis dataKey="hour" tickFormatter={(h) => `${h}h`} tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={40} />
                  <Tooltip content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null
                    return (
                      <Paper sx={{ p: 1.5, borderRadius: 2 }}>
                        <Typography variant="body2" fontWeight={700}>{label}h — {label+1}h</Typography>
                        <Typography variant="body2">{payload[0].value} sessions</Typography>
                        <Typography variant="body2" color="text.secondary">{payload[1]?.value?.toFixed(2)} kWh</Typography>
                        <Typography variant="caption" color={HC_HOURS.has(label) ? COLORS.hc : COLORS.hp}>
                          {HC_HOURS.has(label) ? 'Heures Creuses' : 'Heures Pleines'} (lun-ven)
                        </Typography>
                      </Paper>
                    )
                  }} />
                  <Legend />
                  <Bar dataKey="sessions" name="Sessions"
                    fill={COLORS.hc}
                    radius={[4, 4, 0, 0]}
                    // Coloration HC/HP selon l'heure
                    label={false}
                  >
                    {hourly.map((entry) => (
                      <Cell key={entry.hour} fill={HC_HOURS.has(entry.hour) ? COLORS.hc : COLORS.hp} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </Paper>
          )}

          {/* Préconditionnement habitacle (v1.10.0) */}
          {precond && precond.total_sessions > 0 && (
            <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                <AcUnitIcon sx={{ color: COLORS.precond, mr: 1 }} />
                <Typography variant="h6" fontWeight={600}>Préconditionnement habitacle</Typography>
                <InfoTooltip text="Sessions courtes du matin : chauffage et dégivrage de l'habitacle programmés dans les minuteries de la voiture. La LEAF ne préchauffe jamais sa batterie en conditions normales — toute cette énergie part dans l'habitacle. Les matins où la voiture charge encore à cette heure-là, le préconditionnement se fond dans la session de charge et n'est pas compté ici : ces totaux sont un plancher." />
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
                Détail session par session dans l&apos;onglet Sessions, filtre «&nbsp;Préconditionnement&nbsp;».
              </Typography>

              {/* KPI */}
              <Grid container spacing={2} sx={{ mb: 3 }}>
                <Grid item xs={6} sm={4} md={2.4}>
                  <StatCard label="Sessions" value={precond.total_sessions} unit="" color={COLORS.precond} />
                </Grid>
                <Grid item xs={6} sm={4} md={2.4}>
                  <StatCard label="Énergie totale" value={precond.total_energy_kwh.toFixed(1)} unit="kWh" color={COLORS.precond} />
                </Grid>
                <Grid item xs={6} sm={4} md={2.4}>
                  <StatCard
                    label="Moyenne / session" value={precond.avg_kwh_per_session.toFixed(2)} unit="kWh"
                    color={COLORS.precond} sub="Suit le froid du matin"
                  />
                </Grid>
                <Grid item xs={6} sm={4} md={2.4}>
                  <StatCard label="Coût cumulé" value={precond.total_cost_eur.toFixed(2)} unit="€" color={COLORS.cost} />
                </Grid>
                <Grid item xs={6} sm={4} md={2.4}>
                  <StatCard
                    label="Part de la conso" value={precond.share_of_energy_pct.toFixed(1)} unit="%"
                    color="text.primary" sub="de l'énergie totale"
                  />
                </Grid>
              </Grid>

              {/* Deux graphiques distincts : les deux mesures n'ont pas le même ordre de
                  grandeur (dizaines de kWh vs ~1 kWh), un axe commun écraserait la moyenne. */}
              <Grid container spacing={3}>
                <Grid item xs={12} md={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600}>Énergie moyenne par session (kWh)</Typography>
                    <InfoTooltip text="La métrique à regarder : à nombre de trajets variable, elle ne dépend que du froid à chauffer. Elle monte en automne, culmine en janvier-février, s'effondre en été." />
                  </Box>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={precond.periods} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                      <XAxis dataKey="period" tickFormatter={formatMonthLabel} tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={40} />
                      <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={({ active, payload }) => {
                        if (!active || !payload?.length) return null
                        const d = payload[0].payload
                        return (
                          <Paper sx={{ p: 1.5, borderRadius: 2, minWidth: 180 }}>
                            <Typography variant="body2" fontWeight={700} gutterBottom>{formatMonthLabel(d.period)}</Typography>
                            <Typography variant="body2">{d.avg_kwh_per_session.toFixed(2)} kWh en moyenne</Typography>
                            <Typography variant="body2" color="text.secondary">{d.avg_duration_min} min en moyenne</Typography>
                            <Typography variant="caption" color="text.secondary">{d.sessions} session(s)</Typography>
                          </Paper>
                        )
                      }} />
                      <Bar dataKey="avg_kwh_per_session" fill={COLORS.precond} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </Grid>

                <Grid item xs={12} md={6}>
                  <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
                    Énergie totale par mois (kWh)
                  </Typography>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={precond.periods} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                      <XAxis dataKey="period" tickFormatter={formatMonthLabel} tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={40} />
                      <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={({ active, payload }) => {
                        if (!active || !payload?.length) return null
                        const d = payload[0].payload
                        return (
                          <Paper sx={{ p: 1.5, borderRadius: 2, minWidth: 180 }}>
                            <Typography variant="body2" fontWeight={700} gutterBottom>{formatMonthLabel(d.period)}</Typography>
                            <Typography variant="body2">{d.energy_kwh.toFixed(2)} kWh</Typography>
                            <Typography variant="body2" sx={{ color: COLORS.cost }}>{d.cost_eur.toFixed(2)} €</Typography>
                            <Typography variant="caption" color="text.secondary">{d.sessions} session(s)</Typography>
                          </Paper>
                        )
                      }} />
                      <Bar dataKey="energy_kwh" fill={COLORS.precond} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </Grid>
              </Grid>
            </Paper>
          )}

          {/* Récapitulatif annuel */}
          {view === 'monthly' && (
            <Paper sx={{ p: 3, borderRadius: 3, mb: 3 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom>Récapitulatif annuel</Typography>
              <TableContainer sx={{ overflowX: 'auto' }}>
                <Table size="small" sx={{ minWidth: 480 }}>
                  <TableHead>
                    <TableRow>
                      <TableCell>Année</TableCell>
                      <TableCell align="right">Sessions</TableCell>
                      <TableCell align="right">Énergie (kWh)</TableCell>
                      <TableCell align="right">% HC</TableCell>
                      <TableCell align="right">Coût (€)</TableCell>
                      <TableCell align="right">Économies (€)</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {yearlyStats.map((y) => {
                      const pct = y.energy_kwh > 0 ? (y.hc_kwh / y.energy_kwh * 100).toFixed(1) : '0.0'
                      // Part de l'année dont la ventilation HC/HP est estimée : au-delà
                      // de quelques %, le % HC et le coût de cette ligne sont des majorants.
                      const estPct = y.energy_kwh > 0 ? (y.estimated_kwh / y.energy_kwh * 100) : 0
                      const est = estPct > 1
                      return (
                        <TableRow key={y.year} hover>
                          <TableCell sx={{ fontWeight: 700 }}>{y.year}</TableCell>
                          <TableCell align="right">{y.sessions}</TableCell>
                          <TableCell align="right">{y.energy_kwh.toFixed(2)}</TableCell>
                          <TableCell align="right" sx={{ color: COLORS.hc }}>
                            {pct}%{est && <span style={{ color: '#f59e0b' }}> *</span>}
                          </TableCell>
                          <TableCell align="right" sx={{ color: COLORS.cost, fontWeight: 600 }}>
                            {y.cost_eur.toFixed(2)}{est && <span style={{ color: '#f59e0b' }}> *</span>}
                          </TableCell>
                          <TableCell align="right" sx={{ color: COLORS.savings }}>{y.savings_eur.toFixed(2)}</TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
              {yearlyStats.some((y) => y.energy_kwh > 0 && y.estimated_kwh / y.energy_kwh > 0.01) && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
                  <span style={{ color: '#f59e0b', fontWeight: 700 }}>*</span>{' '}
                  Ventilation HC/HP estimée sur tout ou partie de l'année (sessions importées
                  de la borne) : le % HC est un minorant et le coût un majorant. La colonne
                  <strong> Énergie</strong> est exacte partout — c'est elle qu'il faut comparer
                  d'une année sur l'autre, pas le coût.
                </Typography>
              )}
            </Paper>
          )}

          {/* Classement des mois */}
          {view === 'monthly' && (
            <Paper sx={{ p: 3, borderRadius: 3 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1, flexWrap: 'wrap', gap: 1 }}>
                <Box>
                  <Typography variant="h6" fontWeight={600}>Classement des mois</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Cliquez sur l'icône PDF pour télécharger le rapport du mois.
                  </Typography>
                </Box>
                <TextField
                  select size="small" label="Année" value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  sx={{ minWidth: 120 }}
                >
                  <MenuItem value="all">Toutes</MenuItem>
                  {years.map((y) => <MenuItem key={y} value={y}>{y}</MenuItem>)}
                </TextField>
              </Box>
              <TableContainer sx={{ overflowX: 'auto' }}>
                <Table size="small" sx={{ minWidth: 700 }}>
                  <TableHead>
                    <TableRow>
                      <TableCell>#</TableCell>
                      <TableCell>Mois</TableCell>
                      <TableCell align="right">PDF</TableCell>
                      <TableCell align="right">Sessions</TableCell>
                      <TableCell align="right">Énergie (kWh)</TableCell>
                      <TableCell align="right">HC</TableCell>
                      <TableCell align="right">HP</TableCell>
                      <TableCell align="right">% HC</TableCell>
                      <TableCell align="right">Coût (€)</TableCell>
                      <TableCell align="right">Moy/session</TableCell>
                      <TableCell align="right">Économies (€)</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {[...filteredMonthly]
                      .sort((a, b) => b.energy_kwh - a.energy_kwh)
                      .map((row, i) => {
                        const pct = row.energy_kwh > 0 ? (row.hc_kwh / row.energy_kwh * 100).toFixed(1) : '0.0'
                        const avg = row.sessions > 0 ? (row.cost_eur / row.sessions).toFixed(2) : '0.00'
                        const [y, m] = row.month.split('-')
                        return (
                          <TableRow key={row.month} hover>
                            <TableCell>{i + 1}</TableCell>
                            <TableCell>
                              {new Date(row.month + '-01').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })}
                            </TableCell>
                            <TableCell align="right">
                              <IconButton
                                size="small" component="a"
                                href={buildPdfReportUrl(+y, +m)}
                                download={`evstats_${row.month}.pdf`}
                                sx={{ color: 'text.secondary', '&:hover': { color: '#e85d04' } }}
                              >
                                <PictureAsPdfIcon fontSize="small" />
                              </IconButton>
                            </TableCell>
                            <TableCell align="right">{row.sessions}</TableCell>
                            <TableCell align="right">{row.energy_kwh.toFixed(2)}</TableCell>
                            <TableCell align="right" sx={{ color: COLORS.hc }}>{row.hc_kwh.toFixed(2)}</TableCell>
                            <TableCell align="right" sx={{ color: COLORS.hp }}>{row.hp_kwh.toFixed(2)}</TableCell>
                            <TableCell align="right" sx={{ color: COLORS.hc }}>{pct}%</TableCell>
                            <TableCell align="right" sx={{ color: COLORS.cost }}>{row.cost_eur.toFixed(2)}</TableCell>
                            <TableCell align="right">{avg}</TableCell>
                            <TableCell align="right" sx={{ color: COLORS.savings }}>{(row.savings_eur || 0).toFixed(2)}</TableCell>
                          </TableRow>
                        )
                      })}
                  </TableBody>
                </Table>
              </TableContainer>
            </Paper>
          )}
        </>
      )}
    </Box>
  )
}
