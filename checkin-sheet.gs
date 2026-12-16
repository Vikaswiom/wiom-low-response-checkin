/**
 * Low-response CSP check-in — full-page tracking, the answers of record and ops' call answers. Built on the WIOM sheet tracker (one script, one spreadsheet, ONE TAB PER CREATIVE)
 *
 * Beacon from the HTML (references/sheet-tracker.js):
 *   ?flow=&event=&uid=&app=CSP|TECH&page=&screen=&lang=&oid=&x=&txt=&t=
 *   x = short structured extra (reason keys, answer); txt = free text the user typed
 *
 * THE OPEN-ID PARAMETER IS `oid`, NEVER `sid` — script.google.com reserves `sid`
 * and answers HTTP 400 before doGet runs (looks exactly like a permissions error).
 *
 * ADD A CREATIVE = add one entry to PAGES. Events are an allowlist per page:
 * an unknown page returns `bad-page`, an unknown event `bad-event`, so a typo
 * can't open a silent funnel. 'view' and 'screen' are sent automatically by the
 * tracker — keep them in every allowlist.
 *
 * SETUP
 *   1. New Google Sheet → Extensions → Apps Script → paste ALL of this → Save.
 *   2. Run `testWrite` once from the editor (grants auth, creates the tabs).
 *   3. Deploy → New deployment → Web app → Execute as: Me · Who has access: ANYONE.
 *      (wiom.in Workspace may block "Anyone" — then deploy from a personal Gmail.)
 *   4. Copy the /exec URL into SHEET_URL in the HTML.
 * REDEPLOY after any edit: Deploy → Manage deployments → ✏️ → Version: NEW VERSION.
 *   "New deployment" mints a DIFFERENT /exec URL and the live HTML keeps the old one.
 *
 * ?action=ping              → bound sheet, runs-as, tabs, can_write (does NOT log a row)
 * ?action=stats[&callback=] → per page / app / day counts, unique users; JSONP for dashboards
 */
var PAGES = {
  lowresp_checkin: { tab: 'CheckIn', events: { view: 1, screen: 1, cta_ask: 1, reason: 1, text_typed: 1, answer: 1, close: 1, left_without_action: 1, no_data: 1 } },
  csp_expansion: { tab: 'Expansion', events: { view: 1, screen: 1, yes: 1, not_now: 1, call: 1, close: 1, left_without_action: 1, no_data: 1 } }
};
/* ── Low-response check-in additions ─────────────────────────────────────────────
   CheckIn tab: one row per event from the CleverTap full page. The 'answer' row is the answer of record:
     extra = reason keys picked, comma-separated (out_of_area, cust_no_pickup, cust_price, short_staff, no_netbox, not_notified)
     text  = what he typed
   Calls tab: ops types one row per CSP reached by phone (non-openers by day 3):
     csp_id | called_at (YYYY-MM-DD HH:MM IST) | reasons (same keys, comma-separated) | what he said | called_by
   ?action=answers → CSV csp_id,answered_at,source,reasons (no typed text: this URL is public) — the LATEST app answer per CSP + every Calls row.
                     refresh.py reads it (secret ANSWERS_CSV_URL); the dashboard reads the tabs directly.
   ─────────────────────────────────────────────────────────────────────────────── */
