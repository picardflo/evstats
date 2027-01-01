"""
API FastAPI — EVSE Stats

Endpoints disponibles :
  POST   /api/import                          Import d'un fichier .xlsx EVSEMaster
  GET    /api/sessions                        Liste paginée + filtres
  GET    /api/sessions/export                 Export CSV
  GET    /api/stats/daily                     Agrégats journaliers
  GET    /api/stats/monthly                   Agrégats mensuels
  GET    /api/stats/hourly                    Fréquence horaire des sessions (V2)
  GET    /api/stats/precond                   Stats préconditionnement habitacle (v1.10.0)
  GET    /api/imports                         Historique des imports
  GET    /api/config/tariff                   Tarif actif
  PUT    /api/config/tariff                   Mise à jour tarif actif (legacy)
  POST   /api/config/tariff/recalculate       Recalcul HC/HP + coûts par période (V2)
  GET    /api/config/tariff/periods           Liste des périodes tarifaires (V2)
  POST   /api/config/tariff/periods           Nouvelle période tarifaire (V2)
  DELETE /api/config/tariff/periods/{id}      Supprime une période (V2)
  GET    /api/config/tariff-rule              Règles HC/HP configurables (V2)
  PUT    /api/config/tariff-rule              Met à jour les règles HC/HP (V2)
  GET    /api/config/precond-rule             Règle de détection précond (v1.10.0)
  PUT    /api/config/precond-rule             Met à jour la règle précond (v1.10.0)
  GET    /api/sessions/precond-analyze        Détecte les créneaux récurrents (v1.10.0)
  POST   /api/sessions/reclassify             Rejoue la règle sur l'historique (v1.10.0)
  GET    /api/alerts                          Config alertes (V2)
  PUT    /api/alerts                          Met à jour config alertes (V2)
  POST   /api/alerts/check                    Vérifie et envoie alertes si seuil atteint (V2)
  POST   /api/alerts/awtrix-test              Test notification horloge Awtrix NG
  GET    /api/alerts/awtrix/clocks            Liste des horloges Awtrix NG (v1.9.0)
  POST   /api/alerts/awtrix/clocks            Ajoute une horloge (v1.9.0)
  PUT    /api/alerts/awtrix/clocks/{id}       Met à jour une horloge (v1.9.0)
  DELETE /api/alerts/awtrix/clocks/{id}       Supprime une horloge (v1.9.0)
  GET    /api/reports/monthly/{year}/{month}  Génère un rapport PDF mensuel (V2)
  GET    /api/vehicles                        Liste des véhicules (V2)
  POST   /api/vehicles                        Crée un véhicule (V2)
  PUT    /api/vehicles/{id}                   Met à jour un véhicule (V2)
  DELETE /api/vehicles/{id}                   Supprime un véhicule (V2)
  POST   /api/vehicles/{id}/set-active        Définit le véhicule actif (V2)
  POST   /api/vehicles/{id}/image             Upload image d'un véhicule (V2)
  GET    /api/vehicles/{id}/image             Sert l'image d'un véhicule (V2)
  GET    /api/chargers                        Liste des bornes configurées (V2)
  POST   /api/chargers                        Ajoute une borne (V2)
  PUT    /api/chargers/{id}                   Modifie une borne (V2)
  DELETE /api/chargers/{id}                   Supprime une borne (V2)
  POST   /api/chargers/test                   Teste une connexion UDP (avant enregistrement)
  POST   /api/chargers/{id}/test              Teste la connexion d'une borne enregistrée
  GET    /api/chargers/{id}/status            Statut temps réel d'une borne (V2)
  GET    /api/health                          Health check
  GET    /api/db/stats                        État de la base SQLite (taille, espace récupérable, intégrité)
  POST   /api/db/vacuum                       Compacte la base (VACUUM + PRAGMA optimize)
  GET    /api/db/backup                       Télécharge une sauvegarde (?include_images=true → ZIP)
  POST   /api/db/restore/inspect              Valide et résume une sauvegarde, sans rien écrire
  POST   /api/db/restore                      Restaure une sauvegarde, puis redémarre l'API
"""

import asyncio
import csv
import io
import json
import httpx
import mimetypes
import shutil
import tempfile
from pathlib import Path
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime, date
from typing import List, Optional

from fastapi import FastAPI, UploadFile, File, Form, Depends, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse
from starlette.background import BackgroundTask
from pydantic import BaseModel
from sqlmodel import Session, select, func

from .database import create_db, get_session, engine
from .models import ChargingSession, ImportLog, TariffConfig, TariffPeriod, TariffRule, AlertConfig, Vehicle, Charger, AwtrixClock, PrecondRule
from .parser import parse_xlsx
from .tariff import DEFAULT_PRICE_HC, DEFAULT_PRICE_HP, compute_tariff, TariffRuleConfig, HcWindow
from .session_kind import (
    KIND_CHARGE, KIND_PRECOND, KINDS, PrecondRuleConfig,
    classify as classify_kind, is_candidate, floor_to_grid, format_hhmm, parse_hhmm,
)
from .report import generate_monthly_pdf
from . import udp_client
from . import charger_poller
from . import awtrix_notifier
from . import maintenance

# Répertoire de stockage des images véhicules (dans le volume Docker)
IMAGES_DIR = Path("/app/data/images")

# Verrou UDP partagé entre les endpoints manuels et le poller de fond
# Défini dans charger_poller.py, importé ici pour être utilisé dans les endpoints
_udp_lock = charger_poller.udp_lock


# ── Lifecycle ────────────────────────────────────────────────────────────────

