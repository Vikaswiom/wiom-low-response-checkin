# Low-response CSP check-in (Delhi NCR, live 17 Dec 2026)

One-time CleverTap full page for 44 of 66 low-response CSPs (22 held back): bookings not answered in 2–16 Dec,
₹0 from them, "less new work if this continues", then one question (six reasons + text).

- `checkin.html` — the CleverTap custom-HTML in-app (paste into CleverTap). Reads its numbers from `data.json`.
- `refresh.py` + `.github/workflows/refresh.yml` — hourly: Metabase → `data.json` (shown CSPs: sent, no_answer, waiting)
  and `status.csv` (all 66: window vs after-launch answer rate, check-in answered). Window numbers freeze on 17 Dec 09:00
  into `frozen.json`.
- `checkin-sheet.gs` — Apps Script for the tracking sheet (CheckIn tab = every view/tap/answer, Calls tab = ops' phone
  answers, `?action=answers` CSV).
- `cohort.csv` — the 66 CSP ids and their group (shown / control). No names, phones or customer data anywhere here.
