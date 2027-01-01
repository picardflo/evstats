# CLAUDE.md — evstats

Contexte du projet pour les sessions Claude Code.

## Présentation

**evstats** — Application de suivi des sessions de charge pour borne EVSE domestique.
Stack : FastAPI (backend Python) + React + Vite (frontend) + Caddy (reverse proxy), le tout orchestré par Docker Compose.

Version courante : voir `VERSION` (actuellement 1.10.2).

## Déploiement

- **VM homelab** : l'app tourne sur une VM Linux dans le homelab de Florian
- **URL locale** : `http://evstats.home.lan` (Caddy reverse proxy)
- **Docker Compose** : deux services principaux
  - `evstats-api` — FastAPI, `network_mode: host` (obligatoire pour recevoir les broadcasts UDP LAN)
  - `evstats-frontend` — nginx sur port 8080
- **Volume Docker** : `evstats_data` monté sur `/app/data` (contient la DB SQLite + `active_charges.json`)

### Commandes de déploiement habituelles (à lancer sur la VM)

```bash
# Rebuild et restart d'un service
docker compose up -d --build evstats-api
docker compose up -d --build evstats-frontend

# Restart sans rebuild (ex. après changement de config)
docker compose restart evstats-api

# Voir les logs en live
docker logs -f evstats-api

# Lancer un script Python sans polluer la VM (pas de pip global)
docker run --rm -v $(pwd):/app -w /app python:3.12-slim python scripts/mon_script.py
```

## Git — deux remotes

```
origin  → ssh://git@gogs.home.lan:2222/fpicard/evstats.git   (Gogs privé)
github  → git@github.com:picardflo/evstats.git               (GitHub public)
```

**Toujours pousser sur les deux** après chaque commit :

```bash
git push && git push github
```

## Architecture du code

```
backend/app/
  main.py            — FastAPI app, lifespan, endpoints API
  charger_poller.py  — Boucle asyncio de polling UDP, détection début/fin de session
  udp_client.py      — Protocole UDP EVSEMaster (Morec MC20CAPP)
  models.py          — SQLModel : Charger, ChargingSession, TariffPeriod…
  database.py        — Engine SQLite
  tariff.py          — Calcul des tarifs HC/HP
  session_kind.py    — Détection du préconditionnement habitacle (fonction pure)
  parser.py          — Import XLSX (historique)
  report.py          — Export/rapports
  awtrix_notifier.py — Notifications horloges Awtrix NG (multi-horloge)
  maintenance.py     — Base SQLite : état, VACUUM, sauvegarde, restauration

frontend/src/
  pages/             — Dashboard, Sessions, Chargers, Vehicle, Import, Settings, Alerts
  components/        — Composants réutilisables
  hooks/             — Hooks React

frontend/public/
  vehicles_db.json   — Base de données véhicules (29 modèles, données WLTP)

scripts/
  scrape_ev_database.py  — Scraper ev-database.org (whitelist par marque/modèle)
  backup.sh              — Backup quotidien : base SQLite + photos téléversées (images/)
```

## Protocole UDP — Borne Morec MC20CAPP