def _migrate():
    """
    Migrations SQLite manuelles : ajoute les colonnes manquantes sur les tables existantes.
    SQLModel/SQLAlchemy ne modifie pas les tables déjà créées → nécessaire à chaque ajout de colonne.
    Chaque ALTER TABLE est ignoré silencieusement si la colonne existe déjà.
    """
    from sqlalchemy import text
    migrations = [
        # v1.4.0 : TariffRule (nouvelle table, créée par create_db)
        # v1.4.2 : colonne is_active sur vehicle
        "ALTER TABLE vehicle ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0",
        # v1.5.0 : table charger (nouvelle table, créée par create_db — migration no-op)
        # v1.5.1 : colonne image_filename sur charger
        "ALTER TABLE charger ADD COLUMN image_filename TEXT NOT NULL DEFAULT ''",
        # v1.6.0 : colonne source sur chargingsession
        "ALTER TABLE chargingsession ADD COLUMN source TEXT NOT NULL DEFAULT 'xlsx'",
        # v1.6.2 : données WLTP constructeur sur vehicle (6 colonnes optionnelles)
        "ALTER TABLE vehicle ADD COLUMN wltp_summer_mixed_wh_per_km REAL",
        "ALTER TABLE vehicle ADD COLUMN wltp_summer_highway_wh_per_km REAL",
        "ALTER TABLE vehicle ADD COLUMN wltp_summer_city_wh_per_km REAL",
        "ALTER TABLE vehicle ADD COLUMN wltp_winter_mixed_wh_per_km REAL",
        "ALTER TABLE vehicle ADD COLUMN wltp_winter_highway_wh_per_km REAL",
        "ALTER TABLE vehicle ADD COLUMN wltp_winter_city_wh_per_km REAL",
        # v1.8.0 : notifications Awtrix3 sur alertconfig
        "ALTER TABLE alertconfig ADD COLUMN awtrix_enabled INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE alertconfig ADD COLUMN awtrix_url TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE alertconfig ADD COLUMN awtrix_update_interval_min INTEGER NOT NULL DEFAULT 30",
        # v1.10.0 : type de session (charge / préconditionnement habitacle)
        "ALTER TABLE chargingsession ADD COLUMN kind TEXT NOT NULL DEFAULT 'charge'",
        "ALTER TABLE chargingsession ADD COLUMN kind_locked INTEGER NOT NULL DEFAULT 0",
    ]
    with engine.connect() as conn:
        for stmt in migrations:
            try:
                conn.execute(text(stmt))
                conn.commit()
            except Exception:
                pass  # Colonne déjà présente ou table inexistante → ignoré


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Exécuté au démarrage :
      - Crée les tables manquantes
      - Migrations manuelles (nouvelles colonnes)
      - Initialise TariffConfig (singleton) si absent
      - Initialise TariffPeriod avec le tarif par défaut si vide
      - Initialise AlertConfig si absent
    """
    create_db()
    _migrate()
    with next(get_session()) as db:
        # TariffConfig (singleton)
        cfg = db.get(TariffConfig, 1)
        if cfg is None:
            cfg = TariffConfig(id=1, price_hc=DEFAULT_PRICE_HC, price_hp=DEFAULT_PRICE_HP)
            db.add(cfg)

        # AwtrixClock : reprise de l'ancienne config mono-horloge (v1.8.0 → v1.9.0).
        # Ne s'exécute qu'une fois : dès qu'une horloge existe, on ne touche plus
        # à rien, y compris si l'utilisateur les a toutes supprimées volontairement.
        if not db.exec(select(AwtrixClock)).first():
            legacy = db.get(AlertConfig, 1)
            if legacy and legacy.awtrix_url:
                db.add(AwtrixClock(
                    name="Horloge principale",
                    url=legacy.awtrix_url,
                    enabled=legacy.awtrix_enabled,
                ))
                print(f"[migration] Horloge Awtrix reprise depuis AlertConfig : {legacy.awtrix_url}", flush=True)

        # TariffPeriod : seed avec les tarifs par défaut si vide
        # L'utilisateur devra ajuster la date et les prix via l'interface Paramètres.
        periods = db.exec(select(TariffPeriod)).all()
        if not periods:
            db.add(TariffPeriod(
                valid_from=date.today(),
                price_hc=cfg.price_hc,
                price_hp=cfg.price_hp,
                label="Tarif initial (à configurer)",
            ))

        # TariffRule (singleton) : règles HC/HP configurables
        rule = db.get(TariffRule, 1)
        if rule is None:
            db.add(TariffRule(id=1))

        # AlertConfig (singleton)
        alert = db.get(AlertConfig, 1)
        if alert is None:
            db.add(AlertConfig(id=1))

        # PrecondRule (singleton) : règle de détection du préconditionnement.
        # Sa création est le signal « première exécution en v1.10.0 » → on classe
        # tout l'historique dans la foulée pour que la fonctionnalité soit
        # immédiatement exploitable. Ne s'exécute qu'une fois.
        precond = db.get(PrecondRule, 1)
        if precond is None:
            precond = PrecondRule(id=1)
            db.add(precond)
            db.commit()
            n = _reclassify_sessions(db, get_precond_rule_config(db))
            db.commit()
            print(f"[migration] Préconditionnement : {n} session(s) détectée(s) sur l'historique", flush=True)

        db.commit()

    # Répertoire des images véhicules
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)

    # Démarrage du poller UDP en arrière-plan
    charger_poller.start_poller()
    yield
    charger_poller.stop_poller()


app = FastAPI(title="EVSE Stats API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Helpers ──────────────────────────────────────────────────────────────────

def get_tariff(db: Session) -> TariffConfig:
    """Récupère le tarif actif (singleton id=1)."""
    cfg = db.get(TariffConfig, 1)
    if cfg is None:
        cfg = TariffConfig(id=1, price_hc=DEFAULT_PRICE_HC, price_hp=DEFAULT_PRICE_HP)
    return cfg


def get_tariff_for_date(db: Session, session_date: date) -> tuple[float, float]:
    """
    Retourne (price_hc, price_hp) applicables à une session_date donnée.

    Cherche la période dont valid_from est la plus récente ≤ session_date.
    Si aucune période ne précède la date, utilise la plus ancienne disponible.
    """
    periods = db.exec(
        select(TariffPeriod).order_by(TariffPeriod.valid_from.desc())
    ).all()

    for period in periods:
        if period.valid_from <= session_date:
            return period.price_hc, period.price_hp

    # Fallback : prendre la plus ancienne période
    if periods:
        oldest = periods[-1]
        return oldest.price_hc, oldest.price_hp

    return DEFAULT_PRICE_HC, DEFAULT_PRICE_HP


def get_tariff_rule_config(db: Session) -> TariffRuleConfig:
    """
    Charge les règles HC/HP depuis la base et retourne un TariffRuleConfig.
    Fallback sur la règle par défaut si absent ou JSON invalide.
    """
    rule = db.get(TariffRule, 1)
    if rule is None:
        return TariffRuleConfig()
    try:
        days = json.loads(rule.full_hc_days)
        raw_windows = json.loads(rule.hc_windows)
        windows = [HcWindow(**w) for w in raw_windows]
        return TariffRuleConfig(full_hc_days=days, hc_windows=windows)
    except Exception:
        return TariffRuleConfig()


def get_precond_rule_config(db: Session) -> PrecondRuleConfig:
    """
    Charge la règle de détection du préconditionnement depuis la base.
    Fallback sur la règle par défaut si absente ou JSON invalide.
    """
    rule = db.get(PrecondRule, 1)
    if rule is None:
        return PrecondRuleConfig()
    try:
        departures = json.loads(rule.departures)
        if not isinstance(departures, list):
            raise ValueError("departures n'est pas une liste")
        return PrecondRuleConfig(
            departures=[str(d) for d in departures],
            tolerance_min=rule.tolerance_min,
            max_duration_min=rule.max_duration_min,
            min_energy_kwh=rule.min_energy_kwh,
            max_energy_kwh=rule.max_energy_kwh,
            enabled=rule.enabled,
        )
    except Exception:
        return PrecondRuleConfig()


def _reclassify_sessions(db: Session, rule: PrecondRuleConfig, dry_run: bool = False) -> int:
    """
    Rejoue la règle de détection sur toutes les sessions non verrouillées.

    Les sessions dont kind_locked est vrai ont été typées à la main : elles ne
    sont jamais réécrites. Retourne le nombre de sessions dont le type change.
    """
    changed = 0
    for sess in db.exec(select(ChargingSession)).all():
        if sess.kind_locked:
            continue
        new_kind = classify_kind(sess.start_time, sess.end_time, sess.energy_kwh, rule=rule)
        if new_kind != sess.kind:
            changed += 1
            if not dry_run:
                sess.kind = new_kind
                db.add(sess)
    return changed


def _apply_session_filters(query, end_status, start_date, end_date, kind=None):
    """Applique les filtres optionnels sur une query ChargingSession."""
    if end_status:
        query = query.where(ChargingSession.end_status == end_status)
    if kind:
        query = query.where(ChargingSession.kind == kind)
    if start_date:
        query = query.where(ChargingSession.start_time >= datetime.combine(start_date, datetime.min.time()))
    if end_date:
        query = query.where(ChargingSession.start_time <= datetime.combine(end_date, datetime.max.time()))
    return query


def has_estimated_split(s) -> bool:
    """
    La répartition HC/HP de cette session est-elle estimée plutôt que mesurée ?

    Vrai pour les sessions importées du XLSX. La borne horodate le BRANCHEMENT
    et le DÉBRANCHEMENT, pas la charge : sa colonne « Durée de charge » vaut
    exactement (fin - début) sur 494/494 enregistrements, et la puissance
    moyenne implicite médiane est de 3,0 kW contre ~6,6 kW réels sur la LEAF.

    La voiture a une minuterie calée à 23:41, juste après le début des heures
    creuses (23:30) : 48 % des sessions attendent plus de 30 min entre le
    branchement et le courant, jusqu'à 7 h 40. `compute_tariff()` étale donc
    l'énergie sur des heures de soirée en HP où la voiture ne tirait rien.

    Le biais est unidirectionnel : le coût d'une session XLSX est un MAJORANT.
    Mesuré à +4,7 % sur 128 sessions UDP appariées à l'export de la borne.

    Les sessions UDP sont justes : leur début est l'apparition du courant.
    Voir CLAUDE.md, « Répartition HC/HP estimée sur l'historique XLSX ».
    """
    return s.source == "xlsx"


def _build_stats(sessions: list, key_fn, price_hp: float) -> dict:
    """
    Agrège les sessions par clé (jour ou mois).
    savings_eur = énergie × price_hp - coût réel (gain grâce au contrat HC).
    """
    buckets = defaultdict(lambda: dict(
        energy_kwh=0.0, duration_minutes=0.0, cost_eur=0.0,
        hc_kwh=0.0, hp_kwh=0.0, sessions=0, estimated_kwh=0.0, estimated_sessions=0
    ))

    for s in sessions:
        b = buckets[key_fn(s)]
        b["energy_kwh"]       += s.energy_kwh
        b["duration_minutes"] += s.duration_minutes
        b["cost_eur"]         += s.cost_eur
        b["hc_kwh"]           += s.hc_kwh
        b["hp_kwh"]           += s.hp_kwh
        b["sessions"]         += 1
        if has_estimated_split(s):
            b["estimated_kwh"]      += s.energy_kwh
            b["estimated_sessions"] += 1

    result = {}
    for k, b in buckets.items():
        savings = round(b["energy_kwh"] * price_hp - b["cost_eur"], 4)
        result[k] = {
            **{kk: round(v, 4) if isinstance(v, float) else v for kk, v in b.items()},
            "savings_eur": savings,
        }
    return result


# ── Schémas de réponse ───────────────────────────────────────────────────────

class ImportResult(BaseModel):
    filename: str
    total_rows: int
    new_rows: int
    duplicate_rows: int


class SessionOut(BaseModel):
    id: int
    record_id: str
    charger_id: str
    start_time: datetime
    end_time: datetime
    duration_minutes: float
    energy_kwh: float
    cost_eur: float
    hc_kwh: float
    hp_kwh: float
    end_status: str
    start_user: str
    source: str  # "xlsx" ou "udp"
    kind: str = KIND_CHARGE          # "charge" ou "precond" (v1.10.0)
    kind_locked: bool = False        # type forcé manuellement

    class Config:
        from_attributes = True


class DailyStats(BaseModel):
    date: str
    energy_kwh: float
    duration_minutes: float
    cost_eur: float
    hc_kwh: float
    hp_kwh: float
    sessions: int
    savings_eur: float
    # Part dont la répartition HC/HP est estimée (cf. has_estimated_split).
    estimated_kwh: float = 0.0
    estimated_sessions: int = 0


class MonthlyStats(BaseModel):
    month: str
    energy_kwh: float
    duration_minutes: float
    cost_eur: float
    hc_kwh: float
    hp_kwh: float
    sessions: int
    savings_eur: float
    # Part dont la répartition HC/HP est estimée (cf. has_estimated_split).
    estimated_kwh: float = 0.0
    estimated_sessions: int = 0


class HourlyStats(BaseModel):
    """Fréquence des sessions par heure de début (0-23)."""
    hour: int
    sessions: int
    energy_kwh: float


class SessionsPage(BaseModel):
    total: int
    items: List[SessionOut]


class TariffConfigOut(BaseModel):
    price_hc: float
    price_hp: float
    updated_at: datetime


class TariffConfigIn(BaseModel):
    price_hc: float
    price_hp: float


class TariffPeriodOut(BaseModel):
    id: int
    valid_from: date
    price_hc: float
    price_hp: float
    label: str
    created_at: datetime

    class Config:
        from_attributes = True


class TariffPeriodIn(BaseModel):
    valid_from: date
    price_hc: float  # €/kWh
    price_hp: float
    label: str = ""


class RecalcResult(BaseModel):
    updated: int
    detail: str


class TariffRuleWindow(BaseModel):
    start_h: int
    start_m: int
    end_h:   int
    end_m:   int


class TariffRuleOut(BaseModel):
    full_hc_days: List[int]
    hc_windows:   List[TariffRuleWindow]
    label:        str
    updated_at:   datetime


class TariffRuleIn(BaseModel):
    full_hc_days: List[int]
    hc_windows:   List[TariffRuleWindow]
    label:        str = ""


class AlertConfigOut(BaseModel):
    enabled: bool
    threshold_kwh: float
    threshold_eur: float
    webhook_url: str
    last_alert_month: str
    updated_at: datetime
    awtrix_enabled: bool
    awtrix_url: str
    awtrix_update_interval_min: int


class AlertConfigIn(BaseModel):
    enabled: bool
    threshold_kwh: float
    threshold_eur: float
    webhook_url: str
    awtrix_update_interval_min: int = 30
    # Champs mono-horloge conservés pour ne pas casser un ancien client : ils
    # sont acceptés mais ignorés depuis la v1.9.0 (voir table AwtrixClock).
    awtrix_enabled: bool = False
    awtrix_url: str = ""


class PrecondRuleOut(BaseModel):
    """Règle de détection du préconditionnement habitacle (v1.10.0)."""
    enabled:          bool
    departures:       List[str]   # ex: ["05:50"] — jusqu'à deux, comme la voiture
    tolerance_min:    int
    max_duration_min: int
    min_energy_kwh:   float
    max_energy_kwh:   float
    updated_at:       datetime


class PrecondRuleIn(BaseModel):
    enabled:          bool      = True
    departures:       List[str] = []
    tolerance_min:    int       = 10
    max_duration_min: int       = 120
    min_energy_kwh:   float     = 0.1
    max_energy_kwh:   float     = 3.0


class PrecondCluster(BaseModel):
    """Créneau récurrent détecté dans l'historique."""
    departure:        str     # heure de fin arrondie sur la grille de 10 min
    sessions:         int
    energy_kwh:       float
    avg_energy_kwh:   float
    avg_duration_min: float
    first_seen:       date
    last_seen:        date