var CALLS_TAB = 'Calls';
var STATUS_TAB = 'Status';
var STATUS_CSV = 'https://vikaswiom.github.io/wiom-low-response-checkin/status.csv';
var CALLS_HEADER = ['csp_id', 'called_at (YYYY-MM-DD HH:MM IST)', 'reasons (keys, comma-separated)', 'what he said', 'called_by'];
var REASON_KEYS = 'out_of_area, cust_no_pickup, cust_price, short_staff, no_netbox, not_notified';
function calls_(ss) {
  var sh = ss.getSheetByName(CALLS_TAB);
  if (!sh) {
    sh = ss.insertSheet(CALLS_TAB);
    sh.appendRow(CALLS_HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, CALLS_HEADER.length).setFontWeight('bold');
    sh.getRange('B:B').setNumberFormat('@');
    sh.getRange(1, 3).setNote('Use these keys: ' + REASON_KEYS);
  }
  return sh;
}
function ymd_(v, tz, fmt) {
  if (v && typeof v.getTime === 'function') return Utilities.formatDate(v, tz, fmt);
  return String(v || '').trim().replace(/^([0-9]):/, '0$1:');   /* sheet shows 0:21:42 */
}
function cell_(v) {
  return String(v == null ? '' : v).replace(/[\r\n,"]+/g, ' ').replace(/ +/g, ' ').trim();
}
function keys_(v) {
  var a = String(v == null ? '' : v).split(/[^a-z_]+/), out = [];
  for (var i = 0; i < a.length; i++) if (a[i]) out.push(a[i]);
  return out.join('|');
}
function csv_(rows) {
  var s = '';
  for (var i = 0; i < rows.length; i++) s += rows[i].join(',') + String.fromCharCode(10);
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.CSV);
}
function answers_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  var rows = [['csp_id', 'answered_at', 'source', 'reasons']], last = {}, order = [];
  var sh = ss.getSheetByName(PAGES.lowresp_checkin.tab);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 12).getDisplayValues();
    for (var i = 0; i < v.length; i++) {
      var uid = String(v[i][2] || '').trim().toLowerCase();
      if (String(v[i][4]) !== 'answer' || !uid || TEST_UIDS[uid]) continue;
      if (!last[uid]) order.push(uid);
      last[uid] = [uid, ymd_(v[i][0], tz, 'yyyy-MM-dd') + ' ' + ymd_(v[i][1], tz, 'HH:mm').substring(0, 5), 'app', keys_(v[i][10])];
    }
  }
  for (var k = 0; k < order.length; k++) rows.push(last[order[k]]);
  var c = calls_(ss);
  if (c.getLastRow() > 1) {
    var w = c.getRange(2, 1, c.getLastRow() - 1, 4).getValues();
    for (var j = 0; j < w.length; j++) {
      var id = String(w[j][0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!id || TEST_UIDS[id]) continue;
      rows.push([id, ymd_(w[j][1], tz, 'yyyy-MM-dd HH:mm').substring(0, 16), 'call', keys_(String(w[j][2]).toLowerCase())]);
    }
  }
  return csv_(rows);
}
/* ?action=rows&callback=fn : JSONP for the public dashboard. Events with no typed text and no test ids; Calls with csp_id, time, reason keys only. */
function rows_(cb, pg) {
  if (!PAGES.hasOwnProperty(pg)) pg = 'lowresp_checkin';
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tz = 'Asia/Kolkata', ev = [], calls = [];
  var sh = ss.getSheetByName(PAGES[pg].tab);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 11).getDisplayValues();
    for (var i = 0; i < v.length; i++) {
      var uid = String(v[i][2] || '').trim().toLowerCase();
      if (!uid || TEST_UIDS[uid]) continue;
      ev.push([ymd_(v[i][0], tz, 'yyyy-MM-dd') + ' ' + ymd_(v[i][1], tz, 'HH:mm:ss'), uid, String(v[i][4]), String(v[i][6]), String(v[i][8]), String(v[i][10]).substring(0, 200)]);
    }
  }
  var c = calls_(ss);
  if (pg === 'lowresp_checkin' && c.getLastRow() > 1) {
    var w = c.getRange(2, 1, c.getLastRow() - 1, 3).getValues();
    for (var j = 0; j < w.length; j++) {
      var id = String(w[j][0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!id || TEST_UIDS[id]) continue;
      calls.push([id, ymd_(w[j][1], ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm').substring(0, 16), keys_(String(w[j][2]).toLowerCase())]);
    }
  }
  var body = JSON.stringify({ at: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'), events: ev, calls: calls });
  if (!cb) return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
  return ContentService.createTextOutput(cb + '(' + body + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
}
/* ?action=raw&k=KEY : answers WITH typed text, for people who have the private dashboard link. KEY lives in Key.gs (never in the repo).
   Long digit runs are masked, so a phone number a CSP types is not shown. Read-only. */
function mask_(v) { return String(v == null ? '' : v).replace(/[0-9](?:[ -]?[0-9]){7,}/g, '[number hidden]'); }
function raw_(cb, k) {
  if (typeof RAW_KEY !== 'string' || RAW_KEY.length < 16 || k !== RAW_KEY) return out_(JSON.stringify({ ok: false, error: 'key' }), cb);
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tz = 'Asia/Kolkata', out = [], done = {}, draft = {};
  var sh = ss.getSheetByName(PAGES.lowresp_checkin.tab);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 12).getDisplayValues();
    for (var i = 0; i < v.length; i++) {
      var uid = String(v[i][2] || '').trim().toLowerCase(), ev = String(v[i][4]);
      if (!uid || TEST_UIDS[uid] || (ev !== 'answer' && ev !== 'text_typed')) continue;
      var at = ymd_(v[i][0], tz, 'yyyy-MM-dd') + ' ' + ymd_(v[i][1], tz, 'HH:mm:ss');
      if (ev === 'answer') { done[uid] = 1; out.push([at, uid, 'app', keys_(v[i][10]), mask_(v[i][11])]); }
      else if (v[i][11]) draft[uid] = [at, uid, 'not sent', '', mask_(v[i][11])];
    }
  }
  for (var d in draft) if (!done[d]) out.push(draft[d]);
  var c = calls_(ss);
  if (c.getLastRow() > 1) {
    var w = c.getRange(2, 1, c.getLastRow() - 1, 4).getDisplayValues();
    for (var j = 0; j < w.length; j++) {
      var id = String(w[j][0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (id && !TEST_UIDS[id]) out.push([w[j][1].substring(0, 16), id, 'call', keys_(w[j][2].toLowerCase()), mask_(w[j][3])]);
    }
  }
  return out_(JSON.stringify({ ok: true, at: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'), answers: out }), cb);
}
var HEADER = ['date', 'time (IST)', 'uid', 'app', 'event', 'page', 'screen', 'lang', 'open_id', 't', 'extra', 'text'];
var TEST_UIDS = { a0a0b1: 1, unknown: 1 };   /* excluded from unique counts in stats */

function out_(body, cb) {
  if (cb) return ContentService.createTextOutput(cb + '(' + body + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
function tab_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold');
  }
  return sh;
}

function doGet(e) {
 try {
  var p = (e && e.parameter) || {};
  var action = String(p.action || '');
  var cb = p.callback ? String(p.callback).replace(/[^\w.$]/g, '') : '';

  if (action === 'answers') return answers_();
  if (action === 'raw') return raw_(cb, String(p.k || ''));
  if (action === 'rows') return rows_(cb, String(p.page || '').toLowerCase());

  if (action === 'ping') {
    var o = { ok: true, pages: {} }, k;
    for (k in PAGES) if (PAGES.hasOwnProperty(k)) o.pages[k] = PAGES[k].tab;
    try {
      var s0 = SpreadsheetApp.getActiveSpreadsheet();
      o.bound_to = s0.getName(); o.tabs = [];
      var all = s0.getSheets();
      for (var z = 0; z < all.length; z++) o.tabs.push(all[z].getName());
    } catch (e0) { o.ok = false; o.read_error = String(e0 && e0.message || e0); }
    try { o.runs_as = Session.getEffectiveUser().getEmail(); } catch (e1) { o.runs_as = 'unknown'; }
    try { tab_(SpreadsheetApp.getActiveSpreadsheet(), '_ping').getRange(2, 1).setValue(new Date()); o.can_write = true; }
    catch (e2) { o.can_write = false; o.write_error = String(e2 && e2.message || e2); }
    return out_(JSON.stringify(o), cb);
  }

  if (action === 'stats') {
    var ss0 = SpreadsheetApp.getActiveSpreadsheet();
    var res = { updated: new Date().toISOString(), by_page: {} };
    for (var pg in PAGES) if (PAGES.hasOwnProperty(pg)) {
      var b = { rows: 0, events: {}, users_by_event: {}, users: 0, by_app: {}, by_day: {} };
      var seenU = {}, seenE = {}, seenD = {};
      var sh0 = ss0.getSheetByName(PAGES[pg].tab);
      if (sh0 && sh0.getLastRow() > 1) {
        var v = sh0.getRange(2, 1, sh0.getLastRow() - 1, 5).getValues();
        for (var i = 0; i < v.length; i++) {
          var d = v[i][0];
          var ds = (d && typeof d.getTime === 'function') ? Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd') : String(d);
          var id = String(v[i][2] || ''), ap = String(v[i][3] || 'CSP'), ev = String(v[i][4] || '');
          if (!ev) continue;
          b.rows++;
          b.events[ev] = (b.events[ev] || 0) + 1;
          if (!b.by_app[ap]) b.by_app[ap] = {};
          b.by_app[ap][ev] = (b.by_app[ap][ev] || 0) + 1;
          if (!b.by_day[ds]) b.by_day[ds] = {};
          if (!b.by_day[ds][ev]) b.by_day[ds][ev] = { events: 0, users: 0 };
          b.by_day[ds][ev].events++;
          if (!id || TEST_UIDS[id]) continue;
          if (!seenU[id]) { seenU[id] = 1; b.users++; }
          if (!seenE[ev + '|' + id]) { seenE[ev + '|' + id] = 1; b.users_by_event[ev] = (b.users_by_event[ev] || 0) + 1; }
          if (!seenD[ds + '|' + ev + '|' + id]) { seenD[ds + '|' + ev + '|' + id] = 1; b.by_day[ds][ev].users++; }
        }
      }
      res.by_page[pg] = b;
    }
    return out_(JSON.stringify(res), cb);
  }

  var page = String(p.page || '').trim().toLowerCase();
  if (!PAGES.hasOwnProperty(page)) return ContentService.createTextOutput('bad-page');
  var event = String(p.event || '').trim().toLowerCase();
  if (!PAGES[page].events.hasOwnProperty(event)) return ContentService.createTextOutput('bad-event');

  var uid = String(p.uid || p.cspId || p.csp_id || '').trim().substring(0, 80) || 'unknown';
  var app = String(p.app || 'CSP').trim().toUpperCase();
  if (app !== 'CSP' && app !== 'TECH') app = 'CSP';
  var screen = String(p.screen || '').trim().substring(0, 40);
  var oid = String(p.oid || p.sid || '').trim().substring(0, 40);
  var stamp = String(p.t || '').trim().substring(0, 20);
  var lang = String(p.lang || '').trim().substring(0, 8);
  var extra = String(p.x || '').trim().substring(0, 300);
  var text = String(p.txt || '').substring(0, 500);
  if (/^[=+@-]/.test(text)) text = "'" + text;   /* typed text never runs as a formula */
  if (/^[=+@-]/.test(extra)) extra = "'" + extra;

  var lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (eL) {}
  try {
    var sh = tab_(SpreadsheetApp.getActiveSpreadsheet(), PAGES[page].tab);
    /* replay guard: drop only an exact retried beacon (same oid+event+t), never a repeat view */
    if (oid && stamp && sh.getLastRow() > 1) {
      var n = Math.min(sh.getLastRow() - 1, 300);
      var tail = sh.getRange(sh.getLastRow() - n + 1, 5, n, 6).getValues(); /* event,page,screen,lang,oid,t */
      for (var j = tail.length - 1; j >= 0; j--) {
        if (String(tail[j][4]) === oid && String(tail[j][0]) === event && String(tail[j][5]) === stamp) {
          return ContentService.createTextOutput('ok-replay');
        }
      }
    }
    var now = new Date();
    sh.appendRow([
      Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd'),
      Utilities.formatDate(now, 'Asia/Kolkata', 'HH:mm:ss'),
      uid, app, event, page, screen, lang, oid, stamp, extra, text
    ]);
  } finally { try { lock.releaseLock(); } catch (eR) {} }
  return ContentService.createTextOutput('ok');

 } catch (err) {
  /* never fall through to Google's generic "unable to open the file" page */
  return ContentService.createTextOutput('err: ' + String((err && err.message) || err));
 }
}

/** Run from the editor: triggers the auth prompt, creates every tab, logs the real error if any. */
function testWrite() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Logger.log('bound to : %s', ss ? ss.getName() : 'NOTHING — script is not bound to a spreadsheet');
  try { Logger.log('runs as  : %s', Session.getEffectiveUser().getEmail()); } catch (e) {}
  for (var k in PAGES) if (PAGES.hasOwnProperty(k)) { tab_(ss, PAGES[k].tab); Logger.log('tab ok: %s', PAGES[k].tab); }
  calls_(ss); Logger.log('tab ok: %s', CALLS_TAB);
  var st = ss.getSheetByName(STATUS_TAB) || ss.insertSheet(STATUS_TAB);
  st.getRange(1, 1).setFormula('=IMPORTDATA("' + STATUS_CSV + '")');
  Logger.log('tab ok: %s (imports the hourly status.csv)', STATUS_TAB);
  Logger.log('WRITE OK');
}

/** Delete test rows: deleteRows_('CheckIn', 'a0a0b1') — run from the editor. */
function deleteRows_(tabName, uid) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return;
  var v = sh.getRange(2, 3, sh.getLastRow() - 1, 1).getValues();
  for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) === uid) sh.deleteRow(i + 2);
}
