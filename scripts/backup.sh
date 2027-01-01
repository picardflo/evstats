#!/bin/bash
# Backup quotidien d'evstats : base SQLite + photos téléversées
#
# Usage :
#   DB_PATH=/path/to/evstats.db BACKUP_DIR=/path/to/backups ./backup.sh
#
# Exemple cron (VM Docker, volume sur /srv/docker_data) :
#   0 3 * * * root DB_PATH=/srv/docker_data/evstats/evstats.db \
#                   BACKUP_DIR=/srv/docker_data/evstats/backups \
#                   /path/to/scripts/backup.sh
#
# Si les variables ne sont pas définies, les valeurs par défaut ci-dessous s'appliquent.

set -euo pipefail

DB_PATH="${DB_PATH:-/app/data/evstats.db}"
BACKUP_DIR="${BACKUP_DIR:-/app/data/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

mkdir -p "$BACKUP_DIR"

if [ ! -f "$DB_PATH" ]; then
  echo "$(date): DB introuvable : $DB_PATH" >&2
  exit 1
fi

DEST="$BACKUP_DIR/evstats_$(date +%Y%m%d_%H%M%S).db"

# sqlite3 online backup (safe même si l'appli tourne)
sqlite3 "$DB_PATH" ".backup '$DEST'"

echo "$(date): Backup OK → $DEST ($(du -sh "$DEST" | cut -f1))"

# ── Photos téléversées ────────────────────────────────────────────────────────
# Les visuels de bornes et de véhicules sont envoyés depuis l'interface et
# stockés hors base, dans le volume de données. Le backup SQLite ne les couvre
# pas : sans ce tar, une restauration rend l'app fonctionnelle mais amnésique
# côté images. Le dossier est ignoré par git, il n'existe donc que sur la VM.
IMAGES_DIR="${IMAGES_DIR:-$(dirname "$DB_PATH")/images}"

if [ -d "$IMAGES_DIR" ] && [ -n "$(ls -A "$IMAGES_DIR" 2>/dev/null)" ]; then
  IMG_DEST="$BACKUP_DIR/evstats_images_$(date +%Y%m%d_%H%M%S).tar.gz"
  tar -czf "$IMG_DEST" -C "$(dirname "$IMAGES_DIR")" "$(basename "$IMAGES_DIR")"
  echo "$(date): Images OK → $IMG_DEST ($(du -sh "$IMG_DEST" | cut -f1))"
else
  echo "$(date): Aucune image à sauvegarder ($IMAGES_DIR)"
fi

# Nettoyage des backups > RETENTION_DAYS jours
find "$BACKUP_DIR" -name "evstats_*.db" -mtime +"$RETENTION_DAYS" -delete
find "$BACKUP_DIR" -name "evstats_images_*.tar.gz" -mtime +"$RETENTION_DAYS" -delete
echo "$(date): Nettoyage : backups de plus de $RETENTION_DAYS jours supprimés"