class PrecondAnalysis(BaseModel):
    candidates:           int               # sessions respectant les plafonds, toutes heures
    clusters:             List[PrecondCluster]
    suggested_departures: List[str]


class ReclassifyResult(BaseModel):
    examined:       int   # sessions passées à la règle (hors verrouillées)
    locked_skipped: int   # sessions au type forcé, laissées intactes
    changed:        int   # sessions dont le type change
    precond:        int   # total précond après application
    dry_run:        bool


class PrecondPeriodStats(BaseModel):
    period:              str    # "2026-01" ou "2026-01-24"
    sessions:            int
    energy_kwh:          float
    avg_kwh_per_session: float  # le proxy de la température extérieure
    cost_eur:            float
    avg_duration_min:    float


class PrecondStatsOut(BaseModel):
    periods:             List[PrecondPeriodStats]
    total_sessions:      int
    total_energy_kwh:    float
    total_cost_eur:      float
    avg_kwh_per_session: float
    share_of_energy_pct: float  # part du préconditionnement dans la conso totale


# ── Import ───────────────────────────────────────────────────────────────────

@app.post("/api/import", response_model=ImportResult)
async def import_xlsx(
    file: UploadFile = File(...),
    db: Session = Depends(get_session),
):
    """
    Import d'un fichier .xlsx EVSEMaster.
    Pour chaque session, applique le tarif de la période correspondant
    à la date de début (via get_tariff_for_date).
    """
    if not file.filename or not file.filename.endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="Le fichier doit être un .xlsx")

    content = await file.read()
    try:
        parsed = parse_xlsx(content)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))

    # Règles HC/HP configurées par l'utilisateur
    rule_config = get_tariff_rule_config(db)
    # Règle de détection du préconditionnement habitacle (v1.10.0)
    precond_rule = get_precond_rule_config(db)

    new_rows = 0
    duplicate_rows = 0

    for p in parsed:
        # Doublon exact (même record_id XLS)
        existing = db.exec(
            select(ChargingSession).where(ChargingSession.record_id == p.record_id)
        ).first()
        if existing:
            duplicate_rows += 1
            continue

        # Doublon cross-source : session UDP qui chevauche cette session XLS.
        # On ne filtre pas sur charger_id car le format EVSEMaster (XLS) et le
        # nom interne (UDP) ne correspondent pas.
        udp_overlap = db.exec(
            select(ChargingSession).where(
                ChargingSession.source == "udp",
                ChargingSession.start_time < p.end_time,
                ChargingSession.end_time > p.start_time,
            )
        ).first()
        if udp_overlap:
            duplicate_rows += 1
            continue

        # Recalcul HC/HP avec les règles configurées (pas celles du parser par défaut)
        tariff = compute_tariff(p.start_time, p.end_time, p.energy_kwh, rule=rule_config)

        # Tarif applicable selon la date de la session
        price_hc, price_hp = get_tariff_for_date(db, p.start_time.date())
        cost_eur = round(tariff.hc_kwh * price_hc + tariff.hp_kwh * price_hp, 4)

        db.add(ChargingSession(
            record_id=p.record_id,
            charger_id=p.charger_id,
            start_time=p.start_time,
            end_time=p.end_time,
            duration_minutes=p.duration_minutes,
            energy_kwh=p.energy_kwh,
            cost_eur=cost_eur,
            hc_kwh=tariff.hc_kwh,
            hp_kwh=tariff.hp_kwh,
            end_status=p.end_status,
            start_user=p.start_user,
            kind=classify_kind(p.start_time, p.end_time, p.energy_kwh, rule=precond_rule),
        ))
        new_rows += 1

    db.add(ImportLog(
        filename=file.filename,
        total_rows=len(parsed),
        new_rows=new_rows,
        duplicate_rows=duplicate_rows,
    ))
    db.commit()

    return ImportResult(
        filename=file.filename,
        total_rows=len(parsed),
        new_rows=new_rows,
        duplicate_rows=duplicate_rows,
    )


# ── Sessions ─────────────────────────────────────────────────────────────────

@app.get("/api/sessions", response_model=SessionsPage)
def list_sessions(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    end_status: Optional[str] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    kind: Optional[str] = Query(None, description="charge | precond"),
    db: Session = Depends(get_session),
):
    query = _apply_session_filters(select(ChargingSession), end_status, start_date, end_date, kind)
    total = db.exec(select(func.count()).select_from(query.subquery())).one()
    query = query.order_by(ChargingSession.start_time.desc()).offset((page - 1) * page_size).limit(page_size)
    return SessionsPage(total=total, items=db.exec(query).all())


@app.get("/api/sessions/export")
def export_sessions_csv(
    end_status: Optional[str] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    kind: Optional[str] = Query(None, description="charge | precond"),
    db: Session = Depends(get_session),
):
    """Export CSV séparateur point-virgule (compatible Excel FR)."""
    query = _apply_session_filters(select(ChargingSession), end_status, start_date, end_date, kind)
    sessions = db.exec(query.order_by(ChargingSession.start_time.desc())).all()

    output = io.StringIO()
    writer = csv.writer(output, delimiter=";")
    writer.writerow(["Début", "Fin", "Durée (min)", "Énergie (kWh)", "HC (kWh)", "HP (kWh)",
                     "Coût (€)", "Statut", "Type", "Répartition HC/HP"])
    for s in sessions:
        writer.writerow([
            s.start_time.strftime("%d/%m/%Y %H:%M"),
            s.end_time.strftime("%d/%m/%Y %H:%M"),
            round(s.duration_minutes, 1),
            round(s.energy_kwh, 3),
            round(s.hc_kwh, 3),
            round(s.hp_kwh, 3),
            round(s.cost_eur, 4),
            s.end_status,
            "Préconditionnement" if s.kind == KIND_PRECOND else "Charge",
            "estimée (majorant)" if has_estimated_split(s) else "mesurée",
        ])

    output.seek(0)
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=sessions.csv"},
    )


class SessionPatch(BaseModel):
    energy_kwh: Optional[float] = None
    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    kind: Optional[str] = None        # "charge" | "precond" → verrouille le type
    kind_locked: Optional[bool] = None  # False = rend la session à la règle auto


