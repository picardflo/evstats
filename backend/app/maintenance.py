"""
Maintenance de la base SQLite : état, VACUUM, sauvegarde, restauration.

Trois partis pris tiennent tout ce module.

**1. La sauvegarde passe par l'API de sauvegarde en ligne de SQLite**
(`sqlite3.Connection.backup`), jamais par une copie de fichier. Le poller UDP
écrit pendant que l'utilisateur télécharge ; une copie brute peut attraper la
base au milieu d'une transaction, l'API de sauvegarde non. Bénéfice annexe :
aucune dépendance au binaire `sqlite3`, absent de l'image Docker — contrairement
à `scripts/backup.sh`, qui en a besoin.

**2. La restauration ne bascule pas à chaud.** Elle écrit le fichier, puis le
processus s'arrête : `restart: unless-stopped` relance le container et toute la
réinitialisation repasse par le `lifespan` normal, le chemin déjà éprouvé à
chaque déploiement. Une bascule à chaud demanderait de jeter l'engine SQLAlchemy
sous les requêtes en vol — beaucoup de code fragile pour économiser une dizaine
de secondes d'indisponibilité sur une opération lancée à la main.

**3. On ne remplace jamais sans filet.** Un instantané de la base courante part
dans `backups/pre_restore_*.sqlite3` avant la moindre écriture. C'est l'annulation.

Les horodatages de maintenance vivent dans `maintenance.json`, hors de la base :
« quand ai-je restauré pour la dernière fois » n'a pas sa place dans ce que la
restauration remplace.
"""

import hashlib
import json
import os
import shutil
import sqlite3
import threading
import time
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Optional

DATA_DIR = Path("/app/data")
BACKUPS_DIR = DATA_DIR / "backups"
IMAGES_DIR = DATA_DIR / "images"
STATE_FILE = DATA_DIR / "maintenance.json"
ACTIVE_CHARGES_FILE = DATA_DIR / "active_charges.json"

SQLITE_MAGIC = b"SQLite format 3\x00"

# Une base evstats exploitable contient au minimum cette table. Les autres sont
# recréées par create_db() et complétées par _migrate() au redémarrage : refuser
# une sauvegarde de v1.0 reviendrait à la rendre inutile le jour où elle sert.
REQUIRED_TABLES = {"chargingsession"}

# Tables attendues par la version courante du code. Leur absence n'est pas
# bloquante (create_db les crée), elle est seulement signalée à l'utilisateur.
KNOWN_TABLES = {
    "chargingsession", "importlog", "tariffconfig", "tariffperiod", "tariffrule",
    "vehicle", "charger", "alertconfig", "awtrixclock", "precondrule",
}

# VACUUM ne vaut d'être *recommandé* que s'il y a vraiment à gagner : les deux
# conditions sont ET. Le ratio seul se déclencherait en permanence sur une base
# de quelques centaines de kilo-octets, où récupérer 70 % de presque rien ne
# change rien ; le plancher absolu seul ignorerait une base devenue deux fois
# trop grosse. Sur une installation de quelques centaines de sessions, la
# recommandation ne se lèvera presque jamais — c'est la bonne réponse, pas une
# fonction inerte : le bouton reste actif et l'interface affiche le chiffre réel.
VACUUM_MIN_FREE_BYTES = 512 * 1024
VACUUM_MIN_FREE_RATIO = 0.20

PRE_RESTORE_KEEP = 5


class MaintenanceError(Exception):
    """Échec attendu et explicable : se traduit en 4xx, pas en 500."""


class DatabaseBusy(MaintenanceError):
    """La base est verrouillée par une écriture concurrente."""


# ── Chemins et état ──────────────────────────────────────────────────────────

def db_path() -> Path:
    """Chemin du fichier SQLite, déduit de DATABASE_URL."""
    url = os.getenv("DATABASE_URL", "sqlite:///./evstats.db")
    prefix = "sqlite:///"
    if not url.startswith(prefix):
        raise MaintenanceError(f"Base non SQLite, maintenance indisponible : {url}")
    return Path(url[len(prefix):]).resolve()


