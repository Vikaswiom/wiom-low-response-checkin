#!/usr/bin/env python3
"""Low-response CSP check-in — per-CSP numbers for the CleverTap full page, and the impact read.

Brief: Mukul, 12 Dec 2026, changed by GROW-384 (14 Dec): all 66 Delhi NCR CSPs are shown (no holdout), live 14 Dec,
never after 24 Dec. Comparison = similar CSPs that were not targeted (frozen at launch, see compare_ids).

Definitions (the CSP sees exactly what the team reads afterwards):
  booking sent  = a booking (OBJECT_ID) that reached AWAITING_CSP_ACCEPTANCE for this CSP in the window,
                  counted once per CSP however often it was re-offered
  answered      = this CSP's candidate for it left AWAITING_CSP_ACCEPTANCE to accepted
                  (AWAITING_TECHNICIAN_ASSIGNMENT / AWAITING_SLOT_PROPOSAL) or DECLINED
  no answer     = sent - answered
  waiting now   = bookings whose latest state for this CSP is AWAITING_CSP_ACCEPTANCE (offered in the last 7 days)
Window shown on the page: the 15 days before launch, 29 Nov–13 Dec 2026 (IST). Frozen into frozen.json at the first run
after FREEZE_AT, so a late answer can't move the number after the page went out.

Impact (status.csv, both groups): answer rate in the window vs after launch. After-launch bookings count only when
offered at least 24 h ago, so a booking still inside its answer time isn't counted as "no answer".

Inputs : cohort.csv (csp_id, group) · check-in answers = $ANSWERS_CSV_URL (Apps Script ?action=answers), optional
Secret : METABASE_API_KEY (env) — or, locally on the Mac, the Keychain item wiom-metabase-api-key
Output : data.json (shown CSPs + test id: sent, no_answer, waiting) · status.csv (all 66, counts only) · frozen.json
         No names, phones or customer data.
"""
import csv, io, json, os, subprocess, sys, urllib.request
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
WIN_FROM = datetime(2026, 11, 29, tzinfo=IST)
WIN_TO = datetime(2026, 12, 14, tzinfo=IST)            # exclusive
LAUNCH = datetime(2026, 12, 14, 20, 48, tzinfo=IST)    # CleverTap in-app 1797261263 went live
FREEZE_AT = datetime(2026, 12, 14, 19, 0, tzinfo=IST)  # numbers on the page are fixed from here on
COMPARE_MIN_SENT, COMPARE_RATE = 10, (0.20, 0.63)      # Mukul's selection rule, applied to non-targeted CSPs
TEST_ID = "a0a0b1"                                     # test CSP: sample numbers so a test phone sees the page
TEST_NUMBERS = {"sent": 55, "no_answer": 35, "waiting": 3, "rate": 750}
DEFAULT_RATE = 300                                     # CSPs with no install verification yet
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = "PROD_DB.CSP_TAS_SERVICE_CSP_TAS_SERVICE"


def api_key():
    k = os.environ.get("METABASE_API_KEY", "").strip()
    if k:
        return k
    return subprocess.run(["security", "find-generic-password", "-s", "wiom-metabase-api-key", "-w"],
                          capture_output=True, text=True).stdout.strip()


def query(sql):
    req = urllib.request.Request(
        "https://metabase.wiom.in/api/dataset",
        data=json.dumps({"database": 113, "type": "native", "native": {"query": sql}}).encode(),
        headers={"x-api-key": api_key(), "Content-Type": "application/json"})
    d = json.load(urllib.request.urlopen(req, timeout=300))
    if d.get("error"):
        sys.exit("Metabase error: " + str(d["error"])[:400])
    cols = [c["name"].lower() for c in d["data"]["cols"]]
    return [dict(zip(cols, r)) for r in d["data"]["rows"]]


def iso(t):
    return t.strftime("%Y-%m-%d %H:%M:%S %z")