@app.patch("/api/sessions/{session_id}", response_model=SessionOut)
def patch_session(session_id: int, body: SessionPatch, db: Session = Depends(get_session)):
    """Corrige l'énergie et/ou les dates d'une session."""
    s = db.get(ChargingSession, session_id)
    if not s:
        raise HTTPException(status_code=404, detail="Session introuvable")

    if body.start_time is not None:
        s.start_time = body.start_time
    if body.end_time is not None:
        s.end_time = body.end_time
        s.duration_minutes = (s.end_time - s.start_time).total_seconds() / 60
    if body.energy_kwh is not None:
        s.energy_kwh = body.energy_kwh

    # Recalcul tarif
    price_hc, price_hp = get_tariff_for_date(db, s.start_time.date())
    rule_config = get_tariff_rule_config(db)
    tariff = compute_tariff(s.start_time, s.end_time, s.energy_kwh, rule=rule_config)
    s.hc_kwh = tariff.hc_kwh
    s.hp_kwh = tariff.hp_kwh
    s.cost_eur = round(tariff.hc_kwh * price_hc + tariff.hp_kwh * price_hp, 4)

    # Type de session (v1.10.0)
    #  - kind fourni        → type forcé, verrouillé contre la règle automatique
    #  - kind_locked=False  → la session repasse sous le contrôle de la règle
    #  - sinon              → reclassement auto si elle n'est pas verrouillée
    if body.kind is not None:
        if body.kind not in KINDS:
            raise HTTPException(status_code=422, detail=f"kind doit valoir {' ou '.join(KINDS)}")
        s.kind = body.kind
        s.kind_locked = True
    if body.kind_locked is not None:
        s.kind_locked = body.kind_locked
    if not s.kind_locked:
        s.kind = classify_kind(s.start_time, s.end_time, s.energy_kwh, rule=get_precond_rule_config(db))

    db.add(s)
    db.commit()
    db.refresh(s)
    return s


@app.delete("/api/sessions/{session_id}", status_code=204)
def delete_session(session_id: int, db: Session = Depends(get_session)):
    """Supprime une session."""
    s = db.get(ChargingSession, session_id)
    if not s:
        raise HTTPException(status_code=404, detail="Session introuvable")
    db.delete(s)
    db.commit()


# ── Stats ─────────────────────────────────────────────────────────────────────

@app.get("/api/stats/daily", response_model=List[DailyStats])
def daily_stats(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_session),
):
    tariff = get_tariff(db)
    query = _apply_session_filters(select(ChargingSession), None, start_date, end_date)
    sessions = db.exec(query).all()
    buckets = _build_stats(sessions, lambda s: s.start_time.date().isoformat(), tariff.price_hp)
    return [DailyStats(date=d, **data) for d, data in sorted(buckets.items())]


@app.get("/api/stats/monthly", response_model=List[MonthlyStats])
def monthly_stats(db: Session = Depends(get_session)):
    tariff = get_tariff(db)
    sessions = db.exec(select(ChargingSession)).all()
    buckets = _build_stats(sessions, lambda s: s.start_time.strftime("%Y-%m"), tariff.price_hp)
    return [MonthlyStats(month=m, **data) for m, data in sorted(buckets.items())]


@app.get("/api/stats/hourly", response_model=List[HourlyStats])
def hourly_stats(db: Session = Depends(get_session)):
    """
    Répartition des sessions par heure de début (0-23).
    Utile pour vérifier que les charges se font majoritairement en HC.
    Retourne les 24 heures même si certaines ont 0 session.
    """
    sessions = db.exec(select(ChargingSession)).all()

    buckets = defaultdict(lambda: {"sessions": 0, "energy_kwh": 0.0})
    for s in sessions:
        h = s.start_time.hour
        buckets[h]["sessions"]   += 1
        buckets[h]["energy_kwh"] += s.energy_kwh

    # S'assurer que les 24 heures sont présentes
    return [
        HourlyStats(
            hour=h,
            sessions=buckets[h]["sessions"],
            energy_kwh=round(buckets[h]["energy_kwh"], 3),
        )
        for h in range(24)
    ]


# ── Préconditionnement habitacle (v1.10.0) ───────────────────────────────────

@app.get("/api/stats/precond", response_model=PrecondStatsOut)
def precond_stats(
    group_by: str = Query("month", description="month | day"),
    db: Session = Depends(get_session),
):
    """
    Agrégats des sessions de préconditionnement habitacle.

    avg_kwh_per_session est la métrique intéressante : à nombre de sessions
    variable, c'est elle qui suit la température extérieure du matin. La LEAF
    ne préchauffant jamais sa batterie en conditions normales, cette énergie
    part intégralement dans l'habitacle — le signal est donc propre.

    Attention : les matins où la voiture charge encore à l'heure du
    préconditionnement, celui-ci se fond dans la session de charge en cours et
    n'est pas comptabilisé ici. Ces chiffres sont un plancher.
    """
    all_sessions = db.exec(select(ChargingSession)).all()
    precond = [s for s in all_sessions if s.kind == KIND_PRECOND]

    if group_by == "day":
        key_fn = lambda s: s.start_time.date().isoformat()
    else:
        key_fn = lambda s: s.start_time.strftime("%Y-%m")

    buckets = defaultdict(lambda: {"sessions": 0, "energy_kwh": 0.0, "cost_eur": 0.0, "duration_minutes": 0.0})
    for s in precond:
        b = buckets[key_fn(s)]
        b["sessions"]         += 1
        b["energy_kwh"]       += s.energy_kwh
        b["cost_eur"]         += s.cost_eur
        b["duration_minutes"] += s.duration_minutes

    periods = [
        PrecondPeriodStats(
            period=k,
            sessions=b["sessions"],
            energy_kwh=round(b["energy_kwh"], 3),
            avg_kwh_per_session=round(b["energy_kwh"] / b["sessions"], 3) if b["sessions"] else 0.0,
            cost_eur=round(b["cost_eur"], 4),
            avg_duration_min=round(b["duration_minutes"] / b["sessions"], 1) if b["sessions"] else 0.0,
        )
        for k, b in sorted(buckets.items())
    ]

    total_energy   = sum(s.energy_kwh for s in precond)
    total_cost     = sum(s.cost_eur for s in precond)
    grand_total    = sum(s.energy_kwh for s in all_sessions)

    return PrecondStatsOut(
        periods=periods,
        total_sessions=len(precond),
        total_energy_kwh=round(total_energy, 3),
        total_cost_eur=round(total_cost, 4),
        avg_kwh_per_session=round(total_energy / len(precond), 3) if precond else 0.0,
        share_of_energy_pct=round(total_energy / grand_total * 100, 2) if grand_total else 0.0,
    )


@app.get("/api/sessions/precond-analyze", response_model=PrecondAnalysis)
def analyze_precond_slots(db: Session = Depends(get_session)):
    """
    Détecte les créneaux de préconditionnement récurrents dans l'historique.

    Principe : les minuteries de la LEAF se règlent par pas de 10 minutes et le
    cycle s'arrête à l'heure programmée. On retient donc toutes les sessions
    respectant les plafonds durée/énergie de la règle (sans présumer de
    l'heure), on arrondit leur heure de FIN à l'inférieur sur la grille de
    10 min, et on compte les paquets.

    Permet de régler la règle sur les données réelles plutôt que de mémoire.
    """
    rule = get_precond_rule_config(db)
    sessions = db.exec(select(ChargingSession)).all()

    buckets = defaultdict(lambda: {"sessions": 0, "energy_kwh": 0.0, "duration_minutes": 0.0,
                                   "first": None, "last": None})
    candidates = 0
    for s in sessions:
        # Durée recalculée depuis les horodatages, comme dans classify() : le
        # champ duration_minutes vient d'EVSEMaster et peut en différer.
        duration_min = (s.end_time - s.start_time).total_seconds() / 60
        if not is_candidate(duration_min, s.energy_kwh, rule=rule):
            continue
        candidates += 1
        slot = floor_to_grid(s.end_time.hour * 60 + s.end_time.minute)
        b = buckets[slot]
        b["sessions"]         += 1
        b["energy_kwh"]       += s.energy_kwh
        b["duration_minutes"] += duration_min
        d = s.start_time.date()
        b["first"] = d if b["first"] is None else min(b["first"], d)
        b["last"]  = d if b["last"]  is None else max(b["last"],  d)

    # Un créneau isolé n'est pas une habitude : au moins 3 occurrences.
    clusters = [
        PrecondCluster(
            departure=format_hhmm(slot),
            sessions=b["sessions"],
            energy_kwh=round(b["energy_kwh"], 3),
            avg_energy_kwh=round(b["energy_kwh"] / b["sessions"], 3),
            avg_duration_min=round(b["duration_minutes"] / b["sessions"], 1),
            first_seen=b["first"],
            last_seen=b["last"],
        )
        for slot, b in buckets.items() if b["sessions"] >= 3
    ]
    clusters.sort(key=lambda c: c.sessions, reverse=True)

    # Proposition : les créneaux qui pèsent au moins 10 % des candidats.
    # Plafonné à 4 — la voiture n'a que deux minuteries, mais l'historique peut
    # contenir d'anciens réglages (changement d'horaires de travail).
    floor_count = max(3, int(candidates * 0.10))
    suggested = [c.departure for c in clusters if c.sessions >= floor_count][:4]

    return PrecondAnalysis(
        candidates=candidates,
        clusters=clusters,
        suggested_departures=sorted(suggested),
    )


