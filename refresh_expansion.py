"""CSP network-expansion campaign: bookings and installs inside each CSP's area, 30 days before vs after launch.
Output expansion.json (CSP ids, area names, counts only) and expansion_rows.json (saved copy of taps). Read by expansion-dashboard.html."""
import json, os, urllib.request
from datetime import datetime, timedelta
import refresh as R

HERE = R.HERE
cfg = json.load(open(os.path.join(HERE, "expansion_areas.json"), encoding="utf-8"))
now = datetime.now(R.IST)
launch = datetime.strptime(cfg["launch"], "%Y-%m-%d %H:%M").replace(tzinfo=R.IST) if cfg.get("launch") else None
end = launch or now.replace(hour=0, minute=0, second=0, microsecond=0)
A = cfg["areas"]


def area_counts(start, stop):
    vals = ",".join("('%s','%s',%s,%s)" % (c, a["pid"], a["lat"], a["lng"]) for c, a in A.items())
    rows = R.query(f"""
    WITH a AS (SELECT column1 csp, column2 pid, column3 la, column4 ln FROM VALUES {vals}),
    b AS (SELECT ID, LCO_ACCOUNT_ID::VARCHAR lco, TRY_TO_DOUBLE(LAT::VARCHAR) la, TRY_TO_DOUBLE(LNG::VARCHAR) ln, STATUS
          FROM PROD_DB.BOOKING_SERVICE_JAVA_PUBLIC.BOOKING
          WHERE _FIVETRAN_ACTIVE AND COALESCE(PAYMENT_STATUS, 0) <> 0
            AND ADDED_TIME >= '{start:%Y-%m-%d %H:%M}'::TIMESTAMP AND ADDED_TIME < '{stop:%Y-%m-%d %H:%M}'::TIMESTAMP)
    SELECT a.csp, COUNT(b.id) bookings, COUNT_IF(b.status IN (41, 50, 60)) inst_any,
           COUNT_IF(b.status IN (41, 50, 60) AND b.lco = a.pid) inst_own
    FROM a LEFT JOIN b ON HAVERSINE(a.la, a.ln, b.la, b.ln) <= 0.25 GROUP BY 1""")
    return {r["csp"]: [int(r["bookings"]), int(r["inst_any"]), int(r["inst_own"])] for r in rows}


before = area_counts(end - timedelta(days=30), end)
after = area_counts(launch, min(now, launch + timedelta(days=30))) if launch and launch < now else {}
out = {"updated_at": now.strftime("%Y-%m-%d %H:%M"), "launch": cfg.get("launch"),
       "before": [(end - timedelta(days=30)).strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")],
       "csps": {c: {"area": a["area"], "shown_n": a["shown_n"], "rate": a["rate"], "before": before.get(c, [0, 0, 0]),
                    "after": after.get(c)} for c, a in A.items()}}
json.dump(out, open(os.path.join(HERE, "expansion.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
try:
    d = json.load(urllib.request.urlopen(R.EXEC + "?action=rows&page=csp_expansion", timeout=90))
    json.dump(d, open(os.path.join(HERE, "expansion_rows.json"), "w", encoding="utf-8"), ensure_ascii=False)
except Exception as e:
    print("rows snapshot not taken:", e)
t = [sum(v[i] for v in before.values()) for i in range(3)]
print("expansion.json before:", t, "own-zero CSPs:", sum(1 for v in before.values() if v[2] == 0), "after:", bool(after))
