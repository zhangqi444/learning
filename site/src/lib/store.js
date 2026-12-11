/* Persistence: localStorage first, mirrored to a JSON file in the user's own
 * Google Drive once they authorize the site (scope: drive.file — the app can
 * only see files it created, inside the folder it created). */
import { useSyncExternalStore } from "react"

const KEY = "isee.v1"          // the project was renamed "learning"; this key stays, her data lives under it
const FOLDER = "Sheila ISEE Practice"   // the default; she can rename it — see setFolder()
const FILE = "progress.json"
const CLIENT_ID = (typeof window !== "undefined" && window.__OAUTH_CLIENT_ID__) || ""
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file"
const SCOPE = DRIVE_SCOPE + " openid email profile"
export const DRIVE_ENABLED = typeof window !== "undefined" && !!window.__ENABLE_DRIVE__

function lsLoad() { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch { return {} } }
function lsSave(s, draftOnly) { if (!draftOnly) rev++; try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* private mode etc. */ } }

/** Timestamp of an `at` value that may be an ISO string, a number, or missing. */
export function ts(v) {
  if (typeof v === "number") return v
  /* The same few thousand answer times are parsed over and over: the Score page reads readiness
     once for every plan week of its trend line, and each pass walks her whole record. Parsing was
     the largest single cost on that page, so a parsed time is kept; the cap only stops a session
     left open for days from holding every string it ever saw. */
  const k = v || ""
  let n = TS.get(k)
  if (n === undefined) { n = Date.parse(k); if (isNaN(n)) n = 0; if (TS.size > 50000) TS.clear(); TS.set(k, n) }
  return n
}
const TS = new Map()

const listeners = new Set()
let version = 0
/* Every change to her record bumps `rev`: the ones that are announced (emit) and the few that are
 * only saved (lsSave). A draft does not: it is this device's half-finished sitting, which nothing
 * cached reads. `memo` keys on it, so a cached reading can never outlive the record it was
 * read from. Kept apart from `version`, which is what React re-renders on. */
let rev = 0
function emit(draftOnly) { version++; if (!draftOnly) rev++; listeners.forEach((f) => f()) }

/** A reading of her record, worked out once per change to it.
 *
 *  The site was lagging (the owner, 11 December 2026: "the website is a little bit lagging?"), and
 *  a CPU profile said why. Every answer tapped in a set saves a draft, every save re-renders the
 *  whole app, and every render had the sidebar walk every answer she has ever given, to count
 *  active days for the streak and the badges, and had the Score page do it again for each plan
 *  week of its trend line. With some sixteen hundred answered questions on record that was most
 *  of a 250 ms tap and over two seconds of Score page, on a CPU slowed to a tablet's.
 *
 *  None of those numbers can change unless the record does, so each is kept until it does (`rev`,
 *  above, or `Store.s` itself being replaced), and for no longer than a minute, because some read
 *  the clock too: what is due now, which day is today. Arguments are part of the key. Callers
 *  must treat what comes back as read-only: it is shared with the next caller. */
export function memo(fn) {
  let atRev = -1, atS = null, atMin = -1, cache = new Map()
  return function (...args) {
    const min = Math.floor(Date.now() / 60000)
    if (atRev !== rev || atS !== Store.s || atMin !== min) { atRev = rev; atS = Store.s; atMin = min; cache = new Map() }
    const k = args.length ? JSON.stringify(args) : ""
    if (cache.has(k)) return cache.get(k)
    const v = fn.apply(this, args)
    cache.set(k, v)
    return v
  }
}