@app.post("/api/sessions/reclassify", response_model=ReclassifyResult)
def reclassify_sessions(
    dry_run: bool = Query(False, description="Simule sans écrire en base"),
    db: Session = Depends(get_session),
):
    """
    Rejoue la règle de détection sur tout l'historique.

    À lancer après avoir modifié les créneaux. Les sessions dont le type a été
    forcé à la main (kind_locked) sont préservées. Avec dry_run, rien n'est
    écrit : utile pour afficher l'impact avant de valider.
    """
    rule = get_precond_rule_config(db)
    all_sessions = db.exec(select(ChargingSession)).all()
    locked = sum(1 for s in all_sessions if s.kind_locked)

    # Décompte du résultat attendu : type stocké pour les sessions verrouillées,
    # type calculé pour les autres. Valable aussi bien en dry_run qu'en réel,
    # et évalué avant le commit pour ne pas recharger chaque ligne.
    precond_total = sum(
        1 for s in all_sessions
        if (s.kind if s.kind_locked
            else classify_kind(s.start_time, s.end_time, s.energy_kwh, rule=rule)) == KIND_PRECOND
    )

    changed = _reclassify_sessions(db, rule, dry_run=dry_run)
    if not dry_run:
        db.commit()

    return ReclassifyResult(
        examined=len(all_sessions) - locked,
        locked_skipped=locked,
        changed=changed,
        precond=precond_total,
        dry_run=dry_run,
    )


@app.get("/api/config/precond-rule", response_model=PrecondRuleOut)
def get_precond_rule(db: Session = Depends(get_session)):
    """Règle de détection du préconditionnement (singleton id=1)."""
    rule = db.get(PrecondRule, 1)
    if rule is None:
        rule = PrecondRule(id=1)
        db.add(rule)
        db.commit()
        db.refresh(rule)
    cfg = get_precond_rule_config(db)
    return PrecondRuleOut(
        enabled=cfg.enabled,
        departures=cfg.departures,
        tolerance_min=cfg.tolerance_min,
        max_duration_min=cfg.max_duration_min,
        min_energy_kwh=cfg.min_energy_kwh,
        max_energy_kwh=cfg.max_energy_kwh,
        updated_at=rule.updated_at,
    )


@app.put("/api/config/precond-rule", response_model=PrecondRuleOut)
def update_precond_rule(body: PrecondRuleIn, db: Session = Depends(get_session)):
    """
    Met à jour la règle de détection.

    Les heures de départ sont celles programmées dans les minuteries de
    climatisation de la voiture, au format "HH:MM". N'applique PAS la règle à
    l'historique : appeler POST /api/sessions/reclassify pour cela.
    """
    for dep in body.departures:
        if parse_hhmm(dep) is None:
            raise HTTPException(status_code=422, detail=f"Heure de départ invalide : {dep!r} (format attendu HH:MM)")
    if body.tolerance_min < 0:
        raise HTTPException(status_code=422, detail="La tolérance ne peut pas être négative")
    if body.min_energy_kwh > body.max_energy_kwh:
        raise HTTPException(status_code=422, detail="L'énergie minimale dépasse l'énergie maximale")

    rule = db.get(PrecondRule, 1)
    if rule is None:
        rule = PrecondRule(id=1)

    rule.enabled          = body.enabled
    rule.departures       = json.dumps(body.departures)
    rule.tolerance_min    = body.tolerance_min
    rule.max_duration_min = body.max_duration_min
    rule.min_energy_kwh   = body.min_energy_kwh
    rule.max_energy_kwh   = body.max_energy_kwh
    rule.updated_at       = datetime.now()
    db.add(rule)
    db.commit()
    db.refresh(rule)

    cfg = get_precond_rule_config(db)
    return PrecondRuleOut(
        enabled=cfg.enabled,
        departures=cfg.departures,
        tolerance_min=cfg.tolerance_min,
        max_duration_min=cfg.max_duration_min,
        min_energy_kwh=cfg.min_energy_kwh,
        max_energy_kwh=cfg.max_energy_kwh,
        updated_at=rule.updated_at,
    )


# ── Config tarifaire (legacy) ─────────────────────────────────────────────────

@app.get("/api/config/tariff", response_model=TariffConfigOut)
def get_tariff_config(db: Session = Depends(get_session)):
    return get_tariff(db)


@app.put("/api/config/tariff", response_model=TariffConfigOut)
def update_tariff_config(body: TariffConfigIn, db: Session = Depends(get_session)):
    """
    Met à jour le tarif actif (singleton).
    En V2, préférer POST /api/config/tariff/periods qui crée une période.
    Ici on crée aussi automatiquement une nouvelle période à today.
    """
    cfg = db.get(TariffConfig, 1) or TariffConfig(id=1)
    cfg.price_hc = body.price_hc
    cfg.price_hp = body.price_hp
    cfg.updated_at = datetime.now()
    db.add(cfg)

    # Crée automatiquement une période à partir d'aujourd'hui
    db.add(TariffPeriod(
        valid_from=date.today(),
        price_hc=body.price_hc,
        price_hp=body.price_hp,
        label=f"Mise à jour {date.today().strftime('%d/%m/%Y')}",
    ))
    db.commit()
    db.refresh(cfg)
    return cfg


# ── Périodes tarifaires (V2) ──────────────────────────────────────────────────

@app.get("/api/config/tariff/periods", response_model=List[TariffPeriodOut])
def list_tariff_periods(db: Session = Depends(get_session)):
    """Retourne toutes les périodes tarifaires, de la plus récente à la plus ancienne."""
    periods = db.exec(select(TariffPeriod).order_by(TariffPeriod.valid_from.desc())).all()
    return periods


@app.post("/api/config/tariff/periods", response_model=TariffPeriodOut)
def add_tariff_period(body: TariffPeriodIn, db: Session = Depends(get_session)):
    """
    Ajoute une nouvelle période tarifaire.
    Met aussi à jour TariffConfig si valid_from >= aujourd'hui.
    """
    period = TariffPeriod(
        valid_from=body.valid_from,
        price_hc=body.price_hc,
        price_hp=body.price_hp,
        label=body.label,
    )
    db.add(period)

    # Si la période est présente ou future → mettre à jour le tarif actif
    if body.valid_from <= date.today():
        cfg = db.get(TariffConfig, 1) or TariffConfig(id=1)
        cfg.price_hc = body.price_hc
        cfg.price_hp = body.price_hp
        cfg.updated_at = datetime.now()
        db.add(cfg)

    db.commit()
    db.refresh(period)
    return period


@app.delete("/api/config/tariff/periods/{period_id}")
def delete_tariff_period(period_id: int, db: Session = Depends(get_session)):
    """Supprime une période tarifaire. Interdit de supprimer la dernière."""
    periods = db.exec(select(TariffPeriod)).all()
    if len(periods) <= 1:
        raise HTTPException(status_code=400, detail="Impossible de supprimer la dernière période tarifaire")

    period = db.get(TariffPeriod, period_id)
    if not period:
        raise HTTPException(status_code=404, detail="Période introuvable")

    db.delete(period)
    db.commit()
    return {"ok": True}


@app.get("/api/config/tariff-rule", response_model=TariffRuleOut)
def get_tariff_rule(db: Session = Depends(get_session)):
    """Retourne les règles HC/HP configurées (singleton id=1)."""
    rule = db.get(TariffRule, 1) or TariffRule(id=1)
    return TariffRuleOut(
        full_hc_days=json.loads(rule.full_hc_days),
        hc_windows=[TariffRuleWindow(**w) for w in json.loads(rule.hc_windows)],
        label=rule.label,
        updated_at=rule.updated_at,
    )


@app.put("/api/config/tariff-rule", response_model=TariffRuleOut)
def update_tariff_rule(body: TariffRuleIn, db: Session = Depends(get_session)):
    """
    Met à jour les règles HC/HP.
    Après modification, pensez à relancer le recalcul pour mettre à jour
    les sessions existantes.
    """
    rule = db.get(TariffRule, 1)
    if rule is None:
        rule = TariffRule(id=1)
    rule.full_hc_days = json.dumps(body.full_hc_days)
    rule.hc_windows   = json.dumps([w.model_dump() for w in body.hc_windows])
    rule.label        = body.label
    rule.updated_at   = datetime.now()
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return TariffRuleOut(
        full_hc_days=json.loads(rule.full_hc_days),
        hc_windows=[TariffRuleWindow(**w) for w in json.loads(rule.hc_windows)],
        label=rule.label,
        updated_at=rule.updated_at,
    )


@app.post("/api/config/tariff/recalculate", response_model=RecalcResult)
def recalculate_costs(db: Session = Depends(get_session)):
    """
    Recalcule hc_kwh, hp_kwh ET cost_eur pour toutes les sessions.

    - hc_kwh / hp_kwh : recalculés avec les règles HC/HP actuellement configurées
    - cost_eur        : recalculé avec le tarif historique de la période (valid_from)

    À utiliser après un changement de règles HC/HP ou de tarifs.
    """
    rule_config = get_tariff_rule_config(db)
    sessions    = db.exec(select(ChargingSession)).all()
    for s in sessions:
        tariff     = compute_tariff(s.start_time, s.end_time, s.energy_kwh, rule=rule_config)
        price_hc, price_hp = get_tariff_for_date(db, s.start_time.date())
        s.hc_kwh   = tariff.hc_kwh
        s.hp_kwh   = tariff.hp_kwh
        s.cost_eur = round(tariff.hc_kwh * price_hc + tariff.hp_kwh * price_hp, 4)
    db.commit()
    return RecalcResult(
        updated=len(sessions),
        detail="Recalcul HC/HP + coûts effectué avec règles et tarifs historiques",
    )


# ── Alertes (V2) ──────────────────────────────────────────────────────────────