- Broadcast de la borne toutes les ~5s sur port **28376**
- Flow : Broadcast → RequestLogin (0x8002) → LoginOK (0x0002) → LoginConfirm (0x8001) → GetStatus (0x8004) → StatusResponse (0x0004)
- Une seule session UDP à la fois (l'app EVSEMaster doit être fermée)
- `network_mode: host` sur le container API est **obligatoire** pour recevoir les broadcasts

### Payload StatusResponse (0x0004) — offsets validés sur Morec MC20CAPP

| Offset | Type          | Facteur | Champ                       |
|--------|---------------|---------|-----------------------------|
| [0]    | uint8         | —       | Statut (0x01=en charge)     |
| [1:3]  | uint16 BE     | ×0.1    | Tension (V)                 |
| [3:5]  | uint16 BE     | ×0.01   | Courant (A)                 |
| [7:9]  | uint16 BE     | ×1      | Puissance (W)               |
| **[9:13]** | **uint32 BE** | **×10 Wh** | **Compteur énergie absolu** |

> Attention : le champ [15:17] (uint16) fluctue indépendamment de l'énergie réelle — ne pas utiliser.

## Horloges Awtrix NG

- Firmware **AWTRIX NG** requis (testé en 1.1.2). L'API d'AWTRIX 3 n'existe plus :
  ses routes répondent 404 et ses clés de payload sont refusées en 422.
- Horloges du homelab : `awtrix-cl1.home.lan` (Salon) et `awtrix-cl2.home.lan` (Bureau).
  **cl2 est l'horloge de test** ; cl1 est en service et protégée côté awtrixng-mgr.
- Plusieurs horloges enregistrables (table `AwtrixClock`), chacune choisissant
  les notifications qu'elle reçoit. Intervalle de suivi commun à toutes.

### Portage AWTRIX 3 → NG

| AWTRIX 3 | AWTRIX NG |
|---|---|
| `POST /api/notify` | `POST /api/v1/notifications` |
| `POST /api/custom?name=X` | `PUT /api/v1/apps/pushed/X` |
| `POST /api/custom?name=X` + corps vide | `DELETE /api/v1/apps/X` |
| `color` | `textColor` |
| `duration` (s) | `durationMs` (ms) |
| `lifetime` (s) | `lifetimeMs` (ms) |

> `wakeup` reste valide mais **uniquement** sur la route des notifications.
> Un reflash vide `/ICONS` : les icônes sont réinstallées automatiquement
> depuis LaMetric lors du premier envoi.

> Référence complète mesurée sur matériel réel : repo **awtrixng-mgr**,
> `docs/ng-api/payload-keys.md` et `docs/ng-vs-awtrix3.md`.

### Cohabitation avec awtrixng-mgr

Aucun risque de collision : awtrixng-mgr ne gère que les apps nommées `ng` +
6 chiffres (`is_managed`), evstats pousse `evstats`. NG supprime au **nom exact**
(plus par préfixe comme AWTRIX 3), donc chacun ne touche que les siennes.

## Logique de suivi de session (charger_poller.py)

- **Début** : 2 lectures consécutives > 0.5A → session confirmée (`CHARGE_START_CONFIRMS = 2`)
- **Fin** : 3 lectures consécutives < 0.1A → session enregistrée (`CHARGE_END_CONFIRMS = 3`)
- **Énergie** : delta du compteur hardware entre deux polls (uint32 × 10 Wh)
  - Si delta < 0 : ignoré (paquet périmé/bruit)
  - Si delta > puissance_max × Δt × 2 : saut aberrant ignoré (ex. restart avec changement d'unité)
- **Seuil minimum** : sessions < 0.1 kWh ignorées (filtrage des cycles DC-DC 12V post-charge)
- **Persistance** : `active_charges.json` survit aux restarts du container

## Horodatages — naïfs, en heure locale

La base stocke des `datetime` **naïfs en heure locale** (`TZ=Europe/Paris` sur
le container API, `datetime.now()` côté poller). Aucun horodatage ne porte de
fuseau, nulle part.

**Le piège, corrigé en v1.10.2 :** côté frontend, ne jamais faire
`new Date(valeur).toISOString()` sur la valeur d'un champ `datetime-local`.
`new Date()` l'interprète en heure locale et `toISOString()` la rend en UTC —
l'aller-retour retirait une heure en hiver et deux en été, **à chaque
enregistrement**. La valeur d'un `datetime-local` est déjà exactement la forme
attendue par le backend : on l'envoie telle quelle.

**Corollaire :** un champ `datetime-local` est à la **minute**. Envoyer une date
qu'on n'a pas modifiée tronque donc les secondes et microsecondes de l'original.
Dans `handleSave` (`Sessions.jsx`), les dates ne partent que si elles ont
changé — la condition n'est pas du confort, elle préserve la précision.

> Indice de régression : deux sessions qui se chevauchent sur une borne unique,
> physiquement impossible. Le contrôle vaut pour tout l'historique — trier par
> `start_time` et vérifier que chaque fin précède le début suivant.

### La borne exporte en heure locale, pas en UTC (établi en v1.10.3)

**La Morec MC20CAPP horodate et exporte en heure locale Paris, changement
d'heure été/hiver inclus.** Aucune conversion de fuseau ne doit jamais être
appliquée à l'import XLSX. `parser._parse_dt` se contente d'un
`datetime.fromisoformat()` — c'est correct, ne pas « améliorer ».

Preuves (janvier 2027, 412 sessions appariées par `record_id`) :

- l'écart mensuel borne↔evstats sur l'**ère UDP** (avril→décembre 2026, données
  jamais passées par l'import) ne montre **aucun saut saisonnier** : +0,4 à
  +9,2 min, c'est-à-dire le seul délai de détection ;
- une charge programmée à 08:00 ferme à `08:00:57` dans l'export de la borne ;
- l'énergie est **identique sur les 412** — seules les heures divergeaient.

> Le `record_id` n'est **pas** une référence UTC exploitable : sa partie epoch
> est décalée d'un **+480 min constant (Asia/Shanghai)**, sans variation
> saisonnière. Il sert d'ancre *relative* (la seconde exacte du début), jamais
> de référence de fuseau.

**L'incident :** `backend/migrate_utc_to_paris.py`, écrit en avril 2026 sur la
prémisse inverse, a ajouté +1 h (hiver) ou +2 h (été) à 412 sessions importées.
Le script est désormais **neutralisé** (il refuse de s'exécuter) et conservé
pour mémoire. Réparation par `backend/fix_xlsx_timezone_shift.py` : dry-run par
défaut, vérification contre l'export borne via `--xlsx`, `--apply` pour écrire,
et l'écriture passe par `PATCH /api/sessions/{id}` pour que l'app recalcule
elle-même HC/HP, coût et type.

## Répartition HC/HP estimée sur l'historique XLSX (v1.10.4)

**La borne horodate le branchement et le débranchement, pas la charge.** Sa
colonne « Durée de charge (min) » vaut *exactement* (fin − début) sur **494/494**
enregistrements, et la puissance moyenne implicite médiane est de **3,0 kW**
contre ~6,6 kW réels sur la LEAF 40.

La voiture a une minuterie de charge calée à **23:41**, juste après le début des
heures creuses (23:30). Résultat : **48 % des sessions attendent plus de 30 min**
entre le branchement et le courant, jusqu'à 7 h 40.

```
branché ~16h00  ->  courant 23:41  (+461 min)  fin ~02:30   15.50 kWh
branché ~17h00  ->  courant 23:43  (+399 min)  fin ~03:55   13.99 kWh
```

`tariff.compute_tariff()` étale l'énergie à la minute sur `[start_time, end_time]`.
Pour les **412 sessions importées du XLSX**, cette fenêtre part du branchement :
l'énergie est donc attribuée à des heures de soirée en HP où la voiture ne tirait
rien. Les sessions **UDP sont justes** — leur début est l'apparition du courant.

### Taille du biais — mesurée deux fois, indépendamment

| Méthode | Résultat |
|---|---|
| 128 sessions UDP appariées à l'export, recalcul fenêtre-branchement vs fenêtre-réelle | **+4,7 %**, 258,6 kWh basculés HC→HP |
| Part de HP par source, même voiture et mêmes habitudes | xlsx **20,2 %** vs udp **5,9 %** → 706 kWh, 41,0 € |

Les deux convergent sur **≈ +41 € surestimés** sur les 909,40 € de l'ère XLSX.

### Pourquoi on ne corrige pas

La vraie fenêtre de charge historique est **perdue** : la borne ne donne que
branchement et débranchement. Toute correction serait une reconstruction, pas
une mesure — et elle supposerait que la minuterie a tourné à l'identique pendant
17 mois. Vérifié : 70–78 % des branchements du soir sont compatibles avec 23:41
en 2024, 2025 et 2026 (puissance implicite 3,37 / 3,25 / 2,82 kW, même régime) —
mais **pas 22–30 %**. Réécrire les 412 sessions là-dessus remplacerait un biais
connu et borné par un chiffre faussement précis.

Le biais est **unidirectionnel** : le coût de l'ère XLSX est un **majorant**, le
% HC un **minorant**. L'énergie, elle, est exacte partout — vérifiée au centième
contre l'écran « Statistiques › Mois » de l'app EVSEMaster, qui est un agrégat
calculé par la borne, indépendant de l'export ligne à ligne :

```
2025-12  borne 399.38  evstats 399.38   (4 mois 100 % XLSX : écart 0.00)
2026-01  borne 372.67  evstats 372.67
2026-02  borne 294.73  evstats 294.73
2026-03  borne 287.25  evstats 287.25
```

### Ce qui est câblé

- `main.has_estimated_split(s)` — prédicat unique (`s.source == "xlsx"`), documenté.
  Tout nouvel affichage de coût doit passer par lui, pas par un test de `source`
  recopié à la main.
- `_build_stats()` agrège `estimated_kwh` / `estimated_sessions`, exposés sur
  `DailyStats` et `MonthlyStats`.
- **Paramètres → « Qualité de la répartition HC/HP »** (`SplitQualityInfo`) :
  l'explication complète vit là, à côté des règles HC/HP qu'elle qualifie. Elle
  se masque d'elle-même si l'historique ne contient plus d'estimé.
- Dashboard : astérisque sur les colonnes `% HC` et `Coût` du récapitulatif
  annuel, avec une note d'une ligne. Pas de pavé d'explication — il écrasait
  les chiffres qu'il devait seulement nuancer (retiré en v1.10.6).
- Sessions : chip « HC/HP estimée » sur les lignes XLSX.
- Export CSV : colonne « Répartition HC/HP » (`mesurée` / `estimée (majorant)`).

> **Comparer les périodes en kWh, pas en €.** L'ère UDP paraît moins chère que
> l'ère XLSX pour une raison qui n'existe pas. L'énergie est exacte des deux côtés.

## Maintenance de la base SQLite (v1.11.0)

Carte **Maintenance de la base** en bas de Paramètres, logique dans
`backend/app/maintenance.py`, routes `/api/db/*` en fin de `main.py`.

**La sauvegarde passe par `sqlite3.Connection.backup()`, jamais par une copie
de fichier.** Le poller écrit pendant le téléchargement : une copie brute peut
attraper la base au milieu d'une transaction. Bénéfice annexe, l'API de
sauvegarde ne dépend pas du binaire `sqlite3` — absent de l'image Docker,
contrairement à ce que suppose `scripts/backup.sh`.

**La restauration ne bascule pas à chaud : elle arrête le processus.** Après
`os.replace`, `maintenance.schedule_exit()` fait un `os._exit(0)` en différé ;
`restart: unless-stopped` relance le container et toute la réinitialisation
repasse par le `lifespan` normal. L'alternative — `engine.dispose()` sous les
requêtes en vol — coûtait beaucoup de code fragile pour une dizaine de secondes
d'indisponibilité sur une opération lancée à la main. `os._exit` court-circuite
volontairement les hooks d'arrêt : ils toucheraient la base qu'on vient de
remplacer.

### Points d'attention

- **La carte ne porte que des chiffres et des boutons.** L'explication est dans
  le README ; dans l'interface il ne reste que les infobulles et l'avertissement
  du dialogue de restauration. C'est la deuxième fois que le réflexe se corrige
  (Dashboard en v1.10.6, Paramètres en v1.11.1) : un pavé sous les commandes
  écrase les commandes.
- **L'instantané préalable est l'annulation.** `backups/pre_restore_*.sqlite3`,
  écrit avant la moindre modification, 5 conservés. La rétention de
  `scripts/backup.sh` filtre sur `evstats_*.db` et ne les verra jamais : la
  purge est faite dans `_prune_pre_restore()`, pas par le cron.
- **Un schéma antérieur est accepté.** Seule `chargingsession` est exigée ;
  `create_db()` et `_migrate()` complètent au redémarrage. Refuser une
  sauvegarde de v1.9 la rendrait inutile le jour où elle sert.
- **`active_charges.json` est purgé à la restauration** — une charge en vol
  appartient à la base qu'on vient de remplacer.
- **Une base corrompue lève au lieu de répondre.** `PRAGMA integrity_check` ne
  renvoie pas toujours un verdict négatif : sur une base franchement abîmée il
  lève `sqlite3.DatabaseError`. Les deux voies doivent mener au même refus.
- **`vacuum_recommended` exige 512 Ko ET 20 %** de pages libres. Le ratio seul
  se lèverait en permanence sur une base de quelques centaines de kilo-octets.
  Sur cette installation la recommandation ne se lèvera presque jamais : c'est
  la bonne réponse, pas une fonction inerte — le bouton reste actif.
- **Aucune authentification dans l'app.** `/api/db/restore` est la première
  route capable de tout remplacer d'un appel, d'où le champ `confirm` devant
  valoir littéralement `RESTAURER` et l'instantané systématique.
- **Les horodatages de maintenance vivent dans `/app/data/maintenance.json`**,
  hors de la base : « quand ai-je restauré » n'a pas sa place dans ce que la
  restauration remplace.

## Préconditionnement habitacle (v1.10.0)

Les sessions courtes du matin sont les cycles de chauffage/dégivrage programmés
dans les minuteries de climatisation de la voiture, pas des charges.

### Ce que dit le manuel Nissan LEAF ZE1 (vérifié)

- **Deux minuteries** de climatisation indépendantes, chacune avec heure, jours
  et température cible.
- L'heure réglée est l'heure de **fin** : « le système de chauffage-climatisation
  est réglé pour s'arrêter à l'heure programmée de départ ». Réglage **par pas
  de 10 minutes**.
- **L'avance de déclenchement n'est pas documentée** et varie avec le froid :
  les débuts glissent (05:21 → 05:28 observés) pour une fin stable
  (05:52 → 05:54). D'où l'ancrage sur la fin, jamais sur le début.
- Fonctionne **câble branché uniquement**, et dans ce cas « l'énergie électrique
  provenant de la batterie au lithium-ion n'est pas utilisée » → l'énergie passe
  par la borne, donc evstats la voit.
- La clim à distance (NissanConnect) peut tourner **jusqu'à 2 h** câble branché,
  d'où `max_duration_min = 120`.

> **Pas de préconditionnement de batterie sur la LEAF**, contrairement à Tesla.
> Le réchauffeur Li-ion est une sécurité anti-gel automatique, sans réglage
> conducteur (absent du menu « Réglages EV »), armée à −17 °C de température
> **de batterie**, coupée à −10 °C. Il ne produit pas de session courte, et
> l'ancrage sur l'heure de fin l'exclut de toute façon. Toute l'énergie de ces
> sessions part donc dans l'habitacle : pas de confondant thermique.

### Règle de détection (`session_kind.py` + table `precondrule`)

Toutes les conditions en ET :

1. fin de session à ± `tolerance_min` d'un créneau déclaré (comparaison
   circulaire sur 24 h, gère le passage par minuit) ;
2. durée ≤ `max_duration_min` ;
3. `min_energy_kwh` ≤ énergie ≤ `max_energy_kwh`.

C'est le **plafond en énergie** qui discrimine réellement : une vraie charge
domestique fait 7 kWh minimum.

`classify()` est une fonction pure sans accès base, même rôle et même câblage
que `tariff.compute_tariff()` — appelée aux trois points d'écriture : poller
UDP, import XLSX, `PATCH /api/sessions/{id}`.

### Points d'attention

- **`kind_locked`** : type forcé à la main, jamais réécrit par la règle. C'est
  la soupape qui dispense la règle d'être parfaite.
- **Modifier la règle n'altère pas l'historique** : il faut
  `POST /api/sessions/reclassify` (dry-run disponible via `?dry_run=true`).
- **Le classement initial** se déclenche une seule fois, à la création du
  singleton `precondrule` au premier démarrage en v1.10.0.
- **Arrondi vers le bas** sur la grille de 10 min dans l'analyse de créneaux :
  le décalage entre l'arrêt réel de la clim et l'horodatage de fin de session
  est toujours positif (descente de conso + `CHARGE_END_CONFIRMS` lectures).
  Une fin à 05:56 correspond à un réglage de 05:50, pas de 06:00.
- **Les totaux sont un plancher** : les matins où la voiture charge encore, le
  préconditionnement se fond dans la session en cours et n'est pas compté.
- **Régler les créneaux sur les données, pas de mémoire** :
  `GET /api/sessions/precond-analyze` les détecte. Sur la borne réelle, il a
  trouvé 05:50 (16 sessions, 0.97 kWh, 31 min) et invalidé un 06:20 supposé.

### Graphiques

Deux graphiques **distincts**, jamais un double axe : l'énergie mensuelle
(dizaines de kWh) et la moyenne par session (~1 kWh) n'ont pas le même ordre de
grandeur, un axe commun écraserait la moyenne — qui est justement la métrique
utile, puisqu'à nombre de trajets variable elle ne dépend que du froid.

## Données véhicules

- Fichier : `frontend/public/vehicles_db.json`
- Source : [ev-database.org](https://ev-database.org) (scraper `scripts/scrape_ev_database.py`)
- 6 valeurs WLTP par véhicule : été/hiver × ville/autoroute/mixte (Wh/km)
- `consumption_wh_per_km` = WLTP été mixte (valeur de référence principale)

## Règles de workflow

1. **README.md** — toujours mettre à jour la section roadmap avec le numéro de version et la description du changement
2. **VERSION** — bumper avant chaque commit de feature/fix
3. **Tag** — après le dernier commit d'une version, poser un tag annoté sur ce commit :
   `git tag -a vX.Y.Z -m "vX.Y.Z" && git push --tags && git push github --tags`
   Convention : le tag pointe sur le **dernier** commit portant ce numéro dans `VERSION`,
   pas sur le commit de bump — ainsi `git describe` décrit tout commit et le tag correspond
   à l'état réellement déployé. L'historique est tagué de v1.0.0 à v1.9.0.
4. **Push** — toujours `git push && git push github`
   > **Jamais `git add -A` ni `git add .`** — `github` est un dépôt **public**.
   > Ajouter les fichiers nommément. En v1.10.4 un `git add -A` a publié 13
   > captures d'écran EVSEMaster (numéro de série, historique de charge,
   > journal de notifications) ; il a fallu réécrire la tête et force-pusher.
   > Le `.gitignore` couvre désormais la base, l'état d'exécution et `images/`,
   > mais l'habitude reste la seule vraie protection.
5. **README bilingue** — deux sections seulement : `## 🇬🇧 English` (résumé autonome)
   puis `## 🇫🇷 Français` (documentation complète, titres en `###`/`####`). Ne rien
   ajouter en français dans le bloc anglais, légendes de captures comprises.
   Les captures vivent dans `docs/screenshots/`, référencées en chemins relatifs.
6. **Tests UI** — impossible depuis cet environnement de dev ; déployer sur la VM et vérifier en navigateur
7. **Dépendances Python** — `requirements.txt` épingle aussi `pydantic` : `sqlmodel==0.0.21`
   ne démarre plus avec pydantic ≥ 2.12. Avant de relâcher une borne, vérifier qu'un
   `pip install -r requirements.txt` neuf produit encore un container qui démarre.
8. **Dépendances frontend** — le build utilise `npm ci` et `frontend/package-lock.json`
   est committé. Toute modification de `package.json` impose de régénérer le lockfile
   (`npm install` en local) et de le committer, sinon le build casse sur la VM.
9. **Pas de pip global sur la VM** — utiliser `docker run --rm -v $(pwd):/app -w /app python:3.12-slim`