def counts(id_list, start, end):
    """bookings sent / answered per CSP, offered in [start, end)."""
    rows = query(f"""
    WITH c AS (SELECT EXECUTION_CANDIDATE_ID x, MAX_BY(CSP_ID, UPDATED_AT) csp, MAX_BY(OBJECT_ID, UPDATED_AT) obj
               FROM {SRC}.INSTALL_EXECUTION_CANDIDATES WHERE _FIVETRAN_ACTIVE = TRUE {'AND CSP_ID IN (%s)' % id_list if id_list else ''} GROUP BY 1),
    t AS (SELECT EXECUTION_CANDIDATE_ID x,
            MIN(IFF(TO_STATE = 'AWAITING_CSP_ACCEPTANCE' AND FROM_STATE <> 'AWAITING_CSP_ACCEPTANCE', OCCURRED_AT, NULL)) offered,
            MAX(IFF(FROM_STATE = 'AWAITING_CSP_ACCEPTANCE' AND TO_STATE IN ('AWAITING_TECHNICIAN_ASSIGNMENT', 'AWAITING_SLOT_PROPOSAL', 'DECLINED'), 1, 0)) ans
          FROM {SRC}.INSTALL_STATE_TRANSITION_LOG WHERE OCCURRED_AT >= DATEADD(day, -7, '{iso(start)}'::TIMESTAMP_TZ) GROUP BY 1),
    b AS (SELECT c.csp, c.obj, MIN(t.offered) offered, MAX(t.ans) ans FROM c JOIN t ON t.x = c.x
          WHERE t.offered IS NOT NULL GROUP BY 1, 2)
    SELECT csp, COUNT(*) sent, COUNT_IF(ans = 1) answered FROM b
    WHERE offered >= '{iso(start)}'::TIMESTAMP_TZ AND offered < '{iso(end)}'::TIMESTAMP_TZ GROUP BY 1""")
    return {r["csp"]: {"sent": int(r["sent"]), "answered": int(r["answered"])} for r in rows}


def waiting(id_list, now):
    rows = query(f"""
    WITH c AS (SELECT EXECUTION_CANDIDATE_ID x, MAX_BY(CSP_ID, UPDATED_AT) csp, MAX_BY(OBJECT_ID, UPDATED_AT) obj
               FROM {SRC}.INSTALL_EXECUTION_CANDIDATES WHERE _FIVETRAN_ACTIVE = TRUE AND CSP_ID IN ({id_list}) GROUP BY 1),
    t AS (SELECT EXECUTION_CANDIDATE_ID x, MAX_BY(TO_STATE, OCCURRED_AT) st, MAX(OCCURRED_AT) at
          FROM {SRC}.INSTALL_STATE_TRANSITION_LOG WHERE OCCURRED_AT >= DATEADD(day, -7, '{iso(now)}'::TIMESTAMP_TZ) GROUP BY 1)
    SELECT c.csp, COUNT(DISTINCT c.obj) waiting FROM c JOIN t ON t.x = c.x
    WHERE t.st = 'AWAITING_CSP_ACCEPTANCE' GROUP BY 1""")
    return {r["csp"]: int(r["waiting"]) for r in rows}


def rates(id_list):
    """per-install payout the CSP gets now (latest PAYOUT_AMOUNT_RS: 750 for Dominance opt-ins, else 300)."""
    rows = query(f"""
    SELECT LOWER(CSP_ID) csp, MAX_BY(PAYOUT_AMOUNT_RS, CREATED_AT) amt
    FROM PROD_DB.CSP_RECHARGE_AUTOMATION_SERVICE_PUBLIC.INSTALL_VERIFICATIONS
    WHERE COALESCE(_FIVETRAN_ACTIVE, TRUE) AND PAYOUT_AMOUNT_RS IS NOT NULL AND LOWER(CSP_ID) IN ({id_list}) GROUP BY 1""")
    return {r["csp"]: int(r["amt"]) for r in rows}


def answers():
    url = os.environ.get("ANSWERS_CSV_URL", "").strip()
    if not url:
        return {}
    try:
        text = urllib.request.urlopen(url, timeout=60).read().decode("utf-8")
    except Exception as e:                      # the page numbers matter more than the answers column
        print("answers feed not read:", e)
        return {}
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        cid = (r.get("csp_id") or "").strip().lower()
        if cid and cid not in out:
            out[cid] = {"answered_at": r.get("answered_at", ""), "source": r.get("source", "")}
    return out


EXEC = "https://script.google.com/macros/s/AKfycbwZwc6h7J1XrekqTMi6gfOUveqn2RehFAmmdhSrD6wysI7X9bySU8HlrPvEvg6SIc69QA/exec"


def snapshot_rows():
    """rows.json = copy of ?action=rows (no typed text, no test ids) for the dashboard when a phone browser can't reach Apps Script."""
    try:
        d = json.load(urllib.request.urlopen(EXEC + "?action=rows", timeout=90))
        json.dump(d, open(os.path.join(HERE, "rows.json"), "w", encoding="utf-8"), ensure_ascii=False)
        print("rows.json ·", len(d.get("events", [])), "events")
    except Exception as e:
        print("rows snapshot not taken:", e)


def rate(a, s):
    return round(100.0 * a / s) if s else ""