@app.get("/api/alerts", response_model=AlertConfigOut)
def get_alert_config(db: Session = Depends(get_session)):
    alert = db.get(AlertConfig, 1)
    if not alert:
        alert = AlertConfig(id=1)
    return alert


@app.put("/api/alerts", response_model=AlertConfigOut)
def update_alert_config(body: AlertConfigIn, db: Session = Depends(get_session)):
    alert = db.get(AlertConfig, 1) or AlertConfig(id=1)
    alert.enabled                   = body.enabled
    alert.threshold_kwh             = body.threshold_kwh
    alert.threshold_eur             = body.threshold_eur
    alert.webhook_url               = body.webhook_url
    # awtrix_enabled / awtrix_url ne sont plus écrits : les horloges vivent
    # désormais dans AwtrixClock. Seul l'intervalle reste global.
    alert.awtrix_update_interval_min = body.awtrix_update_interval_min
    alert.updated_at                = datetime.now()
    db.add(alert)
    db.commit()
    db.refresh(alert)
    return alert


@app.post("/api/alerts/check")
async def check_alerts(db: Session = Depends(get_session)):
    """
    Vérifie si les seuils de consommation du mois en cours sont dépassés.
    Envoie une notification webhook si c'est le cas (et si pas déjà envoyé ce mois).

    À appeler régulièrement (ex: tâche cron ou appel depuis le frontend au chargement).
    Compatible ntfy.sh, Slack, Discord (POST JSON générique).
    """
    alert = db.get(AlertConfig, 1)
    if not alert or not alert.enabled or not alert.webhook_url:
        return {"sent": False, "reason": "Alertes désactivées ou webhook non configuré"}

    current_month = datetime.now().strftime("%Y-%m")
    if alert.last_alert_month == current_month:
        return {"sent": False, "reason": "Alerte déjà envoyée ce mois"}

    # Calcul de la consommation du mois en cours
    month_start = datetime.strptime(current_month + "-01", "%Y-%m-%d")
    sessions = db.exec(
        select(ChargingSession).where(ChargingSession.start_time >= month_start)
    ).all()

    total_kwh = sum(s.energy_kwh for s in sessions)
    total_eur = sum(s.cost_eur  for s in sessions)

    triggered = False
    messages = []

    if alert.threshold_kwh > 0 and total_kwh >= alert.threshold_kwh:
        messages.append(f"⚡ Consommation mensuelle : {total_kwh:.1f} kWh (seuil : {alert.threshold_kwh:.0f} kWh)")
        triggered = True

    if alert.threshold_eur > 0 and total_eur >= alert.threshold_eur:
        messages.append(f"💶 Coût mensuel : {total_eur:.2f} € (seuil : {alert.threshold_eur:.2f} €)")
        triggered = True

    if not triggered:
        return {"sent": False, "reason": "Seuils non atteints", "total_kwh": total_kwh, "total_eur": total_eur}

    # Envoi du webhook
    message = "\n".join(messages)
    payload = {
        "title": f"🔋 EVSE Stats — Alerte {current_month}",
        "message": message,
        "priority": "high",
    }

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            await client.post(alert.webhook_url, json=payload)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Webhook échoué : {e}")

    # Mémoriser le mois de la dernière alerte
    alert.last_alert_month = current_month
    db.commit()

    return {"sent": True, "message": message}


class AwtrixTestIn(BaseModel):
    url: str


@app.post("/api/alerts/awtrix-test")
async def test_awtrix_notification(body: AwtrixTestIn):
    """
    Envoie une notification de test à l'URL fournie (pas besoin d'avoir sauvegardé).

    Vérifie d'abord /api/v1/version : une horloge restée en firmware AWTRIX 3
    et une horloge éteinte donnent le même symptôme côté UI, le détail retourné
    permet de les distinguer.
    """
    if not body.url:
        raise HTTPException(status_code=400, detail="URL de l'horloge non renseignée")
    ok, detail = await awtrix_notifier.send_test(body.url)
    if not ok:
        raise HTTPException(status_code=502, detail=detail)
    return {"ok": True, "detail": detail}


# ── Horloges Awtrix NG (v1.9.0) ──────────────────────────────────────────────

class AwtrixClockOut(BaseModel):
    id: int
    name: str
    url: str
    enabled: bool
    notify_start: bool
    notify_update: bool
    notify_end: bool


class AwtrixClockIn(BaseModel):
    name: str = ""
    url: str = ""
    enabled: bool = True
    notify_start: bool = True
    notify_update: bool = True
    notify_end: bool = True


@app.get("/api/alerts/awtrix/clocks", response_model=List[AwtrixClockOut])
def list_awtrix_clocks(db: Session = Depends(get_session)):
    return db.exec(select(AwtrixClock).order_by(AwtrixClock.id)).all()


@app.post("/api/alerts/awtrix/clocks", response_model=AwtrixClockOut, status_code=201)
def create_awtrix_clock(body: AwtrixClockIn, db: Session = Depends(get_session)):
    if not body.url.strip():
        raise HTTPException(status_code=400, detail="URL de l'horloge requise")
    clock = AwtrixClock(**body.model_dump(), updated_at=datetime.now())
    db.add(clock)
    db.commit()
    db.refresh(clock)
    return clock


@app.put("/api/alerts/awtrix/clocks/{clock_id}", response_model=AwtrixClockOut)
def update_awtrix_clock(clock_id: int, body: AwtrixClockIn, db: Session = Depends(get_session)):
    clock = db.get(AwtrixClock, clock_id)
    if not clock:
        raise HTTPException(status_code=404, detail="Horloge introuvable")
    if not body.url.strip():
        raise HTTPException(status_code=400, detail="URL de l'horloge requise")
    for field, value in body.model_dump().items():
        setattr(clock, field, value)
    clock.updated_at = datetime.now()
    db.commit()
    db.refresh(clock)
    return clock


@app.delete("/api/alerts/awtrix/clocks/{clock_id}")
def delete_awtrix_clock(clock_id: int, db: Session = Depends(get_session)):
    clock = db.get(AwtrixClock, clock_id)
    if not clock:
        raise HTTPException(status_code=404, detail="Horloge introuvable")
    db.delete(clock)
    db.commit()
    return {"deleted": clock_id}


# ── Rapport PDF mensuel (V2) ──────────────────────────────────────────────────

@app.get("/api/reports/monthly/{year}/{month}")
def monthly_pdf_report(year: int, month: int, db: Session = Depends(get_session)):
    """
    Génère un rapport PDF pour le mois demandé.
    Contient : résumé KPIs, répartition HC/HP, tableau des sessions.
    """
    if not (1 <= month <= 12):
        raise HTTPException(status_code=400, detail="Mois invalide (1-12)")

    month_str = f"{year}-{month:02d}"
    month_start = datetime(year, month, 1)

    # Mois suivant pour la borne haute
    if month == 12:
        month_end = datetime(year + 1, 1, 1)
    else:
        month_end = datetime(year, month + 1, 1)

    sessions = db.exec(
        select(ChargingSession)
        .where(ChargingSession.start_time >= month_start)
        .where(ChargingSession.start_time < month_end)
        .order_by(ChargingSession.start_time)
    ).all()

    if not sessions:
        raise HTTPException(status_code=404, detail=f"Aucune session pour {month_str}")

    tariff = get_tariff(db)
    pdf_bytes = generate_monthly_pdf(sessions, month_str, tariff)

    filename = f"evstats_{month_str}.pdf"
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


# ── Historique des imports ────────────────────────────────────────────────────

@app.get("/api/imports", response_model=List[dict])
def list_imports(db: Session = Depends(get_session)):
    logs = db.exec(select(ImportLog).order_by(ImportLog.imported_at.desc())).all()
    return [
        {
            "id":             l.id,
            "filename":       l.filename,
            "imported_at":    l.imported_at.isoformat(),
            "total_rows":     l.total_rows,
            "new_rows":       l.new_rows,
            "duplicate_rows": l.duplicate_rows,
        }
        for l in logs
    ]


# ── Véhicules (V2) ───────────────────────────────────────────────────────────

class VehicleOut(BaseModel):
    id: int
    name: str
    year: Optional[int]
    battery_kwh: float
    consumption_wh_per_km: float
    image_filename: str
    is_active: bool
    created_at: datetime
    wltp_summer_mixed_wh_per_km:   Optional[float] = None
    wltp_summer_highway_wh_per_km: Optional[float] = None
    wltp_summer_city_wh_per_km:    Optional[float] = None
    wltp_winter_mixed_wh_per_km:   Optional[float] = None
    wltp_winter_highway_wh_per_km: Optional[float] = None
    wltp_winter_city_wh_per_km:    Optional[float] = None

    class Config:
        from_attributes = True


class VehicleIn(BaseModel):
    name: str
    year: Optional[int] = None
    battery_kwh: float
    consumption_wh_per_km: float
    wltp_summer_mixed_wh_per_km:   Optional[float] = None
    wltp_summer_highway_wh_per_km: Optional[float] = None
    wltp_summer_city_wh_per_km:    Optional[float] = None
    wltp_winter_mixed_wh_per_km:   Optional[float] = None
    wltp_winter_highway_wh_per_km: Optional[float] = None
    wltp_winter_city_wh_per_km:    Optional[float] = None


@app.get("/api/vehicles", response_model=List[VehicleOut])
def list_vehicles(db: Session = Depends(get_session)):
    return db.exec(select(Vehicle).order_by(Vehicle.created_at)).all()


