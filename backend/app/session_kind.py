"""
Classification du type de session : charge normale ou préconditionnement habitacle.

Contexte (Nissan LEAF 40 kWh, ZE1) — vérifié sur le manuel constructeur :
  - La voiture dispose de DEUX minuteries de climatisation indépendantes.
  - L'heure réglée est l'heure de FIN (« heure de départ ») : le manuel précise
    que « le système de chauffage-climatisation est réglé pour s'arrêter à
    l'heure programmée de départ ». Le réglage se fait par pas de 10 minutes.
  - L'avance de déclenchement n'est PAS documentée et varie avec le froid :
    le début de session glisse (05:21 → 05:28 observés) alors que la fin ne
    bouge pas. C'est donc la FIN qui sert d'ancrage de détection, et la durée
    (donc l'énergie) qui porte l'information météo.
  - Le préconditionnement ne fonctionne que câble branché, et dans ce cas
    « l'énergie électrique provenant de la batterie au lithium-ion n'est pas
    utilisée » : l'énergie passe par la borne, donc elle est visible ici.

La LEAF n'a pas de préconditionnement de batterie (contrairement à Tesla) :
le réchauffeur Li-ion est une sécurité anti-gel automatique qui ne s'arme
qu'à -17 °C de température de batterie. Il ne produit donc pas de session
courte, et l'ancrage sur l'heure de fin l'exclut de toute façon.

Algorithme (toutes les conditions en ET) :
  1. La fin de session tombe à ± tolerance_min d'une des heures de départ
     déclarées (comparaison circulaire sur 24 h).
  2. La durée n'excède pas max_duration_min.
  3. L'énergie est comprise entre min_energy_kwh et max_energy_kwh.

C'est le plafond en énergie qui discrimine réellement : une vraie charge dans
le même créneau fait 7 kWh minimum sur une borne domestique.
"""

from datetime import datetime
from dataclasses import dataclass, field
from typing import List, Optional

# ── Valeurs possibles de ChargingSession.kind ────────────────────────────────
KIND_CHARGE  = "charge"
KIND_PRECOND = "precond"
KINDS        = (KIND_CHARGE, KIND_PRECOND)

# ── Défauts ──────────────────────────────────────────────────────────────────
# Un seul créneau par défaut : 05:50, mesuré sur un historique réel via
# /api/sessions/precond-analyze (16 sessions, 0.97 kWh et 31 min de moyenne).
# La voiture accepte deux minuteries — ajouter le second créneau quand il
# existe, plutôt que de livrer une valeur supposée qui n'attrape rien.
DEFAULT_DEPARTURES       = ["05:50"]
DEFAULT_TOLERANCE_MIN    = 10    # couvre la grille de 10 min + le lag de détection
DEFAULT_MAX_DURATION_MIN = 120   # la clim à distance NissanConnect peut tourner 2 h
DEFAULT_MIN_ENERGY_KWH   = 0.1   # seuil minimal déjà appliqué par le poller
DEFAULT_MAX_ENERGY_KWH   = 3.0

MINUTES_PER_DAY = 24 * 60
GRID_MINUTES    = 10   # pas de réglage des minuteries de la LEAF


@dataclass
class PrecondRuleConfig:
    """
    Règle de détection du préconditionnement, calquée sur le tableau de bord
    de la voiture : on y recopie les heures de départ programmées.

    departures : heures de fin attendues, au format "HH:MM" (0 à N entrées).
                 Liste vide → aucune session n'est classée en précond.
    """
    departures:       List[str] = field(default_factory=lambda: list(DEFAULT_DEPARTURES))
    tolerance_min:    int       = DEFAULT_TOLERANCE_MIN
    max_duration_min: int       = DEFAULT_MAX_DURATION_MIN
    min_energy_kwh:   float     = DEFAULT_MIN_ENERGY_KWH
    max_energy_kwh:   float     = DEFAULT_MAX_ENERGY_KWH
    enabled:          bool      = True


DEFAULT_RULE = PrecondRuleConfig()


# ── Helpers horaires ─────────────────────────────────────────────────────────

def parse_hhmm(value: str) -> Optional[int]:
    """"HH:MM" → minutes depuis minuit. None si le format est invalide."""
    try:
        h, m = str(value).strip().split(":")
        h, m = int(h), int(m)
    except (ValueError, AttributeError):
        return None
    if not (0 <= h <= 23 and 0 <= m <= 59):
        return None
    return h * 60 + m


def format_hhmm(minutes: int) -> str:
    """Minutes depuis minuit → "HH:MM"."""
    minutes %= MINUTES_PER_DAY
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def circular_delta(a_min: int, b_min: int) -> int:
    """
    Écart en minutes entre deux instants d'une journée, en tenant compte du
    passage par minuit : 23:55 et 00:05 sont distants de 10 minutes, pas 1430.
    """
    raw = abs(a_min - b_min) % MINUTES_PER_DAY
    return min(raw, MINUTES_PER_DAY - raw)


def floor_to_grid(minutes: int, grid: int = GRID_MINUTES) -> int:
    """
    Arrondit à l'inférieur sur la grille de réglage de la voiture.

    L'arrondi se fait vers le bas et non au plus proche : le décalage entre
    l'arrêt réel de la clim et l'horodatage de fin de session est toujours
    POSITIF (descente de consommation + CHARGE_END_CONFIRMS lectures).
    Une fin à 05:56 correspond donc à un réglage de 05:50, pas de 06:00.
    """
    return (minutes // grid) * grid


# ── Moteur ───────────────────────────────────────────────────────────────────

def classify(
    start:      datetime,
    end:        datetime,
    energy_kwh: float,
    rule:       PrecondRuleConfig = DEFAULT_RULE,
) -> str:
    """
    Retourne KIND_PRECOND ou KIND_CHARGE pour une session.

    Fonction pure, sans accès base — même rôle que tariff.compute_tariff().

    Args:
        start:      début de la session
        end:        fin de la session
        energy_kwh: énergie totale consommée
        rule:       règle de détection (défaut : deux créneaux matinaux)

    Exemple :
        classify(05:21, 05:52, 1.04)  → "precond"   (fin à 2 min de 05:50)
        classify(23:41, 03:12, 17.39) → "charge"    (énergie hors plafond)
        classify(05:00, 07:00, 14.0)  → "charge"    (énergie hors plafond)
    """
    if not rule.enabled or not rule.departures:
        return KIND_CHARGE

    if start is None or end is None or end <= start:
        return KIND_CHARGE

    if not (rule.min_energy_kwh <= energy_kwh <= rule.max_energy_kwh):
        return KIND_CHARGE

    duration_min = (end - start).total_seconds() / 60
    if duration_min > rule.max_duration_min:
        return KIND_CHARGE

    end_min = end.hour * 60 + end.minute
    tolerance = max(0, rule.tolerance_min)
    for departure in rule.departures:
        dep_min = parse_hhmm(departure)
        if dep_min is None:
            continue
        if circular_delta(end_min, dep_min) <= tolerance:
            return KIND_PRECOND

    return KIND_CHARGE


def is_candidate(duration_min: float, energy_kwh: float, rule: PrecondRuleConfig = DEFAULT_RULE) -> bool:
    """
    Vrai si la session respecte les plafonds durée/énergie, sans regarder l'heure.

    Sert à l'analyse d'historique : on cherche les créneaux récurrents parmi
    toutes les sessions « courtes et peu énergivores », sans présumer de l'heure.
    """
    return (
        rule.min_energy_kwh <= energy_kwh <= rule.max_energy_kwh
        and 0 < duration_min <= rule.max_duration_min
    )