export const Store = {
  s: null,
  token: null, tokenExp: 0, folderId: null, fileId: null, pushTimer: null, tc: null,
  waiter: null, pending: null, name: null, picture: null,
  dirty: false, flushing: false, reconnectNeeded: false, booting: false,
  status: "local",          // local | connecting | syncing | live | expired | error | unavailable
  email: null,
  lastSync: null,

  init() {
    this.s = lsLoad()
    this.s.results = this.s.results || {}
    for (const k of ["precision", "essays", "mocks", "checklists", "items", "mixed", "badges", "rewards", "books", "reviews", "reviewsSeen", "base", "drafts", "zh"]) if (!this.s[k] || typeof this.s[k] !== "object") this.s[k] = {}
    /* A draft is an offer to carry on, and after a fortnight it is not one any
     * more — the questions have moved on, the mixed set it belonged to was built
     * for a day three weeks ago. Dropped here rather than left to accumulate,
     * because an unfinished set she has forgotten is clutter and a resume button
     * for it is a lie about where she is. */
    for (const k of Object.keys(this.s.drafts)) {
      const d = this.s.drafts[k]
      if (!d || typeof d !== "object" || !Array.isArray(d.picks) || Date.now() - ts(d.at) > 14 * 864e5) delete this.s.drafts[k]
    }
    // The first (vanilla) site stored `at` as Date.now(); everything since uses ISO strings.
    for (const k of Object.keys(this.s.results)) {
      const r = this.s.results[k]
      if (!r || typeof r !== "object") { delete this.s.results[k]; continue }
      if (typeof r.at === "number") r.at = new Date(r.at).toISOString()
      else if (r.at != null && typeof r.at !== "string") r.at = ""
      if (!Array.isArray(r.wrong)) r.wrong = []
    }
    // Resume a Drive session that is still inside its one-hour token window.
    const d = this.s.drive
    if (d && d.token) { this.token = d.token; this.tokenExp = d.exp || 0; this.email = d.email || null; this.name = d.name || null; this.picture = d.picture || null; this.folderId = d.folderId || null; this.fileId = d.fileId || null }
    else if (this.s.driveOptIn && DRIVE_ENABLED) this.status = "expired"
    return this.s
  },
  /** True once Google has said who this is. The app is gated on it. */
  signedIn() { return !DRIVE_ENABLED || this.valid() },
  /** Called once at boot. A live token resumes straight away; a stale one is
   *  refreshed silently, the way zhangqi444/volunteer does it, so a returning
   *  visit does not have to be a sign-in. Only when that fails is the gate shown. */
  resume() {
    if (!DRIVE_ENABLED || !this.s.driveGranted) return
    if (this.valid()) { this.afterAuth(); return }
    this.booting = true; emit()
    this.ensureToken()
      .then(() => this.afterAuth())
      .catch(() => this.setStatus("expired"))
      .finally(() => { this.booting = false; emit() })
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  snapshot() { return version },
  setStatus(v) { this.status = v; emit() },

  /* One-time migration of results Sheila entered in the Google Sheets. */
  applySeed(seed) {
    if (!seed || !seed.results) return 0
    if ((this.s.seedApplied || 0) >= seed.version) return 0
    let added = 0
    const prev = this.s.seedApplied || 0
    for (const k of Object.keys(seed.results)) {
      const cur = this.s.results[k], inc = seed.results[k]
      // Add what is missing; when the seed itself was revised, also replace an
      // entry that is still the untouched migrated one (same timestamp), never
      // a set she has since redone on the site.
      if (!cur || (prev && cur.at === inc.at)) { this.s.results[k] = inc; added++ }
    }
    // Drop migrated entries the revised seed no longer has (set count changed).
    if (prev) for (const k of Object.keys(this.s.results)) {
      const r = this.s.results[k]
      if (!seed.results[k] && seed.migrated_at && r.at === seed.migrated_at) delete this.s.results[k]
    }
    if (seed.precision) for (const wk of Object.keys(seed.precision)) {
      const cur = this.s.precision[wk], inc = seed.precision[wk]
      if (!cur || !Object.keys(cur.words || {}).length || cur.at === inc.at) { this.s.precision[wk] = JSON.parse(JSON.stringify(inc)); added++ }
    }
    this.s.seedApplied = seed.version
    lsSave(this.s)
    return added
  },
  /* Generic per-slice writers: precision[wk], essays[wk], mocks[form]; all stamp `at` and sync. */
  setSlice(slice, key, fn) {
    const cur = this.s[slice][key] || {}
    const next = fn(cur) || cur
    next.at = new Date().toISOString()
    this.s[slice][key] = next
    lsSave(this.s); emit(); this.schedulePush()
  },
  /** Write several keys of a slice at once (one save, one sync). `stamp:false` keeps
   *  the records' own `at` — used by the backfill so older migrated records never
   *  outrank a copy another device has since enriched. */
  setMany(slice, map, { stamp = true } = {}) {
    if (!this.s[slice]) this.s[slice] = {}
    const now = new Date().toISOString()
    for (const k of Object.keys(map)) { const v = map[k]; if (stamp || !v.at) v.at = now; this.s[slice][k] = v }
    lsSave(this.s); emit(); this.schedulePush()
  },
  /** Remove keys from a slice. The only caller is the repair in `backfill` that
   *  moves a learning record to the id everything else reads: the attempts are
   *  written under the new key FIRST, so nothing she did is lost, and a stale
   *  copy another device pushes back is folded in and removed again next load. */
  dropMany(slice, keys) {
    const s = this.s[slice]
    if (!s) return 0
    let n = 0
    for (const k of keys) if (k in s) { delete s[k]; n++ }
    if (n) { lsSave(this.s); emit(); this.schedulePush() }
    return n
  },
  setPref(k, v) { this.s[k] = v; lsSave(this.s); emit(); this.schedulePush() },
  recordSet(setId, res) {
    this.s.results[setId] = res
    lsSave(this.s); emit(); this.schedulePush()
  },
  /* ---------- an unfinished set ----------
   *
   *  Every run kept its answers in React state and wrote nothing until the last
   *  question, so a set put down halfway — a tab closed, a Back tap, a phone
   *  locking itself — came back empty. Nine answers and twenty minutes, gone,
   *  with no error and nothing in the record to say it had ever been started.
   *  That is the one thing this codebase is not allowed to do: her answers are
   *  the input, and the input is sacred.
   *
   *  Drafts are deliberately NOT in `body()`, so they never reach Drive. A
   *  finished set is a fact and syncs; a half-finished one is a device holding a
   *  pen, and an additive merge has no way to express "this draft was finished
   *  elsewhere, throw it away" — the old copy would come back and offer to
   *  resume a set she had already handed in. So the phone resumes what the phone
   *  started, and the moment a set is finished the real record syncs as it
   *  always has. */
  saveDraft(key, d) {
    if (!key) return
    if (!this.s.drafts) this.s.drafts = {}
    this.s.drafts[key] = { ...d, at: new Date().toISOString() }
    // A draft is saved on every answer tapped, and no cached reading looks at drafts, so this
    // re-renders without throwing the cache away (memo, above).
    lsSave(this.s, true); emit(true)
  },
  draft(key) { return (key && this.s.drafts && this.s.drafts[key]) || null },
  /** How many answers are waiting in an unfinished run, for the pages that offer
   *  to carry it on. 0 when there is no draft, so callers can just ask. */
  draftAnswered(key) { const d = this.draft(key); return (d && d.answered) || 0 },
  dropDraft(key) {
    if (!key || !this.s.drafts || !(key in this.s.drafts)) return
    delete this.s.drafts[key]
    lsSave(this.s, true); emit(true)
  },
  clearWrong(fn) {          // fn(setId, result) -> new wrong[]
    for (const k of Object.keys(this.s.results)) {
      const r = this.s.results[k]
      r.wrong = fn(k, r)
    }
    lsSave(this.s); emit(); this.schedulePush()
  },
  setTheme(t) { this.s.theme = t; lsSave(this.s); emit() },
  dark: false,
  setDark(d) { if (this.dark !== d) { this.dark = d; emit() } },
  setDriveOptIn(v) { this.s.driveOptIn = v; lsSave(this.s) },

  /* ---- Google Drive ----
   * Auth follows the pattern in zhangqi444/volunteer (js/drive.js): one token
   * client, a waiter promise per request, and a SILENT refresh before any call
   * whose token has gone stale — so the one-hour expiry never reaches the user.
   * The interactive grant still needs a click; browsers block popups without one. */
  client() {
    if (this.tc) return this.tc
    if (!DRIVE_ENABLED || !window.google || !google.accounts || !google.accounts.oauth2) return null
    this.tc = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      callback: (resp) => {
        const w = this.waiter; this.waiter = null
        if (!resp || !resp.access_token) {
          const msg = resp && resp.error ? `Google said: ${resp.error_description || resp.error}` : "Sign-in was cancelled."
          this.lastError = msg
          return w ? w.reject(new Error(msg)) : null
        }
        // A user can untick the Drive permission on the consent screen; catch it here
        // rather than failing later with a confusing 403.
        if (google.accounts.oauth2.hasGrantedAllScopes && !google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
          this.lastError = "Google Drive access was not granted, so nothing can be saved there."
          return w ? w.reject(new Error(this.lastError)) : null
        }
        this.token = resp.access_token
        this.tokenExp = Date.now() + (resp.expires_in || 3600) * 1000 - 60000
        this.s.driveGranted = true
        this.saveSession()
        if (w) w.resolve(this.token)
      },
      error_callback: (err) => {
        const w = this.waiter; this.waiter = null
        console.warn("oauth", err)
        this.lastError = err && err.type === "popup_failed_to_open"
          ? "Your browser blocked the sign-in window. Allow pop-ups for this site and try again."
          : err && err.type === "popup_closed" ? "The sign-in window was closed before finishing."
          : (err && (err.message || err.type)) || "Sign-in failed."
        if (w) w.reject(new Error(this.lastError))
      },
    })
    return this.tc
  },
  /** One in-flight token request at a time. `prompt` is "" for a silent refresh. */
  requestToken(prompt) {
    const tc = this.client()
    if (!tc) { this.setStatus("unavailable"); return Promise.reject(new Error("Google Sign-In is not available here.")) }
    if (this.waiter) return this.pending
    this.pending = new Promise((resolve, reject) => { this.waiter = { resolve, reject } })
    const req = {}
    if (prompt !== undefined) req.prompt = prompt
    if (this.email) req.hint = this.email
    try { tc.requestAccessToken(req) } catch (e) { this.waiter = null; return Promise.reject(e) }
    return this.pending
  },
  /** A usable token, refreshed silently when it has aged out. */
  ensureToken() {
    if (this.valid()) return Promise.resolve(this.token)
    if (!this.s.driveGranted) return Promise.reject(new Error("Not connected to Google Drive."))
    this.token = null
    return this.requestToken("").catch((e) => {
      // Silent refresh needs a real click sometimes (session gone, popup blocked).
      this.setStatus("expired")
      throw e
    })
  },
  /** Interactive sign-in. Must be called from a click. */
  signIn() {
    this.setDriveOptIn(true)
    this.setStatus("connecting")
    this.reconnectNeeded = false
    return this.requestToken(this.s.driveGranted ? "" : "consent")
      .then(() => this.afterAuth())
      .catch((e) => {
        this.setStatus(this.s.driveGranted ? "expired" : "local")
        throw e
      })
  },
  saveSession() {
    this.s.drive = { token: this.token, exp: this.tokenExp, email: this.email, name: this.name, picture: this.picture, folderId: this.folderId, fileId: this.fileId }
    lsSave(this.s)
  },
  /** Where her progress actually lives, as a link anyone can open. Null until the
   *  first sync has resolved the folder (or restored it from the saved session). */
  /** The folder this device saves into. A local preference, deliberately not part
   *  of the Drive payload: it describes where a device puts the file, and syncing
   *  it would let one device silently move another device's folder. */
  folderName() { return (this.s && this.s.driveFolder) || FOLDER },
  driveUrl() { return this.folderId ? `https://drive.google.com/drive/folders/${this.folderId}` : null },
  /** The record itself, openable in Drive. Knowing the folder is not the same as
   *  being able to put your hands on the file, and the file is the thing she
   *  would want to download, copy or send to somebody. */
  fileUrl() { return this.fileId ? `https://drive.google.com/file/d/${this.fileId}/view` : null },
  /** Save somewhere else, and take the record with you.
   *
   *  The file is MOVED rather than left behind and re-created. Creating a fresh
   *  progress.json in the new folder would leave the only copy of her work in a
   *  folder the app has stopped looking at, and the next load would merge an
   *  empty remote over a full local — the shape of every data-loss story in this
   *  file. Drive changes a parent in one call, so the record is never in two
   *  places and never in none.
   *
   *  The scope is drive.file: the app can only see what it made. So this renames
   *  or creates a folder of its own, and cannot pick an existing folder from her
   *  Drive — saying so plainly on the page is better than a picker that only
   *  appears to work. */
  setFolder(name) {
    const want = String(name || "").trim().slice(0, 80)
    if (!want || want === this.folderName()) return Promise.resolve(false)
    const from = this.folderId
    this.s.driveFolder = want
    lsSave(this.s)
    this.folderId = null
    this.setStatus("syncing")
    return this.ensureToken()
      .then(() => this.ensureFolder())
      .then(() => {
        if (!this.fileId || !this.folderId || this.folderId === from) return null
        const q = `addParents=${this.folderId}${from ? `&removeParents=${from}` : ""}&fields=id,parents`
        return this.api(`https://www.googleapis.com/drive/v3/files/${this.fileId}?${q}`, { method: "PATCH" })
      })
      .then(() => this.pull())
      .then(() => { this.lastSync = new Date(); this.setStatus("live"); emit(); return true })
      .catch((e) => { this.lastError = String((e && e.message) || e); this.setStatus("error"); emit(); throw e })
  },
  signOut() {
    const t = this.token
    this.token = null; this.tokenExp = 0; this.folderId = null; this.fileId = null
    this.email = null; this.name = null; this.picture = null
    delete this.s.drive; delete this.s.driveGranted
    this.setDriveOptIn(false); this.setStatus("local")
    if (t && window.google && google.accounts && google.accounts.oauth2) { try { google.accounts.oauth2.revoke(t) } catch { /* ignore */ } }
  },
  valid() { return this.token && Date.now() < this.tokenExp },
  /** Every Drive call goes through here: fresh token first, one retry on a 401. */
  api(url, opts = {}, retry = true) {
    return this.ensureToken().then((tok) =>
      fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + tok } }).then((r) => {
        if (r.status === 401 && retry) { this.token = null; this.tokenExp = 0; return this.api(url, opts, false) }
        if (!r.ok) throw new Error("Drive " + r.status + " " + url.split("?")[0])
        return r
      })
    )
  },
  afterAuth() {
    this.setStatus("syncing")
    if (!this.s.driveOptIn) this.setDriveOptIn(true)
    // returned, so signIn() resolves only once the first sync is actually done
    return this.api("https://www.googleapis.com/oauth2/v3/userinfo").then((r) => r.json())
      .then((u) => { if (u) { this.email = u.email || null; this.name = u.name || null; this.picture = u.picture || null } this.saveSession() }).catch(() => {})
      .then(() => this.ensureFolder())
      .then(() => this.pull())
      .then(() => { this.lastSync = new Date(); this.setStatus("live") })
      .catch((e) => {
        console.warn("drive sync failed", e)
        this.lastError = String(e.message || e)
        if (/Drive 401/.test(this.lastError)) { this.token = null; this.tokenExp = 0; delete this.s.drive; lsSave(this.s); this.setStatus("expired") }
        else this.setStatus("error")
      })
  },
  ensureFolder() {
    const name = this.folderName().replace(/'/g, "\\'")
    const q = encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and name='${name}' and trashed=false`)
    return this.api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`)
      .then((r) => r.json())
      .then((d) => {
        // Saved with the session so the "Open the Drive folder" link is there on the
        // next load, before the first sync has had time to resolve the id again.
        if (d.files && d.files.length) { this.folderId = d.files[0].id; this.saveSession(); return }
        return this.api("https://www.googleapis.com/drive/v3/files", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.folderName(), mimeType: "application/vnd.google-apps.folder" }),
        }).then((r) => r.json()).then((f) => { this.folderId = f.id; this.saveSession() })
      })
  },
  findFile() {
    const q = encodeURIComponent(`name='${FILE}' and '${this.folderId}' in parents and trashed=false`)
    return this.api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`)
      .then((r) => r.json())
      .then((d) => { this.fileId = d.files && d.files[0] ? d.files[0].id : null; return this.fileId })
  },
  /** Read the remote copy, merge it in, write the union back. Every save goes through
   *  here (not straight to push), so a review someone added to progress.json from
   *  outside, or work another device saved meanwhile, is never overwritten. */
  pull() {
    const found = this.fileId ? Promise.resolve(this.fileId) : this.findFile()
    return found.then((id) => {
      if (!id) return this.push()                       // nothing remote yet -> seed it from local
      return this.api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`)
        .then((r) => r.json())
        .then((remote) => { this.merge(remote); return this.push() })
    })
  },
  /** Ask what the other device has written, without this one having anything to say.
   *
   *  `pull()` is the only thing that reads Drive, and it ran from exactly two places:
   *  signing in, and `flush()` — which runs only when this device has an edit to push.
   *  So a tab left open on the laptop read the record once, at sign-in, and then showed
   *  that morning's work for the rest of the day however many sets were done on the iPad.
   *  "All the results from my other computer are not synced" is that, and it was never a
   *  merge bug or a lost save: the record was complete the whole time and nothing ever
   *  asked for it. It is the same shape as the two devices reporting 41 and 1 reviews due.
   *
   *  Asking is nearly free — Drive says when the file last changed in a few hundred
   *  bytes, so the half-megabyte body is fetched only when it is genuinely newer than
   *  what this device already merged. Deliberately never pushes: this is the device
   *  listening, and anything it has to say of its own goes through `flush()`. */
  look(force = false) {
    if (!DRIVE_ENABLED || !this.s.driveGranted || this.flushing || this.looking) return Promise.resolve(false)
    if (!force && this.lastLook && Date.now() - this.lastLook < 4000) return Promise.resolve(false)   // focus and visibilitychange arrive together
    this.looking = true
    this.lastLook = Date.now()
    const found = this.fileId ? Promise.resolve(this.fileId) : this.findFile()
    return found
      .then((id) => (id ? this.api(`https://www.googleapis.com/drive/v3/files/${id}?fields=modifiedTime`).then((r) => r.json()) : null))
      .then((meta) => {
        if (!meta) return false
        const stamp = meta.modifiedTime || ""
        // Nothing has happened elsewhere since the copy this device is already holding.
        if (!force && stamp && stamp === this.remoteStamp) return false
        return this.api(`https://www.googleapis.com/drive/v3/files/${this.fileId}?alt=media`)
          .then((r) => r.json())
          .then((remote) => { this.remoteStamp = stamp; this.merge(remote); return true })
      })
      .then((read) => {
        if (read) { this.lastSync = new Date(); if (!this.dirty) this.setStatus("live") }
        return read
      })
      .catch((e) => {
        this.lastError = String((e && e.message) || e)
        // Said out loud, because this is exactly the state a stale tab is in: the
        // session lapsed hours ago and the page has been showing her old work since.
        if (/Not connected|sign-in|popup|Drive 401/i.test(this.lastError)) { this.reconnectNeeded = true; this.setStatus("expired") }
        return false
      })
      .finally(() => { this.looking = false })
  },
  merge(remote) {
    if (!remote || !remote.results) return
    // keyed slices: last-write-wins per key by `at`. `reviews` are written outside the
    // app (see lib/reviews.js), so a remote copy this device has never seen must land.
    // `zh` is the Chinese lesson's own state — a homework note's read-aloud log and
    // dictation ratings — precision-shaped and keyed by note (docs/chinese.md § 5).
    for (const slice of ["precision", "essays", "mocks", "checklists", "mixed", "badges", "rewards", "reviews", "reviewsSeen", "base", "zh"]) {
      const rs = remote[slice] || {}, ls = this.s[slice]
      for (const k of Object.keys(rs)) {
        if (!rs[k] || typeof rs[k] !== "object") continue
        // A paper sat offline keeps its scores as a log of entries (pages/mock.jsx,
        // OfflineMock). Two devices that each typed one in would otherwise lose the
        // older one to last-write-wins; the log is unioned instead, so no entry is
        // ever dropped and the newest per section is what the page shows.
        // The rest of such a paper's record is merged by the part, not by the
        // record: its shape (`def`), its PDF (`file`) and its link each keep the
        // newer of the two copies by their own time, and the skill a parent gave a
        // miss (`tags`), her redone ticks (`redone`) and the marker's line on each
        // miss (`notes`) are merged question by question; the marker's lines on the
        // whole paper (`analysis`) keep the newer copy, as the link does.
        // Otherwise a PDF attached on the laptop would be lost to a tick
        // made on the iPad a minute later, because that record is "newer".
        if (slice === "mocks" && ls[k] && (rs[k].offline || ls[k].offline || (Array.isArray(rs[k].entries) && Array.isArray(ls[k].entries)))) {
          const L = ls[k], R = rs[k], newer = ts(R.at) > ts(L.at) ? R : L, byId = {}
          for (const e of [...(Array.isArray(L.entries) ? L.entries : []), ...(Array.isArray(R.entries) ? R.entries : [])]) if (e && e.id) byId[e.id] = e
          const later = (a, b) => (!a ? b : !b ? a : ts(b.at) > ts(a.at) ? b : a)
          const out = { ...newer, entries: Object.values(byId).sort((a, b) => ts(a.at) - ts(b.at)) }
          for (const f of ["def", "file", "link", "analysis"]) { const v = later(L[f], R[f]); if (v) out[f] = v }
          for (const f of ["tags", "redone", "sheets", "pages", "notes"]) {
            if (!L[f] && !R[f]) continue
            const o = { ...(L[f] || {}) }
            for (const q of Object.keys(R[f] || {})) o[q] = later(o[q], R[f][q])
            out[f] = o
          }
          ls[k] = out
          continue
        }
        // A lesson's workbook photos (lib/zhwork.js) are added a file at a time, often from a
        // phone while the laptop is open too: the files are merged one by one, and so are the
        // markings already applied, so neither device's photo or marking is lost to the other.
        if (slice === "zh" && k.startsWith("wbp:") && ls[k]) {
          const L = ls[k], R = rs[k], later = (a, b) => (!a ? b : !b ? a : ts(b.at) > ts(a.at) ? b : a)
          const files = { ...(L.files || {}) }
          for (const id of Object.keys(R.files || {})) files[id] = later(files[id], R.files[id])
          const newer = ts(R.at) > ts(L.at) ? R : L
          ls[k] = { ...newer, files, applied: { ...(L.applied || {}), ...(R.applied || {}) } }
          continue
        }
        // A school application essay (pages/apply.jsx) keeps a list of versions. The newer
        // copy's text is what she sees, the versions are unioned by id, and if the copy that
        // loses had text the winner does not, that text is kept as a version too: two devices
        // writing the same essay must never cost her a paragraph.
        if (slice === "essays" && k.startsWith("app:") && ls[k]) {
          const L = ls[k], R = rs[k], newer = ts(R.at) > ts(L.at) ? R : L, older = newer === R ? L : R
          const byId = {}
          for (const v of [...(L.versions || []), ...(R.versions || [])]) if (v && v.id) byId[v.id] = v
          const sameText = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {})
          const kept = Object.values(byId)
          const olderText = Object.values(older.answers || {}).some((t) => t && String(t).trim())
          if (olderText && !sameText(older.answers, newer.answers) && !kept.some((v) => sameText(v.answers, older.answers))) {
            kept.push({ id: "merge-" + ts(older.at).toString(36), at: older.at || new Date().toISOString(), label: "From your other device", auto: true, picks: [...(older.picks || [])], answers: { ...older.answers } })
          }
          kept.sort((a, b) => ts(a.at) - ts(b.at))
          ls[k] = { ...newer, versions: kept }
          continue
        }
        if (!ls[k] || ts(rs[k].at) > ts(ls[k].at)) ls[k] = rs[k]
      }
    }
    // A book is two append-only logs — the days she read and the words she kept — with a
    // few scalars on top. Last-write-wins on the whole record loses a reading day logged
    // on her other device, and once lost it is gone: nothing recomputes it. So the logs
    // are unioned, one session per day per book (lib/books.js) and one entry per word,
    // and only the scalars follow the newer copy.
    {
      const rs = remote.books || {}, ls = this.s.books
      for (const k of Object.keys(rs)) {
        const rr = rs[k], lr = ls[k]
        if (!rr || typeof rr !== "object") continue
        if (!lr) { ls[k] = rr; continue }
        const newer = ts(rr.at) > ts(lr.at) ? rr : lr, older = newer === rr ? lr : rr
        const byDay = {}
        for (const s of [...(older.sessions || []), ...(newer.sessions || [])]) if (s && s.on) byDay[s.on] = s
        const words = [], seenWord = {}
        for (const w of [...(older.words || []), ...(newer.words || [])]) {
          const key = String((w && w.w) || "").toLowerCase()
          if (key && !seenWord[key]) { seenWord[key] = 1; words.push(w) }
        }
        const sessions = Object.keys(byDay).sort().map((d) => byDay[d])
        ls[k] = { ...newer, sessions: sessions.slice(-400), words }
      }
    }
    // learning records: newer copy wins the schedule/tags, attempt history is the union
    {
      const rs = remote.items || {}, ls = this.s.items
      for (const k of Object.keys(rs)) {
        const rr = rs[k], lr = ls[k]
        if (!rr || typeof rr !== "object") continue
        if (!lr) { ls[k] = rr; continue }
        const newer = ts(rr.at) > ts(lr.at) ? rr : lr
        const seen = {}, hist = []
        // One attempt is its time, its context and, for a review's stand-in, the question
        // that asked it (`via`): recordAttempts stamps a whole batch with one time, so the
        // two stand-ins a review writes onto a miss share time and context, and a key of
        // those two alone kept the first and dropped the second on every sync.
        for (const h of [...(lr.hist || []), ...(rr.hist || [])]) { if (!h) continue; const key = (h.at || "") + "|" + (h.ctx || "") + "|" + (h.via || ""); if (!seen[key]) { seen[key] = 1; hist.push(h) } }
        hist.sort((a, b) => ts(a.at) - ts(b.at))
        ls[k] = { ...newer, hist: hist.slice(-40) }
      }
    }
    if (remote.testDate && !this.s.testDate) { this.s.testDate = remote.testDate; this.s.testFormat = remote.testFormat || this.s.testFormat }
    if (remote.pacing && this.s.pacing == null) this.s.pacing = true
    if (remote.booksSeeded) this.s.booksSeeded = true
    const local = this.s.results
    for (const k of Object.keys(remote.results)) {
      const rr = remote.results[k], lr = local[k]
      if (!rr || typeof rr !== "object") continue
      if (typeof rr.at === "number") rr.at = new Date(rr.at).toISOString()
      if (!Array.isArray(rr.wrong)) rr.wrong = []
      const lt = lr ? ts(lr.at) : -1, rt = ts(rr.at)
      if (!lr || rt > lt) local[k] = rr                    // last-write-wins by timestamp
      else if (rt === lt) local[k] = { ...rr, ...lr, picks: lr.picks || rr.picks }   // same attempt: keep the richer copy
    }
    lsSave(this.s); emit()
    if (this.afterMerge) this.afterMerge()
  },
  schedulePush() {
    if (!DRIVE_ENABLED || !this.s.driveGranted) return
    this.dirty = true
    // Every edit gets a number. A flush records which one it set out with, so on
    // the way back it can tell whether anything happened while it was away — see
    // the two bugs described in flush().
    this.edits = (this.edits || 0) + 1
    clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => this.flush(), 1200)
  },
  /** Write the pending state out. Keeps `dirty` set if it fails, so a later
   *  save, coming back online, or closing the tab tries again. */
  flush() {
    clearTimeout(this.pushTimer)
    if (!this.dirty) return Promise.resolve()
    // An edit made while a flush is in the air is not in that flush: `push()`
    // serialises `body()` when it runs, and that already happened. This used to
    // `return` here — and the `clearTimeout` above had *already consumed the
    // timer that brought us*, so nothing was left armed. The edit then sat in
    // localStorage until she happened to make another one, because `dirty` is
    // the only thing the online and visibilitychange handlers re-arm from.
    if (this.flushing) {
      this.pushTimer = setTimeout(() => this.flush(), 600)
      return Promise.resolve()
    }
    this.flushing = true
    const carried = this.edits || 0
    this.setStatus("syncing")
    // No folder yet means the session lapsed before it was set up: take the whole
    // path (token, folder, pull, push) so a save can still land.
    const run = this.folderId ? this.pull() : this.ensureToken().then(() => this.ensureFolder()).then(() => this.pull())
    return run
      .then(() => {
        this.lastSync = new Date()
        // Only what this flush actually carried is clean. Clearing `dirty`
        // unconditionally was the other half of the same bug: an edit made during
        // the upload is absent from what landed, and marking it saved stranded it
        // for good while the header said "Saved to Drive" — the one failure a
        // sync must never have, and the shape of the lost reading log.
        //
        // The test is deliberately conservative: an edit that arrived during the
        // *read* half of the round trip did get into `body()`, and this will send
        // it a second time. One redundant PATCH is the right price for never
        // dropping one. It cannot loop — the redundant push carries the same
        // number, so the next return finds nothing new and settles.
        if ((this.edits || 0) === carried) { this.dirty = false; this.setStatus("live") }
        else { this.setStatus("syncing"); clearTimeout(this.pushTimer); this.pushTimer = setTimeout(() => this.flush(), 400) }
      })
      .catch((e) => {
        this.lastError = String(e.message || e)
        const auth = /Not connected|sign-in|popup|Drive 401/i.test(this.lastError)
        // Only now is it worth interrupting her: a save actually could not happen.
        if (auth) this.reconnectNeeded = true
        this.setStatus(auth ? "expired" : "error")
      })
      .finally(() => { this.flushing = false })
  },
  /** The Drive payload. Schema 7: bump it, and update init/merge/push, when a slice is added.
   *  `drafts` is the one slice that is left out on purpose — see saveDraft(). */
  body() {
    return JSON.stringify({ schema: 7, savedAt: new Date().toISOString(), results: this.s.results,
      precision: this.s.precision, essays: this.s.essays, mocks: this.s.mocks, checklists: this.s.checklists, items: this.s.items, mixed: this.s.mixed,
      badges: this.s.badges, rewards: this.s.rewards, books: this.s.books, booksSeeded: !!this.s.booksSeeded,
      reviews: this.s.reviews, reviewsSeen: this.s.reviewsSeen, base: this.s.base, zh: this.s.zh,
      testDate: this.s.testDate || null, testFormat: this.s.testFormat || null, pacing: !!this.s.pacing })
  },
  push() {
    if (!this.folderId) return Promise.resolve()
    const body = this.body()
    if (this.fileId) {
      // The new modification time comes back with the write, so `look()` knows this
      // device is already holding what is up there and skips the download.
      return this.api(`https://www.googleapis.com/upload/drive/v3/files/${this.fileId}?uploadType=media&fields=modifiedTime`,
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body })
        .then((r) => r.json().catch(() => null))
        .then((f) => { this.remoteStamp = (f && f.modifiedTime) || null })
    }
    const meta = { name: FILE, mimeType: "application/json", parents: [this.folderId] }
    const boundary = "learningbnd" + Date.now()
    const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`
    return this.api("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
      { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body: multipart })
      .then((r) => r.json()).then((f) => { this.fileId = f.id })
  },
  /** A recording of her reading, as its own file in the same folder (lib/reading.js).
   *  Binary, so the multipart is built as a Blob rather than a string; the
   *  boundary name is what the test stub routes on. Resolves to the file id, or
   *  null when there is no Drive to put it in — the artifact, or signed out —
   *  in which case the transcript and the alignment are still kept. */
  uploadMedia(name, blob, mime) {
    if (!DRIVE_ENABLED || !this.folderId) return Promise.resolve(null)
    const meta = { name, mimeType: mime || blob.type || "application/octet-stream", parents: [this.folderId] }
    const boundary = "learningmedia" + Date.now()
    const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${meta.mimeType}\r\n\r\n`, blob, `\r\n--${boundary}--`])
    return this.api("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
      { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body })
      .then((r) => r.json()).then((f) => f.id || null).catch(() => null)
  },
  /** A file too big for one multipart request — Drive takes up to 5 MB that way,
   *  and a practice test's PDF is often more. Resumable: open a session with the
   *  metadata, then send the bytes to the address Drive hands back. Resolves to the
   *  file id, or null, so the caller can say so and offer a link instead. */
  uploadLarge(name, blob, mime) {
    if (!DRIVE_ENABLED || !this.folderId) return Promise.resolve(null)
    const type = mime || blob.type || "application/octet-stream"
    const meta = { name, mimeType: type, parents: [this.folderId] }
    return this.api("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id",
      { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(blob.size) }, body: JSON.stringify(meta) })
      .then((r) => r.headers.get("Location"))
      .then((loc) => (loc ? fetch(loc, { method: "PUT", headers: { "Content-Type": type }, body: blob }).then((r) => (r.ok ? r.json() : null)) : null))
      .then((f) => (f && f.id) || null).catch(() => null)
  },
  /** A file kept in Drive, as bytes, or null — a paper's PDF, to draw a question from. */
  mediaBytes(id) {
    if (!DRIVE_ENABLED || !id) return Promise.resolve(null)
    return this.api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
  },
  /** An object URL for a recording kept in Drive, or null. The caller revokes it. */
  mediaUrl(id) {
    if (!DRIVE_ENABLED || !id) return Promise.resolve(null)
    return this.api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`).then((r) => r.blob()).then((b) => URL.createObjectURL(b)).catch(() => null)
  },
}

if (typeof window !== "undefined") {
  // Come back online with something unsaved: try again. With nothing to say, listen
  // instead — the work that happened while this device was off is on Drive.
  addEventListener("online", () => { if (Store.dirty) Store.flush(); else Store.look() })
  // Switching app or closing the tab inside the debounce window used to fire a blind
  // keepalive PATCH — the one write that skipped the read-and-merge, so it could
  // overwrite a review or another device's work. Now the page going hidden runs the
  // ordinary flush at once (the page is still alive at that point, on iPad too), and
  // anything that still misses the window is pushed, merged, on the next open.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { if (Store.dirty) Store.flush(); return }
    // And coming back to it is the moment to find out what happened elsewhere while
    // she was away — which is almost always the answer to "why is this one behind?".
    Store.look()
  })
  addEventListener("focus", () => Store.look())
  // Two devices in use at once — her on the iPad, a parent on the laptop — should not
  // need a tab switch to agree. A minute apart, and only the few hundred bytes that say
  // whether anything changed unless something has.
  setInterval(() => { if (document.visibilityState === "visible") Store.look() }, 60000)
}

/** Re-render on any store change. Returns the store itself. */
export function useStore() {
  useSyncExternalStore((fn) => Store.subscribe(fn), () => Store.snapshot(), () => Store.snapshot())
  return Store
}