@app.post("/api/vehicles", response_model=VehicleOut)
def create_vehicle(body: VehicleIn, db: Session = Depends(get_session)):
    # Premier véhicule créé → automatiquement actif
    existing = db.exec(select(Vehicle)).all()
    v = Vehicle(**body.model_dump(), is_active=len(existing) == 0)
    db.add(v)
    db.commit()
    db.refresh(v)
    return v


@app.post("/api/vehicles/{vehicle_id}/set-active", response_model=VehicleOut)
def set_active_vehicle(vehicle_id: int, db: Session = Depends(get_session)):
    """
    Définit un véhicule comme actif et désactive tous les autres.
    Un seul véhicule actif à la fois (modèle "imprimante par défaut").
    """
    v = db.get(Vehicle, vehicle_id)
    if not v:
        raise HTTPException(status_code=404, detail="Véhicule introuvable")
    # Désactive tous les véhicules
    for other in db.exec(select(Vehicle)).all():
        other.is_active = False
    # Active celui-ci
    v.is_active = True
    db.commit()
    db.refresh(v)
    return v


@app.put("/api/vehicles/{vehicle_id}", response_model=VehicleOut)
def update_vehicle(vehicle_id: int, body: VehicleIn, db: Session = Depends(get_session)):
    v = db.get(Vehicle, vehicle_id)
    if not v:
        raise HTTPException(status_code=404, detail="Véhicule introuvable")
    for field, value in body.model_dump().items():
        setattr(v, field, value)
    db.commit()
    db.refresh(v)
    return v


@app.delete("/api/vehicles/{vehicle_id}")
def delete_vehicle(vehicle_id: int, db: Session = Depends(get_session)):
    v = db.get(Vehicle, vehicle_id)
    if not v:
        raise HTTPException(status_code=404, detail="Véhicule introuvable")
    # Supprime l'image associée si elle existe
    if v.image_filename:
        img_path = IMAGES_DIR / v.image_filename
        img_path.unlink(missing_ok=True)
    db.delete(v)
    db.commit()
    return {"ok": True}


@app.post("/api/vehicles/{vehicle_id}/image", response_model=VehicleOut)
async def upload_vehicle_image(
    vehicle_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_session),
):
    """
    Upload de la photo du véhicule.
    Formats acceptés : JPEG, PNG, WebP.
    Le fichier est stocké dans /app/data/images/ sous le nom vehicle_{id}.{ext}.
    """
    v = db.get(Vehicle, vehicle_id)
    if not v:
        raise HTTPException(status_code=404, detail="Véhicule introuvable")

    # Validation du type MIME
    allowed = {"image/jpeg", "image/png", "image/webp"}
    content_type = file.content_type or ""
    if content_type not in allowed:
        raise HTTPException(status_code=400, detail="Format accepté : JPEG, PNG ou WebP")

    ext = mimetypes.guess_extension(content_type) or ".jpg"
    if ext == ".jpe":
        ext = ".jpg"

    # Supprime l'ancienne image si elle existe
    if v.image_filename:
        (IMAGES_DIR / v.image_filename).unlink(missing_ok=True)

    filename = f"vehicle_{vehicle_id}{ext}"
    (IMAGES_DIR / filename).write_bytes(await file.read())

    v.image_filename = filename
    db.commit()
    db.refresh(v)
    return v


@app.get("/api/vehicles/{vehicle_id}/image")
def get_vehicle_image(vehicle_id: int, db: Session = Depends(get_session)):
    """Sert l'image du véhicule depuis /app/data/images/."""
    v = db.get(Vehicle, vehicle_id)
    if not v or not v.image_filename:
        raise HTTPException(status_code=404, detail="Pas d'image pour ce véhicule")

    img_path = IMAGES_DIR / v.image_filename
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Fichier image introuvable")

    media_type = mimetypes.guess_type(str(img_path))[0] or "image/jpeg"
    return StreamingResponse(open(img_path, "rb"), media_type=media_type)


# ── Bornes EVSE / UDP (V2) ────────────────────────────────────────────────────

class ChargerOut(BaseModel):
    id:             int
    name:           str
    ip:             str
    serial:         str
    src_port:       int
    model:          str
    firmware:       str
    is_enabled:     bool
    image_filename: str
    last_seen:      Optional[datetime]
    created_at:     datetime

    class Config:
        from_attributes = True


class ChargerIn(BaseModel):
    name:       str
    ip:         str       # Accepte IP ou FQDN (ex: morec.home.lan)
    password:   str
    serial:     str      = ""
    src_port:   int      = 6186
    model:      str      = ""
    firmware:   str      = ""
    is_enabled: bool     = True


class ChargerTestIn(BaseModel):
    ip:       str
    password: str


class ChargerStatusOut(BaseModel):
    voltage:     Optional[float]
    current:     Optional[float]
    power_w:     Optional[float]
    is_charging: bool
    last_seen:   Optional[datetime]


@app.get("/api/chargers", response_model=List[ChargerOut])
def list_chargers(db: Session = Depends(get_session)):
    """Liste toutes les bornes configurées."""
    return db.exec(select(Charger).order_by(Charger.created_at)).all()


@app.post("/api/chargers/{charger_id}/image", response_model=ChargerOut)
async def upload_charger_image(
    charger_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_session),
):
    """Upload de la photo du chargeur. Formats acceptés : JPEG, PNG, WebP."""
    c = db.get(Charger, charger_id)
    if not c:
        raise HTTPException(status_code=404, detail="Borne introuvable")

    allowed = {"image/jpeg", "image/png", "image/webp"}
    content_type = file.content_type or ""
    if content_type not in allowed:
        raise HTTPException(status_code=400, detail="Format accepté : JPEG, PNG ou WebP")

    ext = mimetypes.guess_extension(content_type) or ".jpg"
    if ext == ".jpe":
        ext = ".jpg"

    if c.image_filename:
        (IMAGES_DIR / c.image_filename).unlink(missing_ok=True)

    filename = f"charger_{charger_id}{ext}"
    (IMAGES_DIR / filename).write_bytes(await file.read())

    c.image_filename = filename
    db.commit()
    db.refresh(c)
    return c


@app.get("/api/chargers/{charger_id}/image")
def get_charger_image(charger_id: int, db: Session = Depends(get_session)):
    """Sert la photo du chargeur depuis /app/data/images/."""
    c = db.get(Charger, charger_id)
    if not c or not c.image_filename:
        raise HTTPException(status_code=404, detail="Pas d'image pour cette borne")

    img_path = IMAGES_DIR / c.image_filename
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Fichier image introuvable")

    media_type = mimetypes.guess_type(str(img_path))[0] or "image/jpeg"
    return StreamingResponse(open(img_path, "rb"), media_type=media_type)


@app.post("/api/chargers/test", response_model=dict)
async def test_charger_pre_save(body: ChargerTestIn):
    """
    Teste la connexion UDP à une borne AVANT de l'enregistrer.
    Retourne le numéro de série et le statut si la connexion réussit.

    L'app EVSEMaster doit être fermée pendant ce test.
    """
    if _udp_lock.locked():
        raise HTTPException(
            status_code=409,
            detail="Une session UDP est déjà en cours. Réessayez dans quelques secondes."
        )
    try:
        async with _udp_lock:
            result = await asyncio.to_thread(
                udp_client.test_connection, body.ip, body.password
            )
        return result
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/chargers", response_model=ChargerOut)
def create_charger(body: ChargerIn, db: Session = Depends(get_session)):
    """Enregistre une nouvelle borne."""
    charger = Charger(
        name=body.name,
        ip=body.ip,
        password=body.password,
        serial=body.serial,
        src_port=body.src_port,
        model=body.model,
        firmware=body.firmware,
        is_enabled=body.is_enabled,
    )
    db.add(charger)
    db.commit()
    db.refresh(charger)
    return charger


@app.put("/api/chargers/{charger_id}", response_model=ChargerOut)
def update_charger(charger_id: int, body: ChargerIn, db: Session = Depends(get_session)):
    c = db.get(Charger, charger_id)
    if not c:
        raise HTTPException(status_code=404, detail="Borne introuvable")
    for field in ("name", "ip", "password", "serial", "src_port", "model", "firmware", "is_enabled"):
        setattr(c, field, getattr(body, field))
    db.commit()
    db.refresh(c)
    return c


@app.delete("/api/chargers/{charger_id}")
def delete_charger(charger_id: int, db: Session = Depends(get_session)):
    c = db.get(Charger, charger_id)
    if not c:
        raise HTTPException(status_code=404, detail="Borne introuvable")
    db.delete(c)
    db.commit()
    return {"ok": True}