def main():
    cohort = list(csv.DictReader(open(os.path.join(HERE, "cohort.csv"), encoding="utf-8")))
    ids = [r["csp_id"] for r in cohort]
    id_list = ",".join("'%s'" % c for c in ids)
    now = datetime.now(IST)

    fz_path = os.path.join(HERE, "frozen.json")
    if os.path.exists(fz_path):
        fz = json.load(open(fz_path, encoding="utf-8"))
        win, cmp_ids = fz["csps"], fz.get("compare_ids", [])
    else:
        allwin = counts(None, WIN_FROM, WIN_TO)
        win = {c: allwin.get(c, {"sent": 0, "answered": 0}) for c in ids}
        lo, hi = COMPARE_RATE
        cmp_ids = sorted(c for c, v in allwin.items() if c not in ids and c != TEST_ID and v["sent"] >= COMPARE_MIN_SENT
                         and lo <= v["answered"] / v["sent"] <= hi)
        for c in cmp_ids:
            win[c] = allwin[c]
        if now >= FREEZE_AT:
            json.dump({"frozen_at": now.strftime("%Y-%m-%d %H:%M"), "csps": win, "compare_ids": cmp_ids},
                      open(fz_path, "w", encoding="utf-8"), indent=1, sort_keys=True)
            print("froze window numbers at", now.strftime("%Y-%m-%d %H:%M"), "· compare group", len(cmp_ids))
    if "rates" not in fz if os.path.exists(fz_path) else False:
        fz["rates"] = rates(",".join("'%s'" % c for c in ids))
        json.dump(fz, open(fz_path, "w", encoding="utf-8"), indent=1, sort_keys=True)
        print("froze payout rates:", sorted(set(fz["rates"].values())))
    pay = fz.get("rates", {}) if os.path.exists(fz_path) else {}
    cohort = cohort + [{"csp_id": c, "group": "compare"} for c in cmp_ids if c not in ids]
    id_list = ",".join("'%s'" % r["csp_id"] for r in cohort)
    wait = waiting(id_list, now)
    post_end = now - timedelta(hours=24)
    post = counts(id_list, LAUNCH, post_end) if post_end > LAUNCH else {}
    ans = answers()

    page = {}
    for r in cohort:
        c = r["csp_id"]
        if r["group"] != "shown":
            continue
        w = win.get(c, {"sent": 0, "answered": 0})
        if w["sent"] - w["answered"] <= 0:       # nothing unanswered: point 1 would be false, so no page
            continue
        if c in ans:                             # answered already (app or call): never show the page again
            continue
        page[c] = {"sent": w["sent"], "no_answer": w["sent"] - w["answered"], "waiting": wait.get(c, 0),
                   "rate": pay.get(c, DEFAULT_RATE)}
    page[TEST_ID] = dict(TEST_NUMBERS)
    data = {"updated_at": now.strftime("%Y-%m-%d %H:%M"), "frozen": os.path.exists(fz_path),
            "window": {"from": WIN_FROM.strftime("%Y-%m-%d"), "to": (WIN_TO - timedelta(days=1)).strftime("%Y-%m-%d")},
            "csps": page}
    json.dump(data, open(os.path.join(HERE, "data.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    snapshot_rows()

    cols = ["csp_id", "group", "win_sent", "win_answered", "win_no_answer", "win_rate", "waiting",
            "post_sent", "post_answered", "post_no_answer", "post_rate", "checkin_answered", "checkin_source",
            "checkin_at", "updated_at"]
    with open(os.path.join(HERE, "status.csv"), "w", newline="", encoding="utf-8") as f:
        wr = csv.writer(f)
        wr.writerow(cols)
        for r in cohort:
            c = r["csp_id"]
            w, p, a = win.get(c, {"sent": 0, "answered": 0}), post.get(c, {"sent": 0, "answered": 0}), ans.get(c)
            wr.writerow([c, r["group"], w["sent"], w["answered"], w["sent"] - w["answered"], rate(w["answered"], w["sent"]),
                         wait.get(c, 0), p["sent"], p["answered"], p["sent"] - p["answered"], rate(p["answered"], p["sent"]),
                         "yes" if a else "no", a["source"] if a else "", a["answered_at"] if a else "", data["updated_at"]])
    tot = sum(v["sent"] for v in win.values()), sum(v["sent"] - v["answered"] for v in win.values())
    print("data.json · %d shown CSPs · window sent %d, no answer %d (all groups) · compare %d · answers %d"
          % (len(page) - 1, tot[0], tot[1], len(cmp_ids), len(ans)))


if __name__ == "__main__":
    main()