def _sidecars(p: Path):
    """Fichiers -wal et -shm éventuels, qui font partie de la base sur disque."""
    return [p.with_name(p.name + suffix) for suffix in ("-wal", "-shm")]


def _total_bytes(p: Path) -> int:
    return p.stat().st_size + sum(s.stat().st_size for s in _sidecars(p) if s.exists())


def read_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except Exception:
        return {}


def _touch_state(key: str):
    state = read_state()
    state[key] = datetime.now().isoformat(timespec="seconds")
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps(state, indent=2))
    except Exception as e:  # la maintenance ne doit pas échouer pour un horodatage
        print(f"[maintenance] Impossible d'écrire {STATE_FILE} : {e}", flush=True)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def app_version() -> str:
    try:
        return Path("/app/VERSION").read_text().strip()
    except Exception:
        return "inconnue"


# ── État de la base ──────────────────────────────────────────────────────────

def _table_counts(con: sqlite3.Connection) -> dict:
    rows = con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    counts = {}
    for (name,) in rows:
        try:
            counts[name] = con.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
        except sqlite3.DatabaseError:
            counts[name] = -1
    return counts


def db_stats() -> dict:
    p = db_path()
    if not p.exists():
        raise MaintenanceError(f"Base introuvable : {p}")

    con = sqlite3.connect(p)
    try:
        page_size = con.execute("PRAGMA page_size").fetchone()[0]
        page_count = con.execute("PRAGMA page_count").fetchone()[0]
        freelist = con.execute("PRAGMA freelist_count").fetchone()[0]
        journal_mode = con.execute("PRAGMA journal_mode").fetchone()[0]
        integrity = con.execute("PRAGMA quick_check").fetchone()[0]
        tables = _table_counts(con)
    finally:
        con.close()

    logical = page_size * page_count
    free_bytes = page_size * freelist
    state = read_state()

    return {
        "path": str(p),
        "file_bytes": _total_bytes(p),
        "logical_bytes": logical,
        "free_bytes": free_bytes,
        "free_pct": round(100 * free_bytes / logical, 2) if logical else 0.0,
        "page_size": page_size,
        "page_count": page_count,
        "journal_mode": journal_mode,
        "integrity_ok": integrity == "ok",
        "tables": tables,
        "disk_free_bytes": shutil.disk_usage(p.parent).free,
        "images_bytes": _dir_bytes(IMAGES_DIR),
        "images_count": len(list(IMAGES_DIR.glob("*"))) if IMAGES_DIR.is_dir() else 0,
        "vacuum_recommended": (
            free_bytes >= VACUUM_MIN_FREE_BYTES
            and logical > 0
            and free_bytes >= VACUUM_MIN_FREE_RATIO * logical
        ),
        "last_vacuum": state.get("last_vacuum"),
        "last_backup": state.get("last_backup"),
        "last_restore": state.get("last_restore"),
    }


def _dir_bytes(d: Path) -> int:
    if not d.is_dir():
        return 0
    return sum(f.stat().st_size for f in d.rglob("*") if f.is_file())


# ── VACUUM ───────────────────────────────────────────────────────────────────

def run_vacuum() -> dict:
    p = db_path()
    before = _total_bytes(p)

    # VACUUM reconstruit la base dans un fichier temporaire avant de basculer :
    # sans deux fois sa taille de libre, il échoue au milieu.
    free = shutil.disk_usage(p.parent).free
    if free < before * 2:
        raise MaintenanceError(
            f"Espace disque insuffisant : VACUUM reconstruit la base à côté avant de basculer "
            f"({free // 1024 // 1024} Mo libres, {before * 2 // 1024 // 1024} Mo requis)."
        )

    # isolation_level=None : VACUUM est refusé à l'intérieur d'une transaction.
    con = sqlite3.connect(p, isolation_level=None)
    t0 = time.monotonic()
    try:
        con.execute("PRAGMA busy_timeout = 5000")
        con.execute("VACUUM")
        con.execute("PRAGMA optimize")
    except sqlite3.OperationalError as e:
        msg = str(e).lower()
        if "lock" in msg or "busy" in msg:
            raise DatabaseBusy(
                "Base verrouillée par une écriture en cours (poller UDP). Réessayer dans quelques secondes."
            ) from e
        raise
    finally:
        con.close()

    duration_ms = round((time.monotonic() - t0) * 1000)
    after = _total_bytes(p)
    _touch_state("last_vacuum")
    return {
        "before_bytes": before,
        "after_bytes": after,
        "reclaimed_bytes": max(0, before - after),
        "duration_ms": duration_ms,
    }