@app.post("/api/chargers/{charger_id}/test", response_model=dict)
async def test_charger(charger_id: int, db: Session = Depends(get_session)):
    """Teste la connexion UDP d'une borne enregistrée."""
    c = db.get(Charger, charger_id)
    if not c:
        raise HTTPException(status_code=404, detail="Borne introuvable")
    if _udp_lock.locked():
        raise HTTPException(
            status_code=409,
            detail="Une session UDP est déjà en cours. Réessayez dans quelques secondes."
        )
    try:
        async with _udp_lock:
            result = await asyncio.to_thread(
                udp_client.test_connection, c.ip, c.password
            )
        # Met à jour serial et src_port si obtenus
        if result.get('serial'):
            c.serial   = result['serial']
            c.src_port = result['src_port']
            c.last_seen = datetime.now()
            db.commit()
        return result
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/chargers/{charger_id}/status", response_model=ChargerStatusOut)
async def get_charger_status(charger_id: int, db: Session = Depends(get_session)):
    """
    Récupère le statut temps réel d'une borne (tension, courant, puissance).
    Effectue une session UDP complète (auth + requête statut).
    """
    c = db.get(Charger, charger_id)
    if not c:
        raise HTTPException(status_code=404, detail="Borne introuvable")
    if not c.is_enabled:
        raise HTTPException(status_code=400, detail="Borne désactivée")
    if not c.serial:
        raise HTTPException(
            status_code=400,
            detail="Numéro de série inconnu — testez d'abord la connexion."
        )
    if _udp_lock.locked():
        raise HTTPException(
            status_code=409,
            detail="Une session UDP est déjà en cours. Réessayez dans quelques secondes."
        )
    try:
        async with _udp_lock:
            status = await asyncio.to_thread(
                udp_client.get_status, c.ip, c.serial, c.password, c.src_port
            )
        c.last_seen = datetime.now()
        db.commit()
        return ChargerStatusOut(
            voltage=status.get('voltage'),
            current=status.get('current'),
            power_w=status.get('power_w'),
            is_charging=status.get('is_charging', False),
            last_seen=c.last_seen,
        )
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/chargers/active-charge")
def get_active_charges():
    """
    Retourne les sessions de charge en cours avec énergie cumulée et durée.
    Alimenté par charger_poller._active_charges (intégration trapèzes) + status_cache.
    Rafraîchi côté client toutes les ~5s pendant une charge active.
    """
    now = datetime.now()
    result = []
    for cid, charge in charger_poller._active_charges.items():
        duration_minutes = round((now - charge.start_time).total_seconds() / 60, 1)
        energy_kwh = round(charge.energy_wh / 1000, 3)
        live = charger_poller.status_cache.get(cid)
        result.append({
            "charger_id":       cid,
            "energy_kwh":       energy_kwh,
            "duration_minutes": duration_minutes,
            "voltage":          live.voltage  if live else None,
            "current":          live.current  if live else None,
            "power_w":          live.power_w  if live else None,
        })
    return result


@app.get("/api/chargers/live")
def get_all_chargers_live():
    """
    Retourne le statut en cache de toutes les bornes (aucune requête UDP).
    Mis à jour automatiquement par le poller de fond toutes les ~30s.
    """
    return {
        str(cid): {
            "voltage":     s.voltage,
            "current":     s.current,
            "power_w":     s.power_w,
            "is_charging": s.is_charging,
            "updated_at":  s.updated_at.isoformat() if s.updated_at else None,
            "error":       s.error,
        }
        for cid, s in charger_poller.status_cache.items()
    }


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/version")
def version():
    """Retourne la version de l'application lue depuis le fichier VERSION à la racine du repo."""
    version_file = Path(__file__).parent.parent / "VERSION"
    try:
        return {"version": version_file.read_text().strip()}
    except FileNotFoundError:
        return {"version": "unknown"}


# ── Maintenance de la base SQLite ────────────────────────────────────────────
#
# Conception et justifications dans backend/app/maintenance.py. Deux points
# méritent d'être rappelés ici, au niveau des routes :
#
#   - la restauration ARRÊTE le processus après avoir répondu. C'est voulu :
#     `restart: unless-stopped` relance le container et la réinitialisation
#     repasse par le lifespan normal, sans bascule d'engine à chaud.
#   - l'application n'a aucune authentification. N'importe qui sur le LAN peut
#     donc télécharger la base et l'écraser. La suppression de sessions est déjà
#     exposée de la même façon, mais la restauration est la première route
#     capable de tout remplacer d'un appel : d'où le mot de confirmation exigé
#     et l'instantané préalable, systématique.

MAINTENANCE_CONFIRM = "RESTAURER"


class VacuumResult(BaseModel):
    before_bytes: int
    after_bytes: int
    reclaimed_bytes: int
    duration_ms: int


class RestoreResult(BaseModel):
    restored: bool
    sessions: int
    safety_snapshot: Optional[str] = None
    restored_images: int = 0
    restarting: bool = True
    message: str


def _maintenance_error(e: maintenance.MaintenanceError) -> HTTPException:
    status = 409 if isinstance(e, maintenance.DatabaseBusy) else 400
    return HTTPException(status_code=status, detail=str(e))


@app.get("/api/db/stats")
def db_stats():
    """
    État de la base : taille, espace récupérable par VACUUM, intégrité, lignes
    par table, dates des dernières opérations de maintenance.

    `vacuum_recommended` exige à la fois 1 Mo et 10 % de pages libres : sans la
    borne absolue, le drapeau serait levé en permanence sur une petite base où
    il n'y a rien à gagner.
    """
    try:
        return maintenance.db_stats()
    except maintenance.MaintenanceError as e:
        raise _maintenance_error(e)


@app.post("/api/db/vacuum", response_model=VacuumResult)
def db_vacuum():
    """Compacte la base (VACUUM + PRAGMA optimize). 409 si le poller tient le verrou."""
    try:
        return maintenance.run_vacuum()
    except maintenance.MaintenanceError as e:
        raise _maintenance_error(e)


@app.get("/api/db/backup")
def db_backup(
    include_images: bool = Query(False, description="Inclure images/ dans un ZIP avec manifeste"),
):
    """
    Télécharge un instantané cohérent de la base, produit par l'API de sauvegarde
    en ligne de SQLite — sûr même pendant que le poller écrit.

    Complète `scripts/backup.sh` (sauvegarde périodique sur la VM) sans le
    remplacer : celle-ci est la sauvegarde ponctuelle, récupérée sur son poste
    avant une manœuvre risquée.
    """
    workdir = Path(tempfile.mkdtemp(prefix="evstats-backup-"))
    try:
        path, filename = maintenance.build_backup(workdir, include_images)
    except maintenance.MaintenanceError as e:
        shutil.rmtree(workdir, ignore_errors=True)
        raise _maintenance_error(e)

    # Le répertoire temporaire n'est supprimé qu'une fois la réponse envoyée.
    return FileResponse(
        path,
        filename=filename,
        media_type="application/zip" if include_images else "application/vnd.sqlite3",
        background=BackgroundTask(shutil.rmtree, workdir, ignore_errors=True),
    )


@app.post("/api/db/restore/inspect")
async def db_restore_inspect(file: UploadFile = File(...)):
    """
    Valide une sauvegarde et résume son contenu **sans rien écrire**.

    C'est la moitié utile de la restauration : voir la date, la version, le
    nombre de sessions et la plage couverte avant de décider d'écraser.
    """
    workdir = Path(tempfile.mkdtemp(prefix="evstats-inspect-"))
    try:
        upload = workdir / "upload.bin"
        with upload.open("wb") as out:
            shutil.copyfileobj(file.file, out)
        unpacked = maintenance.unpack_upload(upload, workdir)
        info = maintenance.inspect_db(unpacked["db"])
        info["kind"] = unpacked["kind"]
        info["manifest"] = unpacked["manifest"]
        info["has_images"] = unpacked["images"] is not None
        info["filename"] = file.filename
        return info
    except maintenance.MaintenanceError as e:
        raise _maintenance_error(e)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@app.post("/api/db/restore", response_model=RestoreResult, status_code=202)
async def db_restore(
    file: UploadFile = File(...),
    confirm: str = Form(..., description=f"Doit valoir exactement « {MAINTENANCE_CONFIRM} »"),
    restore_images: bool = Form(True),
):
    """
    Remplace la base par la sauvegarde fournie, puis **arrête le processus** :
    Docker relance le container et tout se réinitialise par le lifespan normal.

    Un instantané de la base courante part dans `backups/pre_restore_*.sqlite3`
    avant la moindre écriture — c'est l'annulation.
    """
    if confirm != MAINTENANCE_CONFIRM:
        raise HTTPException(
            status_code=400,
            detail=f"Confirmation absente ou incorrecte : saisir « {MAINTENANCE_CONFIRM} ».",
        )

    workdir = Path(tempfile.mkdtemp(prefix="evstats-restore-"))
    try:
        upload = workdir / "upload.bin"
        with upload.open("wb") as out:
            shutil.copyfileobj(file.file, out)
        unpacked = maintenance.unpack_upload(upload, workdir)
        info = maintenance.inspect_db(unpacked["db"])

        # Le poller écrit dans la base qu'on remplace : on le coupe avant.
        charger_poller.stop_poller()
        charger_poller._active_charges.clear()

        try:
            result = maintenance.install(
                unpacked["db"],
                unpacked["images"] if (restore_images and unpacked["images"]) else None,
            )
        except Exception:
            # Échec APRÈS l'arrêt du poller : comme on ne redémarrera pas le
            # processus, il faut le relancer, sinon l'app reste sourde à la
            # borne jusqu'au prochain déploiement.
            charger_poller.start_poller()
            raise
    except maintenance.MaintenanceError as e:
        shutil.rmtree(workdir, ignore_errors=True)
        raise _maintenance_error(e)
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        raise

    maintenance.schedule_exit()
    return RestoreResult(
        restored=True,
        sessions=info["sessions"],
        safety_snapshot=result["safety_snapshot"],
        restored_images=result["restored_images"],
        message=(
            f"{info['sessions']} session(s) restaurées. "
            "L'API redémarre ; elle répondra de nouveau dans quelques secondes."
        ),
    )
