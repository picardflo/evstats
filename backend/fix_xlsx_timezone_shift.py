#!/usr/bin/env python3
"""
Migration one-shot — retire le décalage de fuseau des sessions importées du XLSX.

CONTEXTE
    migrate_utc_to_paris.py partait du principe que l'export XLSX d'EVSEMaster
    était horodaté en UTC, et lui ajoutait le décalage de Paris. C'est faux :
    la borne Morec exporte déjà de l'heure LOCALE, et son horloge suit le
    changement d'heure.

    Mesuré sur un export réel (643 enregistrements, nov. 2024 → janv. 2027) :

      - sur l'ère UDP, où les horodatages d'evstats sont certains (horloge VM),
        l'export de la borne correspond à quelques minutes près, de avril à
        décembre, sans aucun saut saisonnier -> la borne est bien à l'heure
        locale toute l'année ;
      - sur les 412 sessions appariées par record_id, evstats vaut exactement
        export + 1 h l'hiver / + 2 h l'été : le décalage DST, rien d'autre ;
      - ancrage indépendant : la coupure du planning de charge réglée à 08:00
        dans EVSEMaster apparaît dans evstats à 09:00:57 le 26/12/2024, mêmes
        secondes. evstats place une coupure de 8 h à 9 h.

    L'énergie, elle, est identique à la décimale sur les 412 sessions : seuls
    les horodatages sont en cause.

CE QUE FAIT LE SCRIPT
    Pour chaque session source="xlsx", retranche le décalage UTC de Paris en
    vigueur à sa date, via PATCH /api/sessions/{id} — donc HC/HP, coût et type
    sont recalculés par l'application elle-même, pas réécrits à la main.

    Sans --apply : simulation. Rien n'est écrit.
    Avec --xlsx  : vérifie en plus que les horodatages corrigés tombent
                   exactement sur ceux de l'export de la borne (appariement
                   par record_id). C'est la preuve de la correction.

USAGE
    python3 fix_xlsx_timezone_shift.py --url https://evstats.home.lan \\
        [--cacert CHEMIN] [--xlsx export.xlsx] [--apply]
"""

import argparse
import json
import subprocess
import sys
from collections import Counter
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")


def curl(args, url, method="GET", body=None):
    cmd = ["curl", "-sS", "-X", method]
    if args.cacert:
        cmd += ["--cacert", args.cacert]
    if body is not None:
        cmd += ["-H", "Content-Type: application/json", "-d", json.dumps(body)]
    cmd.append(url)
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip())
    return json.loads(out.stdout) if out.stdout.strip() else None


def fetch_sessions(args):
    items, page = [], 1
    while True:
        d = curl(args, f"{args.url}/api/sessions?page={page}&page_size=200")
        items += d["items"]
        if len(items) >= d["total"]:
            return items
        page += 1


def shift_for(dt: datetime) -> timedelta:
    """Décalage UTC de Paris en vigueur à cet instant : 1 h l'hiver, 2 h l'été."""
    return dt.replace(tzinfo=PARIS).utcoffset()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default="http://localhost:8000")
    p.add_argument("--cacert")
    p.add_argument("--xlsx", help="Export XLSX de la borne, pour vérifier la correction")
    p.add_argument("--apply", action="store_true", help="Écrit en base (sinon simulation)")
    args = p.parse_args()

    sessions = fetch_sessions(args)
    targets = [s for s in sessions if s["source"] == "xlsx"]
    print(f"{len(sessions)} sessions au total, dont {len(targets)} importées du XLSX.\n")
    if not targets:
        return 0

    plan = []
    for s in targets:
        st = datetime.fromisoformat(s["start_time"])
        en = datetime.fromisoformat(s["end_time"])
        off = shift_for(st)
        plan.append((s, st - off, en - off, off))

    by_off = Counter(int(o.total_seconds() // 3600) for *_, o in plan)
    print("Décalage à retrancher :")
    for h, n in sorted(by_off.items()):
        print(f"   -{h} h  ->  {n} session(s)")

    # --- Vérification contre l'export de la borne -----------------------------
    if args.xlsx:
        import pandas as pd
        x = pd.read_excel(args.xlsx)
        ref = {
            str(r["Numéro d'enregistrement"]).strip():
                (pd.to_datetime(r["Heure de début de charge"]).to_pydatetime(),
                 pd.to_datetime(r["Temps d'arrêt de charge"]).to_pydatetime())
            for _, r in x.iterrows()
        }
        exact = near = absent = wrong = 0
        for s, nst, nen, _ in plan:
            r = ref.get(s["record_id"].strip())
            if r is None:
                absent += 1
            elif nst == r[0] and nen == r[1]:
                exact += 1
            elif abs((nst - r[0]).total_seconds()) <= 60:
                near += 1
            else:
                wrong += 1
        print(f"\nVérification contre l'export de la borne ({len(ref)} enregistrements) :")
        print(f"   identiques à la seconde : {exact}")
        print(f"   à moins d'une minute    : {near}")
        print(f"   divergents              : {wrong}")
        print(f"   absents de l'export     : {absent}")
        if wrong:
            print("\n   /!\\ des sessions divergent : ne pas appliquer sans comprendre.")
            return 1

    if not args.apply:
        print("\nSimulation — rien n'a été écrit. Relancer avec --apply pour corriger.")
        return 0

    print(f"\nApplication sur {len(plan)} sessions…")
    done = failed = 0
    for s, nst, nen, _ in plan:
        try:
            curl(args, f"{args.url}/api/sessions/{s['id']}", "PATCH",
                 {"start_time": nst.isoformat(), "end_time": nen.isoformat()})
            done += 1
            if done % 50 == 0:
                print(f"   {done}/{len(plan)}…")
        except Exception as e:
            failed += 1
            print(f"   échec sur la session {s['id']} : {e}")
    print(f"\n{done} session(s) corrigée(s), {failed} échec(s).")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