# ── Sauvegarde ───────────────────────────────────────────────────────────────

def snapshot(dest: Path) -> Path:
    """
    Instantané cohérent de la base courante vers `dest`, via l'API de sauvegarde
    en ligne de SQLite — sûr même pendant que le poller écrit.
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    src = sqlite3.connect(db_path())
    dst = sqlite3.connect(dest)
    try:
        src.execute("PRAGMA busy_timeout = 10000")
        with dst:
            src.backup(dst)
    finally:
        dst.close()
        src.close()
    return dest


def build_backup(workdir: Path, include_images: bool) -> tuple[Path, str]:
    """
    Construit la sauvegarde téléchargeable dans `workdir`.
    Retourne (chemin, nom de fichier proposé).
    """
    workdir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    version = app_version()
    db_copy = snapshot(workdir / "evstats.sqlite3")

    if not include_images:
        _touch_state("last_backup")
        return db_copy, f"evstats_{version}_{stamp}.sqlite3"

    manifest = {
        "app_version": version,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "db_sha256": sha256_file(db_copy),
        "db_bytes": db_copy.stat().st_size,
        "sessions": _count_sessions(db_copy),
    }
    archive = workdir / "backup.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
        z.write(db_copy, "evstats.sqlite3")
        if IMAGES_DIR.is_dir():
            for f in sorted(IMAGES_DIR.rglob("*")):
                if f.is_file():
                    z.write(f, f"images/{f.relative_to(IMAGES_DIR)}")
    _touch_state("last_backup")
    return archive, f"evstats_{version}_{stamp}.zip"


def _count_sessions(p: Path) -> int:
    con = sqlite3.connect(p)
    try:
        return con.execute("SELECT COUNT(*) FROM chargingsession").fetchone()[0]
    except sqlite3.DatabaseError:
        return -1
    finally:
        con.close()


# ── Restauration ─────────────────────────────────────────────────────────────

def _safe_extract_member(name: str) -> bool:
    """Rejette les chemins absolus et les traversées (`zip slip`)."""
    if name.startswith("/") or name.startswith("\\"):
        return False
    return ".." not in Path(name).parts


def unpack_upload(upload: Path, workdir: Path) -> dict:
    """
    Prépare un fichier téléversé pour inspection : renvoie le chemin de la base
    extraite, celui des images éventuelles, et le manifeste s'il y en a un.
    Accepte un .sqlite3 nu ou un .zip produit par build_backup().
    """
    workdir.mkdir(parents=True, exist_ok=True)
    head = upload.open("rb").read(16)

    if head == SQLITE_MAGIC:
        return {"db": upload, "images": None, "manifest": None, "kind": "sqlite"}

    if not zipfile.is_zipfile(upload):
        raise MaintenanceError(
            "Fichier non reconnu : ni base SQLite, ni archive ZIP produite par l'application."
        )

    extracted = workdir / "unzipped"
    extracted.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(upload) as z:
        members = [n for n in z.namelist() if not n.endswith("/")]
        bad = [n for n in members if not _safe_extract_member(n)]
        if bad:
            raise MaintenanceError(f"Archive refusée : chemin non sûr ({bad[0]}).")
        z.extractall(extracted)

    db = extracted / "evstats.sqlite3"
    if not db.is_file():
        raise MaintenanceError("Archive invalide : evstats.sqlite3 absent.")
    if db.open("rb").read(16) != SQLITE_MAGIC:
        raise MaintenanceError("Archive invalide : evstats.sqlite3 n'est pas une base SQLite.")

    manifest = None
    mf = extracted / "manifest.json"
    if mf.is_file():
        try:
            manifest = json.loads(mf.read_text())
        except Exception:
            manifest = None

    images = extracted / "images"
    return {
        "db": db,
        "images": images if images.is_dir() else None,
        "manifest": manifest,
        "kind": "zip",
    }


def inspect_db(p: Path) -> dict:
    """
    Valide une base candidate sans rien écrire, et résume ce qu'elle contient.
    C'est ce qui permet de voir ce qu'on s'apprête à écraser avant de confirmer.
    """
    if p.open("rb").read(16) != SQLITE_MAGIC:
        raise MaintenanceError("Ce fichier n'est pas une base SQLite.")

    # Une base franchement abîmée ne renvoie pas un integrity_check négatif :
    # elle lève DatabaseError. Les deux voies mènent au même refus.
    try:
        con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    except sqlite3.Error as e:
        raise MaintenanceError(f"Base illisible : {e}") from e
    try:
        integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise MaintenanceError(f"Base corrompue : integrity_check renvoie « {integrity} ».")
        tables = _table_counts(con)
        missing_required = REQUIRED_TABLES - set(tables)
        if missing_required:
            raise MaintenanceError(
                f"Base non exploitable : table {', '.join(sorted(missing_required))} absente."
            )
        first, last = con.execute(
            "SELECT MIN(start_time), MAX(start_time) FROM chargingsession"
        ).fetchone()
    except sqlite3.DatabaseError as e:
        raise MaintenanceError(f"Base corrompue ou illisible : {e}") from e
    finally:
        con.close()

    return {
        "file_bytes": p.stat().st_size,
        "sha256": sha256_file(p),
        "tables": tables,
        "sessions": tables.get("chargingsession", 0),
        "first_session": first,
        "last_session": last,
        # Informatif : create_db() les créera au redémarrage. Une sauvegarde
        # d'une version antérieure reste restaurable, c'est le but.
        "missing_tables": sorted(KNOWN_TABLES - set(tables)),
    }


def install(db_file: Path, images_dir: Optional[Path]) -> dict:
    """
    Remplace la base courante. Appeler uniquement après inspect_db().

    Prend d'abord un instantané de l'existant : c'est l'annulation. Ne redémarre
    pas lui-même — l'appelant décide quand arrêter le processus, une fois la
    réponse partie.
    """
    target = db_path()
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)

    safety = None
    if target.exists():
        safety = snapshot(BACKUPS_DIR / f"pre_restore_{stamp}.sqlite3")

    os.replace(db_file, target)
    # Un -wal/-shm laissé par l'ancienne base ne correspond plus à rien.
    for s in _sidecars(target):
        s.unlink(missing_ok=True)

    restored_images = 0
    if images_dir is not None:
        IMAGES_DIR.mkdir(parents=True, exist_ok=True)
        for f in sorted(images_dir.rglob("*")):
            if f.is_file():
                shutil.copy2(f, IMAGES_DIR / f.name)
                restored_images += 1

    # Une charge en vol en mémoire appartient à la base qu'on vient de remplacer :
    # la laisser écrirait une session dans une base qui ne l'attend pas.
    ACTIVE_CHARGES_FILE.unlink(missing_ok=True)

    _prune_pre_restore()
    _touch_state("last_restore")
    return {
        "safety_snapshot": str(safety) if safety else None,
        "restored_images": restored_images,
    }


def _prune_pre_restore():
    """
    Ne garde que les PRE_RESTORE_KEEP derniers instantanés. La rétention de
    scripts/backup.sh filtre sur evstats_*.db et ne les verrait jamais.
    """
    snaps = sorted(BACKUPS_DIR.glob("pre_restore_*.sqlite3"))
    for old in snaps[:-PRE_RESTORE_KEEP]:
        old.unlink(missing_ok=True)


def schedule_exit(delay_s: float = 0.7):
    """
    Arrête le processus une fois la réponse partie. `restart: unless-stopped`
    relance le container, et la réinitialisation repasse par le lifespan normal.

    os._exit court-circuite volontairement les hooks d'arrêt : ils toucheraient
    la base qu'on vient de remplacer.
    """
    def _bye():
        time.sleep(delay_s)
        print("[maintenance] Restauration terminée — arrêt du processus pour redémarrage.", flush=True)
        os._exit(0)

    threading.Thread(target=_bye, daemon=True).start()
