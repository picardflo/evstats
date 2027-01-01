"""
⚠️  SCRIPT FAUTIF — NE PAS EXÉCUTER.  Conservé pour mémoire seulement.
════════════════════════════════════════════════════════════════════════════

Ce script a été écrit en avril 2026 en partant d'une prémisse fausse :
que la borne Morec MC20CAPP exportait ses horodatages en UTC.

**C'est faux.** La borne exporte en heure locale Paris, changement d'heure
été/hiver inclus. Vérifié en janvier 2027 sur 412 sessions appariées par
`record_id` entre l'export XLSX de la borne et la base evstats, plus deux
contrôles indépendants :

  * l'écart mensuel borne↔evstats sur l'ère UDP (avril→décembre 2026) ne
    montre aucun saut saisonnier — il reste dans le bruit de détection
    (+0,4 à +9,2 min) ;
  * une charge programmée à 08:00 ferme à `08:00:57` dans l'export borne.

En convertissant UTC→Paris, ce script a donc **ajouté** +1 h en hiver et
+2 h en été à 412 sessions importées du XLSX. Symptôme visible : deux
sessions qui se chevauchent sur une borne unique.

Correction appliquée le 01/01/2027 par `fix_xlsx_timezone_shift.py`
(412 sessions, 0 échec, réalignement à la seconde près sur l'export borne).

Le chemin d'import lui-même (`app/parser.py`, `_parse_dt`) n'a jamais
converti de fuseau : il appelle `datetime.fromisoformat()` et rien d'autre.
Les imports XLSX futurs sont donc corrects — seul ce one-shot était fautif.

Voir CLAUDE.md, section « Horodatages — naïfs, en heure locale ».
"""

import sys

sys.exit(
    "migrate_utc_to_paris.py : script fautif, exécution refusée.\n"
    "La borne exporte en heure locale Paris, pas en UTC. "
    "Lire l'en-tête du fichier."
)
