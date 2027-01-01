# EVSE Stats WebUI (Morec / EVSEMaster)

**[🇬🇧 English](#english) · [🇫🇷 Français](#francais)**

Self-hosted web dashboard for **Morec / EVSEMaster** EV wallboxes: real-time UDP acquisition,
XLSX import, and off-peak cost analysis for French EDF contracts.

*Tableau de bord auto-hébergé pour bornes **Morec / EVSEMaster** : acquisition UDP temps réel,
import XLSX, analyse des coûts heures creuses / heures pleines.*

> **English** is a self-contained overview — features, screenshots, install.
> **Français** contient la documentation complète : architecture, protocole UDP, API REST,
> modèle de données, déploiement et roadmap.

---

<a name="english"></a>

## 🇬🇧 English

**EVSE Stats** is a self-hosted web dashboard for visualising EV charging sessions from **Morec / EVSEMaster** wallboxes.

Two data acquisition modes are supported:
- **Direct UDP** (v1.5+): real-time connection to the charger via the EVSEMaster UDP protocol (port 28376), automatic session recording — no manual export needed.
- **XLSX import**: manual import of EVSEMaster `.xlsx` exports — compatible with existing history.

> The HC/HP tariff split targets **French EDF contracts**. Rules are fully configurable from the Settings page (full-HC days, time windows). The **Tempo** tariff (3-tier: Blue/White/Red days published daily by RTE) is not yet supported as it requires a live external API.

### Features

- Direct UDP integration — real-time voltage, current, power, automatic session recording
- Live charge banner: energy consumed (kWh) + elapsed duration updated every 5 s
- Import `.xlsx` exports with automatic deduplication
- HC/HP cost calculation (minute-by-minute session splitting)
- **Configurable HC/HP rules**: full-HC days, multiple time windows — adapts to any French EDF contract
- Dashboard: KPIs, charts, monthly ranking, yearly summary
- Tariff history with validity periods (recalculate at any time)
- Consumption alerts via webhook (ntfy, Slack, Discord…)
- **Awtrix NG clock notifications**: real-time charge events (start / live progress / end), multiple clocks, each choosing which notifications it receives
- **Cabin preconditioning detection**: short morning sessions (cabin heating / defrost scheduled in the car) are told apart from real charges, with their own dashboard block — a clean proxy for how cold the mornings are
- Monthly PDF reports
- Vehicle page: specs, photo, cost per 100 km
- Hourly frequency chart
- **Honest HC/HP split**: the charger timestamps plug-in and unplug, not charging, so the split of imported sessions is flagged as estimated (an upper bound on cost) rather than silently trusted
- CSV export (all sessions, charges only, or preconditioning only), SQLite backup script covering the database and uploaded photos
- **Database maintenance from the Settings page**: size and reclaimable space, `VACUUM`, downloadable consistent snapshot (database alone, or a ZIP with uploaded photos and a manifest), and restore gated behind an automatic safety snapshot

### Screenshots

> The interface is in French. Captions below describe what each page shows.

**Dashboard** — KPIs, HC/HP charts, real cost vs savings, cabin preconditioning block, yearly summary
![Dashboard](docs/screenshots/dashboard.png)

**XLSX import** — drag & drop, import history with cross-source deduplication
![Import](docs/screenshots/import.png)

**Charging sessions** — paginated table, filters by type, UDP / preconditioning / estimated-split badges, CSV export menu
![Sessions](docs/screenshots/sessions.png)

**Vehicle** — specs, photo, manufacturer WLTP figures, per-kilometre KPIs
![Vehicle](docs/screenshots/vehicle.png)

**Chargers** — UDP wallbox setup and connection test *(IP and serial number masked by default since v1.10.10)*
![Chargers](docs/screenshots/chargers.png)

**Alerts** — monthly kWh and € thresholds with webhook, Awtrix NG clocks
![Alerts](docs/screenshots/alerts.png)

**Settings** — EDF tariffs, HC/HP rules, split quality, cabin preconditioning, database maintenance
![Settings](docs/screenshots/settings.png)

**Database maintenance** — size, reclaimable space, uploaded photos, last backup; download, `VACUUM`, restore
![Database maintenance](docs/screenshots/db-maintenance.png)

**Restore** — the uploaded file is inspected and summarised before anything is written, and the destructive button stays disabled until `RESTAURER` is typed
![Restore dialog](docs/screenshots/db-restore-dialog.png)

### Quick start

```bash
git clone https://github.com/picardflo/evstats.git
cd evstats
docker compose up -d --build
```

App available at **http://localhost:8080**

Then go to **Paramètres** (Settings) to configure your tariff rates before importing data.

### Reverse proxy (optional)

To expose behind Caddy or Nginx, disable the port mapping via `docker-compose.override.yml`:

```yaml
# docker-compose.override.yml
services:
  evstats-frontend:
    ports: []
```

See `docker-compose.override.yml.example` for a full homelab example.

### Stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12 · FastAPI · SQLModel · SQLite |
| Frontend | React 18 · Vite · Material UI (dark) · Recharts |
| Container | Docker + Docker Compose |

### License

MIT — see [LICENSE](LICENSE)

---

<a name="francais"></a>

## 🇫🇷 Français

Interface web de visualisation et d'analyse des sessions de charge pour bornes **Morec / EVSEMaster**.

Deux modes d'acquisition des données :
- **UDP direct** (v1.5+) : connexion temps réel à la borne, enregistrement automatique des sessions
- **Import XLSX** : import manuel des exports EVSEMaster (compatible avec l'historique existant)

> Les captures d'écran de chaque page sont regroupées dans la [section anglaise](#english) — l'interface y est en français.

---

### Fonctionnalités

#### Intégration UDP directe (v1.5+)

- Page **Chargeurs** : ajout/modification/suppression de bornes via l'interface
- Support IP ou FQDN (résolution DNS locale)
- Test de connexion avec découverte automatique du numéro de série
- Upload photo de la borne
- Statut temps réel : tension (V), courant (A), puissance (kW) via bouton Rafraîchir
- **Polling automatique** toutes les 30 s en veille, continu pendant la charge
- **Détection automatique** début/fin de session (seuil > 0.5 A, 3 lectures consécutives à 0 pour confirmer)
- **Enregistrement automatique** des sessions terminées en base (calcul HC/HP + coût)
- **Bannière "Charge en cours"** sur le Dashboard : tension · courant · puissance · énergie · durée (rafraîchi toutes les 5 s)
- **Persistance restart-proof** : l'état de la session active (start_time + énergie) survit aux redémarrages du backend

#### Préconditionnement habitacle (v1.10+)

Les sessions courtes du matin ne sont pas des charges : ce sont les cycles de
chauffage/dégivrage programmés dans les minuteries de climatisation de la
voiture. Elles sont détectées, séparées des vraies charges et agrégées à part.

**Pourquoi l'ancrage se fait sur l'heure de fin.** Le manuel Nissan LEAF ZE1
précise que le cycle *s'arrête* à l'heure de départ programmée, réglable par
pas de 10 minutes. En revanche l'avance de déclenchement n'est pas documentée
et varie avec le froid : sur un relevé réel, les débuts glissent de 05:21 à
05:28 pour une fin qui ne bouge pas (05:52 → 05:54). C'est donc la **fin** qui
identifie la session, et la **durée** — donc l'énergie — qui porte l'information
météo.

- **Règle calquée sur le tableau de bord de la voiture** : on y recopie les
  heures de départ des minuteries (la LEAF en accepte deux)
- **Garde-fous** durée et énergie : une vraie charge domestique fait 7 kWh
  minimum, c'est le plafond en kWh qui fait le tri
- **Détection automatique des créneaux** : « Analyser l'historique » repère les
  heures de fin récurrentes et propose les valeurs à déclarer, plutôt que de
  les saisir de mémoire
- **Reclassement de l'historique** avec simulation préalable : le nombre de
  changements est annoncé avant toute écriture
- **Type forçable à la main** par session (`kind_locked`) : une session typée
  manuellement n'est jamais réécrite par la règle
- **Bloc Dashboard dédié** : KPI (sessions, énergie, coût, part de la conso) et
  deux graphiques mensuels — énergie moyenne par session, qui suit le froid du
  matin, et énergie totale

> **Angle mort assumé.** Les matins où la voiture charge encore à l'heure du
> préconditionnement, celui-ci s'ajoute à la session de charge en cours et
> n'apparaît pas séparément — le manuel le dit : « si la minuterie de
> chauffage-climatisation commence à fonctionner lorsque le véhicule est en
> cours de chargement, la durée requise pour le chargement est plus longue ».
> Les totaux de préconditionnement sont donc un **plancher**, pas une mesure
> exhaustive.

> **Pas de préconditionnement de batterie.** Contrairement à une Tesla, la LEAF
> ne préchauffe pas son pack avant un trajet ou une charge rapide. Le
> réchauffeur Li-ion est une sécurité anti-gel automatique, sans réglage
> conducteur, qui ne s'arme qu'à −17 °C de température de batterie (arrêt à
> −10 °C). Toute l'énergie de ces sessions part donc dans l'habitacle : le
> signal est propre, sans confondant thermique.

#### Import des données

- Import manuel de fichiers `.xlsx` (drag & drop ou sélection)
- Déduplication automatique des sessions (basée sur `Numéro d'enregistrement`)
- **Déduplication cross-source** : si une session UDP couvre déjà la même plage horaire, la session XLS est ignorée à l'import — évite les doublons lors d'un réimport après mise en service UDP
- Historique des imports (date, fichier, nouvelles sessions, doublons)

#### Calcul tarifaire

- Répartition HC / HP au niveau de la minute pour chaque session
- Gestion des sessions chevauchant plusieurs plages tarifaires
- Tarifs EDF éditables via l'interface (sans redéploiement)
- Historique des périodes tarifaires avec `valid_from` (bon tarif selon la date de la session)
- Recalcul des coûts sur toutes les sessions existantes en un clic

#### Véhicule

- Gestion multi-véhicules avec photo (JPEG/PNG/WebP)
- Véhicule actif (modèle "imprimante par défaut") — un seul à la fois
- **KPIs au kilomètre** calculés sur l'ensemble des sessions : km rechargés, coût/100km, économies/100km, pleins équivalents
- **Données constructeur WLTP** : 6 valeurs optionnelles été/hiver × mixte/autoroute/ville (en kWh/100km)
- **Autonomies théoriques** calculées pour chaque cas d'usage WLTP
- **Indicateur d'écart** conso réelle vs WLTP été mixte (coloré vert/orange/rouge)
- **Autocomplete** à la saisie du nom : 27 modèles pré-remplis (batterie + conso + 6 valeurs WLTP)

#### Dashboard

- **KPIs** : sessions, énergie, HC, HP, coût total, coût moyen/session, coût effectif c€/kWh, économies réalisées vs 100% HP
- **Tendances** à période égale : les N premiers jours du mois courant face aux N premiers jours du mois précédent, masquées en-dessous de 7 jours écoulés (comparer un mois partiel à un mois complet affichait −96 % chaque 1er du mois)
- **Graphiques** : consommation HC/HP empilée, coût réel + économies, durée de charge, fréquence horaire
- **Camembert** répartition HC/HP
- **Vues** : 30 jours, journalière, mensuelle
- **Classement des mois** avec % HC, coût moyen/session, économies
- **Récapitulatif annuel**, astérisque sur `% HC` et `Coût` pour les années dont la répartition HC/HP est estimée
- **Bloc préconditionnement habitacle** : KPI + énergie moyenne par session et énergie totale, par mois (deux graphiques distincts — les deux grandeurs n'ont pas le même ordre de grandeur, un axe commun écraserait la moyenne)

#### Sessions

- Tableau paginé avec filtres (statut de fin, **type de session**, plage de dates)
- Chip visuel sur les sessions enregistrées automatiquement via UDP
- Chip ❄ sur les sessions de préconditionnement, cadenas si le type a été forcé à la main
- Chip « HC/HP estimée » sur les sessions importées, dont la ventilation horaire n'est pas mesurée
- Édition d'une session : dates, énergie, et **type** (Automatique / Charge / Préconditionnement)
- **Menu d'export CSV** : sessions affichées · charges uniquement · préconditionnement uniquement · tout l'historique sans filtre

#### Paramètres

- Édition des tarifs HC et HP (en c€/kWh)
- Règles HC/HP configurables : jours entièrement HC, plages horaires (plusieurs fenêtres possibles)
- Recalcul HC/HP + coûts sur l'historique complet en un clic
- **Qualité de la répartition HC/HP** : volume et part de l'historique dont la ventilation horaire est estimée, date de bascule vers la mesure directe, et ce que cela change sur le coût. La section se masque d'elle-même si l'historique n'en contient plus
- **Préconditionnement habitacle** : créneaux de départ, tolérance, plafonds durée/énergie, analyse d'historique et reclassement
- Alertes consommation mensuelle (seuil kWh / €, webhook ntfy/Slack/Discord)

---

#### Maintenance de la base (v1.11.0)

Carte **Maintenance de la base** en bas de la page Paramètres : état du fichier,
sauvegarde téléchargeable, `VACUUM`, restauration.

> La carte ne porte que les chiffres et les boutons. L'explication vit ici —
> dans l'interface, elle n'a que des infobulles et l'avertissement du dialogue
> de restauration, au point de danger (v1.11.1).

Les deux vues sont dans la [galerie](#english) : la carte elle-même, et le
dialogue de restauration après inspection d'un fichier — on y voit le résumé du
contenu et le bouton destructeur resté inactif faute de confirmation.

Trois partis pris, détaillés dans `backend/app/maintenance.py`.

1. **La sauvegarde passe par l'API de sauvegarde en ligne de SQLite**
   (`sqlite3.Connection.backup`), jamais par une copie de fichier : l'instantané
   est cohérent même pendant que le poller écrit. Accessoirement, aucune
   dépendance au binaire `sqlite3`, absent de l'image Docker.
2. **La restauration ne bascule pas à chaud.** Elle écrit le fichier puis arrête
   le processus : `restart: unless-stopped` relance le container et la
   réinitialisation repasse par le `lifespan` normal. Jeter l'engine SQLAlchemy
   sous les requêtes en vol demanderait beaucoup de code fragile pour économiser
   une dizaine de secondes sur une opération lancée à la main.
3. **On ne remplace jamais sans filet** : la base courante part dans
   `backups/pre_restore_*.sqlite3` avant la moindre écriture, les 5 derniers
   conservés. La rétention de `scripts/backup.sh` filtre sur `evstats_*.db` et
   ne les voit pas — la purge est donc faite dans le code.

La restauration se fait en deux temps : `/restore/inspect` valide le fichier et
résume ce qu'il contient **sans rien écrire**, puis `/restore` exige la
confirmation littérale `RESTAURER`. Une sauvegarde produite par un schéma
antérieur est **acceptée**, pas refusée : `create_db()` et `_migrate()`
complètent au redémarrage — la refuser la rendrait inutile le jour où elle sert.

Supprimer des sessions laisse des pages libres dans le fichier : SQLite les
réutilise mais ne rend pas la place au système. `VACUUM` reconstruit le fichier
sans elles.

> `VACUUM` n'est **recommandé** que si les pages libres dépassent à la fois
> 512 Ko et 20 % du fichier. Sur une base de quelques centaines de sessions, la
> recommandation ne se lèvera presque jamais : récupérer 70 % de presque rien ne
> change rien. Le bouton reste actif et l'interface affiche le chiffre réel.

> Cette sauvegarde **ne remplace pas** le cron de `scripts/backup.sh` : celui-ci
> est la sauvegarde périodique sur la VM, celle de l'interface est la sauvegarde
> ponctuelle, récupérée sur son poste avant une manœuvre risquée.

> **L'application n'a aucune authentification.** Ces routes permettent à
> quiconque sur le LAN de télécharger la base et de l'écraser. La suppression de
> sessions est déjà exposée de la même façon, mais la restauration est la
> première route capable de tout remplacer d'un appel : d'où le mot de
> confirmation exigé et l'instantané préalable systématique.

---

### Contrat EDF

**Option tarifaire** : Heures Creuses + Week-end + Mercredi — 12 kVA

#### Tarifs (au 16/03/2026)

| Type | Prix (c€/kWh) |
|---|---|
| HC semaine | 17,24 |
| HP semaine | 23,05 |
| HC week-end | 17,24 |
| HP week-end | 17,24 |
| HC mercredi | 17,24 |
| HP mercredi | 17,24 |

#### Règles de classification HC/HP

| Période | Règle |
|---|---|
| Mercredi | 100% Heures Creuses |
| Samedi & Dimanche | 100% Heures Creuses |
| Lun / Mar / Jeu / Ven | HC : 23h30 → 07h30 · HP : 07h30 → 23h30 |

> Les tarifs changent typiquement deux fois par an (février et août). Ils sont modifiables directement dans l'interface via **Paramètres → Tarifs EDF**, sans redéploiement.

---

### Architecture technique

```
evstats/
├── backend/
│   ├── app/
│   │   ├── main.py              # Endpoints FastAPI + lifespan (démarrage poller)
│   │   ├── models.py            # Modèles SQLModel (ChargingSession, Charger, ...)
│   │   ├── database.py          # Connexion SQLite
│   │   ├── parser.py            # Parsing XLSX → ParsedSession
│   │   ├── tariff.py            # Calcul HC/HP (découpage minute-à-minute)
│   │   ├── session_kind.py      # Détection préconditionnement habitacle (fonction pure)
│   │   ├── udp_client.py        # Protocole UDP EVSEMaster (port 28376)
│   │   └── charger_poller.py    # Poller asyncio : cache statut + détection sessions
│   ├── fix_xlsx_timezone_shift.py  # One-shot v1.10.3 : réaligne les sessions XLSX sur la borne
│   ├── migrate_utc_to_paris.py  # ⚠ One-shot FAUTIF (v1.9) — neutralisé, conservé pour mémoire
│   ├── requirements.txt
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── api/client.js        # Appels axios vers /api
│   │   ├── components/
│   │   │   └── Layout.jsx       # Sidebar + navigation
│   │   └── pages/
│   │       ├── Dashboard.jsx    # Graphiques + KPIs + bannière charge en cours
│   │       ├── Chargers.jsx     # Gestion des bornes + statut temps réel
│   │       ├── Import.jsx       # Drag & drop xlsx
│   │       ├── Sessions.jsx     # Tableau filtrable + menu d'export CSV
│   │       ├── Vehicle.jsx      # Véhicule actif + KPIs/km
│   │       └── Settings.jsx     # Tarifs + règles HC/HP + préconditionnement + alertes
│   ├── package.json
│   ├── vite.config.js
│   ├── nginx.conf
│   └── Dockerfile
├── scripts/
│   ├── backup.sh                # Backup quotidien SQLite (cron)
│   └── scrape_ev_database.py    # Génération vehicles_db.json (one-shot, voir ci-dessous)
├── docker-compose.yml
├── VERSION                      # Version unique (lue par backend + frontend)
└── .gitignore
```

#### Données persistantes (volume Docker)

```
/app/data/                       # Monté depuis /srv/docker_data/evstats/ sur la VM
├── evstats.db                   # Base SQLite
├── active_charges.json          # Sessions UDP en cours (persistance restart)
├── charger_images/              # Photos des bornes
└── vehicle_images/              # Photos des véhicules
```

#### Stack détaillée

| Couche | Technologie |
|---|---|
| Backend | Python 3.12 · FastAPI · SQLModel · pandas · openpyxl |
| Base de données | SQLite |
| Frontend | React 18 · Vite · Material UI (dark theme) · Recharts |
| Reverse proxy | Caddy (existant sur la VM) |
| Conteneurs | Docker + Docker Compose |

---

### Protocole UDP EVSEMaster

Le backend communique directement avec les bornes Morec via le protocole UDP propriétaire EVSEMaster (reverse-engineered depuis [evsemasterudp](https://github.com/Oniric75/evsemasterudp)).

**Port** : 28376 (écoute locale, la borne broadcast vers ce port)

**Flow d'authentification** :
```
Borne  → broadcast 0x0001 (~toutes les 5s)
Client → RequestLogin 0x8002
Borne  → LoginOK 0x0002
Client → LoginConfirm 0x8001
Client → GetStatus 0x8004
Borne  → StatusResponse 0x0004
```

**Payload StatusResponse (borne Morec MC20CAPP, offsets validés)** :

| Offset | Type | Facteur | Valeur |
|---|---|---|---|
| [1:3] | uint16 BE | ×0.1 | Tension (V) |
| [3:5] | uint16 BE | ×0.01 | Courant (A) |
| [7:9] | uint16 BE | ×1.0 | Puissance (W) |
| [9:13] | uint32 BE | ×10 Wh | Compteur énergie absolu (Wh, total vie de la borne) |

> **Contrainte** : une seule session UDP à la fois. L'application EVSEMaster mobile doit être fermée pendant les requêtes du poller. Le verrou `asyncio.Lock` partagé empêche les requêtes manuelles (bouton Rafraîchir) et le poller de s'exécuter simultanément.

---

### Gestion des versions

La version est définie dans un **unique fichier `VERSION`** à la racine du repo.

- Le **backend** lit ce fichier et l'expose via `GET /api/version`
- Le **frontend** interroge cet endpoint et affiche la version dans le footer

#### Incrémenter la version

```bash
echo "1.9.0" > VERSION
git add VERSION && git commit -m "feat: ... (v1.9.0)"
git push && git push github          # toujours les deux remotes
# Sur la VM :
git pull && docker compose up -d --build
docker compose restart evstats-api   # VERSION est en bind mount :ro
```

Une fois la version validée en production, poser un tag annoté sur son
**dernier** commit — ce qui rend `git describe` utilisable sur tout
l'historique et fait correspondre le tag à l'état réellement déployé :

```bash
git tag -a v1.9.0 -m "v1.9.0"
git push --tags && git push github --tags
```

L'historique v1.0.0 → v1.9.0 est tagué rétroactivement.

---

### Modèle de données

#### `chargingsession`

| Champ | Type | Description |
|---|---|---|
| id | INTEGER PK | Identifiant interne |
| record_id | TEXT UNIQUE | Clé de déduplication (EVSEMaster ou `UDP-{id}-{timestamp}`) |
| charger_id | TEXT | Nom de la borne |
| start_time | DATETIME | Début de session (heure locale Europe/Paris). **Sémantique dépendante de `source`** : `udp` = apparition du courant, `xlsx` = branchement du câble |
| end_time | DATETIME | Fin de session (heure locale Europe/Paris). `udp` = disparition du courant, `xlsx` = débranchement |
| duration_minutes | FLOAT | Durée en minutes |
| energy_kwh | FLOAT | Énergie consommée |
| hc_kwh | FLOAT | Part HC (calculée) |
| hp_kwh | FLOAT | Part HP (calculée) |
| cost_eur | FLOAT | Coût calculé |
| end_status | TEXT | Motif de fin : Pull Plug / Fix Time / Power Down / UDP Auto |
| start_user | TEXT | Initiateur : Clock / RFID / UDP Auto |
| source | TEXT | `xlsx` (import manuel) ou `udp` (enregistrement automatique). Détermine aussi si la ventilation HC/HP est mesurée ou estimée — voir `has_estimated_split()` |
| kind | TEXT | `charge` ou `precond` (préconditionnement habitacle) — v1.10.0 |
| kind_locked | BOOLEAN | Type forcé manuellement : la règle de détection ne le réécrit plus |

#### `charger`

| Champ | Type | Description |
|---|---|---|
| id | INTEGER PK | Identifiant interne |
| name | TEXT | Nom affiché |
| ip | TEXT | Adresse IP ou FQDN |
| password | TEXT | Mot de passe 6 chiffres |
| serial | TEXT | Numéro de série hex (découvert lors du test de connexion) |
| src_port | INTEGER | Port source de la borne (défaut 6186) |
| is_enabled | BOOLEAN | Active/désactive le polling automatique |
| image_filename | TEXT | Nom du fichier photo (stocké dans `/app/data/charger_images/`) |
| last_seen | DATETIME | Dernière réponse UDP réussie |

---

#### `awtrixclock`

Horloges Awtrix NG destinataires des notifications de charge (v1.9.0). Remplace
le couple `awtrix_enabled` / `awtrix_url` de `alertconfig`, qui ne permettait
qu'une seule horloge ; ces colonnes subsistent pour la reprise automatique au
premier démarrage, puis sont ignorées.

| Champ | Type | Description |
|---|---|---|
| id | INTEGER PK | Identifiant interne |
| name | TEXT | Libellé libre, ex. « Salon » |
| url | TEXT | Adresse de l'horloge, ex. `http://awtrix-cl1.home.lan` |
| enabled | BOOLEAN | Interrupteur général de l'horloge |
| notify_start | BOOLEAN | Reçoit la notification de début de charge |
| notify_update | BOOLEAN | Reçoit l'app persistante de suivi |
| notify_end | BOOLEAN | Reçoit la notification de fin de charge |
| updated_at | DATETIME | Dernière modification |

> L'intervalle de suivi reste global (`alertconfig.awtrix_update_interval_min`).

---

#### `precondrule`

Règle de détection du préconditionnement habitacle (singleton `id=1`, v1.10.0).
Calquée sur le tableau de bord de la voiture : on y recopie les heures de départ
programmées dans ses minuteries de climatisation.

| Champ | Type | Défaut | Description |
|---|---|---|---|
| id | INTEGER PK | 1 | Singleton |
| enabled | BOOLEAN | true | Interrupteur général de la détection |
| departures | TEXT (JSON) | `["05:50"]` | Heures de fin attendues, format `HH:MM`. Liste vide → plus aucune détection |
| tolerance_min | INTEGER | 10 | Écart admis entre la fin de session et l'heure déclarée |
| max_duration_min | INTEGER | 120 | Plafond de durée (la clim à distance NissanConnect tourne jusqu'à 2 h) |
| min_energy_kwh | FLOAT | 0.1 | Plancher d'énergie (seuil déjà appliqué par le poller) |
| max_energy_kwh | FLOAT | 3.0 | Plafond d'énergie — c'est lui qui discrimine réellement |
| updated_at | DATETIME | — | Dernière modification |

La classification est appliquée aux trois points d'écriture — poller UDP, import
XLSX, `PATCH /api/sessions/{id}` — par `session_kind.classify()`, fonction pure
sans accès base, exactement comme `tariff.compute_tariff()`.

> Modifier la règle n'altère pas l'historique : il faut appeler
> `POST /api/sessions/reclassify` (bouton « Reclasser l'historique »).

---

### API REST

#### Sessions & stats

| Méthode | Endpoint | Description |
|---|---|---|
| POST | `/api/import` | Import d'un fichier .xlsx |
| GET | `/api/sessions` | Liste paginée + filtres (end_status, **kind**, start_date, end_date) |
| GET | `/api/sessions/export` | Export CSV (mêmes filtres, colonnes **Type** et **Répartition HC/HP** incluses) |
| PATCH | `/api/sessions/{id}` | Corrige dates, énergie et/ou type (`kind`, `kind_locked`) |
| DELETE | `/api/sessions/{id}` | Supprime une session |
| GET | `/api/sessions/precond-analyze` | Créneaux de préconditionnement récurrents détectés dans l'historique |
| POST | `/api/sessions/reclassify` | Rejoue la règle de détection (`?dry_run=true` pour simuler) |
| GET | `/api/stats/daily` | Agrégats journaliers (dont `estimated_kwh` / `estimated_sessions`) |
| GET | `/api/stats/monthly` | Agrégats mensuels (dont `estimated_kwh` / `estimated_sessions`) |
| GET | `/api/stats/hourly` | Fréquence horaire |
| GET | `/api/stats/precond` | Agrégats préconditionnement (`?group_by=month\|day`) |
| GET | `/api/imports` | Historique des imports |

#### Configuration

| Méthode | Endpoint | Description |
|---|---|---|
| GET/PUT | `/api/config/tariff` | Tarifs actifs |
| GET/POST | `/api/config/tariff/periods` | Historique des périodes tarifaires |
| GET/PUT | `/api/config/tariff-rule` | Règles HC/HP configurables |
| POST | `/api/config/tariff/recalculate` | Recalcul HC/HP + coûts sur tout l'historique |
| GET/PUT | `/api/config/precond-rule` | Règle de détection du préconditionnement habitacle |
| GET/PUT | `/api/alerts` | Seuils webhook + intervalle de suivi Awtrix |
| POST | `/api/alerts/check` | Vérifie les seuils et envoie le webhook |
| POST | `/api/alerts/awtrix-test` | Test de connexion d'une horloge (retourne la version du firmware) |
| GET/POST | `/api/alerts/awtrix/clocks` | Liste / ajoute une horloge Awtrix NG |
| PUT/DELETE | `/api/alerts/awtrix/clocks/{id}` | Modifie / supprime une horloge |

#### Bornes EVSE (UDP)

| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/chargers` | Liste des bornes configurées |
| POST | `/api/chargers` | Créer une borne |
| PUT | `/api/chargers/{id}` | Modifier une borne |
| DELETE | `/api/chargers/{id}` | Supprimer une borne |
| POST | `/api/chargers/test` | Tester la connexion UDP (pré-enregistrement) |
| POST | `/api/chargers/{id}/test` | Tester la connexion UDP (borne enregistrée) |
| GET | `/api/chargers/{id}/status` | Statut temps réel via UDP |
| POST | `/api/chargers/{id}/image` | Upload photo |
| GET | `/api/chargers/live` | Cache statut de toutes les bornes (sans UDP) |
| GET | `/api/chargers/active-charge` | Sessions actives : énergie + durée en temps réel |

#### Utilitaires

| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/version` | Version de l'application |

#### Maintenance de la base (v1.11.0)

| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/db/stats` | Taille, espace récupérable, intégrité, lignes par table, dates de maintenance |
| POST | `/api/db/vacuum` | Compacte la base (`VACUUM` + `PRAGMA optimize`) — 409 si le poller tient le verrou |
| GET | `/api/db/backup` | Télécharge un instantané (`?include_images=true` → ZIP avec photos et manifeste) |
| POST | `/api/db/restore/inspect` | Valide et résume une sauvegarde **sans rien écrire** |
| POST | `/api/db/restore` | Restaure (confirmation `RESTAURER` obligatoire), puis **arrête l'API pour redémarrage** |

---

### Déploiement

#### Prérequis VM

- Docker + Docker Compose
- Caddy existant connecté au réseau Docker `home.lan`
- Réseau en `host` pour le backend (nécessaire pour les broadcasts UDP LAN)

#### Installation

```bash
mkdir -p /srv/docker_data/evstats
cd /srv/docker_data
git clone git@gogs.home.lan:fpicard/evstats.git
cd evstats
docker compose up -d --build
```

#### docker-compose.override.yml (homelab)

```yaml
services:
  evstats-api:
    volumes:
      - /srv/docker_data/evstats:/app/data
    # network_mode: host → pas de networks explicite ici

  evstats-frontend:
    ports: []
    networks:
      - home.lan

networks:
  home.lan:
    external: true
```

#### Ajouter le bloc dans le Caddyfile existant

```caddy
evstats.home.lan {
    reverse_proxy evstats-frontend:80
}
```

#### Mise à jour

```bash
cd /srv/docker_data/evstats
git pull
docker compose up -d --build
docker compose restart evstats-api   # nécessaire pour recharger VERSION (bind mount :ro)
```

> **Dépendances figées.** Le build frontend utilise `npm ci`, qui installe
> strictement `frontend/package-lock.json`. Si vous modifiez `package.json`,
> régénérez le lockfile en local (`npm install`) et committez-le, sinon le
> build échouera — volontairement, plutôt que de produire un frontend
> silencieusement différent. Côté Python, `requirements.txt` épingle aussi
> `pydantic` : `sqlmodel==0.0.21` ne démarre plus avec pydantic ≥ 2.12.

#### Backup SQLite (cron)

```bash
0 3 * * * /srv/docker_data/evstats/scripts/backup.sh
```

#### Mise à jour de la base véhicules (autocomplete)

Le fichier `frontend/public/vehicles_db.json` contient 27 modèles populaires du marché français avec leurs données WLTP (batterie, conso, été/hiver). Il est généré une fois et embarqué dans l'image Docker au build.

Pour le régénérer (nouveaux modèles, données mises à jour) :

```bash
# Depuis la machine de dev (pas la VM)
cd evstats/
pip install requests beautifulsoup4   # si pas déjà fait
python scripts/scrape_ev_database.py --whitelist-only
```

Puis rebuilder et redéployer :

```bash
git add frontend/public/vehicles_db.json
git commit -m "chore: mise à jour vehicles_db.json"
git push
# Sur la VM :
git pull && docker compose up -d --build
```

> La whitelist des 27 modèles est définie dans `scripts/scrape_ev_database.py` (variable `WHITELIST`).
> Source des données : [ev-database.org](https://ev-database.org) — consommations réelles (Mild = été, Cold = hiver).

---

### Roadmap

#### v1.0.0 — MVP
- [x] Import XLSX avec déduplication (`record_id`)
- [x] Calcul HC/HP avec découpage minute-à-minute
- [x] Dashboard : KPIs, graphiques, camembert, classement des mois
- [x] Tarifs EDF configurables + recalcul global
- [x] Export CSV, script backup SQLite

#### v1.1.0
- [x] Historique des tarifs EDF avec périodes de validité
- [x] Graphique fréquence horaire
- [x] Alertes consommation mensuelle (webhook ntfy/Slack/Discord)
- [x] Rapports PDF mensuels
- [x] Footer version dynamique (fichier `VERSION` unique)

#### v1.2.0
- [x] Correctifs responsive mobile
- [x] Récapitulatif annuel + filtre par année

#### v1.3.0
- [x] Page Véhicule : specs, photo, KPIs/km
- [x] Publication open source (GitHub, MIT)

#### v1.4.0
- [x] Règles HC/HP entièrement configurables depuis l'interface
- [x] Jours entièrement HC paramétrables, plages horaires multiples

#### v1.4.1 — v1.4.2
- [x] Bouton ⓘ tooltip sur les graphiques
- [x] Véhicule actif (modèle imprimante par défaut), KPIs/km sur véhicule actif uniquement

#### v1.5.0
- [x] Page Chargeurs : ajout/modification/suppression, photo, FQDN
- [x] Intégration UDP directe (protocole EVSEMaster port 28376)
- [x] Test de connexion avec découverte automatique du numéro de série
- [x] Verrou asyncio : une seule session UDP à la fois

#### v1.6.0
- [x] Polling automatique en arrière-plan (30 s veille, continu en charge)
- [x] Détection automatique début/fin de charge (0.5 A / 0.1 A × 3)
- [x] Enregistrement automatique des sessions UDP (HC/HP + coût calculés)
- [x] Cache statut en mémoire (page Chargeurs auto-rafraîchie)
- [x] Bannière "Charge en cours" sur le Dashboard (animation pulse)
- [x] Chip UDP sur les sessions auto-enregistrées dans le tableau Sessions

#### v1.6.1
- [x] Énergie session et durée en temps réel dans la bannière (rafraîchi toutes les 5 s)
- [x] Compteur énergie hardware borne (payload [9:13], uint32 × 10 Wh) — précis même si cycles manqués
- [x] Persistance restart-proof : `active_charges.json` dans le volume Docker
- [x] Timezone Europe/Paris : `TZ=Europe/Paris` dans docker-compose + `datetime.now()`
- [x] Script migration one-shot UTC → Europe/Paris pour les sessions existantes

#### v1.6.2
- [x] Déduplication cross-source à l'import XLSX : sessions UDP existantes protégées contre le réimport (overlap temporel)

#### v1.6.3
- [x] Données constructeur WLTP sur le profil véhicule : 6 valeurs été/hiver × mixte/autoroute/ville (kWh/100km)
- [x] Autonomies théoriques calculées par cas d'usage
- [x] Indicateur d'écart conso réelle vs WLTP été mixte (vert ≤0%, orange ≤+20%, rouge >+20%)

#### v1.7.0
- [x] Autocomplete véhicule à la saisie : 27 modèles marché FR avec pré-remplissage automatique (batterie + conso + 6 valeurs WLTP)
- [x] Script `scrape_ev_database.py` pour régénération de la base véhicules

#### v1.7.1
- [x] Fix overflow compteur énergie UDP 16 bits (% 65536) — énergie ne se fige plus en cours de session

#### v1.7.2
- [x] Fix compteur UDP — sanity check physique (reset compteur vs overflow 16 bits) : delta corrigé validé par durée × puissance max
- [x] Édition et suppression de sessions via l'UI (énergie, dates, recalcul tarif automatique)

#### v1.7.3
- [x] Compteur énergie delta incrémental poll-à-poll (counter_N − counter_N-1) — survit aux cycles manqués sans accumulation d'erreur

#### v1.7.4
- [x] Fix compteur énergie UDP — champ correct bytes [9:13] uint32 × 10 Wh (le champ [15:17] uint16 était erroné)
- [x] Suppression de la gestion overflow 16 bits (inutile avec un compteur 32 bits ~42 TWh)

#### v1.7.5
- [x] Sanity-check anti-saut : delta compteur aberrant (ex. changement d'unité après restart) ignoré et compteur réinitialisé

#### v1.7.6
- [x] Édition sessions — bouton modifier limité aux sessions UDP (les sessions XLSX sont fiables par nature)

#### v1.7.7
- [x] Confirmation début de charge : 2 lectures consécutives > 0.5A requises (symétrique avec la fin)
- [x] Élimine les micro-sessions fantômes sur les cycles de rééquilibrage post-charge

#### v1.7.8
- [x] Seuil minimum d'énergie relevé à 0.1 kWh — filtre les micro-sessions DC-DC (charge batterie 12V accessoire)

#### v1.8.0
- [x] Notifications horloge **Awtrix3** configurables depuis la page Alertes
- [x] Début de charge : notification éphémère (couleur verte, réveil écran)
- [x] Charge en cours : app persistante dans la rotation de l'horloge (énergie + durée), mise à jour toutes les N minutes (configurable)
- [x] Fin de charge : suppression de l'app + notification hold (orange, reste jusqu'à interaction)
- [x] Bouton "Tester la connexion" depuis l'interface
- [x] URL et intervalle configurables sans redéploiement (stockés en base, modifiables à chaud)

#### v1.9.0
- [x] **Portage vers le firmware AWTRIX NG** — l'API d'AWTRIX 3 n'existe plus (routes en 404, clés de payload refusées en 422)
  - routes : `POST /api/notify` → `POST /api/v1/notifications`, `POST /api/custom?name=X` → `PUT /api/v1/apps/pushed/X`
  - suppression d'app : corps vide → `DELETE /api/v1/apps/X`
  - payload : `color` → `textColor`, `duration`/`lifetime` en secondes → `durationMs`/`lifetimeMs` en millisecondes
- [x] **Multi-horloge** — plusieurs horloges enregistrables, chacune choisissant les notifications qu'elle reçoit (début / suivi / fin)
  - diffusion en parallèle ; une horloge injoignable n'empêche pas les autres d'être servies
  - l'ancienne configuration mono-horloge est reprise automatiquement au premier démarrage
- [x] **Réinstallation automatique des icônes** — un reflash vide `/ICONS` ; les icônes manquantes sont téléchargées depuis LaMetric et téléversées sur chaque horloge
- [x] Le test de connexion remonte la version du firmware, ce qui distingue une horloge éteinte d'une horloge restée en AWTRIX 3
- [x] Dépendances frontend figées — `package-lock.json` committé et retour à `npm ci` (builds reproductibles)
- [x] `pydantic` épinglé `<2.12` — sqlmodel 0.0.21 ne démarre plus avec les versions suivantes (un rebuild produisait un container mort)

#### v1.10.0
- [x] **Détection du préconditionnement habitacle** — les sessions courtes du matin (chauffage/dégivrage programmé dans la voiture) sont identifiées et séparées des vraies charges
  - règle calquée sur le tableau de bord de la LEAF : on y recopie les heures de départ des deux minuteries de climatisation
  - l'ancrage se fait sur l'heure de **fin** de session : le manuel ZE1 précise que le cycle s'arrête à l'heure programmée, alors que l'avance de déclenchement n'est pas documentée et varie avec le froid
  - garde-fous durée/énergie : une vraie charge domestique fait 7 kWh minimum, le plafond en kWh fait le tri
  - type forçable à la main par session (`kind_locked`), jamais réécrit par la règle
- [x] **Détection automatique des créneaux** — « Analyser l'historique » repère les heures de fin récurrentes (grille de 10 min des minuteries Nissan) et propose les créneaux à déclarer, plutôt que de les saisir de mémoire
- [x] **Reclassement de l'historique** avec simulation préalable (`dry_run`) : nombre de changements annoncé avant écriture
- [x] **Bloc Dashboard dédié** — KPI (sessions, énergie, coût, part de la conso) et deux graphiques mensuels : énergie moyenne par session (proxy du froid du matin) et énergie totale
- [x] Chip ❄ et filtre par type dans la page Sessions, colonne Type dans l'export CSV
- [x] **Menu d'export CSV** — sessions affichées, charges seules, préconditionnement seul, ou tout l'historique sans filtre

#### v1.10.1
- [x] Créneau de préconditionnement par défaut ramené à `05:50` seul — mesuré sur un historique réel (16 sessions, 0.97 kWh et 31 min de moyenne). Le second créneau livré jusque-là était une supposition et n'attrapait aucune session
  - sans effet sur une installation existante : seule une base neuve part de ce défaut

#### v1.10.2
- [x] **Correctif — l'édition d'une session décalait ses horodatages** d'une heure en hiver, deux en été
  - cause : `new Date(valeur).toISOString()` sur un champ `datetime-local`, alors que la base stocke des horodatages naïfs en heure locale — l'aller-retour perdait le fuseau
  - les dates partaient à chaque enregistrement, même inchangées : corriger le seul type d'une session suffisait à la décaler, et tronquait ses secondes au passage (le champ est à la minute)
  - les dates ne sont désormais envoyées que si elles ont changé, et sans conversion UTC
  - détecté par un contrôle de cohérence : deux sessions se chevauchaient sur une borne unique, ce qui est physiquement impossible

#### v1.10.3
- [x] **Correctif — 412 sessions importées du XLSX étaient décalées** d'une heure en hiver, deux en été
  - cause : `backend/migrate_utc_to_paris.py`, un one-shot d'avril 2026 écrit en supposant que la borne exportait en **UTC**
  - **la borne Morec MC20CAPP exporte en heure locale Paris**, changement d'heure inclus — la conversion n'avait pas lieu d'être
  - établi sans circularité : sur l'ère UDP (données jamais passées par l'import), l'écart borne↔evstats ne montre **aucun saut saisonnier** ; et une charge programmée à 08:00 ferme à `08:00:57` dans l'export de la borne
  - l'énergie était intacte sur les 412 sessions — seules les heures divergeaient, donc la répartition HC/HP et les coûts
  - réparé par `backend/fix_xlsx_timezone_shift.py` : dry-run par défaut, vérification contre l'export de la borne via `--xlsx`, écriture par `PATCH` pour que l'app recalcule elle-même tarifs, coût et type
  - après correction : **412/412 sessions alignées à la seconde** sur l'export de la borne, 0 chevauchement sur 599 sessions ; coût de la période XLSX 889.52 € → 909.40 €
  - le chemin d'import (`parser._parse_dt`) ne convertit aucun fuseau : les imports futurs étaient déjà corrects, seul le one-shot était en cause. Il est désormais neutralisé et refuse de s'exécuter

#### v1.10.4
- [x] **Répartition HC/HP signalée comme estimée sur l'historique importé** — la borne horodate le branchement et le débranchement, pas la charge
  - sa colonne « Durée de charge » vaut exactement (fin − début) sur **494/494** enregistrements, et la puissance moyenne implicite médiane est de 3,0 kW contre ~6,6 kW réels
  - la voiture a une minuterie calée à **23:41**, juste après le début des heures creuses : 48 % des sessions attendent plus de 30 min entre le branchement et le courant, jusqu'à 7 h 40
  - conséquence : pour les 412 sessions importées du XLSX, l'énergie est étalée sur des heures de soirée en HP où la voiture ne tirait rien. Les sessions UDP sont justes
  - biais mesuré deux fois indépendamment (recalcul sur 128 sessions appariées : +4,7 % ; part de HP par source : xlsx 20,2 % vs udp 5,9 %) → **≈ +41 €** surestimés sur 909,40 €
  - **aucune donnée n'est réécrite** : la vraie fenêtre de charge historique est perdue, une correction serait une reconstruction et non une mesure. Le biais est unidirectionnel et borné — le coût est un majorant, le % HC un minorant
  - bandeau Dashboard, astérisque sur le récapitulatif annuel, chip sur les lignes concernées, colonne « Répartition HC/HP » à l'export CSV
- [x] **Énergie vérifiée contre la borne elle-même** — les 4 mois entièrement XLSX tombent au centième face à l'écran « Statistiques › Mois » de l'app EVSEMaster, agrégat indépendant de l'export ligne à ligne

#### v1.10.5
- [x] **Correctif — les tendances mois-à-mois affichaient −96 % chaque 1er du mois**
  - cause : le mois courant, partiel, était comparé au mois précédent complet. Au 1er janvier, un seul jour (15,53 kWh) face à un décembre entier (384 kWh) donnait « −96 % » sur les quatre cartes, ce qui faisait croire à un effondrement là où il ne s'était rien passé
  - comparaison désormais à **période égale** : les N premiers jours du mois courant face aux N premiers jours du mois précédent, l'infobulle nommant explicitement la période comparée
  - en-dessous de 7 jours écoulés, plus aucune tendance n'est affichée : à 2 ou 3 jours la comparaison est honnête mais dénuée de sens pour un foyer qui ne charge pas tous les jours
- [x] Captures d'écran EVSEMaster retirées du dépôt et ignorées (numéro de série, historique de charge et journal de notifications)

#### v1.10.6
- [x] **Explication de la répartition HC/HP estimée déplacée vers Paramètres** — le bandeau occupait le haut du Dashboard et écrasait les chiffres qu'il devait seulement nuancer
  - nouvelle section « Qualité de la répartition HC/HP », juste sous les règles HC/HP qu'elle qualifie : volume estimé, part de l'historique, sessions concernées, date de bascule vers la mesure directe, et les quatre points (pourquoi, effet, ce qui reste exact, pourquoi on ne corrige pas)
  - la section se masque d'elle-même si l'historique ne contient plus d'estimé
  - le Dashboard conserve l'astérisque sur le récapitulatif annuel, à l'endroit exact où les chiffres concernés s'affichent

#### v1.10.7
- [x] Espacement corrigé entre « Règles HC/HP » et « Qualité de la répartition HC/HP » dans Paramètres — la nouvelle carte posait une marge basse alors que la précédente n'en a pas, les deux se touchaient. Alignée sur la convention de la page (`mt`, comme la section préconditionnement)
- [x] **`.gitignore` durci** — `*.db` ne couvrait pas `db.sqlite3`, qui traînait non ignoré sur la VM avec `active_charges.json` et `images/`. Un `git add -A` lancé là-bas aurait publié la base entière sur le dépôt public
- [x] Règle ajoutée dans CLAUDE.md : **ne jamais utiliser `git add -A` ni `git add .`** sur ce dépôt, ajouter les fichiers nommément. Le `.gitignore` est un filet, pas une protection

#### v1.10.8
- [x] **Le backup couvre désormais les photos téléversées** — `scripts/backup.sh` ne sauvegardait que la base SQLite
  - les visuels de bornes et de véhicules sont envoyés depuis l'interface et stockés hors base, dans le volume de données : une restauration rendait l'app fonctionnelle mais amnésique côté images
  - tarball horodaté à côté du dump SQLite, même rétention de 30 jours, et dégradation propre si le dossier est vide ou absent
  - chemin surchargeable par `IMAGES_DIR`, déduit de `DB_PATH` par défaut

#### v1.10.9
- [x] **Documentation remise à niveau** après la série v1.10.3 → v1.10.8
  - la description des tendances décrivait encore « mois N vs mois N-1 », remplacée par la comparaison à période égale et son plancher de 7 jours
  - sections Sessions et Paramètres complétées (chip « HC/HP estimée », section « Qualité de la répartition HC/HP »), récapitulatif annuel et son astérisque
  - `/api/stats/daily` et `/api/stats/monthly` documentent `estimated_kwh` / `estimated_sessions`, l'export CSV sa nouvelle colonne
  - **modèle de données** : la sémantique de `start_time` et `end_time` dépend de `source` — `udp` borne le courant, `xlsx` borne le branchement. C'est l'origine du biais tarifaire, ça n'était écrit nulle part
  - légendes des captures alignées sur l'interface actuelle
- [x] Pas de wiki : le dépôt Gogs n'en expose pas, la documentation vit dans `README.md` (utilisateur) et `CLAUDE.md` (conception)

#### v1.10.10
- [x] **Adresse IP et numéro de série masqués par défaut** sur la page Chargeurs
  - ces deux champs identifient le matériel et le réseau local, et se retrouvaient en clair sur les captures d'écran publiées dans un README public
  - affichés `192.168.•••.•••` et `••••••••••••9145` : les deux premiers octets sont universels sur un LAN, les quatre derniers chiffres figurent déjà dans le nom de la borne, donc la carte reste lisible sans rien livrer d'identifiant
  - un œil révèle les valeurs complètes d'un clic — l'IP reste nécessaire au diagnostic, elle ne doit simplement pas partir dans une capture sans qu'on l'ait voulu
  - le dévoilement n'est pas persistant : chaque rechargement repart masqué

#### v1.10.11
- [x] **README réorganisé en deux sections de langue** — le document mêlait un résumé anglais et une documentation française, avec des légendes de captures en français au milieu du bloc anglais
  - `## 🇬🇧 English` (résumé autonome : fonctionnalités, captures, installation) puis `## 🇫🇷 Français` (documentation complète), avec une navigation en tête et des ancres explicites
  - les titres français sont descendus d'un niveau pour devenir le contenu réel de leur section ; la seconde table « Stack » est renommée « Stack détaillée » pour ne plus produire deux ancres `#stack`
  - légendes des captures traduites en anglais
- [x] **Sept captures d'écran refaites** en v1.10.10, hébergées dans le dépôt (`docs/screenshots/`)
  - la capture Chargeurs publiée jusque-là montrait le numéro de série de la borne en clair
  - rendu headless à 1600 px, viewport calé sur la hauteur de page pour que la barre latérale ne s'arrête plus à mi-hauteur
- [x] **Licence MIT** : `2026` → `2026-2027` (premier commit le 04/04/2026, travaux poursuivis en 2027)

#### v1.11.0
- [x] **Maintenance de la base SQLite** depuis la page Paramètres — état, `VACUUM`, sauvegarde, restauration
  - `GET /api/db/stats` : taille, espace récupérable, intégrité, lignes par table ; `vacuum_recommended` exige 512 Ko **et** 20 % de pages libres, le ratio seul se lèverait en permanence sur une petite base
  - sauvegarde par `sqlite3.Connection.backup()` et non par copie de fichier : cohérente même pendant que le poller écrit, et sans dépendance au binaire `sqlite3` absent de l'image
  - `?include_images=true` produit un ZIP avec les photos et un manifeste (version, date, SHA-256)
  - restauration en deux temps : `/restore/inspect` valide et résume sans rien écrire, puis `/restore` exige la confirmation littérale `RESTAURER`
  - un instantané de la base courante part dans `backups/pre_restore_*.sqlite3` avant toute écriture — c'est l'annulation ; 5 conservés, purge propre au code puisque la rétention de `backup.sh` filtre sur un autre préfixe
  - une sauvegarde d'un schéma antérieur est **acceptée**, pas refusée : `create_db()` et `_migrate()` complètent au redémarrage
  - archives ZIP contrôlées contre la traversée de chemin ; base corrompue rejetée par `integrity_check`, qui lève parfois au lieu de répondre
  - la restauration **arrête le processus** après avoir répondu : `restart: unless-stopped` relance le container et tout se réinitialise par le `lifespan` normal, plutôt que de jeter l'engine SQLAlchemy sous les requêtes en vol
  - `active_charges.json` purgé à la restauration : une charge en vol appartient à la base remplacée

#### v1.11.1
- [x] **Explication de la carte « Maintenance de la base » déplacée dans le README** — quatre paragraphes sous quatre boutons écrasaient les boutons, même travers qu'au Dashboard en v1.10.6
  - ce qui reste utile au moment d'agir vit désormais dans les infobulles des boutons et dans l'avertissement du dialogue de restauration, c'est-à-dire au point de danger
  - la carte ne porte plus que les quatre chiffres et les actions

#### v1.11.2
- [x] **Captures à jour pour la maintenance de la base** — `docs/screenshots/`
  - capture Paramètres refaite : elle montre désormais la carte « Maintenance de la base »
  - deux vues ajoutées : la carte seule, et le dialogue de restauration après inspection d'un fichier — résumé du contenu affiché, bouton destructeur inactif tant que `RESTAURER` n'est pas saisi
  - la documentation française renvoie à la galerie plutôt que de dupliquer les images

#### À venir
- [ ] Support du tarif Tempo EDF (Bleu/Blanc/Rouge) — nécessite intégration API RTE
- [ ] Comparaison coût électrique vs thermique (€/100km)
- [ ] Import automatique via partage de fichier (Nextcloud, etc.)

---

### Contraintes connues

- **Une seule session UDP à la fois** : l'app EVSEMaster mobile doit être fermée pendant les requêtes du poller (contrainte protocolaire). Les deux ne peuvent pas se connecter simultanément à la borne.
- **Broadcasts intermittents** : si EVSEMaster se reconnecte en arrière-plan, le poller manque des cycles. L'énergie est néanmoins correcte grâce au compteur hardware absolu (delta entre deux polls réussis).
- **Tarif Tempo EDF non supporté** : nécessite l'API RTE en temps réel pour le calendrier des couleurs de jours.

---

### Auteur

Florian PICARD — [GitHub](https://github.com/picardflo)
