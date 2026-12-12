/* Essay, precision review, mock exams and calendar — against dist/ under /learning/. */
const { chromium } = require('playwright');
const { stubGoogle, signIn } = require('./test_google.cjs');
const http = require('http'), fs = require('fs'), path = require('path');
const DIST = path.join(__dirname, 'dist');
// .mjs is pdf.js's worker (lib/pdf.js): a module worker served as anything but JavaScript is refused.
const MIME = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (!p.startsWith('/learning')) { res.writeHead(404); return res.end(); }
  p = p.slice('/learning'.length) || '/'; if (p === '/') p = '/index.html';
  const f = path.join(DIST, p); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
});
const exe = fs.existsSync('/opt/pw-browsers/chromium-1194/chrome-linux/chrome') ? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' : undefined;
let failures = 0; const check = (n, ok, x) => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (x ? '  ' + x : '')); if (!ok) failures++; };
const body = async (pg) => (await pg.textContent('body')).replace(/\s+/g, ' ');
/** Answer every question in the open runner with choice `pick`. After each Next it waits for the
 *  runner to actually move on (the counter changes or the score card appears) instead of sleeping,
 *  which is what made the old 30 ms loops stall on a loaded machine. */
async function runThrough(pg, pick, max = 60) {
  for (let k = 0; k < max; k++) {
    if (!(await pg.$('[data-testid=question]'))) break;
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click(`[data-testid=choice] >> nth=${pick}`);
    await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 10000 });
  }
}

/* At question one of a set, whatever state that set is already in.
 *
 * A set she has part-answered no longer reopens on the next question: it opens as the
 * list of what she answered, which is the whole point of that card. A check that wants
 * to walk the set from the start therefore has to say so — "try this set again" — rather
 * than assume the runner is what a set URL shows. */
async function fromTheTop(pg) {
  await pg.waitForSelector('[data-testid=question], [data-testid=score]', { timeout: 20000 });
  if (await pg.$('[data-testid=score]')) {
    await pg.click('[data-testid=retry]');
    await pg.waitForSelector('[data-testid=question]', { timeout: 20000 });
  }
}

/* Editing localStorage underneath a live page.
 *
 * The page holds the whole store in memory and writes it back on its own
 * schedule — a Drive pull, a merge, a debounced push — and every one of those
 * saves the WHOLE of localStorage from that in-memory copy. So an edit made the
 * moment the page happened to look idle is undone a second later, and the
 * reload that follows reads back the value the test thought it had replaced.
 *
 * That is not a flaky check. It is a check racing a writer it never waited for,
 * and this repo has now been bitten by it three times: the clobbered remote in
 * test_drive.cjs, the stale-draft check next door, and "a book she took off the
 * shelf stays off", which failed about one full run in three while passing
 * every time the suite was run on its own. Write, read back, and only carry on
 * once it has held — past the writer's own window, see setLs. */
async function setLs(pg, mutate, read, ms = 12000, arg) {
  // "Held" means held past the store's longest save debounce — 1200 ms in
  // lib/store.js — not read back once. A read that held at 400 ms could still
  // be overwritten by a flush the page had scheduled before the edit, and that
  // is exactly how "a book she took off the shelf stays off" went red on
  // 2 October: the flag read back true, the flush then saved the in-memory copy
  // without it, and the reload found the book seeded again. So each attempt
  // writes, then reads every 400 ms for 1600 ms, and only a value that held
  // the whole way counts; one that flipped back is written again.
  const HOLD = 1600;
  let last = null;
  for (let waited = 0; waited < ms; ) {
    await pg.evaluate(mutate, arg);
    for (let held = 0; held < HOLD; held += 400) {
      await pg.waitForTimeout(400); waited += 400;
      last = await pg.evaluate(read, arg);
      if (last !== true) break;
    }
    if (last === true) return true;
  }
  return last === true;
}

(async () => {
  await new Promise((r) => srv.listen(8143, r));
  const b = await chromium.launch({ executablePath: exe });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const drive = await stubGoogle(ctx);
  const pg = await ctx.newPage(); const errs = [];
  pg.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  /* Console errors too, not only uncaught ones. App.jsx wraps every screen in an
     ErrorBoundary whose componentDidCatch does `console.error(err)`, so a component that
     throws mid-render is caught, logged there, and never reaches `pageerror` — the page
     goes blank, this listener stays empty, and "no page errors" below reports green.
     That is exactly how `QuestionRow is not defined` got past a successful build and a
     suite that only noticed because a selector further down stopped matching: a missing
     import of a component is valid JavaScript until it is rendered. Blocked requests are
     the Google stub doing its job and are not errors. */
  pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push('CONSOLE ' + m.text().split('\n')[0].slice(0, 200)); });
  pg.on('dialog', (d) => d.accept());
  await pg.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' });
  await signIn(pg);   // the site is gated: get through the door first

  console.log('== sidebar + dashboard');
  const side = await pg.$$eval('[data-slot=sidebar-menu-button]', (n) => n.map((x) => x.textContent.trim()));
  check('sidebar has Essay / Mock exams / Calendar', ['Essay', 'Mock exams', 'Calendar'].every((t) => side.includes(t)), side.join(','));
  check('Essay sits with the subjects (after Reading Comprehension)', side.indexOf('Essay') === side.indexOf('Reading Comprehension') + 1);
  check('the ISEE subject and the reading log are told apart in the nav', side.indexOf('Reading Comprehension') >= 0 && side.indexOf('Reading') > side.indexOf('Reading Comprehension'), side.join(','));
  // The nav is grouped, and what is in which group is a design decision worth
  // holding: the world's two live together, and the Wordwood stays with the
  // practice because it produces the same evidence the word quiz does. Keyed on
  // group POSITION rather than on the labels, which are the world's nouns and
  // still Sheila's to rename.
  const groups = await pg.$$eval('[data-slot=sidebar-group]', (n) => n.map((g) => ({
    label: (g.querySelector('[data-slot=sidebar-group-label]') || {}).textContent || '',
    items: [...g.querySelectorAll('[data-slot=sidebar-menu-button]')].map((b) => b.textContent.trim()),
  })));
  const labelled = groups.filter((g) => g.label);
  check('the nav is grouped, not one long list', labelled.length >= 2, labelled.map((g) => g.label).join(' | '));
  const world = labelled[0];
  check("the world's own two sit together, away from the work", world.items.length === 2, world.label + ': ' + world.items.join(','));
  check('and the Wordwood is not among them — it is practice, and it counts',
    !world.items.some((t) => /wood/i.test(t)) && groups[0].items.some((t) => /wood/i.test(t)), groups[0].items.join(','));
  check('nothing calls it "Games", which would mean "the fun after the work"',
    !/game/i.test(await pg.textContent('[data-slot=sidebar]')), world.label);
  check('Essay sits in the Subjects card as its own row', /Essay/.test(await pg.textContent('[data-testid=subjects]')) && /0 of 9 weeks/.test(await pg.textContent('[data-testid=subjects]')));   // nine plan weeks since W9 was added on 15 November 2026
  /* Not "a mock is listed", which was only ever true on the days the suite
     happened to run. A mock is labelled as a seven-day window and has to stay in
     Coming up for the whole of it: it dropped out the morning after its window
     opened, which on 22 September meant the split diagnostic disappeared with
     Part A still to sit the next day. Computed from the bundle against today, so
     it holds on every date rather than on most of them. */
  /* On a pinned clock, the second day of the first mock's week, in a browser of its own. It read
     the real calendar, and once every mock was over (11 December 2026) there was no window open and
     no next one due, so it failed with nothing to say about the card. The date is the one the rule
     is about, chosen rather than hoped for — the remedy CLAUDE.md names for checks that read today. */
  const mockStart = (JSON.parse(fs.readFileSync(path.join(DIST, 'content/bundle.json'), 'utf8')).mocks || [])
    .map((m) => m.start).filter(Boolean).sort()[0];
  const mc = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const mDay = new Date(mockStart + 'T10:00:00'); mDay.setDate(mDay.getDate() + 1);
  await mc.clock.install({ time: mDay });
  await stubGoogle(mc);
  const mp = await mc.newPage();
  await mp.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' });
  await signIn(mp);
  await mp.waitForTimeout(800);
  const soon = await mp.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const txt = (document.body.textContent || '').replace(/\s+/g, ' ');
    return b.mocks.map((m) => {
      const e = new Date(m.start + 'T00:00:00'); e.setDate(e.getDate() + 6);
      const end = `${e.getFullYear()}-${String(e.getMonth() + 1).padStart(2, '0')}-${String(e.getDate()).padStart(2, '0')}`;
      return { name: m.name, open: m.start <= today && today <= end, over: end < today, listed: txt.includes(m.name) };
    });
  });
  /* Only the next few events fit on the card, so a mock in November being absent
     is the card working. The rule is about the one she is in the middle of, and
     about the next one up: neither may fall off. */
  const nextUp = soon.find((m) => !m.over);
  check('a mock whose week is open, and the next one due, are both on the dashboard',
    soon.filter((m) => m.open).every((m) => m.listed) && !!nextUp && nextUp.listed,
    soon.map((m) => `${m.name}:${m.over ? 'past' : m.open ? 'OPEN' : 'due'}:${m.listed ? 'listed' : 'MISSING'}`).join(' | '));
  await mc.close();
  // Her first Glim is derived from her own record — the first word she ever put
  // into her own words — so it is hers, not ours, and cannot be faked.
  const firstCat = await pg.$eval('[data-testid=first-glim]', (e) => e.dataset.word).catch(() => null);
  check('the first cat that ever came is drawn on the dashboard', !!firstCat, firstCat || 'none — no word met yet');
  check('and it is the earliest word in her own record, not a chosen one', await pg.evaluate((w) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const times = [];
    for (const wk of Object.keys(s.precision || {})) {
      for (const [word, r] of Object.entries((s.precision[wk] || {}).words || {})) {
        if (r && String(r.text || '').trim() && r.at) times.push([r.at, word]);
      }
    }
    times.sort();
    return !times.length || times[0][1] === w || times[0][0] === (times.find(([, x]) => x === w) || [])[0];
  }, firstCat), firstCat);

  console.log('== VR plays as the gate');
  // Render-only checks: these answer nothing, so they write no records and are
  // safe to run here rather than in the runs-last region at the bottom.
  await pg.evaluate(() => { location.hash = '#/run/vr/W2/0'; });
  await fromTheTop(pg);
  check('a Verbal Reasoning set is drawn as a gate', (await pg.$('[data-testid=gate]')) !== null && /Your spells/i.test(await body(pg)));
  check('the item itself is unchanged underneath', (await pg.$$('[data-testid=choice]')).length === 4);
  // The rehearsal must stay a rehearsal: on the day it counts the four choices
  // are plain words on white, so no cat is ever drawn on a choice row. The
  // Wordwood is the game and its controls wear faces; a practice set does not.
  check('the choices stay plain — no cat on a row she will meet undecorated on the day',
    (await pg.$$('[data-testid=choice] [data-testid=glim]')).length === 0);
  check('and nothing is at the gate before she answers', (await pg.$('[data-testid=gate] ~ [data-testid=glim]')) === null);
  await pg.evaluate(() => { location.hash = '#/run/ma/W2/0'; });
  await fromTheTop(pg);
  check('maths is left plain — the frame is not sprayed over everything', (await pg.$('[data-testid=gate]')) === null);
  // The cat reacts AROUND the question, never inside it. Maths, Quantitative and
  // Reading get their skill's own cat on the reveal — the same cat the Glimbook
  // holds — while the question and the four choices stay exactly as printed.
  check('nothing is drawn on a maths question or its choices',
    (await pg.$$('[data-testid=question] [data-testid=glim]')).length === 0 && (await pg.$$('[data-testid=choice] [data-testid=glim]')).length === 0);
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.waitForSelector('[data-testid=reveal]');
  const react = await pg.$eval('[data-testid=reveal] [data-testid=glim]', (e) => e.dataset.word).catch(() => null);
  check('but a cat turns up beside the answer, and it is the skill\'s own cat', !!react && /^ma:/.test(react), react || 'none');
  const skillOf = await pg.$$eval('[data-testid=glim]', (n) => n.map((e) => e.dataset.stage));
  check('and never drawn dimmer than Steady, so being right is never faint', skillOf.every((s) => ['Steady', 'Bright', 'Radiant'].includes(s)), skillOf.join(','));
  // The reveal cat used to be given a bounce when she was right and nothing at
  // all when she was wrong: one cat, one moment, two behaviours, chosen by her
  // answer. A ten-year-old does not read that as "correct" — she reads the cat
  // as pleased with her, and therefore reads the flat one as the cat not being
  // pleased, which is the reading docs/cats.md §2 exists to rule out. So the
  // entrance is now identical either way and lives inside the drawing, where it
  // cannot be made conditional by a caller; the Burst stays conditional, because
  // a burst is the app marking an answer and says nothing about the animal.
  const revealCat = await pg.$eval('[data-testid=reveal] [data-testid=glim]', (e) => ({
    own: getComputedStyle(e).animationName,
    walks: !!e.querySelector('[data-testid=glim-arrive]'),
  }));
  check('the cat on the reveal walks in, and does so the same way whether she was right or wrong',
    revealCat.walks && revealCat.own === 'none', `svg animation: ${revealCat.own}`);

  console.log('== precision review');
  await pg.evaluate(() => { location.hash = '#/s/vr/W1'; });
  await pg.waitForSelector('[data-testid=precision-row]');
  check('VR week card shows Session 1 row', /Session 1 · Precision review/.test(await body(pg)));
  await pg.click('[data-testid=precision-row]');
  await pg.waitForSelector('[data-testid=pword]');
  const cards = await pg.$$('[data-testid=pword]');
  check('20 word cards', cards.length === 20);
  const filled = await pg.$$eval('[data-testid=pword] textarea', (n) => n.filter((t) => t.value.trim()).length);
  check('her 19 Week-1 responses migrated', filled === 19, filled + ' filled');
  check('W1 shows as submitted (from the sheet)', /Submitted/.test(await body(pg)));
  const first = await pg.$eval('[data-testid=pword] textarea', (t) => t.value);
  check('first response is hers', /benign/.test(first), first.slice(0, 40));
  // This is where she MEETS the cat, so this is where it has to be drawn — and
  // it can never be brighter than her record for that word.
  const metCats = await pg.$$eval('[data-testid=pword] [data-testid=glim]', (n) => n.map((e) => e.dataset.word + ':' + e.dataset.stage));
  check('every word on the page wears its own face', metCats.length >= 20 && new Set(metCats.map((c) => c.split(':')[0])).size >= 20, metCats.slice(0, 2).join(' | '));
  check('a word she has written is out of the shadows', metCats.some((c) => !c.endsWith(':Unseen')), metCats.find((c) => !c.endsWith(':Unseen')) || 'all Unseen');
  await pg.click('[data-testid=pword] >> nth=0 >> [data-testid=reveal]');
  await pg.waitForSelector('[data-testid=meaning]');
  check('Check meaning reveals the Vocabulary Master entry', /harmless/.test(await pg.textContent('[data-testid=meaning]')));
  // W2: write one answer, rate it, persists after reload
  await pg.evaluate(() => { location.hash = '#/precision/W2'; });
  await pg.waitForSelector('[data-testid=pword]');
  check('W2 is a cluster week', /imply \/ infer/.test(await body(pg)));
  // A cluster is two words, so it is two cats — the same two the Wordwood will
  // call by name. One cat for "imply / infer" would mean the cat at the gate is
  // not the cat on the page.
  check('a cluster entry is drawn as two cats, one per name',
    (await pg.$$eval('[data-testid=pword] >> nth=0 >> [data-testid=glim]', (n) => n.map((e) => e.dataset.word))).join(',') === 'imply,infer');
  // W2 is untouched here, so it is the honest before/after for the arrival.
  const dark2 = await pg.$$eval('[data-testid=pword] [data-testid=glim]', (n) => n.map((e) => e.dataset.stage));
  check('a week she has not opened is all shadow', dark2.length > 20 && dark2.every((s) => s === 'Unseen'), [...new Set(dark2)].join(','));
  // The other half of the blink check below: nothing has happened yet, so nothing
  // is acknowledged. Without this the assertion after typing would pass against a
  // cat that blinks permanently at everything.
  check('and nobody has blinked at her yet, because nothing has happened',
    (await pg.$$('[data-testid=glim-blink]')).length === 0);
  // A cat that does not know you keeps its distance — world.md's first line about
  // them, and until now said only in opacity. `near` is the same mastery number
  // read a second way, so it has to move with the stage and not on its own.
  const nearBefore = Number(await pg.$eval('[data-testid=pword] >> nth=0 >> [data-testid=glim]', (e) => e.dataset.near));
  await pg.fill('[data-testid=pword] >> nth=0 >> textarea', 'imply is the speaker hinting; infer is the listener figuring it out');
  await pg.click('[data-testid=pword] >> nth=0 >> [data-testid=conf-3]');
  await pg.waitForTimeout(700);
  const lit = await pg.$$eval('[data-testid=pword] >> nth=0 >> [data-testid=glim]', (n) => n.map((e) => e.dataset.stage));
  check('writing a word in her own words brings its cat into the light', lit.every((s) => s !== 'Unseen'), lit.join(','));
  const nearAfter = Number(await pg.$eval('[data-testid=pword] >> nth=0 >> [data-testid=glim]', (e) => e.dataset.near));
  check('and it comes closer, which is the same fact said twice',
    nearAfter > nearBefore, `${nearBefore} → ${nearAfter}`);
  // A cat's slow blink is how it says it trusts you, so it is this app's way of
  // saying yes — and it has to fire on something that actually happened. The
  // moment is the word going from nothing to her own words, once, not on every
  // autosave: a cat blinking whenever she pauses typing is a tic.
  check('and the cat blinks at her — the acknowledgement, on a real event',
    (await pg.$$('[data-testid=pword] >> nth=0 >> [data-testid=glim-blink]')).length > 0);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=pword]');
  check('precision response + confidence persist', (await pg.$eval('[data-testid=pword] >> nth=0 >> textarea', (t) => t.value)).includes('speaker hinting') && /1\/20 written/.test(await body(pg)));
  check('submit disabled until every word is answered', await pg.$eval('[data-testid=submit-precision]', (b) => b.disabled));

  console.log('== essay');
  await pg.evaluate(() => { location.hash = '#/essay'; });
  await pg.waitForSelector('[data-testid=essay-open-W1]');
  check('9 essay weeks listed with prompts', (await pg.$$('[data-testid^=essay-open-]')).length === 9 && /small responsibility/.test(await body(pg)));
  await pg.click('[data-testid=essay-open-W2]');
  await pg.waitForSelector('[data-testid=essay-prompt]');
  // The page she writes on names the Reach it is telling. world.md gives the
  // weekly essay its reason rather than a name — meaning drains out of a place
  // when nobody tells its story, so a Reach is only truly hers once she has
  // written it down — and the index page said that while this one, the page she
  // is actually on, connected the essay to nothing at all.
  const told = await body(pg);
  check('the essay page names the Telling and the Reach it tells',
    /the Telling/.test(told) && /Reach 2/.test(told));
  // And keeps the plain word, because her father reads this page too.
  check('and still says plainly that it is an essay', /essay/i.test(told));
  check('W2 prompt shown', /changed your mind/.test(await pg.textContent('[data-testid=essay-prompt]')));
  await pg.fill('#W2-plan-focus', 'I will show that listening changed my mind about the science fair.');
  await pg.click('text=Draft · 20');
  await pg.fill('#W2-draft-opening', 'Last spring I was sure my volcano would win. Then my friend showed me her seed experiment and I started to listen.');
  await pg.fill('#W2-draft-middle', 'She had measured every plant for three weeks. I had only mixed baking soda and vinegar once. I realized that a real experiment needs careful data, so I changed my project.');
  await pg.fill('#W2-draft-ending', 'Now I understand that changing my mind is not losing; it is learning.');
  await pg.waitForTimeout(700);
  check('word count updates', /\d{2,} words/.test(await body(pg)));
  await pg.click('text=Revise · 5');
  await pg.waitForSelector('[data-testid=revise-tasks]');
  check('revise is three concrete jobs, not a self-rating', (await pg.$$('[data-testid^=revise-task-]')).length === 3);
  check('the judgement calls are put away for a grown-up', await pg.$eval('[data-testid=adult-checks]', (d) => !d.open) && /Sheila does not need to fill these in/.test(await body(pg)));
  await pg.fill('#W2-revise-learned', 'I learned that listening to someone else can change what I think.');
  await pg.fill('#W2-revise-splitBefore', 'She had measured every plant for three weeks and I had only mixed baking soda once and I realized a real experiment needs data so I changed my project.');
  await pg.fill('#W2-revise-splitAfter', 'She had measured every plant for three weeks. I had only mixed baking soda once. A real experiment needs data, so I changed my project.');
  await pg.waitForTimeout(700);
  await pg.click('[data-testid=adult-checks] >> summary');
  check('the rubric is still there underneath, with her ratings intact', (await pg.$$('[data-testid=adult-checks] [data-slot=card] , [data-testid=adult-checks] textarea')).length >= 1 && /Growth|Idea generation/.test(await body(pg)));
  await pg.waitForSelector('[data-testid=essay-complete]');
  await pg.click('[data-testid=essay-complete]');
  await pg.waitForSelector('text=Complete');
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=essay-prompt]');
  const completeBadge = /Complete/.test(await pg.textContent('[data-slot=card-action]'));
  await pg.click('text=Plan · 5'); await pg.waitForSelector('#W2-plan-focus');
  check('essay draft + completion persist', completeBadge && (await pg.$eval('#W2-plan-focus', (t) => t.value)).includes('listening'));
  await pg.click('text=Revise · 5'); await pg.waitForSelector('[data-testid=revise-tasks]');
  check('the revision work is kept too', (await pg.$eval('#W2-revise-learned', (t) => t.value)).includes('change what I think') && (await pg.$eval('#W2-revise-splitAfter', (t) => t.value)).includes('needs data'));
  // time log: typed by hand next to each phase timer, totalled in the header, kept
  const logMinutes = async (phase, tab, m) => { await pg.click(`text=${tab}`); await pg.click(`[data-testid=timer-log-${phase}]`); await pg.fill(`[data-testid=essay-time-${phase}]`, m); await pg.press(`[data-testid=essay-time-${phase}]`, 'Enter'); };
  await logMinutes('plan', 'Plan · 5', '6');
  await logMinutes('draft', 'Draft · 20', '19');
  await logMinutes('revise', 'Revise · 5', '4');
  await pg.waitForTimeout(200);
  check('time log totals the three phases against the 30-minute target', /29 of 30 min/.test(await pg.textContent('[data-testid=essay-time-total]')) && /4 min/.test(await pg.textContent('[data-testid=essay-time-revise-logged]')));
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=essay-time-total]');
  await pg.click('text=Draft · 20'); await pg.waitForSelector('[data-testid=essay-time-draft-logged]');
  check('time log persists', /19 min/.test(await pg.textContent('[data-testid=essay-time-draft-logged]')) && /29 of 30 min/.test(await pg.textContent('[data-testid=essay-time-total]')));
  await pg.click('text=Plan · 5'); await pg.click('[data-testid=timer-start-plan]');
  await pg.waitForTimeout(700); await pg.click('[data-testid=timer-stop-plan]');
  await pg.waitForTimeout(200);
  check('stopping a phase timer writes its minutes into the log', /1 min/.test(await pg.textContent('[data-testid=essay-time-plan-logged]')) && /24 of 30 min/.test(await pg.textContent('[data-testid=essay-time-total]')));
  // the first site version kept a free-text "time at draft stop"; it still counts
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.essays.W3 = { meta: { minutes: '18 min' }, at: new Date().toISOString() }; localStorage.setItem('isee.v1', JSON.stringify(s)); location.hash = '#/essay/W3'; });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=essay-time-total]');
  await pg.click('text=Draft · 20'); await pg.waitForSelector('[data-testid=essay-time-draft-logged]');
  check('the old free-text draft time still counts as draft minutes', /18 min/.test(await pg.textContent('[data-testid=essay-time-draft-logged]')) && /18 of 30 min/.test(await pg.textContent('[data-testid=essay-time-total]')));
  await pg.evaluate(() => { location.hash = '#/essay'; }); await pg.waitForSelector('[data-testid=essay-time-W2]');
  check('the week list shows the minutes logged', /24 min logged/.test(await pg.textContent('[data-testid=essay-time-W2]')) && /18 min logged/.test(await pg.textContent('[data-testid=essay-time-W3]')));
  await pg.click('[data-testid=essay-open-W2]'); await pg.waitForSelector('[data-testid=essay-prompt]');
  await pg.click('text=Guide');
  check('guide shows the eight lessons', /Read the prompt precisely/.test(await body(pg)) && /Revise, then edit/.test(await body(pg)));

  console.log('== school application essays');
  /* The PSIS essay (Eastside Prep and Overlake) and Overlake's own questions,
     added 24 November 2026. What matters: she picks two prompts and no more,
     the count is against the school's 100–250, her words survive a reload and
     an unpick, a version can be brought back without losing what replaced it,
     and two devices' texts are both kept by the merge. */
  await pg.evaluate(() => { location.hash = '#/apply'; });
  await pg.waitForSelector('[data-testid=apply-card-psis]');
  check('the school essays are in the sidebar', (await pg.$$('[data-testid=nav-apply]')).length === 1);
  check('both forms are listed, the PSIS one for both schools', /Eastside Prep and Overlake/.test(await pg.textContent('[data-testid=apply-card-psis]')) && !!(await pg.$('[data-testid=apply-card-overlake-ms]')));
  await pg.click('[data-testid=apply-open-psis]'); await pg.waitForSelector('[data-testid=apply-picker]');
  check('the portal rule is on the page: she writes it herself', /complete this section themselves/.test(await body(pg)));
  await pg.click('[data-testid=apply-pick-lesson]'); await pg.click('[data-testid=apply-pick-invention]');
  check('a third prompt cannot be picked', await pg.$eval('[data-testid=apply-pick-teach]', (b) => b.disabled));
  const essayA = 'Once I thought being fast mattered most. '.repeat(14).trim();   // 7 words × 14 = 98
  await pg.fill('[data-testid=apply-input-lesson]', essayA);
  await pg.waitForTimeout(800);
  check('the count says how far from 100', /98 words · 100–250 · 2 to go/.test(await pg.textContent('[data-testid=apply-count-lesson]')), await pg.textContent('[data-testid=apply-count-lesson]'));
  check("and she cannot mark it finished yet", await pg.$eval('[data-testid=apply-ready]', (b) => b.disabled));
  await pg.click('[data-testid=apply-save-version]');
  await pg.fill('[data-testid=apply-input-lesson]', essayA + ' Now I know.');
  await pg.fill('[data-testid=apply-input-invention]', 'My invention is a backpack that tells me what I forgot. '.repeat(12).trim());
  await pg.waitForTimeout(800);
  check('in the band, the count turns to done', /101 words/.test(await pg.textContent('[data-testid=apply-count-lesson]')));
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=apply-input-lesson]');
  check('her words survive a reload', (await pg.$eval('[data-testid=apply-input-lesson]', (t) => t.value)).endsWith('Now I know.'));
  await pg.click('[data-testid=apply-pick-invention]');
  check('unpicking a prompt keeps its words', /words on this one, kept/.test(await pg.textContent('[data-testid=apply-pick-invention]')));
  await pg.click('[data-testid=apply-pick-invention]');
  await pg.waitForSelector('[data-testid=apply-input-invention]');
  check('and picking it again brings them back', (await pg.$eval('[data-testid=apply-input-invention]', (t) => t.value)).startsWith('My invention'));
  await pg.click('[data-testid=apply-versions-toggle]');
  await pg.click('[data-testid=apply-restore]');
  await pg.waitForTimeout(300);
  check('bringing a version back restores its text', (await pg.$eval('[data-testid=apply-input-lesson]', (t) => t.value)) === essayA);
  check('and what it replaced is kept as a version', (await pg.$$('[data-testid=apply-version]')).length === 2 && /Before going back/.test(await pg.textContent('[data-testid=apply-version-list]')));
  await pg.fill('[data-testid=apply-input-lesson]', essayA + ' Now I know.'); await pg.waitForTimeout(800);
  await pg.click('[data-testid=apply-ready]'); await pg.waitForSelector('[data-testid=apply-unready]');
  await pg.click('[data-testid=apply-sent-overlake]');
  await pg.fill('[data-testid=apply-input-lesson]', essayA + ' Now I really know.'); await pg.waitForTimeout(800);
  check('after it is sent, a later edit is flagged as not in the portal', /Changed since it was sent/.test(await pg.textContent('[data-testid=apply-finish]')));
  const kept = await pg.evaluate(() => { const e = JSON.parse(localStorage.getItem('isee.v1')).essays['app:psis']; return !!e && e.kind === 'app' && (e.picks || []).length === 2; });
  check('the record is kept under app:psis in the essays slice, which syncs', kept);
  await pg.evaluate(() => { location.hash = '#/apply'; }); await pg.waitForSelector('[data-testid=apply-status-psis]');
  check('the list says it is finished and sent', /finished/.test(await pg.textContent('[data-testid=apply-status-psis]')) && /sent to Overlake/.test(await pg.textContent('[data-testid=apply-card-psis]')));
  await pg.click('[data-testid=apply-open-overlake-ms]'); await pg.waitForSelector('[data-testid=apply-input-challenge]');
  check('Overlake asks all eight of its questions', (await pg.$$('[data-testid^=apply-q-]')).length === 8);
  await pg.fill('[data-testid=apply-input-adjectives]', 'curious, kind, and stubborn');
  await pg.fill('[data-testid=apply-input-excites]', 'The robotics lab. I want to build things. My friends say I never stop asking how. Also the forest trail. And the library. It is huge.');
  await pg.waitForTimeout(800);
  check('three adjectives are counted as three', /3 of 3/.test(await pg.textContent('[data-testid=apply-count-adjectives]')));
  check('a long answer is counted in sentences and gently flagged', /6 sentences/.test(await pg.textContent('[data-testid=apply-count-excites]')) && /asked for a few/.test(await pg.textContent('[data-testid=apply-count-excites]')));
  check('the breadcrumb leads back to the list', /School essays/.test(await pg.textContent('header')));

  console.log('== mock exam');
  await pg.evaluate(() => { location.hash = '#/mock'; });
  await pg.waitForSelector('[data-testid=mock-open-DGN]');
  check('four forms listed', (await pg.$$('[data-testid^=mock-open-]')).length === 4);
  await pg.click('[data-testid=mock-open-DGN]');
  await pg.waitForSelector('[data-testid=mock-next]');
  check('split diagnostic shows Part A / Part B', /Part A/.test(await body(pg)) && /Part B/.test(await body(pg)));
  await pg.click('[data-testid=mock-next]');                       // VR
  await pg.waitForSelector('[data-testid=mock-start]');
  check('essay/answers not visible before start', !/most nearly means/.test(await body(pg)));
  await pg.click('[data-testid=mock-start]');
  await pg.waitForSelector('[data-testid=mock-timer]');
  const t0 = await pg.textContent('[data-testid=mock-timer]');
  check('VR timer starts near 20:00', /19:5\d|20:00/.test(t0), t0.trim());
  // A Long Night is an honest rehearsal: real timing, no hints, no game furniture
  // in the way (world.md rule 5). The whole of the game's own vocabulary is drawn
  // as [data-testid=glim], so its absence is the mechanical form of that rule —
  // and until now nothing checked it, while three separate documents asserted it.
  check('a Long Night has no cats in it — rule 5, nothing in the way',
    (await pg.$$('[data-testid=glim]')).length === 0);
  for (let k = 0; k < 5; k++) { await pg.click('[data-testid=choice] >> nth=1'); await pg.click('[data-testid=mock-next-q]'); }
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=mock-timer]');
  check('section resumes after reload, timer still running', /19:[0-5]\d/.test(await pg.textContent('[data-testid=mock-timer]')) && /5\/34 answered/.test(await body(pg)));
  // jump to the last question via palette and submit (dialog auto-accepted)
  await pg.click('text=All questions');
  await pg.click('button:has-text("34")');
  await pg.click('[data-testid=choice] >> nth=1');
  await pg.click('[data-testid=mock-submit]');
  await pg.waitForSelector('[data-testid=mock-score]');
  const sc = await pg.textContent('[data-testid=mock-score]');
  check('section submitted with raw score', /\d+\s*\/\s*34/.test(sc.replace(/\s+/g, ' ')), sc.replace(/\s+/g, ' ').slice(0, 80));
  check('misses stay hidden until the form is done', /unlocks when the whole form/.test(sc));
  // finish the rest quickly through the store, then the essay
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    // MA index 22 is DGN-MA-023 (the bank is served sorted by id), and 'A' there
    // is 28 cm — halving the perimeter instead of quartering it. Seeded so the
    // score card has one miss with a `why` written for the exact choice made;
    // it was already a miss as a blank, so no count on this page moves.
    for (const id of ['QR', 'RC', 'MA']) s.mocks.DGN.sections[id] = { started: Date.now() - 60000, endsAt: Date.now() + 60000, picks: id === 'MA' ? { 0: 'A', 22: 'A' } : { 0: 'A' }, submittedAt: new Date().toISOString(), right: 1, n: id === 'QR' ? 38 : id === 'RC' ? 25 : 30, timeUsed: 60000 };
    localStorage.setItem('isee.v1', JSON.stringify(s)); location.hash = '#/mock/DGN/ESSAY';
  });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=mock-essay-start]');
  check('mock essay prompt hidden before start', !/others had overlooked/.test(await body(pg)));
  await pg.click('[data-testid=mock-essay-start]');
  await pg.waitForSelector('[data-testid=mock-essay-prompt]');
  check('mock essay prompt revealed after start', /others had overlooked/.test(await pg.textContent('[data-testid=mock-essay-prompt]')));
  await pg.fill('[data-testid=mock-essay-text]', 'Last summer I noticed a loose board on the dock that everyone stepped over. I told the lifeguard and we fixed it together.');
  await pg.click('[data-testid=mock-essay-submit]');
  await pg.waitForSelector('text=See results');
  await pg.click('text=See results');
  await pg.waitForSelector('[data-testid=mock-corrections]');
  const ov = await body(pg);
  check('results table + missed questions once the whole form is done', /Results/.test(ov) && /Missed questions · \d+/.test(ov) && /raw correct/.test(ov));
  // A finished mock turns into follow-up rows on the checklist of the week it
  // was finished in. Asserted here, where a mock has actually been sat, rather
  // than on a fixed week whose truth depended on what day the suite ran.
  const backTo = await pg.evaluate(() => location.hash);
  await pg.evaluate(() => { location.hash = "#/checklist"; });
  await pg.waitForSelector('[data-testid=ck-item]');
  await pg.waitForTimeout(400);
  const ckNow = await body(pg);
  check('a finished mock leaves follow-ups on the current week', /Mock follow-up/.test(ckNow), ckNow.match(/Mock follow-up/) ? 'follow-ups present' : 'no Mock follow-up rows');
  // Pin the day it is filed under, because the check above is only honest at the
  // hour the suite happens to run: finishing a mock at half past eleven at night
  // is already tomorrow in UTC, and reading the day off the ISO string moved the
  // follow-ups out of the week she had just sat the thing in. Fixed to a local
  // late evening so this fails whatever time of day the suite runs.
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const d = new Date(); d.setHours(23, 30, 0, 0);
    s.mocks.DGN.finishedAt = d.toISOString();
    localStorage.setItem('isee.v1', JSON.stringify(s));
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=ck-item]');
  await pg.waitForTimeout(300);
  check('and stays on it when the mock was finished late in the evening',
    /Mock follow-up/.test(await body(pg)), 'finish stamped 23:30 local');
  // put the page back: the checks after this one are still reading the mock
  await pg.evaluate((h) => { location.hash = h; }, backTo);
  await pg.waitForTimeout(500);
  check('next steps worked out from the mock', (await pg.$('[data-testid=next-steps]')) !== null && /Next steps this week/.test(ov));
  check('stanine estimate per section in the results', /≈Stanine/.test(ov));
  /* The report is gathered by skill now, and the reason is a measurement: a real
     diagnostic leaves ninety-four misses, and one flat list of them ran to
     forty-six screens on a laptop and sixty-nine on a phone with seven hundred
     buttons on it. Nobody classifies, reteaches and redoes anything on a page
     that long — so this is the check that keeps it short. */
  const shape = await pg.evaluate(() => ({
    screens: document.documentElement.scrollHeight / innerHeight,
    groups: [...document.querySelectorAll('[data-testid=miss-group]')].map((e) => +e.dataset.n),
    rows: document.querySelectorAll('[data-testid=miss-row]').length,
    buttons: document.querySelectorAll('button').length,
  }));
  const missTotal = shape.groups.reduce((a, b) => a + b, 0);
  check('the report opens at a length a person can read', shape.screens < 15 && shape.buttons < 200,
    `${shape.screens.toFixed(1)} screens · ${shape.buttons} buttons · ${shape.groups.length} skills`);
  /* Against the heading's own number rather than one typed in here: the count
     depends on how the paper went, and a check that only holds for one run of it
     is a check that gets edited rather than believed. Read from the attribute,
     not the text — in textContent the heading runs straight into the line under
     it, and "125" followed by "39 skills" parses as 12539. */
  const headCount = +(await pg.$eval('[data-testid=miss-total]', (e) => e.dataset.n));
  check('and every missed question is inside one of the skills', missTotal === headCount && shape.rows === 0,
    `${missTotal} of ${headCount} across ${shape.groups.length} skills, none open`);
  check('heaviest skill first, because that is where the marks went',
    shape.groups.every((n, i) => i === 0 || n <= shape.groups[i - 1]), shape.groups.slice(0, 6).join(' ≥ '));

  /* Opening one gives her the whole of that skill: the lesson once, the redo
     once, and every question she missed on it — nothing summarised away. */
  await pg.click('[data-testid=miss-group-open] >> nth=0');
  await pg.waitForTimeout(300);
  const openGroup = await pg.evaluate(() => {
    const g = document.querySelector('[data-testid=miss-group][data-open="1"]');
    return {
      skill: g && g.dataset.skill,
      n: g && +g.dataset.n,
      rows: document.querySelectorAll('[data-testid=miss-row]').length,
      lessons: document.querySelectorAll('[data-testid=learn-card]').length,
      redo: document.querySelectorAll('[data-testid=try-another]').length,
      tags: document.querySelectorAll('[data-testid=cause-tags]').length,
    };
  });
  check('opening a skill shows every question she missed on it', openGroup.rows === openGroup.n && openGroup.n > 0,
    `${openGroup.skill} · ${openGroup.rows} of ${openGroup.n}`);

  /* What became of each miss, which is the number this page was missing: it said
     how many went wrong and never whether any of them had been dealt with. All
     three steps are read from evidence that already exists, so the test is about
     which evidence lights which step — and, just as much, which does not.

     The tag is clicked for real, because that path is a button on this page. The
     other two are seeded, with the stub Drive emptied for the length of it: the
     app merges the last uploaded document on load and would otherwise put the
     pre-seed records back over the top, silently and only sometimes. */
  const missIds = await pg.$$eval('[data-testid=miss-row]', (n) => n.map((x) => x.dataset.qid));
  check('every miss row names the question it is about', missIds.length > 0 && missIds.every(Boolean), missIds.slice(0, 3).join(', '));
  const stageRemote = drive.body;
  drive.body = JSON.stringify({ schema: 4, results: {} });
  /* The practice is done rather than seeded, because seeding it would test the
     wrong thing. Try another on a mock miss resolves the paper's own wording to
     the bank's name and hands back a BANK question, so the evidence lands on an
     id that is not in the paper at all — write it onto the mock question and the
     check passes against a shape the app never produces. Answered correctly on
     purpose: a wrong answer there is not practice. */
  await pg.click('[data-testid=try-another]');
  await pg.waitForSelector('[data-testid=question]');
  const againOk = await pg.evaluate(async () => {
    const id = document.querySelector('[data-testid=question]').dataset.qid;
    const b = await (await fetch('content/bundle.json')).json();
    for (const sub of Object.keys(b.subjects)) {
      const it = (b.subjects[sub] || []).find((x) => x.id === id);
      if (it) return { id, key: it.k || it.correct };
    }
    return { id, key: null };
  });
  check('try another on a mock miss lands on a question from the bank', !!againOk.key, JSON.stringify(againOk));
  await pg.click(`[data-testid=choice] >> nth=${'ABCD'.indexOf(againOk.key)}`);
  await pg.click('[data-testid=next]');
  await pg.waitForTimeout(500);
  /* Now the clocks. The practice really happened, a moment ago, so on its own it
     counts for every miss on the paper — which proves nothing. Backdating it ten
     minutes and putting two of the misses on either side is the whole
     experiment: one event, and it has to count for the pair missed before it and
     not for the pair missed after. */
  await pg.evaluate(({ ids, bankId }) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const at = (mins) => new Date(Date.now() + mins * 60000).toISOString();
    for (const h of (s.items[bankId] || {}).hist || []) if (h.ctx === 'again') h.at = at(-10);
    ids.forEach((id, k) => {
      const hist = (s.items[id] || {}).hist || [];
      for (let i = hist.length - 1; i >= 0; i--) if (!hist[i].ok) { hist[i].at = k < 2 ? at(-60) : at(-5); break; }
      if (k === 1) hist.push({ at: at(-5), ok: true, ctx: 'review' });
    });
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, { ids: missIds.slice(0, 4), bankId: againOk.id });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate((h) => { location.hash = h; }, backTo);
  await pg.waitForSelector('[data-testid=miss-group]');
  await pg.click('[data-testid=miss-group-open] >> nth=0');
  await pg.waitForTimeout(400);
  await pg.click(`[data-testid=miss-row][data-qid="${missIds[2]}"] >> [data-testid=tag-misread]`);
  await pg.waitForTimeout(250);
  const stages = await pg.evaluate((ids) => ids.map((id) => {
    const row = document.querySelector(`[data-testid=miss-row][data-qid="${id}"]`);
    const chip = row && row.querySelector('[data-testid=miss-stage]');
    return chip ? chip.dataset.stage : 'none';
  }), missIds.slice(0, 4));
  check('a miss whose skill was practised since says so', stages[0] === 'practised', stages.join(' | '));
  check('and the question she has since got right outranks it', stages[1] === 'redone', stages.join(' | '));
  check('a miss she has only classified says only that', stages[2] === 'classified', stages.join(' | '));
  /* The one that matters most, because it is how this number would quietly
     become a lie: the practice happened before these two were missed, and
     practice before a miss is not work on it. */
  check('and practice from before a miss does not count as working on it', stages[3] === 'none', stages.join(' | '));
  const roll = await pg.$eval('[data-testid=miss-progress]', (e) => ({ n: +e.dataset.n, c: +e.dataset.classified, p: +e.dataset.practised, r: +e.dataset.redone }));
  check('and the paper counts them up, each step on its own evidence',
    roll.n >= 4 && roll.c >= 1 && roll.p >= 1 && roll.r >= 1 && roll.c <= roll.n && roll.p <= roll.n && roll.r <= roll.n, JSON.stringify(roll));
  drive.body = stageRemote;
  check('with its lesson once and its redo once, not once per question',
    openGroup.lessons === 1 && openGroup.redo === 1, `${openGroup.lessons} lesson · ${openGroup.redo} redo`);
  check('and classifying stays per question, because each miss has its own reason',
    openGroup.tags === openGroup.n, `${openGroup.tags} tag rows`);
  await pg.click('[data-testid=cause-tags] >> nth=0 >> [data-testid=tag-rushed]');
  await pg.waitForTimeout(200);
  check('tagging a mock miss sticks', (await pg.$eval('[data-testid=cause-tags] >> nth=0', (e) => e.dataset.tag)) === 'rushed');
  const mockRedo = await pg.$$('[data-testid=try-another]');
  const mockMissCount = openGroup.n;
  check('every missed mock question can be redone with a different one', mockRedo.length === 1 && mockMissCount > 0,
    `one redo for ${mockMissCount} misses of ${openGroup.skill}`);
  /* Checked against the data rather than by clicking through: this page sits in
     the middle of the suite, and walking into a Verbal question from here opens
     a Wordwood gate, which moves state a later check counts. The claim is about
     the lookup anyway — that every paper tag reaches a skill the practice bank
     actually has questions for — so ask the bundle. It found three on the first
     run: the papers file exponents, factors and multiples under Mathematics and
     the bank keeps every one of them under Quantitative. */
  const reach = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const alias = b.learn.aliases || {};
    const bank = {};
    const vrSkill = (q) => (/most nearly means/i.test(q.q || '') ? 'Synonyms' : /_{3,}/.test(q.q || '') ? 'Sentence completion' : 'Words in context');
    for (const s of ['vr', 'qr', 'ma', 'rc']) for (const q of b.subjects[s]) {
      const sk = s === 'vr' ? vrSkill(q) : q.sk;
      bank[s + '|' + sk] = (bank[s + '|' + sk] || 0) + 1;
    }
    const SUB = { VR: 'vr', QR: 'qr', RC: 'rc', MA: 'ma' };
    const dead = [];
    for (const [sec, arr] of Object.entries(b.mockItems.DGN)) {
      const s = SUB[sec];
      for (const q of arr) {
        const raw = s === 'vr' ? vrSkill(q) : q.sk;
        const low = String(raw || '').trim().toLowerCase();
        const sk = bank[s + '|' + raw] ? raw : (alias[low] || alias[low.split(/[\u2014\u2013]/)[0].trim()]);
        if (![s, 'vr', 'qr', 'ma', 'rc'].some((x) => bank[x + '|' + sk])) dead.push(`${q.id}:${raw}`);
      }
    }
    return dead;
  });
  check('and every one of them reaches the practice bank, not a dead end', reach.length === 0, reach.slice(0, 3).join(' | ') || 'all resolve');

  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  check('mock list shows the estimated band card', /Estimated score band/.test(await body(pg)) && /stanine/i.test(await body(pg)));

  /* A paper sat offline (content/offline_mocks.json). It is listed with the four
     the site times, says it is taken on paper, carries no questions and no clock,
     and keeps the scores a parent types in as a log that survives a reload, a
     Drive round-trip and a second device — and none of it reaches the readiness
     number or the band, because nobody has decided it should (AGENTS.md, "A
     paper sat on paper"). The readiness and band text are read before anything
     is entered and compared after, so a result leaking in shows as a diff. */
  console.log('== a paper sat offline');
  const remoteTPR = () => { try { return (JSON.parse(drive.body.split('\r\n\r\n').pop().split('\r\n--')[0]).mocks || {}).TPR || null; } catch { return null; } };
  const until = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 250) { const v = fn(); if (v) return v; await pg.waitForTimeout(250); } return null; };
  await pg.evaluate(() => { location.hash = '#/score'; }); await pg.waitForSelector('[data-testid=score-parts]');
  const readyBefore = (await pg.textContent('[data-testid=readiness]')).replace(/\s+/g, ' ');
  const partsBefore = (await pg.textContent('[data-testid=score-parts]')).replace(/\s+/g, ' ');
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  const bandBefore = (await pg.textContent('[data-testid=band-card]')).replace(/\s+/g, ' ');
  const offCard = await pg.textContent('[data-testid=offline-card-TPR]');
  check('the offline paper is listed beside the four, by its real name and marked on paper',
    /Princeton Review practice test/.test(offCard) && /On paper/.test(offCard) && /Taken offline/.test(offCard) && (await pg.$$('[data-testid^=mock-open-]')).length === 4, offCard.replace(/\s+/g, ' ').slice(0, 120));
  await pg.click('[data-testid=offline-open-TPR]');
  await pg.waitForSelector('[data-testid=offline-save]');
  const offPage = await body(pg);
  const rows = await pg.$$eval('[data-testid=offline-row]', (r) => r.map((x) => x.dataset.sec + ':' + x.dataset.shape));
  check('it says it is taken offline, with no timer and no questions on the page',
    /Taken offline/.test(offPage) && !(await pg.$('[data-testid=mock-timer]')) && !(await pg.$('[data-testid=question]')) && !(await pg.$('[data-testid=mock-start]')), (await pg.textContent('[data-testid=offline-howto]')).slice(0, 80));
  check('its sections are the paper\'s own: 34/20, 38/35, 25/25, 30/30, and the source is named',
    rows.join(',') === 'VR:34/20,QR:38/35,RC:25/25,MA:30/30' && /34 questions · 20 min/.test(offPage) && /TPR Education IP Holdings/.test(offPage) && /no answer key/.test(offPage), rows.join(','));
  await pg.fill('[data-testid=offline-in-VR]', '35');
  await pg.click('[data-testid=offline-save]');
  check('a score above the section\'s size is refused, and nothing is saved',
    /from 0 to 34/.test(await pg.textContent('[data-testid=offline-msg]')) && !(await pg.$('[data-testid=offline-log]')));
  await pg.fill('[data-testid=offline-in-VR]', '26');
  await pg.fill('[data-testid=offline-sat]', '2026-10-03');
  await pg.click('[data-testid=offline-save]');
  await pg.waitForSelector('[data-testid=offline-log]');
  check('a section result is entered and shown with its percent',
    /26\/34/.test(await pg.textContent('[data-testid=offline-row][data-sec=VR]')) && /76%/.test(await pg.textContent('[data-testid=offline-row][data-sec=VR]')) && /Taken Oct 3, 2026/.test(await body(pg)));
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=offline-save]');
  check('and survives a reload', /26\/34/.test(await pg.textContent('[data-testid=offline-row][data-sec=VR]')) && (await pg.inputValue('[data-testid=offline-in-VR]')) === '26');
  const pushed = await until(() => { const r = remoteTPR(); return r && (r.entries || []).some((e) => e.scores && e.scores.VR === 26) ? r : null; });
  check('and reaches her record in Drive', !!pushed && pushed.entries.length === 1 && pushed.entries[0].sat === '2026-10-03', pushed ? JSON.stringify(pushed.entries.map((e) => e.scores)) : 'not in drive.body');
  // A second device typed QR in meanwhile: its entry arrives through the merge, and hers stays.
  const offStash = drive.body;
  {
    const j = JSON.parse(drive.body.split('\r\n\r\n').pop().split('\r\n--')[0]);
    const later = new Date(Date.now() + 3600e3).toISOString();
    j.mocks.TPR = { ...j.mocks.TPR, at: later, entries: [...j.mocks.TPR.entries, { id: 'other-device', at: later, sat: '2026-10-03', scores: { QR: 30 } }] };
    drive.body = JSON.stringify(j);
  }
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=offline-save]');
  await pg.waitForFunction(() => /30\/38/.test((document.querySelector('[data-testid=offline-row][data-sec=QR]') || {}).textContent || ''), null, { timeout: 15000 }).catch(() => {});
  check('a result entered on another device arrives through Drive, beside hers',
    /30\/38/.test(await pg.textContent('[data-testid=offline-row][data-sec=QR]')) && /26\/34/.test(await pg.textContent('[data-testid=offline-row][data-sec=VR]')),
    (await pg.$$eval('[data-testid=offline-raw]', (n) => n.map((x) => x.textContent))).join(' '));
  // Now the remote is newer and has lost her entry; a save here must not lose either side.
  {
    const j = JSON.parse(drive.body.split('\r\n\r\n').pop().split('\r\n--')[0]);
    j.mocks.TPR = { ...j.mocks.TPR, at: new Date(Date.now() + 7200e3).toISOString(), entries: j.mocks.TPR.entries.filter((e) => e.id === 'other-device') };
    drive.body = JSON.stringify(j);
  }
  await pg.fill('[data-testid=offline-in-RC]', '20');
  await pg.click('[data-testid=offline-save]');
  const merged = await until(() => { const r = remoteTPR(); return r && (r.entries || []).some((e) => e.scores && e.scores.RC === 20) ? r : null; });
  const ids = merged ? merged.entries.map((e) => Object.keys(e.scores).join('+')) : [];
  check('and a newer copy elsewhere never writes over an entry: the log is the union',
    !!merged && ids.includes('VR') && ids.includes('QR') && ids.includes('RC') && merged.entries.length === 3, ids.join(' | ') || 'not in drive.body');
  await pg.fill('[data-testid=offline-in-MA]', '22');
  await pg.click('[data-testid=offline-save]');
  await pg.waitForSelector('[data-testid=offline-total]');
  check('with all four in, the paper totals its raw score', /98 \/ 127/.test((await pg.textContent('[data-testid=offline-total]')).replace(/\s+/g, ' ')));
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  // Since 4 October 2026 the paper counts once every section is in (the owner's
  // ruling; AGENTS.md "A paper sat on paper"): it joins the band and readiness.
  const bandNow = (await pg.textContent('[data-testid=band-card]')).replace(/\s+/g, ' ');
  check('with every section in, the band card carries the paper', bandNow !== bandBefore && /Princeton Review practice test/.test(bandNow) && !/Princeton/.test(bandBefore), bandNow.slice(0, 160));
  check('and the list shows its total', /98\/127/.test(await pg.textContent('[data-testid=offline-card-TPR]')));
  await pg.evaluate(() => { location.hash = '#/score'; }); await pg.waitForSelector('[data-testid=score-parts]');
  const readyAfter = (await pg.textContent('[data-testid=readiness]')).replace(/\s+/g, ' ');
  const partsAfter = (await pg.textContent('[data-testid=score-parts]')).replace(/\s+/g, ' ');
  check('and readiness moves with it', readyAfter !== readyBefore || partsAfter !== partsBefore, `${readyBefore.slice(0, 80)} → ${readyAfter.slice(0, 80)}`);
  /* The circled numbers on the marked sheet. Each becomes a review anchor on the
     skill the paper's map gives it, due the day after she sat it; a review then
     asks two different questions of ours for each, and never the anchor, which
     has no question behind it. The rest of the pile is set aside for the run
     (snapshot in localStorage, restored after) so the run is these three alone. */
  await pg.evaluate(() => { location.hash = '#/mock/TPR'; }); await pg.waitForSelector('[data-testid=offline-save]');
  await pg.fill('[data-testid=offline-missed-QR]', '12, 17, 23');
  await pg.click('[data-testid=offline-save]');
  await pg.waitForSelector('[data-testid=offline-missed]');
  check('the questions she missed are kept with the paper and join the review pile',
    /Missed 12, 17, 23/.test(await pg.textContent('[data-testid=offline-row][data-sec=QR]')) && /joined the review pile/.test(await pg.textContent('[data-testid=offline-msg]')), await pg.textContent('[data-testid=offline-msg]'));
  const anchors = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); return Object.keys(s.items || {}).filter((k) => k.startsWith('off:TPR:QR:')).sort(); });
  check('each is an anchor of its own', anchors.join(',') === 'off:TPR:QR:12,off:TPR:QR:17,off:TPR:QR:23', anchors.join(','));
  const narrowed = await setLs(pg, () => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    if (!localStorage.getItem('test.itemsnap')) localStorage.setItem('test.itemsnap', JSON.stringify(Object.fromEntries(Object.entries(s.items || {}).map(([k, r]) => [k, { due: (r && r.due) || null, cleared: (r && r.cleared) || null }]))));
    for (const [k, r] of Object.entries(s.items || {})) if (!k.startsWith('off:TPR:QR:') && r && r.due) { r.due = null; r.cleared = r.cleared || new Date().toISOString(); }
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => { const s = JSON.parse(localStorage.getItem('isee.v1')); return Object.entries(s.items || {}).every(([k, r]) => k.startsWith('off:TPR:QR:') || !r || !r.due); });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.evaluate(() => { location.hash = '#/review/qr'; }); await pg.waitForSelector('[data-testid=question]');
  const offRun = [];
  for (let k = 0; k < 10 && (await pg.$('[data-testid=question]')); k++) {
    offRun.push({ ...(await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }))),
      pf: await pg.$eval('[data-testid=practice-for]', (e) => ({ for: e.dataset.for, text: e.textContent })).catch(() => null) });
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 15000 });
  }
  check('three missed questions on paper become six different questions in review, two for each, none of them the paper\'s',
    narrowed === true && offRun.length === 6 && new Set(offRun.map((x) => x.qid)).size === 6 && offRun.every((x) => x.qid && !x.qid.startsWith('off:') && anchors.includes(x.standsFor))
    && anchors.every((a) => offRun.filter((x) => x.standsFor === a).length === 2), JSON.stringify(offRun));
  check('and each one says which question on the paper it is practice for',
    offRun.length === 6 && offRun.every((x) => x.pf && x.pf.for === x.standsFor && new RegExp(`Practice for Princeton Review practice test · Quantitative Reasoning question ${x.standsFor.split(':').pop()}$`).test(x.pf.text.trim())),
    JSON.stringify(offRun.map((x) => x.pf && x.pf.text)));
  const viaAfter = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); return Object.keys(s.items).filter((k) => k.startsWith('off:TPR:QR:')).map((k) => (s.items[k].hist || []).filter((h) => h.ctx === 'again').length); });
  check('and each anchor is credited with both of its answers', viaAfter.length === 3 && viaAfter.every((v) => v === 2), JSON.stringify(viaAfter));
  const restored = await setLs(pg, () => {
    const s = JSON.parse(localStorage.getItem('isee.v1')), snap = JSON.parse(localStorage.getItem('test.itemsnap') || '{}');
    for (const [k, v] of Object.entries(snap)) if (!k.startsWith('off:') && s.items[k]) { s.items[k].due = v.due; s.items[k].cleared = v.cleared; }
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => { const s = JSON.parse(localStorage.getItem('isee.v1')), snap = JSON.parse(localStorage.getItem('test.itemsnap') || '{}'); return Object.entries(snap).every(([k, v]) => k.startsWith('off:') || !s.items[k] || (s.items[k].due || null) === v.due); });
  // The page still holds the narrowed pile in memory and would save it back over
  // the restore at its next flush; a reload makes the restored copy the page's own.
  const snapDue = await pg.evaluate(() => { const snap = JSON.parse(localStorage.getItem('test.itemsnap') || '{}'); return Object.entries(snap).filter(([k, v]) => !k.startsWith('off:') && v.due).map(([k]) => k); });
  await pg.evaluate(() => localStorage.removeItem('test.itemsnap'));
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/mock/TPR'; }); await pg.waitForSelector('[data-testid=offline-save]');
  await pg.waitForTimeout(1600);
  const stillDue = await pg.evaluate((ids) => { const s = JSON.parse(localStorage.getItem('isee.v1')); return ids.filter((k) => s.items[k] && s.items[k].due).length; }, snapDue);
  check('the rest of the pile is put back as it was, and stays put after the page saves', restored === true && stillDue === snapDue.length, `${stillDue} of ${snapDue.length} due again`);
  await pg.screenshot({ path: 'shot-offline.png', fullPage: false });
  /* A marked paper's results in one link (tools/paper_link.py), so the scores and
     the circled numbers reach her record without being typed in: the link previews
     each section, Add puts it in her record on the paper's page, and the same link
     opened twice adds nothing. */
  const paperLink = Buffer.from(JSON.stringify({ paper: { form: 'TPR', sat: '2026-10-03', by: 'Dad', scores: { RC: 22 }, missed: { RC: [17, 18, 23] },
    notes: { RC: { 17: { pick: 'D', key: 'C', why: 'Took the everyday sense of the word, not the one the line uses.' }, 18: { why: 'Chose a reason the passage never gives.' } } },
    analysis: ['Two of the three are inferences on one passage.', 'Each wrong answer borrows a word from the passage.'] } })).toString('base64url');
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, paperLink);
  await pg.waitForSelector('[data-testid=paper-preview]');
  const pv = (await pg.textContent('[data-testid=paper-preview]')).replace(/\s+/g, ' ');
  check('a paper result link previews its scores and the circled numbers', /Princeton Review practice test/.test(pv) && /22\/25/.test(pv) && /Missed 17, 18, 23/.test(pv), pv.slice(0, 160));
  check('and says it carries what went wrong', /what went wrong on 2 questions, and what the misses have in common/.test(pv), pv.slice(-200));
  await pg.click('[data-testid=paper-add]');
  await pg.waitForSelector('[data-testid=offline-save]');
  const rcRow = await pg.textContent('[data-testid=offline-row][data-sec=RC]');
  check("and Add puts them in her record, on the paper's page", /22\/25/.test(rcRow) && /Missed 17, 18, 23/.test(rcRow), rcRow);
  /* What went wrong, from whoever marked it (the owner, 5 October 2026: "I need the
     things in the website"): the lines on the paper above the misses, and each
     miss's own line under it, with the letter she chose and the right one. A miss
     the marker said nothing about shows nothing. */
  check('the paper the site ships knows where its questions are, and asks for its PDF to show them',
    (await pg.$eval('[data-testid=paper-misses]', (e) => Number(e.dataset.mapped))) > 0 && /Add the paper's PDF above and each question shows here/.test(await pg.textContent('[data-testid=paper-misses]'))
    && !(await pg.$('[data-testid=paper-miss-show]')));
  const pts = await pg.$$eval('[data-testid=paper-analysis-point]', (els) => els.map((e) => e.textContent.trim()));
  check('what the misses have in common shows on the paper, in the marker\'s words', pts.length === 2 && /inferences on one passage/.test(pts[0]), JSON.stringify(pts));
  const note17 = (await pg.textContent('[data-testid=paper-miss][data-sec=RC][data-n="17"] [data-testid=paper-miss-note]').catch(() => '')).replace(/\s+/g, ' ');
  check('and each miss carries its own line: her letter, the right one, and why', /Chose D · Answer C/.test(note17) && /everyday sense/.test(note17)
    && /reason the passage never gives/.test(await pg.textContent('[data-testid=paper-miss][data-sec=RC][data-n="18"]'))
    && !(await pg.$('[data-testid=paper-miss][data-sec=RC][data-n="23"] [data-testid=paper-miss-note]')), note17);
  /* Try one like it: a question of ours on the miss's skill, now, from the paper's
     page — never the paper's own, which is not on the site — and back to the paper. */
  await pg.click('[data-testid=paper-miss][data-sec=RC][data-n="17"] [data-testid=paper-miss-try]');
  await pg.waitForSelector('[data-testid=question]');
  const likeQ = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid || '');
  check('Try one like it asks a question of ours on the same skill', !!likeQ && !likeQ.startsWith('off:') && /#\/again\/off:TPR:RC:17\/TPR$/.test(await pg.evaluate(() => location.hash)), likeQ);
  await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]');
  await pg.waitForSelector('text=Back to the paper'); await pg.click('text=Back to the paper');
  await pg.waitForSelector('[data-testid=offline-save]');
  check('and it ends back on the paper', /#\/mock\/TPR$/.test(await pg.evaluate(() => location.hash)));
  const nEntries = await pg.evaluate(() => JSON.parse(localStorage.getItem('isee.v1')).mocks.TPR.entries.length);
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, paperLink);
  await pg.waitForSelector('[data-testid=paper-add]'); await pg.click('[data-testid=paper-add]'); await pg.waitForSelector('[data-testid=offline-save]');
  check('and the same link opened twice adds nothing', (await pg.evaluate(() => JSON.parse(localStorage.getItem('isee.v1')).mocks.TPR.entries.length)) === nEntries);
  /* A Verbal miss that turned on one word, named in its note: review and Try one like
     it ask that word's own questions — its synonym, its completion, its phrase
     completion — and not any synonym (the owner, 7 October 2026: a missed "adorn" was
     being practised as "tenaciously"). Read from the bundle, not written in here. */
  const adornQs = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    return b.subjects.vr.filter((it) => it.vw === 'adorn' || /^ADORN most nearly means/.test(it.q) || String(it.c['ABCD'.indexOf(it.k)] || '').toLowerCase() === 'adorn').map((it) => it.id);
  });
  const wordLink = Buffer.from(JSON.stringify({ paper: { form: 'TPR', sat: '2026-10-03', missed: { VR: [5] }, notes: { VR: { 5: { pick: 'A', key: 'B', why: "Didn't know adorn: to decorate.", word: 'Adorn' } } } } })).toString('base64url');
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, wordLink);
  await pg.waitForSelector('[data-testid=paper-add]'); await pg.click('[data-testid=paper-add]'); await pg.waitForSelector('[data-testid=paper-miss][data-sec=VR][data-n="5"]');
  check('a note can name the word a Verbal miss turned on, and the paper says review asks it',
    adornQs.length >= 2 && /Review asks about “adorn”/.test(await pg.textContent('[data-testid=paper-miss][data-sec=VR][data-n="5"] [data-testid=paper-miss-word]').catch(() => '')), `${adornQs.length} adorn questions`);
  await pg.click('[data-testid=paper-miss][data-sec=VR][data-n="5"] [data-testid=paper-miss-try]');
  await pg.waitForSelector('[data-testid=question]');
  const likeWord = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid || '');
  check('and Try one like it asks one of that word\'s own questions', adornQs.includes(likeWord), `${likeWord} of ${adornQs.join(',')}`);
  await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]');
  await pg.waitForSelector('text=Back to the paper'); await pg.click('text=Back to the paper'); await pg.waitForSelector('[data-testid=offline-save]');
  const wordNarrowed = await setLs(pg, () => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    localStorage.setItem('test.itemsnap', JSON.stringify(Object.fromEntries(Object.entries(s.items || {}).map(([k, r]) => [k, { due: (r && r.due) || null, cleared: (r && r.cleared) || null }]))));
    for (const [k, r] of Object.entries(s.items || {})) if (k !== 'off:TPR:VR:5' && r && r.due) { r.due = null; r.cleared = r.cleared || new Date().toISOString(); }
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => { const s = JSON.parse(localStorage.getItem('isee.v1')); return !!(s.items['off:TPR:VR:5'] || {}).due && Object.entries(s.items || {}).every(([k, r]) => k === 'off:TPR:VR:5' || !r || !r.due); });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.evaluate(() => { location.hash = '#/review/vr'; }); await pg.waitForSelector('[data-testid=question]');
  const wordRun = [];
  for (let k = 0; k < 4 && (await pg.$('[data-testid=question]')); k++) {
    wordRun.push(await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null })));
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 15000 });
  }
  check('and review asks two of that word\'s own questions for the miss, never a stranger\'s',
    wordNarrowed === true && wordRun.length === 2 && wordRun.every((x) => x.standsFor === 'off:TPR:VR:5' && adornQs.includes(x.qid)) && wordRun[0].qid !== wordRun[1].qid, JSON.stringify(wordRun));
  const wordRestored = await setLs(pg, () => {
    const s = JSON.parse(localStorage.getItem('isee.v1')), snap = JSON.parse(localStorage.getItem('test.itemsnap') || '{}');
    for (const [k, v] of Object.entries(snap)) if (!k.startsWith('off:') && s.items[k]) { s.items[k].due = v.due; s.items[k].cleared = v.cleared; }
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => { const s = JSON.parse(localStorage.getItem('isee.v1')), snap = JSON.parse(localStorage.getItem('test.itemsnap') || '{}'); return Object.entries(snap).every(([k, v]) => k.startsWith('off:') || !s.items[k] || (s.items[k].due || null) === v.due); });
  await pg.evaluate(() => localStorage.removeItem('test.itemsnap'));
  await pg.reload({ waitUntil: 'networkidle' });
  check('and the rest of the pile is put back', wordRestored === true);

  /* A paper a parent adds (pages/mock.jsx, AddPaper) — the owner's ask of 5 October
     2026: "allow the user to attach offline mock test … track the wrong questions,
     scores, progress … upload pdf or provide link". Its shape, a link or a PDF in
     her own Drive folder, the scores, each missed question filed under a skill, and
     a tick for redoing it from the booklet: all in her record, none of it in the
     site's content. Ends removed, so the band checks further down still read two. */
  console.log('== a paper added by a parent');
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=paper-add-open]');
  await pg.click('[data-testid=paper-add-open]'); await pg.waitForSelector('[data-testid=paper-add]');
  await pg.screenshot({ path: 'shot-paper-add.png', fullPage: true });
  await pg.click('[data-testid=paper-add-save]');
  check('a paper needs a name before it is added', /Give the paper a name/.test(await pg.textContent('[data-testid=paper-add-msg]')));
  await pg.fill('[data-testid=paper-add-name]', 'Workbook practice test A');
  await pg.fill('[data-testid=paper-add-link]', 'https://example.com/test-a.pdf');
  await pg.click('[data-testid=paper-add-save]');
  await pg.waitForSelector('[data-testid=paper-file]');
  const newId = await pg.evaluate(() => location.hash.split('/').pop());
  check('it is added and opens on its own page, carrying its link',
    /^P[0-9A-Z]+$/.test(newId) && (await pg.getAttribute('[data-testid=paper-link-open]', 'href')) === 'https://example.com/test-a.pdf', newId);
  // A real one-page PDF, a black block on a white page, padded with a comment to a little
  // over n bytes: the upload checks keep their sizes, and the page can draw it.
  const pdfBytes = (n) => {
    const draw = '0 0 0 rg 100 500 200 100 re f';
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << >> >>',
      `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`];
    const head = '%PDF-1.4\n%' + 'x'.repeat(Math.max(0, n)) + '\n';
    let body = ''; const offs = [];
    objs.forEach((o, i) => { offs.push(Buffer.byteLength(head + body)); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const at = Buffer.byteLength(head + body);
    return Buffer.from(head + body + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
      + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`);
  };
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const tiles = (t) => pg.$$eval(`[data-testid=${t}-item]`, (n) => n.map((e) => ({ id: e.dataset.file, kind: e.dataset.kind })));
  const waitTiles = (t, k) => pg.waitForFunction(([t, k]) => document.querySelectorAll(`[data-testid=${t}-item]`).length === k, [t, k], { timeout: 30000 }).catch(() => {});
  // The paper: a PDF, a second one over Drive's 5 MB multipart limit, and a photo of a page.
  await pg.setInputFiles('[data-testid=paper-pages-input]', { name: 'test-a.pdf', mimeType: 'application/pdf', buffer: pdfBytes(2000) });
  await waitTiles('paper-pages', 1);
  const [smallPdf] = await tiles('paper-pages');
  check('the paper as a PDF goes into her Drive folder as a PDF, and opens there',
    !!smallPdf && smallPdf.kind === 'pdf' && ((drive.media || {})[smallPdf.id] || {}).mime === 'application/pdf'
    && (await pg.getAttribute('[data-testid=paper-pages-open]', 'href')) === `https://drive.google.com/file/d/${smallPdf.id}/view`, JSON.stringify(smallPdf ? (drive.media || {})[smallPdf.id] : null));
  await pg.setInputFiles('[data-testid=paper-pages-input]', { name: 'test-a-full.pdf', mimeType: 'application/pdf', buffer: pdfBytes(5 * 1024 * 1024) });
  await waitTiles('paper-pages', 2);
  const bigPdf = (await tiles('paper-pages')).find((t) => t.id !== smallPdf.id) || {};
  check('a PDF over Drive\'s 5 MB multipart limit goes up in a resumable session',
    !!((drive.media || {})[bigPdf.id] || {}).resumable && drive.media[bigPdf.id].size > 5 * 1024 * 1024, JSON.stringify((drive.media || {})[bigPdf.id] || null));
  await pg.setInputFiles('[data-testid=paper-pages-input]', [{ name: 'page-1.png', mimeType: 'image/png', buffer: png1x1 }, { name: 'page-2.png', mimeType: 'image/png', buffer: png1x1 }]);
  await waitTiles('paper-pages', 4);
  const pageKinds = (await tiles('paper-pages')).map((t) => t.kind).join(',');
  check('or as photos of its pages, several at once', pageKinds === 'pdf,pdf,image,image', pageKinds);
  // The marked sheet: a scan or photos, and one can be taken off again.
  await pg.setInputFiles('[data-testid=paper-sheets-input]', [{ name: 'sheet-1.png', mimeType: 'image/png', buffer: png1x1 }, { name: 'sheet-scan.pdf', mimeType: 'application/pdf', buffer: pdfBytes(1500) }]);
  await waitTiles('paper-sheets', 2);
  const sheetTiles = await tiles('paper-sheets');
  check('the marked sheet goes in as a photo or a scanned PDF, into her Drive folder',
    sheetTiles.map((t) => t.kind).join(',') === 'image,pdf' && sheetTiles.every((t) => ((drive.media || {})[t.id] || {}).mime === (t.kind === 'pdf' ? 'application/pdf' : 'image/png')), JSON.stringify(sheetTiles));
  await pg.click('[data-testid=paper-sheets-item] >> nth=0 >> [data-testid=paper-sheets-remove]');
  await waitTiles('paper-sheets', 1);
  check('and one can be taken off again, the other kept',
    (await pg.evaluate((id) => Object.values(JSON.parse(localStorage.getItem('isee.v1')).mocks[id].sheets || {}).filter((x) => !x.removed).length, newId)) === 1);
  const notAccepted = await pg.evaluate(() => document.querySelector('[data-testid=paper-sheets-input]').accept);
  check('both take a PDF or a photo', /application\/pdf/.test(notAccepted) && /image\/\*/.test(notAccepted) && (await pg.evaluate(() => document.querySelector('[data-testid=paper-pages-input]').multiple)), notAccepted);
  for (const [sec, v] of Object.entries({ VR: '32', QR: '35', RC: '23', MA: '27' })) await pg.fill(`[data-testid=offline-in-${sec}]`, v);
  await pg.fill('[data-testid=offline-missed-VR]', '3, 20');
  await pg.fill('[data-testid=offline-missed-QR]', '5, 9, 30');
  await pg.fill('[data-testid=offline-sat]', today);
  await pg.click('[data-testid=offline-save]');
  await pg.waitForSelector('[data-testid=paper-misses]');
  const missAttr = (sec, n, a) => pg.$eval(`[data-testid=paper-miss][data-sec=${sec}][data-n="${n}"]`, (e, a) => e.dataset[a], a);
  check('Verbal misses are filed by position: synonyms first, sentence completions after',
    (await missAttr('VR', 3, 'skill')) === 'Synonyms' && (await missAttr('VR', 20, 'skill')) === 'Sentence completion');
  check('a miss with no skill yet waits on the page, named, never dropped',
    (await pg.$eval('[data-testid=paper-misses]', (e) => e.dataset.unfiled)) === '3' && /3 still need a skill/.test(await pg.textContent('[data-testid=paper-misses]')));
  await pg.selectOption('[data-testid=paper-miss][data-sec=QR][data-n="5"] [data-testid=paper-miss-skill]', 'Fractions');
  await pg.waitForFunction(() => (document.querySelector('[data-testid=paper-misses]') || {}).dataset && document.querySelector('[data-testid=paper-misses]').dataset.unfiled === '2');
  const anchorsNow = await pg.evaluate((id) => Object.keys(JSON.parse(localStorage.getItem('isee.v1')).items || {}).filter((k) => k.startsWith(`off:${id}:`)).sort(), newId);
  check('filed under a skill, a miss joins the review pile; one not yet filed does not',
    anchorsNow.join(',') === [`off:${newId}:QR:5`, `off:${newId}:VR:20`, `off:${newId}:VR:3`].sort().join(','), anchorsNow.join(','));
  await pg.click('[data-testid=paper-miss][data-sec=VR][data-n="3"] [data-testid=paper-miss-redone]');
  await pg.waitForFunction(() => (document.querySelector('[data-testid=paper-misses]') || { dataset: {} }).dataset.redone === '1');
  // A link that carries only what went wrong, for results already in: the note
  // lands on its miss, and no second entry is added.
  const notesOnly = Buffer.from(JSON.stringify({ paper: { form: newId, sat: today, notes: { QR: { 5: { pick: 'B', key: 'D', why: 'Compared the tops of the fractions only.', where: [1, 0.1, 0.2, 0.6, 0.45] } } } } })).toString('base64url');
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, notesOnly);
  await pg.waitForSelector('[data-testid=paper-add]'); await pg.click('[data-testid=paper-add]');
  await pg.waitForSelector('[data-testid=paper-miss][data-sec=QR][data-n="5"] [data-testid=paper-miss-note]');
  check('a link with only notes puts them on the misses and adds no entry',
    /Chose B · Answer D/.test(await pg.textContent('[data-testid=paper-miss][data-sec=QR][data-n="5"]'))
    && (await pg.evaluate((id) => JSON.parse(localStorage.getItem('isee.v1')).mocks[id].entries.length, newId)) === 1);
  /* The question as the book prints it (the owner, 5 October 2026: "I want to see the
     wrong questions exact at the website"): cut out of the paper's own PDF in her Drive
     and drawn on the page — here, the box around the test PDF's black block. A miss
     with no place on the PDF has nothing to show and no button for it. */
  check('a miss with a place on the paper\'s PDF can be shown; one without has no button',
    !!(await pg.$('[data-testid=paper-miss][data-sec=QR][data-n="5"] [data-testid=paper-miss-show]')) && !(await pg.$('[data-testid=paper-miss][data-sec=QR][data-n="9"] [data-testid=paper-miss-show]')));
  await pg.click('[data-testid=paper-miss][data-sec=QR][data-n="5"] [data-testid=paper-miss-show]');
  await pg.waitForSelector('[data-testid=paper-q-crop][data-state=drawn]', { timeout: 30000 }).catch(() => {});
  const drawn = await pg.$eval('[data-testid=paper-q-crop] canvas', (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60) dark++;
    return { w: c.width, h: c.height, dark: dark / (d.length / 4) };
  }).catch((e) => ({ err: String(e).slice(0, 120) }));
  check('and shows as the book prints it, cut out of the paper\'s own PDF', drawn.w > 50 && drawn.dark > 0.2 && drawn.dark < 0.6,
    JSON.stringify(drawn) + ' ' + (await pg.getAttribute('[data-testid=paper-question]', 'data-state').catch(() => 'no question block')));
  await pg.click('[data-testid=paper-miss][data-sec=QR][data-n="5"] [data-testid=paper-miss-show]');
  await pg.click('[data-testid=paper-misses-showall]');
  check('Show all the questions opens every one that has a place on the PDF', (await pg.$$('[data-testid=paper-question]')).length === 1);
  await pg.click('[data-testid=paper-misses-showall]');
  await pg.screenshot({ path: 'shot-paper.png', fullPage: true });
  await pg.setViewportSize({ width: 390, height: 844 }); await pg.emulateMedia({ colorScheme: 'dark' });
  await pg.waitForTimeout(300); await pg.screenshot({ path: 'shot-paper-phone-dark.png', fullPage: true });
  await pg.emulateMedia({ colorScheme: 'light' }); await pg.setViewportSize({ width: 1280, height: 900 });
  // Another device filed QR 9 and ticked VR 20 on a copy that never saw the tick
  // here, and is older as a whole: both sides' work has to survive the merge.
  const remoteRec = () => { try { return (JSON.parse(drive.body.split('\r\n\r\n').pop().split('\r\n--')[0]).mocks || {})[newId] || null; } catch { return null; } };
  const reached = await until(() => { const r = remoteRec(); return r && r.redone && r.redone['VR:3'] && r.redone['VR:3'].done && r.notes && r.notes['QR:5'] ? r : null; });
  check('the paper, its files, its ticks and its notes reach her record in Drive', !!reached && !!reached.def && Object.keys(reached.pages || {}).length === 4 && reached.def.name === 'Workbook practice test A');
  {
    const j = JSON.parse(drive.body.split('\r\n\r\n').pop().split('\r\n--')[0]);
    const later = new Date(Date.now() + 3600e3).toISOString(), r = j.mocks[newId];
    r.tags = { ...(r.tags || {}), 'QR:9': { sk: 'Data reasoning', at: later } };
    r.redone = { 'VR:20': { done: true, at: later } };
    r.notes = { 'QR:9': { why: 'A note made on the other device.', at: later } };
    r.at = new Date(Date.now() - 3600e3).toISOString();
    drive.body = JSON.stringify(j);
  }
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=paper-misses]');
  await pg.waitForFunction(() => (document.querySelector('[data-testid=paper-misses]') || { dataset: {} }).dataset.redone === '2', null, { timeout: 15000 }).catch(() => {});
  check('a tick, a skill and a note from another device merge in beside the ones made here, question by question',
    (await missAttr('VR', 3, 'redone')) === '1' && (await missAttr('VR', 20, 'redone')) === '1' && (await missAttr('QR', 9, 'skill')) === 'Data reasoning' && (await missAttr('QR', 5, 'skill')) === 'Fractions'
    && (await missAttr('QR', 9, 'note')) === '1' && (await missAttr('QR', 5, 'note')) === '1',
    `VR3 ${await missAttr('VR', 3, 'redone')} VR20 ${await missAttr('VR', 20, 'redone')} QR9 ${await missAttr('QR', 9, 'skill')} QR5 ${await missAttr('QR', 5, 'skill')}`);
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  check('with every section in, the paper is listed and counts in the score band',
    !!(await pg.$(`[data-testid=offline-card-${newId}]`)) && /Workbook practice test A/.test(await pg.textContent('[data-testid=band-card]')));
  await pg.evaluate((id) => { location.hash = '#/mock/' + id; }, newId); await pg.waitForSelector('[data-testid=paper-remove]');
  await pg.click('[data-testid=paper-remove]'); await pg.waitForSelector('[data-testid=paper-removed]');
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  check('removed, it leaves the list and the band, and her results stay in her record',
    !(await pg.$(`[data-testid=offline-card-${newId}]`)) && !/Workbook practice test A/.test(await pg.textContent('[data-testid=band-card]'))
    && /Workbook practice test A/.test(await pg.textContent('[data-testid=papers-removed]'))
    && (await pg.evaluate((id) => JSON.parse(localStorage.getItem('isee.v1')).mocks[id].entries.length, newId)) === 1);
  await pg.click('[data-testid=papers-removed] button'); await pg.waitForSelector('[data-testid=paper-restore]');
  await pg.click('[data-testid=paper-restore]');
  await pg.evaluate(() => { location.hash = '#/mock'; }); await pg.waitForSelector('[data-testid=band-card]');
  check('and it can be put back', !!(await pg.$(`[data-testid=offline-card-${newId}]`)));
  await pg.evaluate((id) => { location.hash = '#/mock/' + id; }, newId); await pg.waitForSelector('[data-testid=paper-remove]');
  await pg.click('[data-testid=paper-remove]'); await pg.waitForSelector('[data-testid=paper-removed]');
  // The remote goes back to the copy from before the stub's edits; the next save
  // merges the rest of the log into it.
  drive.body = offStash;
  await pg.evaluate(() => { location.hash = '#/mock/DGN'; }); await pg.waitForSelector('[data-testid=mock-corrections]');
  /* The score card is the one surface that knows WHICH wrong choice she made —
     it is sitting in `pick` — and for the whole life of the page it showed
     everyone who missed a question the same paragraph. The explanation can only
     describe the correct route, so a girl who picked 28 cm was told that 56 ÷ 4
     is 14 and never that 28 is what halving gets you. Read from the bundle
     rather than typed in here, because the sentence belongs to the content. */
  const wantWhy = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const q = b.mockItems.DGN.MA.find((x) => x.id === 'DGN-MA-023');
    return q && q.y ? q.y.A : null;
  });
  check('a mock item carries a per-choice why through to the bundle', !!wantWhy && /56/.test(wantWhy), wantWhy || 'no `y` on DGN-MA-023');
  /* Which skill group holds it is the app's decision, not this test's, so the
     groups are opened in turn until the row appears rather than guessing a
     lesson name that a mapping change would quietly invalidate. */
  let whyRow = null;
  const groupBtns = await pg.$$('[data-testid=miss-group-open]');
  for (let k = 0; k < groupBtns.length && !whyRow; k++) {
    await groupBtns[k].click();
    await pg.waitForTimeout(60);
    whyRow = await pg.$('[data-testid=miss-row][data-qid="DGN-MA-023"]');
  }
  /* The answer is hidden until she asks for it. A report of ninety-four misses that opens
     with every answer already given is a reading exercise: she scrolls, the answers go past,
     and nothing is re-thought. Her own answer stays in the open — it is hers, and hiding it
     would only make her hunt for what she is being asked about. */
  const shut = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid=miss-row]')];
    return {
      rows: rows.length,
      open: rows.filter((r) => r.querySelector('[data-testid=miss-row-why]')).length,
      askable: rows.filter((r) => r.querySelector('[data-testid=miss-row-answer]')).length,
      // her own pick is marked on the choice itself now, not printed as a "Your answer:" line
      mine: rows.filter((r) => r.querySelector('[data-choice][data-mine]')).length,
    };
  });
  check('a missed question keeps its answer until she asks for it',
    shut.rows > 0 && shut.open === 0 && shut.askable === shut.rows && shut.mine === shut.rows,
    `${shut.rows} rows · ${shut.open} already open · ${shut.askable} askable · ${shut.mine} marking her own answer`);
  /* And the whole question, as it was actually asked.
   *
   * The row printed the stem, then "Your answer: C" and "Correct: B" — two of the four
   * options, no passage, and no way to attempt the question again on the page that exists to
   * attempt it again. A reading stem without its passage says nothing at all, and 25 of the
   * 127 questions on every paper are reading. The owner found this by trying to use it.
   *
   * Her own pick is marked from the start, because she already knows what she put; the key
   * stays unmarked until she asks for the answer, which is the point of the tap. */
  const whole = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid=miss-row]')];
    return {
      rows: rows.length,
      fourChoices: rows.filter((r) => r.querySelectorAll('[data-testid=miss-row-choices] li').length === 4).length,
      mineMarked: rows.filter((r) => r.querySelector('[data-choice][data-mine]')).length,
      keyShown: rows.filter((r) => r.querySelector('[data-choice][data-key]')).length,
    };
  });
  check('a missed question shows all four choices, with her own marked',
    whole.rows > 0 && whole.fourChoices === whole.rows && whole.mineMarked === whole.rows,
    `${whole.rows} rows · ${whole.fourChoices} with four choices · ${whole.mineMarked} marking her answer`);
  check('and the right one is not marked until she asks', whole.keyShown === 0,
    `${whole.keyShown} rows gave the key away`);
  // The answer is behind a tap now — a report that opens with every answer already given is
  // a reading exercise, not a correction. Open this one row before reading its why.
  if (whyRow) await whyRow.$eval('[data-testid=miss-row-answer]', (b) => b.click()).catch(() => {});
  const rowWhy = whyRow ? await whyRow.$eval('[data-testid=why]', (e) => e.textContent.trim()).catch(() => '') : '';
  check('and the score card says it against the choice she actually made',
    !!wantWhy && rowWhy === wantWhy.trim(), rowWhy.slice(0, 90) || 'no why block in the miss row');
  /* Now the whole report rather than the one group that happens to be open.
   *
   * Only one skill opens at a time, so every check above has seen a single skill's worth of
   * rows — one row, as it happens — and said nothing about the other hundred and twenty-four.
   * That is how the owner's two findings survived a green suite: "the image/graph all
   * missing, only see the text part. and the options only remains 2". A reading stem with no
   * passage and a geometry stem with no figure are not harder questions, they are
   * unanswerable ones, and 25 of the 127 questions on every paper are reading.
   *
   * Each group is opened in turn and every row in it read: all four choices present, the
   * passage offered where the item has one, the figure drawn where the item has one, and
   * every revealed why the one belonging to the choice she actually made. The component
   * unmounts when its group closes, so each group's rows open with their answers hidden and
   * one click apiece reveals them — no toggle lands twice. */
  const want = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const out = { passage: [], figure: [], why: {} };
    for (const f of Object.keys(b.mockItems)) for (const sec of Object.keys(b.mockItems[f])) for (const q of b.mockItems[f][sec]) {
      if (q.p && b.passages[q.p]) out.passage.push(q.id);
      if (q.f) out.figure.push(q.id);
      if (q.y) out.why[q.id] = q.y;
    }
    return out;
  });
  const sweep = { rows: 0, four: 0, rc: 0, rcPassage: 0, figWant: 0, figGot: 0, bad: [] };
  const nGroups = (await pg.$$('[data-testid=miss-group-open]')).length;
  for (let k = 0; k < nGroups; k++) {
    await pg.click(`[data-testid=miss-group-open] >> nth=${k}`);
    await pg.waitForSelector('[data-testid=miss-row]');
    await pg.$$eval('[data-testid=miss-row-answer]', (bs) => bs.forEach((b) => b.click()));
    const got = await pg.evaluate((w) => {
      const out = { rows: 0, four: 0, rc: 0, rcPassage: 0, figWant: 0, figGot: 0, bad: [] };
      for (const row of document.querySelectorAll('[data-testid=miss-row]')) {
        const id = row.dataset.qid;
        out.rows++;
        if (row.querySelectorAll('[data-testid=miss-row-choices] li').length === 4) out.four++;
        if (w.passage.includes(id)) { out.rc++; if (row.querySelector('[data-testid=miss-row-passage]')) out.rcPassage++; }
        if (w.figure.includes(id)) { out.figWant++; if (row.querySelector('[data-testid=figure]')) out.figGot++; }
        const picked = row.querySelector('[data-choice][data-mine]');
        const letter = picked ? picked.dataset.choice : null;
        const wantWhy = letter && w.why[id] && w.why[id][letter] ? w.why[id][letter].trim() : null;
        const el = row.querySelector('[data-testid=why]');
        const gotWhy = el ? el.textContent.trim() : null;
        if (wantWhy !== gotWhy) out.bad.push(`${id}: wanted ${wantWhy ? 'the why for ' + letter : 'none'}, got ${gotWhy ? 'other text' : 'none'}`);
      }
      return out;
    }, want);
    for (const key of ['rows', 'four', 'rc', 'rcPassage', 'figWant', 'figGot']) sweep[key] += got[key];
    sweep.bad.push(...got.bad);
  }
  check('every miss in the report shows all four choices',
    sweep.rows > 0 && sweep.four === sweep.rows,
    `${sweep.rows} rows across ${nGroups} skills · ${sweep.four} with four choices`);
  check('and a reading miss can show the passage it was asked about',
    sweep.rc > 0 && sweep.rcPassage === sweep.rc,
    `${sweep.rc} reading rows · ${sweep.rcPassage} offering their passage`);
  /* The diagnostic is the one form with no figures — they were added on 4 October and DGN
     predates them (115 across M01–M03, 0 here) — so this says nothing today and starts
     saying something the day DGN gains one. The claim itself is made where figures exist,
     against the same renderer, under "a bank question with a figure draws it" below. */
  check('and a miss with a figure draws it', sweep.figGot === sweep.figWant,
    `${sweep.figWant} rows whose item has a figure · ${sweep.figGot} drew one`);
  const whyAudit = sweep.bad;
  check('and never one belonging to a choice she did not pick', whyAudit.length === 0, whyAudit.slice(0, 2).join(' | ') || 'every row matches its own pick');
  await pg.evaluate(() => { location.hash = '#/mock/DGN'; }); await pg.waitForSelector('[data-testid=mock-corrections]');
  await pg.click('[data-testid=mock-corrections]');
  await pg.waitForSelector('[data-testid=choice]');
  check('corrections drill opens as a runner', /Corrections/.test(await body(pg)));

  console.log('== essay review');
  // a review made outside the app arrives as a link: #/import/<base64url JSON>
  const review = { target: { kind: 'essay', wk: 'W2' }, at: '2026-09-05T18:00:00Z', reviewer: 'Claude, asked by Dad', source: 'her progress file in Google Drive', summary: 'You changed your mind on the page, and the reader can see why.', strengths: ['The seed experiment is a real, specific detail.'], suggestions: ['Say what you said to your friend when you gave up the volcano.'], next: 'Add one sentence of dialogue.', rubric: { Specificity: 3, Structure: 2, Bogus: 9 } };
  const payload = Buffer.from(JSON.stringify(review)).toString('base64url');
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, payload);
  await pg.waitForSelector('[data-testid=import-preview]');
  check('an import link previews the review before adding it', /Essay · W2/.test(await body(pg)) && /Claude, asked by Dad/.test(await body(pg)));
  await pg.click('[data-testid=import-add]');
  await pg.waitForSelector('[data-testid=essay-review]');
  const rvText = await pg.textContent('[data-testid=essay-review]');
  check('adding it opens the essay with the review under the prompt',/#\/essay\/W2$/.test(await pg.evaluate(() => location.hash)) && /seed experiment is a real/.test(rvText) && /For next week/.test(rvText) && /Google Drive/.test(rvText));
  check('rubric chips use the content rubric and drop unknown dimensions', /Specificity · 3/.test(await pg.textContent('[data-testid=review-rubric]')) && !/Bogus/.test(rvText));
  check('the review is stored with her progress and marked read', await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const r = s.reviews['essay:W2:2026-09-05']; return !!r && r.target.wk === 'W2' && r.v === 1 && !!s.reviewsSeen['essay:W2:2026-09-05']; }));
  await pg.evaluate(() => { location.hash = '#/essay'; }); await pg.waitForSelector('[data-testid=essay-reviewed-W2]');
  check('the week card says Reviewed, with no dot once read', (await pg.$eval('[data-testid=essay-reviewed-W2]', (e) => e.dataset.unread)) === '0');
  // a second review lands from Drive while she is away: a dot in the sidebar, a job on Today
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.reviews['essay:W3:2026-09-06'] = { id: 'essay:W3:2026-09-06', v: 1, target: { kind: 'essay', wk: 'W3' }, at: '2026-09-06T18:00:00Z', reviewer: 'Mum', summary: 'A brave start.', strengths: [], suggestions: [], next: '' }; localStorage.setItem('isee.v1', JSON.stringify(s)); location.hash = '#/'; });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=today]');
  check('an unread review is a dot in the sidebar and a job on Today', (await pg.$('[data-testid=reviews-new]')) !== null && /Essay · W3 · read the review/.test(await pg.textContent('[data-testid=today-jobs]')));
  // the paste box, for a phone that cannot open the long link
  await pg.evaluate(() => { location.hash = '#/import'; }); await pg.waitForSelector('[data-testid=import-text]');
  await pg.fill('[data-testid=import-text]', 'not a review'); await pg.click('[data-testid=import-paste-add]');
  check('a bad paste is refused in plain words', /does not look like a review/.test(await body(pg)));
  await pg.fill('[data-testid=import-text]', JSON.stringify({ target: { kind: 'mock', form: 'DGN' }, summary: 'You fixed the board and told the story straight.', reviewer: 'Dad' }));
  await pg.click('[data-testid=import-paste-add]'); await pg.waitForSelector('[data-testid=essay-review]');
  check('a pasted review of the mock essay opens on that essay', /#\/mock\/DGN\/ESSAY$/.test(await pg.evaluate(() => location.hash)) && /fixed the board/.test(await pg.textContent('[data-testid=essay-review]')));

  // a weekly digest: same import path, lands on the checklist, its follow-ups become items
  const digest = { target: { kind: 'week', wk: 'W2' }, at: '2026-09-13T18:00:00Z', reviewer: 'Claude, asked by Dad', summary: 'A strong week — the review pile went to zero.', strengths: ['You cleared every due question.'], suggestions: ['Read the RC question twice before the choices.'], next: 'One mixed set early in the week.', actions: [{ text: 'Redo the W1 verbal set that still has misses', wk: 'W3', path: '/run/vr/W1/1' }, { text: 'Ask about "subordinate"', wk: 'W2' }] };
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, Buffer.from(JSON.stringify(digest)).toString('base64url'));
  await pg.waitForSelector('[data-testid=import-add]');
  await pg.click('[data-testid=import-add]');
  await pg.waitForSelector('[data-testid=essay-review]');
  check('a week digest opens on that week\'s checklist', /#\/checklist\/W2$/.test(await pg.evaluate(() => location.hash)) && /How the week went/.test(await pg.textContent('[data-testid=essay-review]')));
  check('the digest lists its follow-ups with the week each belongs to', /W3/.test(await pg.textContent('[data-testid=review-actions]')) && /Redo the W1 verbal set/.test(await pg.textContent('[data-testid=review-actions]')));
  const wkBody = await body(pg);
  check('a follow-up for this week becomes a checklist row', /Follow-up/.test(wkBody) && /Ask about "subordinate"/.test(wkBody));
  await pg.evaluate(() => { location.hash = '#/checklist/W3'; }); await pg.waitForSelector('[data-testid=ck-item]');
  check('a follow-up aimed at a later week lands in that week', /Redo the W1 verbal set/.test(await body(pg)));
  // ticking one sticks, and it is not counted as plan progress
  const beforePct = await pg.textContent('[data-slot=card-action]');
  await pg.click('[data-testid=ck-item][data-done="0"] >> nth=-1 >> button >> nth=0');
  await pg.waitForTimeout(250);
  check('plan progress ignores follow-ups', (await pg.textContent('[data-slot=card-action]')) === beforePct, beforePct);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=ck-item]');
  check('a ticked follow-up stays ticked', (await pg.$$eval('[data-testid=ck-item][data-done="1"]', (n) => n.length)) >= 1);
  // a monthly digest can point work at any week
  const monthly = { target: { kind: 'month', m: '2026-09' }, at: '2026-09-30T18:00:00Z', reviewer: 'Mum', summary: 'September in one page.', strengths: ['Eight reading days.'], suggestions: [], actions: [{ text: 'Book the October mock slot', wk: 'W4' }] };
  await pg.evaluate((p) => { location.hash = '#/import/' + p; }, Buffer.from(JSON.stringify(monthly)).toString('base64url'));
  await pg.waitForSelector('[data-testid=import-add]'); await pg.click('[data-testid=import-add]');
  await pg.waitForSelector('[data-testid=essay-review]');
  check('a month digest opens on that month', /#\/checklist\/month\/2026-09$/.test(await pg.evaluate(() => location.hash)) && /How the month went/.test(await pg.textContent('[data-testid=essay-review]')));
  await pg.evaluate(() => { location.hash = '#/checklist/W4'; }); await pg.waitForSelector('[data-testid=ck-item]');
  check('a month digest can put an item in a named week', /Book the October mock slot/.test(await body(pg)));

  console.log('== instant marking');
  await pg.evaluate(() => { location.hash = '#/run/vr/W3/0'; });
  await fromTheTop(pg);
  check('instant marking is on by default in practice', /Instant on/.test(await pg.textContent('[data-testid=instant-toggle]')));
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.waitForSelector('[data-testid=reveal]');
  const marks = await pg.$$eval('[data-testid=choice]', (n) => n.map((e) => e.getAttribute('data-mark')));
  check('the key is marked right and exactly one row is marked', marks.filter((m) => m === 'right').length === 1, marks.join(','));
  // the transition has to settle before the colour is readable
  await pg.waitForTimeout(400);
  const badge = await pg.$eval('[data-testid=choice][data-mark=right] >> nth=0', (e) => getComputedStyle(e.querySelector('span')).backgroundColor);
  check('the right answer actually turns green, not just gets an attribute', badge === 'rgb(26, 141, 85)', badge);
  await pg.click('[data-testid=choice] >> nth=2');
  check('an answered question cannot be changed', (await pg.$$eval('[data-testid=choice][data-state=checked]', (n) => n.length)) === 1);
  await pg.click('[data-testid=instant-toggle]');
  check('instant can be turned off', /Instant off/.test(await pg.textContent('[data-testid=instant-toggle]')) && (await pg.$('[data-testid=reveal]')) === null);
  await pg.click('[data-testid=instant-toggle]');
  check('sound has a mute control in the header', (await pg.$('[data-testid=mute-toggle]')) !== null);

  console.log('== the Base');
  await pg.evaluate(() => { location.hash = '#/base'; });
  await pg.waitForSelector('[data-testid=rooms]');
  const balBefore = +(await pg.textContent('[data-testid=base-balance]'));
  // the number, not the word for the currency: the world's nouns are still
  // placeholders until Sheila names them, and a test should not pin them down
  const priced = await pg.$$eval('[data-testid=room][data-built="0"] [data-slot=badge]', (n) => n.map((e) => parseInt((e.textContent || '').trim(), 10)));
  check('every unbuilt room shows a fixed price, none of them random', priced.length === 7 && priced.every((p) => p > 0), priced.join(','));
  check('nothing is built to start with', (await pg.$$eval('[data-testid=room][data-built="1"]', (n) => n.length)) === 0);
  // Every thing carries real care guidance and names where it came from, because
  // this is advice about a real animal and the content rule applies to it.
  const sources = await pg.$$eval('[data-testid=room] a[href^="https://"]', (n) => n.map((a) => a.href));
  check('each thing says what a cat needs and cites who says so', sources.length === 7 && new Set(sources).size > 1, sources.slice(0, 2).join(' '));
  // Building means getting the care question right. A wrong answer must cost
  // nothing and be answerable again: this is a child who wants a cat, and the
  // Den must never punish (hard rule 3).
  await pg.click('[data-testid=build-word-lab]');
  await pg.waitForSelector('[data-testid=care-check]');
  const key = await pg.$eval('[data-testid=care-check]', (e) => e.dataset.id);
  const wrongIdx = await pg.$$eval('[data-testid=care-choice]', (n) => n.length) - 1;
  await pg.click(`[data-testid=care-choice] >> nth=${wrongIdx}`);
  await pg.waitForSelector('[data-testid=care-why]');
  check('a wrong care answer explains itself and buys nothing', key === 'word-lab'
    && (await pg.$$eval('[data-testid=room][data-built="1"]', (n) => n.length)) === 0
    && +(await pg.textContent('[data-testid=base-balance]')) === balBefore);
  check('and it can simply be answered again', (await pg.$('[data-testid=retry-word-lab]')) !== null);
  await pg.click('[data-testid=retry-word-lab]');
  const rightIdx = await pg.$$eval('[data-testid=care-choice]', (n) => n.length);
  for (let k = 0; k < rightIdx; k++) {
    await pg.click(`[data-testid=care-choice] >> nth=${k}`);
    if (await pg.$('[data-testid=confirm-word-lab]')) break;
    await pg.click('[data-testid=retry-word-lab]');
  }
  await pg.click('[data-testid=confirm-word-lab]');
  await pg.waitForSelector('[data-testid=room][data-id=word-lab][data-built="1"]');
  const balAfter = +(await pg.textContent('[data-testid=base-balance]'));
  check('building a thing spends exactly its published price', balBefore - balAfter === 60, `${balBefore} -> ${balAfter}`);
  // Cat care is not ISEE practice and must never leak into the engine.
  check('and knowing about cats is not recorded as practice', await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    return !Object.keys(s.items || {}).some((k) => /care|cat|chip|collar/i.test(k)) && !s.catcare;
  }));
  check('a built room reports its lights from real mastery', (await pg.$('[data-testid=room][data-id=word-lab] [data-testid=room-light]')) !== null);
  // one wallet: Sparks spent on a room are not still available for a reward
  await pg.evaluate(() => { location.hash = '#/rewards'; });
  await pg.waitForSelector('[data-testid=wallet-balance]');
  check('the Base and the reward shelf draw on the same Sparks', +(await pg.textContent('[data-testid=wallet-balance]')) === balAfter, await pg.textContent('[data-testid=wallet-balance]'));
  await pg.evaluate(() => { location.hash = '#/base'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=rooms]');
  check('a built room survives a reload and cannot be un-built', (await pg.$eval('[data-testid=room][data-id=word-lab]', (e) => e.dataset.built)) === '1' && (await pg.$('[data-testid=build-word-lab]')) === null);
  // Real cats. The invented ones are labelled as invented, and the advocacy is
  // sourced the same way the care guidance is — and asks nobody for money.
  await pg.waitForSelector('[data-testid=real-cats]');
  await pg.click('[data-testid=real-cats-toggle]');
  await pg.waitForSelector('[data-testid=help-way]');
  const help = (await pg.textContent('[data-testid=real-cats]')).replace(/\s+/g, ' ');
  const helpSrc = await pg.$$eval('[data-testid=help-way] a[href^="https://"]', (n) => n.map((a) => a.href));
  check('every way of helping names who says so', helpSrc.length === (await pg.$$('[data-testid=help-way]')).length && helpSrc.length >= 4, helpSrc.length + ' sourced');
  check('and the page never asks for money or claims to be a charity',
    !/donate now|give now|your donation|we are a|our charity|support us/i.test(help), help.slice(0, 60));
  check('the invented cats say they are invented', /invented/i.test(await pg.textContent('[data-testid=collections]')));
  // The ending is announced only when it is true. A world that keeps telling you
  // how far off you are is a debt, and this one does not do those.
  check('nothing announces the ending before it has happened', (await pg.$('[data-testid=all-lit]')) === null);
  await pg.click('[data-testid=real-cats-toggle]');
  // Collections are earned, never bought: no price, no buy control, and the
  // count has to agree with the words the engine actually calls "known".
  await pg.waitForSelector('[data-testid=collections]');
  const coll = await pg.textContent('[data-testid=collections]');
  check('collections are earned, with nothing to buy and no rarity', !/Sparks|rare|chance|Build/i.test(coll), coll.slice(0, 80));
  // The shelf draws every cat she has MET, at the brightness the engine really
  // reports, so a half-learned word is a half-lit cat rather than absent. The
  // headline count still only ever counts the ones she genuinely knows —
  // drawing something must never be mistaken for having earned it.
  const shelfBefore = await pg.$$eval('[data-testid=word-card]', (n) => n.map((e) => e.dataset.status));
  check('nothing is known yet, so nothing on the shelf claims to be', shelfBefore.length > 0 && shelfBefore.every((s) => s !== 'known'), shelfBefore.join(',') || 'empty');
  check('the headline count counts only what is known, not everything drawn', /\b0 \/ \d+/.test(coll), coll.slice(0, 90));
  // Now make one word genuinely known — explained on one day, answered right in
  // the quiz on another — and the card must appear without anything being stored
  // about the collection itself.
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items['w:benign'] = {
      hist: [{ at: '2026-09-04T10:00:00Z', ok: true, ms: 3000, ctx: 'vocab', pick: 'A' }],
      explain: { at: '2026-09-02T10:00:00Z', conf: 3 },
      cleared: '2026-09-04T10:00:00Z',
      due: '2099-01-01T00:00:00Z',
      at: '2026-09-04T10:00:00Z',
    };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    location.hash = '#/base';
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=word-cards]');
  check('knowing a word for real puts its card on the shelf', /benign/.test(await pg.textContent('[data-testid=word-cards]')));
  check('and the collection is derived, not stored anywhere', await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); return !s.collection && !s.cards && !(s.base && Object.keys(s.base).some((k) => k.includes('card'))); }));
  // The cat itself. Its coat comes out of the word and its brightness out of the
  // engine, and neither is written down anywhere — so the same word is the same
  // cat on every device, and a cat cannot be brighter than the record behind it.
  check('the word she now knows is drawn Radiant', (await pg.$eval('[data-testid=word-card][data-status=known] [data-testid=glim]', (e) => e.dataset.stage)) === 'Radiant');
  const coats = await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => e.dataset.word + ':' + e.dataset.marking + ':' + e.dataset.coat));
  check('every cat is drawn, not fetched — nothing on the shelf is an image', (await pg.$$('[data-testid=word-cards] img')).length === 0 && coats.length > 1);
  check('two different words are two different cats', new Set(coats).size === coats.length, coats.slice(0, 3).join(' | '));
  // Coats are real cats from a closed list, not points on a colour wheel: the
  // first version generated lilac and mint-green cats, which exist nowhere.
  const REAL = ['brown-tabby', 'ginger-tabby', 'silver-tabby', 'golden-shaded', 'tuxedo', 'black', 'blue', 'cream', 'seal-point', 'calico', 'tortoiseshell', 'white'];
  const kinds = await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => e.dataset.marking + '|' + e.dataset.build));
  check('every cat is a coat you could actually meet', kinds.every((k) => REAL.includes(k.split('|')[0])), [...new Set(kinds.map((k) => k.split('|')[0]))].join(','));
  // Hovering any cat says what it is. Coat and build, never "breed": a
  // tortoiseshell is a coat found on many breeds and a tuxedo is not a breed at
  // all, so naming one would invent a fact. Asserted against the same closed
  // list, so a coat added without a label fails here rather than showing
  // "undefined shorthair" to a ten-year-old.
  const kinds2 = await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => e.getAttribute('aria-label')));
  const BUILDS2 = ['shorthair', 'longhair', 'oriental'];
  check('and hovering it says which coat and build it is',
    kinds2.length > 1 && kinds2.every((t) => BUILDS2.some((bd) => t.includes(' ' + bd + ' ·')) && !/undefined/.test(t)),
    kinds2[0]);
  check('and it can be asked to speak, wherever it is drawn',
    (await pg.$$('[data-testid=word-cards] [data-testid=hear-glim]')).length === kinds2.length);
  // A shelf of cats holding perfectly still reads as a sprite sheet. They flick
  // an ear instead — rarely, and each on its own clock, because forty cats
  // twitching in unison would look like machinery rather than animals. The
  // delays come from the same hash as the coat, so this is about the stagger
  // existing at all, not about any particular value.
  const earDelays = await pg.$$eval('[data-testid=word-cards] [data-testid=glim] g[style*="glim-ear"]',
    (n) => n.map((e) => getComputedStyle(e).animationDelay));
  // Counts the property, not the shelf: how many cats she has met by this point
  // is a fact about the suite, and pinning it here would make this fail the day
  // someone adds a word. Ears exist, and they do not all move together.
  // The Glimbook draws cats she has MET and none that she has not. The unseen
  // shelf — the unmet words drawn small and high, on the logic that a cat which
  // does not know you keeps its distance — is refused in docs/cats.md §8, and
  // this is the refusal made mechanical rather than remembered. There are about
  // 160 precision words, so that shelf is 160 un-lit animals that are not hers,
  // and the badge above already says the same thing as a fraction. A number she
  // has not reached is a number; a cat she has not reached is a cat waiting,
  // which is §9's bar inching toward 115 with a face drawn on it.
  const bookCats = await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => e.dataset.stage));
  check('the Glimbook draws no cat she has never met',
    bookCats.length > 0 && !bookCats.includes('Unseen'),
    `${bookCats.length} cats, none Unseen`);

  check('a shelf of cats is not perfectly still, and does not twitch in unison',
    earDelays.length >= 2 && new Set(earDelays).size > 1, `${earDelays.length} ears, ${new Set(earDelays).size} different delays`);
  // Making biscuits. docs/cats.md §8 asked the Den for "settle, knead" and §4
  // only ever defined the first; this is the second, and it is what replaced the
  // loaf — which was refused on cat anatomy rather than on difficulty, because a
  // loaf faked by squashing this silhouette is the hunched posture, and a hunched
  // cat with its head low is the one that is in pain.
  const paws = await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => {
    const w = [...e.querySelectorAll('[data-testid=glim-knead]')];
    return { n: w.length, names: w.map((g) => getComputedStyle(g).animationName).join('+'),
             delays: w.map((g) => getComputedStyle(g).animationDelay).join('+'),
             dur: w.length ? getComputedStyle(w[0]).animationDuration : '', stage: e.dataset.stage };
  }));
  check('every cat on the shelf has two paws and both of them knead',
    paws.length >= 2 && paws.every((p) => p.n === 2 && p.names === 'glim-knead+glim-knead'), `${paws.length} cats, ${paws[0] ? paws[0].names : 'none'}`);
  // A cat kneads one paw and then the other; both at once is a cat doing push-ups.
  check('and it does them one paw after the other, not both at once',
    paws.every((p) => new Set(p.delays.split('+')).size === 2), paws[0] ? paws[0].delays : '');
  check('and no two cats on the shelf knead in time with each other',
    new Set(paws.map((p) => p.delays)).size > 1, `${new Set(paws.map((p) => p.delays)).size} different pairs across ${paws.length} cats`);
  // A bout, not a machine: four presses inside the first tenth of the cycle and
  // then stillness. If the cycle ever shortens to something a person would watch,
  // it has stopped being a thing noticed out of the corner of an eye.
  check('and it is a bout now and then rather than a paw going up and down forever',
    paws.every((p) => parseFloat(p.dur) >= 20), paws[0] ? paws[0].dur : '');
  // Never a readout of mastery. If the knead were gated on stage, a child could
  // read it as the cats she knows being happy and the ones she does not being
  // unhappy — a Signal, and a false one. Decoration has to stay decoration.
  // The word shelf can be all one brightness, so asking it this question proves
  // nothing. The skill crests are the one place on the site where the whole range
  // of brightnesses is on screen at once, so they are where the question has an
  // answer: every distinct stage present must knead, and there must be more than
  // one of them, or this check is passing on an empty room.
  const crestKnead = await pg.$$eval('[data-testid=skill-crest] [data-testid=glim]',
    (n) => n.map((e) => e.dataset.stage + ':' + e.querySelectorAll('[data-testid=glim-knead]').length));
  const stagesSeen = new Set(crestKnead.map((c) => c.split(':')[0]));
  check('every brightness of cat kneads the same — it is decoration, never a second score',
    stagesSeen.size > 1 && crestKnead.every((c) => c.endsWith(':2')),
    `${stagesSeen.size} brightnesses: ${[...stagesSeen].join(',')}`);
  // §4's resting-frame rule, and the reason this replaced the loaf: a loaf is an
  // END state, so with animation deleted the reader would get the sit and never
  // the loaf — invisible on the machine it was written on. A knead rests at
  // transform:none, which is byte-for-byte the cat that ships today.
  await pg.emulateMedia({ reducedMotion: 'reduce' });
  const still = await pg.$eval('[data-testid=word-cards] [data-testid=glim-knead]', (e) => getComputedStyle(e).transform);
  check('with motion reduced the paws are exactly where they have always been',
    still === 'none' || still === 'matrix(1, 0, 0, 1, 0, 0)', still);
  await pg.emulateMedia({ reducedMotion: null });
  check('and a real build, not just a colour', kinds.every((k) => ['short', 'long', 'slim'].includes(k.split('|')[1])), [...new Set(kinds.map((k) => k.split('|')[1]))].join(','));
  const benignCoat = coats.find((c) => c.startsWith('benign:'));
  // A skill is a cat too, and this is the only place all six brightnesses get
  // used — words never reach Bright. The badge still counts the Radiant ones
  // only: drawing a half-lit skill must not be mistaken for finishing it.
  const crestStages = await pg.$$eval('[data-testid=skill-crest]', (n) => n.map((e) => e.dataset.level + '/' + e.querySelector('[data-testid=glim]').dataset.stage));
  const collText = (await pg.textContent('[data-testid=collections]')).replace(/\s+/g, ' ');
  const crestBadge = /· skills[\s\S]*?(\d+) \/ (\d+)/.exec(collText);
  check('every skill she has practised is drawn, at the level the engine reports', crestStages.length > 0, crestStages.slice(0, 3).join(' | '));
  check('the level a skill reports and the face it wears can never disagree',
    crestStages.every((c) => {
      const [level, stage] = c.split('/');
      return { 'Not started': 'Unseen', Started: 'Glimpsed', 'Needs work': 'Flickering', Familiar: 'Steady', Proficient: 'Bright', Mastered: 'Radiant' }[level] === stage;
    }), crestStages.slice(0, 2).join(' | '));
  check('and only the Radiant ones count as earned',
    !!crestBadge && +crestBadge[1] === crestStages.filter((c) => c.endsWith('/Radiant')).length && +crestBadge[2] === crestStages.length,
    crestBadge ? `badge ${crestBadge[1]}/${crestBadge[2]}, drawn ${crestStages.length}` : 'no badge');
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=word-cards]');
  check('and the same word is the same cat after a reload — nothing about it is stored',
    (await pg.$$eval('[data-testid=word-cards] [data-testid=glim]', (n) => n.map((e) => e.dataset.word + ':' + e.dataset.marking + ':' + e.dataset.coat))).includes(benignCoat), benignCoat);

  console.log('== calendar');
  await pg.evaluate(() => { location.hash = '#/calendar'; });
  await pg.waitForSelector('[data-testid=test-date]');
  const cal = await body(pg);
  check('ISEE seasons, school sittings and deadlines present', /Fall testing season/.test(cal) && /Bush School/.test(cal) && /Application deadline/.test(cal));
  // The timeline says the world's own names for the two things on it, which the
  // rest of the app already used: a mock is a Long Night on mock.jsx, a plan week
  // is a Reach on the checklist. This page was the last calling them only "plan
  // week" and "mock exam", so a week was a Reach on one screen and something else
  // on the next — world.md §7's own recorded mistake, two names for one idea.
  check('plan weeks and mocks on the timeline, by the world\'s names',
    /W1 · Reach 1/.test(cal) && /Mock 1/.test(cal) && /Long Night/.test(cal) && /Reach · plan week/.test(cal));
  // Both names, never one instead of the other. This is the page her father
  // reads to know what is happening when, and a Long Night with no "mock exam"
  // beside it does not tell him an exam is being sat that week.
  check('and the plain words are still there for a grown-up reading the plan',
    /mock exam/i.test(cal) && /plan week/i.test(cal));
  check('today marker placed', (await pg.$('[data-testid=today-marker]')) !== null);
  check('known sittings offered as one-tap picks', (await pg.$$('[data-testid^=pick-]')).length >= 2);
  await pg.click('[data-testid=pick-bush-isee]');
  check('pick fills the date + format', (await pg.$eval('[data-testid=test-date]', (i) => i.value)) === '2026-10-24');
  // Thirty days from today, not a fixed date: 5 December was written here and passed, and a test
  // date in the past is rightly said to have happened, so there was no countdown to find.
  const ahead = await pg.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 30); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await pg.fill('[data-testid=test-date]', ahead);
  await pg.selectOption('#testFormat', { index: 3 });
  await pg.click('[data-testid=test-save]');
  await pg.waitForSelector('text=days to go');
  check('test day saved with countdown', /\d+ days to go/.test(await body(pg)));
  await pg.evaluate(() => { location.hash = '#/'; });
  await pg.waitForSelector('[data-testid=today]');
  check('dashboard shows days until the ISEE', /days until Sheila's ISEE/.test(await body(pg)));

  console.log('== checklist');
  /* A named plan week, not "whatever today is".
     This asked for `#/checklist` and then required the rows a PLAN WEEK has —
     the precision session, the sets, the essay. That held only while today
     happened to fall inside one of the eight, and the plan sets four weeks aside
     between them for the mocks and the correction work. On any of those
     twenty-eight days the page is right to show none of those rows and the check
     failed for being asked the wrong question. What it means to test is that a
     week's checklist lists that week's work, so it now says which week. */
  await pg.evaluate(() => { location.hash = '#/checklist/W2'; });
  await pg.waitForSelector('[data-testid=ck-item]');
  const wkText = await body(pg);
  check('week checklist lists VR precision, sets, essay, review', /Precision review/.test(wkText) && /Set 1/.test(wkText) && /Weekly essay/.test(wkText) && /review pile/i.test(wkText));
  const autoDone = await pg.$$eval('[data-testid=ck-item][data-done="1"]', (n) => n.length);
  check('finished work already ticked', autoDone >= 1, autoDone + ' ticked');
  await pg.fill('[data-testid=ck-add]', 'Tutor session Thursday'); await pg.press('[data-testid=ck-add]', 'Enter');
  await pg.waitForSelector('[data-testid=ck-custom]');
  await pg.click('[data-testid=ck-custom] >> button >> nth=0');
  await pg.waitForTimeout(300);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=ck-custom]');
  check('custom item persists, ticked', /Tutor session Thursday/.test(await body(pg)) && (await pg.$eval('[data-testid=ck-custom] span', (e) => e.className.includes('line-through'))));
  await pg.click('text=This month');
  await pg.waitForSelector('[role=tab][data-state=active]:has-text("This month")');
  check('month checklist has parent to-dos + plan weeks', /Parent to-dos/.test(await body(pg)) && /Plan weeks/.test(await body(pg)));
  await pg.click('[data-testid=ck-item][data-done="0"] >> nth=-1 >> button >> nth=0').catch(() => {});
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('text=plan tasks done');
  check('dashboard tile shows this week checklist progress', /\d+ of \d+ plan tasks done/.test(await body(pg)));
  await pg.waitForSelector('[data-testid=home-checklist]');
  /* Make the finished item rather than hope for one. Every row this tile draws is
     computed from her work, and none of them can be ticked by hand, so the "Show N done"
     fold does not exist until something is genuinely finished. On the first morning of a
     plan week nothing is: W4 opened on 28 September with eighteen open rows and no fold,
     and the old version of this check — which clicked the toggle the moment it arrived —
     timed out for a reason that had nothing to do with the code. It had only ever passed
     because the day it was written fell mid-week.

     Two fixes for this arrived at once and this is both of them, because they cover
     different halves. A quick-added item is the one thing on this card that can be
     finished on demand, and ticking it proves the fold hides and reveals a row. But a
     custom row is not what the tile is FOR, and its done state is stored rather than
     derived — so a finished plan set is seeded as well, which is the only way the
     `home-done` rows get drawn at all. Keeping just the custom half would have left the
     derived path unchecked on every date. */
  const seededWk = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let cur = 'W1';
    for (const w of b.weeks) if (new Date(b.starts[w.w] + 'T00:00:00') <= today) cur = w.w;
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.results[`vr:${cur}:0`] = { n: 9, right: 9, at: new Date().toISOString(), wrong: [], picks: {} };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    // whether the dashboard opens on a plan week at all: four weeks of the plan it
    // opens on a between-week (a mock's), where no plan set can be drawn
    const inWeek = b.weeks.some((w) => { const a = new Date(b.starts[w.w] + 'T00:00:00'), z = new Date(a); z.setDate(z.getDate() + 6); return a <= today && today <= z; });
    return { cur, inWeek };
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=home-checklist]');
  await pg.fill('[data-testid=home-ck-add]', 'Read 20 pages'); await pg.press('[data-testid=home-ck-add]', 'Enter');
  await pg.waitForSelector('[data-testid=home-custom]');
  check('quick-add from the dashboard lands on the week list', /Read 20 pages/.test(await body(pg)));
  const homeOpen = await pg.$$eval('[data-testid=home-checklist] [data-testid=ck-item][data-done="0"]', (n) => n.length);
  await pg.click('[data-testid=home-custom] >> button >> nth=0');
  await pg.waitForSelector('[data-testid=home-toggle-done]');
  const homeDoneShown = await pg.$$eval('[data-testid=home-checklist] [data-testid=ck-item][data-done="1"]', (n) => n.length);
  const folded = !/Read 20 pages/.test(await body(pg));
  check('dashboard checklist lists only what is left', homeOpen >= 1 && homeDoneShown === 0 && folded, `${homeOpen} open, ${homeDoneShown} done shown, ticked one ${folded ? 'folded away' : 'STILL LISTED'}`);
  await pg.click('[data-testid=home-toggle-done]');
  const unfolded = await pg.$$eval('[data-testid=home-checklist] .line-through', (n) => n.map((e) => e.textContent.trim()));
  check('finished work folds open on request', unfolded.includes('Read 20 pages'), unfolded.join(' | ') || 'nothing shown');
  if (seededWk.inWeek) {
    check('and a finished plan set is drawn there too, not only the custom row',
      (await pg.$$('[data-testid=home-done]')).length >= 1, `seeded vr:${seededWk.cur}:0`);
  } else {
    /* Today is a between-week — Mock 1's, from 19 October — and the dashboard opens
       on it, where no plan set is listed to be drawn done. This went red on 21
       October 2026 for that reason alone (CLAUDE.md, the check that reads the real
       calendar). The derived path is the same Row from the same stored result, so
       on those days it is checked on the week's own page instead. */
    await pg.evaluate((w) => { location.hash = '#/checklist/' + w; }, seededWk.cur);
    await pg.waitForSelector('[data-testid=ck-item]');
    const doneAuto = await pg.$$eval('[data-testid=ck-item][data-done="1"][data-auto="1"]', (n) => n.length);
    check('and a finished plan set is drawn there too, not only the custom row',
      doneAuto >= 1, `between-week today: checked on ${seededWk.cur}'s own page — ${doneAuto} derived rows done`);
    await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=home-checklist]');
  }
  check('dashboard points at the month parent to-dos', /parent to-do/.test(await body(pg)));

  /* Every noun the world defines has to be said somewhere. docs/cats.md opens
     with the survey that found four of them defined and used zero times, and
     calls finishing that language the largest available win — "the difference
     between a world and a set of screens". A noun nobody says is not a world,
     it is a glossary, and the failure is invisible in every screenshot. This is
     a source check rather than a page check on purpose: an unused export cannot
     be seen from inside the browser, which is exactly how four of them sat
     unspoken. */
  {
    const fs = require('fs');
    const world = fs.readFileSync(__dirname + '/src/lib/world.js', 'utf8');
    const keys = (world.split('export const W = {')[1].split('\n}')[0].match(/^ {2}(\w+):/gm) || []).map((k) => k.trim().replace(':', ''));
    const src = fs.readdirSync(__dirname + '/src/pages').map((f) => fs.readFileSync(__dirname + '/src/pages/' + f, 'utf8'))
      .concat(fs.readdirSync(__dirname + '/src/components').filter((f) => f.endsWith('.jsx')).map((f) => fs.readFileSync(__dirname + '/src/components/' + f, 'utf8')))
      .concat(fs.readdirSync(__dirname + '/src/lib').map((f) => fs.readFileSync(__dirname + '/src/lib/' + f, 'utf8')))
      .join('\n');
    const said = new Set([...src.matchAll(/W\.(\w+)/g)].map((m) => m[1]));
    const mute = keys.filter((k) => !said.has(k));
    check('every noun the world has is said somewhere', mute.length === 0, `${keys.length - mute.length} of ${keys.length}${mute.length ? ' · silent: ' + mute.join(', ') : ''}`);
  }

  console.log('== learning engine');
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=readiness-score]');
  check('readiness score on the dashboard', /^\d+$/.test((await pg.textContent('[data-testid=readiness-score]')).trim()));
  check('streak + effort points on the Today card', /streak/.test(await pg.textContent('[data-testid=today]')) && /\d+ \S+ this week/.test(await pg.textContent('[data-testid=today]')));
  await pg.evaluate(() => { location.hash = '#/score'; }); await pg.waitForSelector('[data-testid=score-parts]');
  // docs/cats.md §9, "no cat on the readiness number". The skill crests on this
  // page are cats, so the knead has to be withheld deliberately rather than by
  // luck — the one figure that must never be made to feel better than it is.
  check('nothing is making biscuits on the readiness number',
    (await pg.$$('[data-testid=glim-knead]')).length === 0 && (await pg.$$('[data-testid=glim]')).length > 0,
    `${(await pg.$$('[data-testid=glim]')).length} cats on the page, none kneading`);
  check('score page lists the six parts with weights', (await pg.$eval('[data-testid=score-parts]', (e) => e.children.length)) === 6 && (await pg.$('[data-testid=streak]')) !== null && /% of the score/.test(await body(pg)));
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=today]');
  // Two papers by now: the diagnostic sat here, and the paper sat on paper, which
  // counts in the band once every section is in (the owner's ruling, 4 October 2026).
  check('mock band on the dashboard, counting the paper sat on paper', /Estimated stanine \d(–\d)? from 2 mocks/.test(await body(pg)));
  // a fresh set with timing, pacing mode and cause tags
  await pg.evaluate(() => { location.hash = '#/run/rc/W3/0'; }); await fromTheTop(pg);
  await pg.click('[data-testid=pacing-toggle]'); await pg.waitForSelector('[data-testid=soft-timer]');
  check('pacing mode shows a soft timer against the budget', /\/ 60/.test(await pg.textContent('[data-testid=soft-timer]')));
  await pg.click('[data-testid=pacing-toggle]'); await pg.waitForTimeout(100);
  check('pacing mode toggles off', (await pg.$('[data-testid=soft-timer]')) === null);
  await runThrough(pg, 0);
  await pg.waitForSelector('[data-testid=score]');
  check('per-question pacing summary after a set', (await pg.$('[data-testid=pace-summary]')) !== null && /real-test budget 60 s/.test(await body(pg)));
  /* The score card shows the question as it was asked, not a summary of it. It used to print
     "Your answer: C. …" and "Correct: B. …" and stop — two of the four options, and for a
     Reading set no passage at all, so the card that exists to go back over a miss could not
     be used to attempt the question again. This is the same defect the mock's missed-question
     report had; the owner found it in both, from a run page: "you are not using the same
     component for all missed questions?" One component draws it everywhere now, so this is
     the check that keeps that true on the runner's side. */
  const asked = await pg.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid=every-question-choices]')].map((o) => o.closest('[data-slot=card]'));
    const missed = cards.filter((c) => c.querySelector('[data-testid=every-question-answer]'));
    return {
      cards: cards.length,
      missed: missed.length,
      four: cards.filter((c) => c.querySelectorAll('[data-testid=every-question-choices] li').length === 4).length,
      mine: cards.filter((c) => c.querySelector('[data-choice][data-mine]')).length,
      key: cards.filter((c) => c.querySelector('[data-choice][data-key]')).length,
      why: cards.filter((c) => c.querySelector('[data-testid=every-question-why]')).length,
      passage: document.querySelectorAll('[data-testid=every-question-passage]').length,
    };
  });
  check('a finished set shows every question as it was asked, all four choices',
    asked.cards > 0 && asked.four === asked.cards && asked.mine === asked.cards,
    `${asked.cards} cards · ${asked.four} with four choices · ${asked.mine} marking her answer`);
  check('and a reading question brings its passage with it', asked.passage === asked.cards,
    `${asked.passage} of ${asked.cards} offer their passage`);
  /* The answer waits to be asked for, on the cards that have one worth waiting for. She has
     the question, the four choices and her own marked wrong, so there are three left and a
     reason to think again before she is told. A card she got right keeps its explanation
     open: her answer is the key, so there is no suspense to hold back. */
  check('and a missed question keeps its answer until she asks',
    asked.missed > 0 && asked.key === asked.cards - asked.missed && asked.why === asked.cards - asked.missed,
    `${asked.cards} cards · ${asked.missed} missed · ${asked.key} marking the key · ${asked.why} showing an explanation`);
  await pg.$$eval('[data-testid=every-question-answer]', (bs) => bs.forEach((b) => b.click()));
  await pg.waitForTimeout(150);
  const revealed = await pg.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid=every-question-choices]')].map((o) => o.closest('[data-slot=card]'));
    return {
      key: cards.filter((c) => c.querySelector('[data-choice][data-key]')).length,
      why: cards.filter((c) => c.querySelector('[data-testid=every-question-why]')).length,
      ownWhy: cards.filter((c) => c.querySelector('[data-testid=why]')).length,
    };
  });
  check('and gives it when she does — the key, and why her own choice was wrong',
    revealed.key === asked.cards && revealed.why === asked.cards && revealed.ownWhy > 0,
    `${revealed.key} marking the key · ${revealed.why} explaining · ${revealed.ownWhy} naming her own mistake`);
  const missTags = await pg.$$('[data-testid=cause-tags]');
  check('every miss gets cause + confidence tags', missTags.length >= 1 && /of \d+ miss/.test(await body(pg)));
  await pg.click('[data-testid=cause-tags] >> nth=0 >> [data-testid=tag-careless]');
  await pg.click('[data-testid=cause-tags] >> nth=0 >> [data-testid=sure-no]');
  await pg.waitForTimeout(150);
  check('tag + confidence recorded', (await pg.$eval('[data-testid=cause-tags] >> nth=0', (e) => e.dataset.tag)) === 'careless' && /1 of \d+ miss/.test(await body(pg)));
  const rcRec = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const id = Object.keys(s.items).find((k) => k.startsWith('RC-') && s.items[k].tag === 'careless'); return s.items[id]; });
  check('learning record: miss scheduled for tomorrow with ms + tag', !!rcRec && rcRec.step === 0 && rcRec.due > new Date().toISOString() && rcRec.hist[rcRec.hist.length - 1].ms >= 0 && rcRec.sure === false);
  // spaced review: the migrated Week-1 misses are overdue -> due now
  await pg.evaluate(() => { location.hash = '#/review'; }); await pg.waitForSelector('[data-testid=cause-bar]');
  const rv = await body(pg);
  check('review page: migrated misses waiting at the door, cause breakdown shown', /\d+ at the door/.test(rv) && /Why misses happen/.test(rv));
  /* The ladder as the page tells it is the ladder the engine walks: 1 day, then 3,
     then the 21-day check-in. The page said "then a week" for a month, as README and
     AGENTS.md did, and the code never walked one — the second right day clears the
     miss. The numbers are the engine's own constants now, quoted, not retyped. */
  check('the review page tells the ladder the engine walks: 1 day, then 3, a look-in 21 days later, and no week',
    /after 1 day, then 3 —/.test(rv) && /look-in 21 days later/.test(rv) && !/then a week/.test(rv));
  const dueVR = +(await pg.textContent('[data-testid=due-vr]').catch(() => '0'));
  check('VR has due items (words rated shaky + misses)', dueVR >= 1, dueVR + ' due');
  // The button says how many questions the run will ask, not only how many are waiting:
  // "Let 27 in" opened a run of 49, two questions for each miss and one for each word.
  const letIn = await pg.textContent('[data-testid=start-review-vr]');
  await pg.click('[data-testid=start-review-vr]'); await pg.waitForSelector('[data-testid=choice]');
  const runTotal = (await pg.textContent('[data-testid=counter]')).split('/')[1].trim();
  check('the review button names the number of questions the run asks', new RegExp(`· ${runTotal} questions?\\b`).test(letIn), `${letIn.trim()} → a run of ${runTotal}`);
  await runThrough(pg, 1);
  await pg.waitForSelector('[data-testid=score]');
  /* Since 4 October 2026 a review asks two other questions in a miss's place
     (lib/engine.js, reviewItems), so most of what is answered here was never in
     the pile: a stand-in answered right has nothing to step — the miss it stood
     in for is what moves, through `for`. What must hold: a question answered as
     ITSELF and got wrong is a miss of its own, every precision word answered
     right steps forward (a word is asked as itself), and the misses were
     credited through their stand-ins. A wrong stand-in is the exception, and the
     check below it is where that is held. */
  const afterRv = await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const lastOf = (r, ctx) => { const h = (r.hist || []).filter((x) => x.ctx === ctx); return h[h.length - 1]; };
    // A stand-in is named by the `via` on the `again` entry it wrote onto the miss it stood for.
    const via = new Set();
    for (const r of Object.values(s.items)) for (const h of r.hist || []) if (h.ctx === 'again' && h.via) via.add(h.via);
    const answered = Object.entries(s.items).filter(([, r]) => lastOf(r, 'review'));
    const wrong = answered.filter(([, r]) => !lastOf(r, 'review').ok);
    const wrongStandIns = wrong.filter(([k]) => via.has(k));
    const wrongOwn = wrong.filter(([k]) => !via.has(k));
    const words = answered.filter(([k, r]) => k.startsWith('w:') && lastOf(r, 'review').ok);
    const credited = Object.values(s.items).filter((r) => { const a = lastOf(r, 'again'); return a && a.via; });
    return {
      n: answered.length,
      standInsWrong: wrongStandIns.length,
      standInsScheduled: wrongStandIns.filter(([, r]) => r.due && !r.cleared).length,
      standInsCounted: wrongStandIns.filter(([, r]) => (r.misses || 0) >= 1).length,
      ownWrong: wrongOwn.length,
      ownReset: wrongOwn.filter(([, r]) => r.step === 0 && r.due).length,
      words: words.length, wordsStepped: words.filter(([, r]) => r.step >= 1 || (r.cleared && r.due)).length,
      credited: credited.length,
    };
  });
  check('review answers recorded: a question answered as itself is a miss of its own, a right word steps forward, the misses are credited through their stand-ins',
    afterRv.n >= 1 && afterRv.ownReset === afterRv.ownWrong && afterRv.wordsStepped === afterRv.words && afterRv.credited >= 1, JSON.stringify(afterRv));
  /* A wrong stand-in is evidence, not a debt of its own.
   *
   * It used to go into the pile as a miss in its own right, needing its own two stand-ins on
   * two separate days. Since nothing can LEAVE the pile on the day it is worked — a miss
   * clears at step 2, and two answers on one day are one piece of evidence — the pile grew
   * after every session: from 19, one session of 38 questions left 22 at 92% right, 26 at 82%
   * and 31 at 68%, so below about 87% it grew without bound however much she worked. That is
   * what the owner saw as "the review number never goes down".
   * The answer still counts everywhere else, and still resets the miss it stood in for; only
   * the scheduling stops. Asserted on the miss count so the evidence half cannot be lost. */
  check('and a wrong stand-in does not become a miss of its own, so the pile cannot compound',
    afterRv.standInsWrong === 0 || (afterRv.standInsScheduled === 0 && afterRv.standInsCounted === afterRv.standInsWrong),
    `${afterRv.standInsWrong} stand-ins wrong · ${afterRv.standInsScheduled} put in the pile · ${afterRv.standInsCounted} counted as a miss on the question`);
  await pg.evaluate(() => { location.hash = '#/review'; }); await pg.waitForSelector('text=Review');
  check('review page shows scheduled items after a pass', /scheduled/.test(await body(pg)));

  /* The pile has to re-practise the SKILL, not re-ask the question.
   *
   * It used to hand back the stored item, so a missed question came round
   * verbatim on day 1, day 4 and at the check-in — same stem, same four options,
   * the key in the same position — and both of the correct answers that retire a
   * miss could be given from memory of the reveal she had just read. The pile was
   * a memory test for the answer. Precision words never had the fault, because
   * wordQuestion is keyed to todayKey() and rebuilds; this is the same idea for
   * the 1,002 bank questions, and this check is what stops it regressing to the
   * stored item, which no existing assertion would have noticed.
   *
   * It asserts the RELATIONSHIP rather than controlling which item is due, and
   * that is deliberate. Two earlier versions tried to seed one known miss and
   * both failed while the feature worked: the first wrote localStorage raw and
   * the page's own flush saved over it inside a second, and the second held the
   * write through setLs and then lost it to applySeed, which re-creates the
   * migrated records on every load and is documented as doing so. The pile's own
   * output is the honest fixture — whatever is due, the question served for it
   * must not be the question itself. */
  /* A mis-tap is not an answer.
   *
   * Instant mode is on by default and reveals on the first touch, with no way to take that
   * touch back — so on a phone a thumb landing on C was scored as an answer she never meant
   * to give. "I tapped the wrong one" sets the question aside: out of the score, out of the
   * denominator, and into the review pile so it comes back on a day when she has not just
   * seen the key. What keeps it honest is that she cannot answer it again in this sitting —
   * claiming a mis-tap gets her the question back, never a right answer, so there is nothing
   * to be gained by pressing it on a question she simply got wrong.
   */
  /* Every question she got wrong that week, in one place.
   *
   * The card named the skills — "Fractions x3" — and stopped there, so the only route to the
   * three questions was the subject page, opening set after set. At four sets a week that is
   * tedious; at thirty it does not get done. Each row keeps its answer behind its own tap,
   * the way the skill page and the mock report do. */
  await pg.evaluate(() => { location.hash = '#/checklist/W1'; });
  await pg.waitForSelector('[data-testid=week-recap]');
  await pg.waitForTimeout(400);
  const weekRoll = await pg.$('[data-testid=week-wrong-toggle]');
  check('a plan week can show the questions behind its slipped skills', !!weekRoll,
    weekRoll ? (await weekRoll.textContent()).trim() : 'no roll-up offered');
  if (weekRoll) {
    await weekRoll.click();
    await pg.waitForSelector('[data-testid=week-wrong-list]');
    const got = await pg.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid=week-wrong-row]')];
      return {
        rows: rows.length,
        claimed: +document.querySelector('[data-testid=week-wrong]').dataset.n,
        shut: rows.filter((r) => r.querySelector('[data-testid=week-wrong-row-answer]')).length,
      };
    });
    check('it lists every one of them, each with its answer still hidden',
      got.rows > 0 && got.rows === got.claimed && got.shut === got.rows,
      `${got.rows} questions · ${got.shut} with the answer hidden`);
  }

  console.log('== a mis-tap is not an answer');
  /* Start the set from nothing. A set that already has a result or a half-finished draft
     opens on its score card or part-way in, and the first version of this check waited
     thirty seconds for choices that were never going to appear. Clearing both is cheaper
     than depending on no earlier check having touched this set. */
  await setLs(pg,
    () => {
      const st = JSON.parse(localStorage.getItem('isee.v1'));
      delete st.results['vr:W5:0'];
      if (st.drafts) delete st.drafts['vr:W5:0'];
      localStorage.setItem('isee.v1', JSON.stringify(st));
    },
    () => { const st = JSON.parse(localStorage.getItem('isee.v1')); return !st.results['vr:W5:0'] && !(st.drafts || {})['vr:W5:0']; });
  await pg.evaluate(() => { location.hash = '#/run/vr/W5/0'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await fromTheTop(pg);
  // the Careful hold keeps the choices behind a countdown; wait it out if it is on
  await pg.waitForSelector('[data-testid=choice]', { timeout: 20000 });
  const slipQ = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid);
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.waitForSelector('[data-testid=reveal]');
  check('instant mode reveals on the first touch, and offers a way back out of it',
    !!(await pg.$('[data-testid=slip-toggle]')), 'slip control present on the reveal');
  await pg.click('[data-testid=slip-toggle]');
  await pg.waitForSelector('[data-testid=slipped]');
  const aside = await pg.evaluate(() => ({
    choices: document.querySelectorAll('[data-testid=choice]').length,
    next: !document.querySelector('[data-testid=next]').disabled,
    guess: !!document.querySelector('[data-testid=guess-toggle]'),
  }));
  check('setting it aside takes the choices away and still lets her move on',
    aside.choices === 0 && aside.next && !aside.guess, JSON.stringify(aside));
  // finish the set: a question set aside must be scored out of nothing and scheduled
  for (let k = 0; k < 30; k++) {
    if (!(await pg.$('[data-testid=question]'))) break;
    const c = await pg.textContent('[data-testid=counter]').catch(() => null);
    if (c === null) break;
    if (await pg.$('[data-testid=choice]')) await pg.click('[data-testid=choice] >> nth=1');
    await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const e = document.querySelector('[data-testid=counter]'); return !e || e.textContent !== b || !!document.querySelector('[data-testid=score]'); }, c, { timeout: 12000 }).catch(() => {});
  }
  await pg.waitForSelector('[data-testid=score]', { timeout: 15000 }).catch(() => {});
  await pg.waitForTimeout(1000);
  const slipRec = await pg.evaluate((id) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const r = s.items[id] || {}, h = (r.hist || []).slice(-1)[0] || {};
    const set = Object.values(s.results).find((v) => v && v.aside);
    return { ctx: h.ctx, due: !!r.due, misses: r.misses || 0, n: set ? set.n : null, aside: set ? set.aside : null };
  }, slipQ);
  check('it is recorded as a slip, counted as no miss, and put in the review pile',
    slipRec.ctx === 'slip' && slipRec.due && slipRec.misses === 0,
    `ctx ${slipRec.ctx} · due ${slipRec.due} · misses ${slipRec.misses}`);
  check('and the set is scored out of what she actually answered',
    slipRec.aside === 1 && slipRec.n === 9, `${slipRec.n} scored, ${slipRec.aside} set aside`);

  console.log('== a missed question comes back as a different question on its skill');
  await pg.evaluate(() => { location.hash = '#/review/qr'; });
  const servedEl = await pg.waitForSelector('[data-testid=question]').catch(() => null);
  const servedPair = servedEl ? await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null })) : null;
  check('the pile serves a stand-in, not the question she missed',
    !!servedPair && !!servedPair.standsFor && servedPair.standsFor !== servedPair.qid,
    servedPair ? `${servedPair.standsFor} -> ${servedPair.qid}` : 'no question served');
  const sameSkill = servedPair && servedPair.standsFor ? await pg.evaluate(async (o) => {
    const b = await (await fetch('content/bundle.json')).json();
    const find = (id) => { for (const s of Object.keys(b.subjects)) { const q = b.subjects[s].find((x) => x.id === id); if (q) return q } return null };
    const a = find(o.standsFor), c = find(o.qid);
    return a && c ? { a: a.sk, c: c.sk, same: (a.sk || '') === (c.sk || '') } : null;
  }, servedPair) : null;
  check('and the stand-in is on the same skill as the miss',
    !!sameSkill && sameSkill.same, sameSkill ? `${sameSkill.a} / ${sameSkill.c}` : 'could not resolve both');

  /* Answering them has to move the MISS along, or the stand-ins are a detour:
     recordAttempts advances the item that was answered, so without the `for`
     link the original kept its due date and came back verbatim anyway. Two
     different questions are asked for each miss (REVIEW_PER_MISS, the owner's
     "double the workload"), and the run records only when it ends, so every
     question in it is answered — correctly, keys read from the bundle. */
  const bundleKey = (qid) => pg.evaluate(async (qid) => {
    const b = await (await fetch('content/bundle.json')).json();
    for (const s of Object.keys(b.subjects)) { const q = b.subjects[s].find((x) => x.id === qid); if (q) return q.k; }
    for (const f of Object.values(b.mockItems)) for (const arr of Object.values(f)) { const q = arr.find((x) => x.id === qid); if (q) return q.k; }
    return null;
  }, qid);
  const servedFor = [];
  for (let k = 0; k < 80 && servedPair && (await pg.$('[data-testid=question]')); k++) {
    const cur = await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }));
    if (cur.standsFor === servedPair.standsFor) servedFor.push(cur.qid);
    const key = await bundleKey(cur.qid);
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click(`[data-testid=choice] >> nth=${Math.max(0, 'ABCD'.indexOf(key || 'A'))}`);
    await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 15000 });
  }
  const credited = servedPair ? await pg.evaluate((o) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const orig = s.items[o.standsFor] || {};
    const again = (orig.hist || []).filter((h) => h.ctx === 'again');
    return { step: orig.step, again: again.length, vias: again.map((h) => h.via), due: orig.due || null };
  }, servedPair) : null;
  check('two different questions are asked for the miss, never the miss itself',
    servedFor.length === 2 && new Set(servedFor).size === 2 && !servedFor.includes(servedPair.standsFor), JSON.stringify(servedFor));
  check('and answering them credits the miss they stood in for',
    !!credited && credited.again >= 2 && servedFor.every((q) => credited.vias.includes(q)),
    credited ? `again x${credited.again} via ${credited.vias.join(',')} · step ${credited.step}` : 'nothing recorded');

  /* The check-in asks two different questions too. By the owner's rule of
     4 October 2026 the question she got wrong is not asked again at any point —
     only when the bank holds nothing else on its skill. */
  const checkinSeeded = await setLs(pg,
    () => {
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      const id = Object.keys(s.items).find((k) => /^QR-/.test(k) && (s.items[k].hist || []).length);
      if (!id) return;
      const now = new Date(Date.now() - 1000).toISOString();
      s.items[id] = { ...s.items[id], cleared: now, due: now, step: 2 };
      localStorage.setItem('isee.v1', JSON.stringify(s));
      sessionStorage.setItem('checkinId', id);
    },
    () => { const id = sessionStorage.getItem('checkinId'); if (!id) return false; const r = JSON.parse(localStorage.getItem('isee.v1')).items[id]; return !!(r && r.cleared && r.due); });
  const checkinId = await pg.evaluate(() => sessionStorage.getItem('checkinId'));
  // The reload is the point: the page holds the whole store in memory, so an
  // edit that only reached localStorage is invisible to the route until it is
  // read back. setLs holds it past the flush window; this is what picks it up.
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/review/qr/checkin'; });
  await pg.waitForSelector('[data-testid=question]');
  const atCheckin = await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }));
  check('the check-in asks a different question too, never the one she missed',
    checkinSeeded && !!atCheckin.standsFor && atCheckin.standsFor !== atCheckin.qid, `${atCheckin.qid} (seeded ${checkinId}) standsFor=${atCheckin.standsFor}`);

  /* And the ones that came back and went wrong again.
   *
   * weekRecap's `slipped` list is new work only, on the reasoning that a miss during review
   * is the pile doing its job rather than a fresh problem. Fair for a count — and it left the
   * questions unreachable, which is the opposite of what a parent needs: a question missed
   * twice is exactly the thing that is not sticking. The two lists are kept apart and
   * labelled, so the week still reads honestly.
   *
   * Only what she actually answered is listed. A review serves a different question on the
   * skill and writes `review` on that one, while the miss it stood in for gets `again` with
   * `via` naming the question she really saw; listing the `via` rows would show her a
   * question she was never asked. */
  const curWk = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const t = new Date(); t.setHours(0, 0, 0, 0);
    let c = 'W1';
    for (const w of b.weeks) if (new Date(b.starts[w.w] + 'T00:00:00') <= t) c = w.w;
    return c;
  });
  /* The review misses this suite records are dated today, and today is inside a plan
     week only five weeks in eight: on a between-week (Mock 1's, from 19 October) the
     last week begun holds none of them, and the roll-up this looks for is not drawn.
     Found on 21 October 2026 as "W6: no review-miss roll-up" with nothing in the diff
     near it — the calendar failure CLAUDE.md names. So the week is given a review miss
     of its own, dated inside it, on the record the check-in just used: spliced in date
     order, so the latest answer on that question, and every level read off it, stay as
     they were. Through setLs, because it is an edit under a live page. */
  const seedAt = await pg.evaluate(async (w) => { const b = await (await fetch('content/bundle.json')).json(); return b.starts[w] + 'T12:00:00'; }, curWk);
  await setLs(pg,
    (at) => {
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      const id = sessionStorage.getItem('checkinId'), r = s.items[id];
      if (!r || (r.hist || []).some((h) => h.at === at)) return;
      r.hist = [...(r.hist || []), { at, ok: false, ms: 0, pick: 'A', ctx: 'review' }].sort((p, q) => Date.parse(p.at) - Date.parse(q.at));
      localStorage.setItem('isee.v1', JSON.stringify(s));
    },
    (at) => { const id = sessionStorage.getItem('checkinId'); const r = JSON.parse(localStorage.getItem('isee.v1')).items[id]; return !!(r && (r.hist || []).some((h) => h.at === at)); },
    12000, seedAt);
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate((w) => { location.hash = '#/checklist/' + w; }, curWk);
  await pg.waitForSelector('[data-testid=week-recap]');
  await pg.waitForTimeout(400);
  const revRoll = await pg.$('[data-testid=week-review-wrong-toggle]');
  check('a review answered wrong is reachable from the week it happened in', !!revRoll,
    revRoll ? `${curWk}: ${(await revRoll.textContent()).trim()}` : `${curWk}: no review-miss roll-up`);
  if (revRoll) {
    await revRoll.click();
    await pg.waitForSelector('[data-testid=week-review-wrong-list]');
    const split = await pg.evaluate(() => {
      const r = document.querySelector('[data-testid=week-review-wrong]');
      const n = document.querySelector('[data-testid=week-wrong]');
      return {
        review: r ? +r.dataset.n : 0,
        rows: document.querySelectorAll('[data-testid=week-review-wrong-row]').length,
        shut: [...document.querySelectorAll('[data-testid=week-review-wrong-row]')].filter((x) => x.querySelector('[data-testid=week-review-wrong-row-answer]')).length,
        newWork: n ? +n.dataset.n : 0,
        labelled: /What came back and went wrong again/.test(document.body.textContent),
      };
    });
    check('and is kept apart from what she missed on new work, each answer still hidden',
      split.rows === split.review && split.rows > 0 && split.shut === split.rows && split.labelled,
      `${split.review} came back wrong · ${split.newWork} wrong on new work · ${split.shut} hidden`);
  }

  /* Working the pile really does empty it, so these checks put it back when they are done.
     Without that they are not checks of their own but a change to every check after them:
     the focus-topic card below needs a maths skill with two misses still waiting, and it
     went red the first time this ran — not because anything was broken, because this had
     eaten its evidence. The drafts go too, so no later run resumes a half-done sitting. */
  const pileSnap = await pg.evaluate(() => JSON.stringify((JSON.parse(localStorage.getItem('isee.v1')) || {}).items || {}));
  const draftSnap = await pg.evaluate(() => JSON.stringify((JSON.parse(localStorage.getItem('isee.v1')) || {}).drafts || {}));
  /* A review sitting has to be finishable, because nothing is recorded until it is.
   *
   * `recordAttempts` runs once, inside the runner's finish(), which is reachable only from
   * the last question — there is no way to end a run early. A review was uncapped, two
   * questions for every miss however many were waiting, so a backlog of 146 Verbal misses
   * opened a run of 292. She answered some, left, and NOTHING was written: no reschedule, no
   * clear, the number unmoved. That is what the owner reported — "we didn't see the review
   * questions number go down even after finish some" — and then, from a second machine,
   * "review vr shows 41/292, but from this computer it is 1/292": the position is a draft,
   * and drafts are deliberately device-local (store.js saveDraft), so the work was not even
   * where she had left it. The stand-ins are re-seeded daily from todayKey(), so sigOf drops
   * that draft the next morning too.
   * The cap is the fix, and this is the check that keeps a sitting something she can finish. */
  await pg.evaluate(() => { location.hash = '#/review'; });
  await pg.waitForSelector('[data-testid=review-vr]');
  await pg.waitForTimeout(400);
  /* REVIEW_SITTING in src/lib/engine.js. Kept as a named number here because the point of
     the check is that there IS a cap and the run equals it — raised from 12 to 24 on 27
     October 2026 so the door can actually drain. If this and the engine disagree, the engine
     is right and this is stale; do not widen it to make a red line go away. */
  const REVIEW_CAP = 24;
  const sitting = await pg.evaluate(() => {
    const out = [];
    for (const card of document.querySelectorAll('[data-testid^=review-]')) {
      const btn = card.querySelector('[data-testid^=start-review-]');
      if (!btn) continue;
      const m = /Let (\d+) in · (\d+) question/.exec(btn.textContent.replace(/\s+/g, ' '));
      if (m) out.push({ sub: card.dataset.testid.slice(7), lets: +m[1], qs: +m[2] });
    }
    return out;
  });
  check('a review sitting is capped at one sitting, so it can be finished',
    sitting.length > 0 && sitting.every((x) => x.qs <= REVIEW_CAP && x.qs > 0),
    sitting.map((x) => `${x.sub}: let ${x.lets} in · ${x.qs} questions`).join(' | '));
  const biggest = sitting.slice().sort((a, c) => c.qs - a.qs)[0];
  await pg.click(`[data-testid=start-review-${biggest.sub}]`);
  await pg.waitForSelector('[data-testid=question]');
  const runTotalCap = +(await pg.textContent('[data-testid=counter]')).split('/')[1].trim();
  check('and the run it opens is that long, not the whole backlog',
    runTotalCap === biggest.qs && runTotalCap <= REVIEW_CAP, `${runTotalCap} questions`);
  const dueBefore = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const now = new Date().toISOString(); return Object.values(s.items || {}).filter((r) => r && r.due && !r.cleared && r.due <= now).length; });
  await runThrough(pg, 0);
  await pg.waitForSelector('[data-testid=score]');
  const dueAfter = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const now = new Date().toISOString(); return Object.values(s.items || {}).filter((r) => r && r.due && !r.cleared && r.due <= now).length; });
  check('and finishing it moves the number she is watching',
    dueAfter < dueBefore, `${dueBefore} due before the sitting -> ${dueAfter} after`);
  /* And a sitting she does not finish still counts.
   *
   * recordAttempts ran once, inside finish(), reachable only from the last question, so
   * walking away from a part-done sitting wrote NOTHING — the answers lived in a draft, and
   * drafts are device-local by design (store.js saveDraft), which is why the owner saw
   * "41/292" on one machine and "1/292" on another with neither number ever moving. The
   * answers are written when she leaves now, and the indices written are kept in the draft
   * so finishing later cannot write them a second time. The second half of this check is the
   * one that matters: a doubled answer would be a wrong record, not a missing one. */
  await pg.evaluate(() => { location.hash = '#/review'; });
  await pg.waitForSelector('[data-testid=review-vr]');
  await pg.waitForTimeout(400);
  const longest = await pg.evaluate(() => {
    let best = null;
    for (const card of document.querySelectorAll('[data-testid^=review-]')) {
      const btn = card.querySelector('[data-testid^=start-review-]');
      if (!btn) continue;
      const m = /Let \d+ in · (\d+) question/.exec(btn.textContent.replace(/\s+/g, ' '));
      if (m && (!best || +m[1] > best.qs)) best = { sub: card.dataset.testid.slice(7), qs: +m[1] };
    }
    return best;
  });
  // Needs a sitting long enough to leave part-done; two questions would finish themselves.
  if (longest && longest.qs >= 3) {
    await pg.click(`[data-testid=start-review-${longest.sub}]`);
    await pg.waitForSelector('[data-testid=question]');
    const part = [];
    const stopAt = Math.min(3, longest.qs - 1);
    for (let k = 0; k < stopAt; k++) {
      if (!(await pg.$('[data-testid=question]'))) break;
      part.push(await pg.$eval('[data-testid=question]', (e) => e.dataset.qid));
      const before = await pg.textContent('[data-testid=counter]');
      await pg.click('[data-testid=choice] >> nth=0');
      await pg.click('[data-testid=next]');
      await pg.waitForFunction((x) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== x || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 15000 });
    }
    // walk away without finishing
    await pg.evaluate(() => { location.hash = '#/'; });
    await pg.waitForTimeout(900);
    const kept = await pg.evaluate(({ ids, key }) => {
      const s = JSON.parse(localStorage.getItem('isee.v1')) || {};
      const n = (id) => (((s.items || {})[id] || {}).hist || []).filter((h) => h.ctx === 'review').length;
      const draft = (s.drafts || {})[key];
      return { written: ids.filter((id) => n(id) >= 1).length, counts: ids.map(n), marked: draft && Array.isArray(draft.recorded) ? draft.recorded.length : 0 };
    }, { ids: part, key: `review:${longest.sub}:due` });
    check('a sitting she walks away from still records what she answered',
      part.length > 0 && kept.written === part.length && kept.marked >= part.length,
      `${part.length} answered · ${kept.written} written · ${kept.marked} marked in the draft`);
    // back in, finish the rest, and nothing may be written twice
    await pg.evaluate(() => { location.hash = '#/review'; });
    await pg.waitForTimeout(400);
    const back2 = await pg.$(`[data-testid=start-review-${longest.sub}]`);
    if (back2) {
      await back2.click();
      await pg.waitForSelector('[data-testid=question], [data-testid=score]');
      await runThrough(pg, 0);
      await pg.waitForTimeout(600);
      const dbl = await pg.evaluate((ids) => {
        const s = JSON.parse(localStorage.getItem('isee.v1')) || {};
        return ids.map((id) => (((s.items || {})[id] || {}).hist || []).filter((h) => h.ctx === 'review').length);
      }, part);
      check('and finishing it later does not write those answers a second time',
        dbl.every((n) => n === 1), `review entries per question: ${dbl.join(', ')}`);
    }
  }
  /* Drafts go back exactly as they were, rather than being cleared: wiping them took out a
     vocabulary draft a later check builds on, and that check then resumed a run it was
     supposed to refuse. Putting a thing back means putting it back, not tidying up. */
  const pilePut = await setLs(pg, (snap) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items = JSON.parse(snap.items); s.drafts = JSON.parse(snap.drafts);
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, (snap) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    return JSON.stringify(s.items || {}) === snap.items && JSON.stringify(s.drafts || {}) === snap.drafts;
  }, 12000, { items: pileSnap, drafts: draftSnap });
  /* The page still holds the worked pile in memory and would save it back over the restore
     at its next flush, and renders from memory besides — so the restore only becomes real
     once the page has read it again. A reload alone is not enough: the app merges the Drive
     document on load, and the stub is holding the copy this sitting pushed, which comes
     straight back over the restore. The day has to be put back in BOTH stores, which is the
     same lesson the drive-rewind in the pile simulations taught. */
  const putBack = await pg.evaluate(() => localStorage.getItem('isee.v1'));
  drive.body = JSON.stringify({ ...JSON.parse(putBack), schema: 7, savedAt: new Date().toISOString() });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/review'; });
  await pg.waitForTimeout(1600);
  const pileBack = await pg.evaluate((snap) => {
    const s = JSON.parse(localStorage.getItem('isee.v1')) || {};
    const want = JSON.parse(snap), now = new Date().toISOString();
    const dueIn = (o) => Object.values(o).filter((r) => r && r.due && !r.cleared && r.due <= now).length;
    return { want: dueIn(want), got: dueIn(s.items || {}) };
  }, pileSnap);
  check('and the pile these checks worked is put back for the ones after them',
    pilePut === true && pileBack.got === pileBack.want,
    `${pileBack.got} due of ${pileBack.want} expected`);

  /* And in the plan's own between-weeks — Mock 1, Correction and retest, Mock 2. Those
   * spans had no recap at all, because weekRecap is keyed by a plan week, so a question
   * that came back and went wrong again during one of them could be reached from no page:
   * found on 20 October 2026, the first between-week day this suite ran on. A session of
   * its own, its clock on the Wednesday of the plan's first between-week, so the check
   * holds on any date, and seeded records: one review missed, one review right, and one
   * `again` with `via` — a stand-in she was never shown, which must not be listed. */
  console.log('== a between-week recaps its own days');
  const brk = await (async () => {
    const bun = JSON.parse(fs.readFileSync(path.join(DIST, 'content/bundle.json'), 'utf8'));
    const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
    const first = (bun.breaks || []).map((x) => { const m = /^([A-Z][a-z]{2})\s+(\d{1,2})/.exec(x.label || ''); return m ? { what: x.what, a: new Date(2026, MON[m[1]], +m[2]) } : null; }).filter(Boolean).sort((p, q) => p.a - q.a)[0];
    if (!first) return { err: 'the plan names no between-week' };
    const pad = (n) => String(n).padStart(2, '0'), key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const wed = new Date(first.a); wed.setDate(wed.getDate() + 2); wed.setHours(10, 0, 0, 0);
    const ids = bun.subjects.vr.filter((it) => it.w === 'W1').slice(0, 3).map((it) => it.id);
    const bc = await b.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      await bc.clock.install({ time: wed });
      await stubGoogle(bc);
      const bp = await bc.newPage();
      const bErrs = [];
      bp.on('pageerror', (e) => bErrs.push(e.message));
      bp.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) bErrs.push(m.text().split('\n')[0].slice(0, 160)); });
      await bp.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' });
      await signIn(bp);
      const seeded = await setLs(bp, ([wrong, right, unseen]) => {
        const s = JSON.parse(localStorage.getItem('isee.v1')), at = new Date().toISOString();
        const due = new Date(Date.now() + 86400e3).toISOString();
        s.items = s.items || {};
        s.items[wrong] = { hist: [{ at, ok: false, ms: 20000, pick: 'A', ctx: 'review' }], step: 0, streak: 0, due, cleared: null, misses: 1 };
        s.items[right] = { hist: [{ at, ok: true, ms: 20000, pick: 'B', ctx: 'review' }], step: 1, streak: 1, due, cleared: null };
        s.items[unseen] = { hist: [{ at, ok: false, ms: 0, ctx: 'again', via: wrong }], step: 0, due, cleared: null };
        localStorage.setItem('isee.v1', JSON.stringify(s));
      }, ([wrong, right, unseen]) => {
        /* The CONTENT, not just the keys. This asked only whether the three records existed,
           and they always do: backfill() builds one for every migrated answer the moment the
           page loads. So setLs was satisfied by records it had not written, the page's own
           flush put its copy straight back over the seed — measurably, within a few hundred
           milliseconds — and the recap below then found no review answers in the span and
           rendered nothing. The check had been reporting on a seed that never landed. */
        const it = (JSON.parse(localStorage.getItem('isee.v1')) || {}).items || {};
        const first = (id) => (((it[id] || {}).hist || [])[0] || {});
        return first(wrong).ctx === 'review' && first(right).ok === true && first(unseen).via === wrong;
      }, 12000, ids);
      if (seeded !== true) return { err: 'the seeded review answers would not hold past the page flush' };
      await bp.reload({ waitUntil: 'networkidle' });
      const spanId = 'B:' + key(first.a);
      await bp.evaluate((id) => { location.hash = '#/checklist/' + id; }, spanId);
      await bp.waitForSelector('[data-testid=week-recap][data-kind=break]');
      await bp.waitForTimeout(300);
      const held = await bp.$eval('[data-testid=span-held]', (e) => ({ reviewed: +e.dataset.reviewed, right: +e.dataset.right, text: e.textContent.replace(/\s+/g, ' ') })).catch(() => null);
      const toggle = await bp.$('[data-testid=week-review-wrong-toggle]');
      let rows = [];
      if (toggle) { await toggle.click(); await bp.waitForSelector('[data-testid=week-review-wrong-list]'); rows = await bp.$$eval('[data-testid=week-review-wrong-row]', (n) => n.map((e) => ({ qid: e.dataset.qid, shut: !!e.querySelector('[data-testid=week-review-wrong-row-answer]') }))); }
      const recap = (await bp.textContent('[data-testid=week-recap]')).replace(/\s+/g, ' ');
      return { what: first.what, spanId, held, toggle: !!toggle, rows, ids, noFigures: !/Accuracy/.test(recap) && !/\bSets\b/.test(recap), errs: bErrs };
    } catch (e) { return { err: e.message.split('\n')[0] }; }
    finally { await bc.close(); }
  })();
  check('a between-week says what its days held: the reviews, one of two right', !brk.err && !!brk.held && brk.held.reviewed === 2 && brk.held.right === 1 && /1 right/.test(brk.held.text), brk.err || `${brk.spanId} (${brk.what}): ${JSON.stringify(brk.held)}`);
  check('and a review answered wrong in it is reachable from its own page, answer hidden', !brk.err && brk.toggle && brk.rows.length === 1 && brk.rows[0].qid === brk.ids[0] && brk.rows[0].shut,
    brk.err || JSON.stringify(brk.rows));
  check('not the stand-in she was never shown, and no Sets or Accuracy figure for a week with no sets', !brk.err && !brk.rows.some((r) => r.qid === brk.ids[2]) && brk.noFigures, brk.err || `${brk.noFigures}`);
  check('and the between-week page throws nothing', !brk.err && brk.errs.length === 0, brk.err || brk.errs.join(' | '));

  // mixed set
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('[data-testid=mixed-start]');
  check('mixed set previews all four subjects', /Verbal · \d/.test(await body(pg)) && /Reading · \d/.test(await body(pg)));
  // And it names the places it crosses, which is what this page is FOR. The
  // design doc's instruction for it was "as subject" — give it one of the four
  // places — and a mixed set cannot have one, because being drawn from all four
  // at once is the whole point and the thing the real paper does.
  //
  // Built from the same counts the badges use, so it says what TODAY'S set
  // really crosses rather than reciting four names: the check reads the number
  // of places off the element and requires it to match the number of subjects
  // that actually have a question in the preview. A line that says the same
  // thing whatever is behind it would pass a looser check and be decoration.
  const places = await pg.$eval('[data-testid=mixed-places]', (e) => ({ n: +e.dataset.n, text: e.textContent })).catch(() => null);
  const withQs = (await pg.$$eval('[data-testid=mixed-start]', () => 0), await pg.evaluate(() => {
    const badges = [...document.querySelectorAll('[data-slot=badge]')].map((b) => b.textContent);
    return badges.filter((t) => /· [1-9]/.test(t)).length;
  }));
  check('the mixed page names the places today\'s set crosses',
    !!places && places.n === withQs && places.n > 0, places ? `${places.n} places, ${withQs} subjects with questions` : 'none');
  check('and it says them by the world\'s own names',
    !!places && /Wordwood|Deep Shelf|Weighbridge|Workyard/.test(places.text), places ? places.text.slice(0, 80) : '');
  /* The promotion contract. The number the page quotes and the number the engine
     enforces have to be one number — they were not, once: the page promised
     Mastered on a single right answer when skillLevel had never accepted fewer
     than two. So this seeds a skill into the exact state the claim is about and
     then checks the claim against the engine's own verdict, rather than reading
     the sentence and believing it.

     Every answer on record is cleared first and put back afterwards, because the
     claim is about one skill's standing among the others and a set built from
     whatever the earlier checks happened to answer is not a state anything can
     be asserted about. Clearing the records is not enough on its own: backfill()
     rebuilds one for every question in a stored set, so the stored sets go too. Three of one skill's Week 1 questions, all right ten days
     ago, one of them already carried by a mixed set five days ago: Proficient
     with one of the two promotions banked, so the page owes her "1 more". */
  /* The stub Drive serves back the last document the app uploaded, and the app
     merges it on every load — so a seed written to localStorage is undone by the
     first reload after it, silently and only sometimes, depending on which won
     the race. The remote is emptied for the length of this check and put back
     after, the same way the merge checks below do it. */
  const promoRemote = drive.body;
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const seeded = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const bySk = {};
    for (const it of (b.subjects.ma || [])) if (it.w === 'W1') (bySk[it.sk] = bySk[it.sk] || []).push(it.id);
    const sk = Object.keys(bySk).find((k) => bySk[k].length >= 3);
    const ids = bySk[sk].slice(0, 3);
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    sessionStorage.setItem('promo-stash', JSON.stringify(s));
    // `results` and `mocks` have to go with `items`: backfill() rebuilds a
    // learning record for anything answered in a stored set, so clearing the
    // records alone puts them straight back on the next load.
    s.items = {}; s.results = {}; s.mocks = {};
    ids.forEach((id, i) => {
      const hist = [{ at: day(10), ok: true, ctx: 'set' }];
      if (i === 0) hist.push({ at: day(5), ok: true, ctx: 'mixed' });
      s.items[id] = { hist, due: null, cleared: day(10) };
    });
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return { sk, ids };
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('[data-testid=promotion-plan]');
  const plan = await pg.$$eval('[data-testid=promotion-row]', (n) => n.map((x) => `${x.dataset.sk}:${x.dataset.needs}`));
  check('the mixed set names the skill it can lift, and what that skill still needs',
    plan.includes(`${seeded.sk}:1`), `seeded ${seeded.sk} | plan: ${plan.join(' | ') || 'empty'}`);
  /* And the number it quoted is the number that moves it: bank the second
     promotion by hand and the engine says Mastered. If the page and the engine
     ever disagree again, this fails rather than the page quietly lying. */
  await pg.evaluate((s0) => {
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items[s0.ids[1]].hist.push({ at: day(2), ok: true, ctx: 'mixed' });
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, seeded);
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/s/ma'; }); await pg.waitForSelector('[data-testid=skills]');
  // The skills card is the word bank's list now (components/tally.jsx), one row per skill.
  const mastered = await pg.evaluate((sk) => {
    const row = [...document.querySelectorAll('[data-testid=skill-row]')].find((r) => r.dataset.sk === sk);
    return row ? (row.textContent || '').replace(/\s+/g, ' ').trim() : null;
  }, seeded.sk);
  check('and one more promotion is exactly what it took — the engine agrees with the page',
    !!mastered && /Mastered/.test(mastered), String(mastered));
  /* The other half of the promise. "Two right in a mixed set or a mock" — and the
     mock half had never been true: a mock question has an id of its own, so no
     bank record ever carried a mock attempt, and skillLevel, walking bank ids,
     never saw one (0 of the 508 mock ids are bank ids). A mock question is filed
     under the bank skill its paper-style tag resolves to now (mockIdsFor), and a
     right answer on it, on a later day than the skill's first, is a promotion.
     Seeded like the check above: three of a skill's Week 1 questions right ten
     days ago — Proficient, nothing banked — and one of a paper's questions on that
     skill right two days ago, so the page owes her "1 more"; a second one, and the
     engine says Mastered. A different skill from the one above where there is one,
     so nothing the stub Drive hands back can bank a promotion for it. */
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const mockSeed = await pg.evaluate(async (avoid) => {
    const b = await (await fetch('content/bundle.json')).json();
    const S = b.learn.skills, A = b.learn.aliases || {};
    const learnName = (sk) => { if (S[sk]) return sk; const low = sk.trim().toLowerCase(), head = low.split(/[—–]/)[0].trim(); const hit = A[low] || A[head]; return hit && S[hit] ? hit : null; };
    const bySk = {};
    for (const it of b.subjects.ma) if (it.w === 'W1') (bySk[it.sk] = bySk[it.sk] || []).push(it.id);
    const table = new Set(b.subjects.ma.map((it) => it.sk));
    const mocks = {};
    for (const form of Object.keys(b.mockItems)) for (const it of (b.mockItems[form].MA || [])) { const nm = table.has(it.sk) ? it.sk : learnName(it.sk); if (nm && table.has(nm)) (mocks[nm] = mocks[nm] || []).push(it.id); }
    const fit = Object.keys(bySk).filter((k) => bySk[k].length >= 3 && (mocks[k] || []).length >= 2);
    const sk = fit.find((k) => k !== avoid) || fit[0];
    if (!sk) return null;
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items = {}; s.results = {}; s.mocks = {}; s.mixed = {};
    for (const id of bySk[sk].slice(0, 3)) s.items[id] = { hist: [{ at: day(10), ok: true, ctx: 'set' }], due: null, cleared: day(10) };
    s.items[mocks[sk][0]] = { hist: [{ at: day(2), ok: true, ctx: 'mock' }] };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return { sk, mock: mocks[sk].slice(0, 2) };
  }, seeded.sk);
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('[data-testid=promotion-plan]');
  const mockPlan = await pg.$$eval('[data-testid=promotion-row]', (n) => n.map((x) => `${x.dataset.sk}:${x.dataset.needs}`));
  check('a right answer on a mock question of the skill, on a later day, is a promotion the page counts',
    !!mockSeed && mockPlan.includes(`${mockSeed.sk}:1`), mockSeed ? `seeded ${mockSeed.sk} via ${mockSeed.mock[0]} | plan: ${mockPlan.join(' | ') || 'empty'}` : 'no MA skill with three W1 questions and two mock questions');
  await pg.evaluate((s0) => {
    if (!s0) return;
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items[s0.mock[1]] = { hist: [{ at: day(1), ok: true, ctx: 'mock' }] };
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, mockSeed);
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/s/ma'; }); await pg.waitForSelector('[data-testid=skills]');
  const mockMastered = await pg.evaluate((sk) => { const row = [...document.querySelectorAll('[data-testid=skill-row]')].find((r) => r.dataset.sk === sk); return row ? (row.textContent || '').replace(/\s+/g, ' ').trim() : null; }, mockSeed ? mockSeed.sk : '');
  check('and a second mock question right finishes it — Mastered through a mock, as the page has always said',
    !!mockMastered && /Mastered/.test(mockMastered), String(mockMastered));

  /* Coverage pulls the mixed set. An unseen question on a skill she has never met
     outranks the weak skills (2.5 against 2) and sits under the Proficient ones (3),
     because the mixed set is the one surface that reaches across the whole bank.
     Seeded: one Mathematics skill with one question answered and the rest of the
     subject untouched, so the three Mathematics slots must all come from skills
     she has never met and none from the one she has. Before this rule every
     unseen question weighed 1 and the hash decided, which served the touched
     skill about one run in three. */
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const covSeed = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const bySk = {};
    for (const it of b.subjects.ma) if (it.w === 'W1') (bySk[it.sk] = bySk[it.sk] || []).push(it.id);
    const sk = Object.keys(bySk).sort((a, c) => bySk[c].length - bySk[a].length)[0];
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items = {}; s.results = {}; s.mocks = {}; s.mixed = {};
    s.items[bySk[sk][0]] = { hist: [{ at: day(10), ok: true, ctx: 'set' }], due: null, cleared: day(10) };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return { sk, skOf: Object.fromEntries(b.subjects.ma.map((it) => [it.id, it.sk])) };
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('[data-testid=mixed-start]');
  await pg.click('[data-testid=mixed-start]'); await pg.waitForSelector('[data-testid=question]');
  const covQids = [];
  for (let k = 0; k < 14 && (await pg.$('[data-testid=question]')); k++) {
    covQids.push(await pg.$eval('[data-testid=question]', (e) => e.dataset.qid));
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 10000 });
  }
  await pg.waitForSelector('[data-testid=score]');
  const covMa = covQids.filter((id) => covSeed.skOf[id]).map((id) => covSeed.skOf[id]);
  check('the mixed set reaches for the skills she has never met before the one she has',
    covMa.length >= 1 && !covMa.includes(covSeed.sk), `${covSeed.sk} touched | Mathematics served: ${covMa.join(', ') || 'none'}`);

  /* Two answers on one day are one piece of evidence — measured against the last
     answer that WAS evidence. The guard used to read the last line of the history
     whatever its context, so a corrections pass this morning stopped this
     afternoon's review from stepping the miss: corrections prove nothing, and were
     deciding. Seeded: a miss two days ago with a corrections answer today, due
     yesterday, alone in the pile. The review serves two stand-ins for it; both
     answered right (the key read off the bundle) must step it from 0 to 1. */
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const sameDaySeed = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const bySk = {};
    for (const it of b.subjects.ma) if (it.w === 'W1') (bySk[it.sk] = bySk[it.sk] || []).push(it.id);
    const sk = Object.keys(bySk).find((k) => bySk[k].length >= 3);
    const id = bySk[sk][0];
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items = {}; s.results = {}; s.mocks = {}; s.mixed = {};
    s.items[id] = { hist: [{ at: day(2), ok: false, ctx: 'set', pick: 'A' }, { at: new Date().toISOString(), ok: true, ctx: 'corr' }], step: 0, due: day(1), lastMiss: day(2), misses: 1 };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return { id, keys: Object.fromEntries(b.subjects.ma.map((it) => [it.id, 'ABCD'.indexOf(it.k)])) };
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/review'; }); await pg.waitForSelector('[data-testid=start-review-ma]');
  await pg.click('[data-testid=start-review-ma]'); await pg.waitForSelector('[data-testid=question]');
  const sameDayRun = [];
  for (let k = 0; k < 4 && (await pg.$('[data-testid=question]')); k++) {
    const q = await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }));
    sameDayRun.push(q);
    const before = await pg.textContent('[data-testid=counter]');
    await pg.click(`[data-testid=choice] >> nth=${sameDaySeed.keys[q.qid] >= 0 ? sameDaySeed.keys[q.qid] : 0}`); await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== b || !!document.querySelector('[data-testid=score]'); }, before, { timeout: 10000 });
  }
  await pg.waitForSelector('[data-testid=score]');
  const sameDayRec = await pg.evaluate((id) => { const r = JSON.parse(localStorage.getItem('isee.v1')).items[id] || {}; return { step: r.step, due: r.due, again: (r.hist || []).filter((h) => h.ctx === 'again' && h.ok).length }; }, sameDaySeed.id);
  check('a corrections answer today does not stop today\'s review from stepping the miss',
    sameDayRun.length === 2 && sameDayRun.every((q) => q.standsFor === sameDaySeed.id) && sameDayRec.again === 2 && sameDayRec.step === 1,
    JSON.stringify({ run: sameDayRun, rec: sameDayRec }));

  drive.body = promoRemote;
  await pg.evaluate(() => { const s = sessionStorage.getItem('promo-stash'); if (s) localStorage.setItem('isee.v1', s); });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('[data-testid=mixed-start]');

  await pg.click('[data-testid=mixed-start]'); await pg.waitForSelector('[data-testid=choice]');
  check('mixed runner titled', /Mixed set · all subjects/.test(await body(pg)) && /1 \/ 12/.test(await body(pg)));
  await runThrough(pg, 2, 14);
  await pg.waitForSelector('[data-testid=score]');
  check('finishing a mixed set announces the badge it earned', (await pg.$('[data-testid=badges-won]')) !== null && /Shuffled/.test(await pg.textContent('[data-testid=badges-won]')));
  /* The other half of the contract: having said what was in play, the card
     has to say what happened to it. Every row is one of the two outcomes and
     never a third, because a promotion report with a blank row is the thing
     that would read as a verdict. */
  const report = await pg.$$eval('[data-testid=promotion-result]', (n) => n.map((x) => `${x.dataset.sk}:${x.dataset.moved}:${(x.textContent || '').replace(/\s+/g, ' ').trim()}`));
  check('and the score card says what became of each skill it named',
    report.every((r) => /:1:/.test(r) ? /Mastered/.test(r) : /\d of 2/.test(r)), report.join(' | ') || 'no rows');
  await pg.evaluate(() => { location.hash = '#/mixed'; }); await pg.waitForSelector('text=Mixed sets so far');
  check('mixed result stored with per-subject split', (await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const r = Object.values(s.mixed)[0]; return r && r.n === 12 && r.bySub && Object.keys(r.bySub).length === 4; })));
  // vocabulary quiz
  await pg.evaluate(() => { location.hash = '#/precision/W1'; }); await pg.waitForSelector('[data-testid=word-quiz]');
  check('precision page has word summary + quiz', /\d+ known · \d+ learning/.test(await body(pg)));
  await pg.click('[data-testid=word-quiz]'); await pg.waitForSelector('[data-testid=question]');
  // the quiz is VR vocabulary, so it is drawn as a rune too: the stem is the
  // bare word and the instruction moved to "cast the spell that means the same"
  const runeWord = (await pg.textContent('[data-testid=question]')).trim();
  check('word quiz is 20 synonym questions, drawn as runes', /1 \/ 20/.test(await body(pg)) && /means the same/i.test(await body(pg)) && /^[A-Z][A-Z\-' ]*$/.test(runeWord), runeWord);
  const choicesN = (await pg.$$('[data-testid=choice]')).length;
  check('four distinct choices per word', choicesN === 4);
  await runThrough(pg, 1, 22);
  await pg.waitForSelector('[data-testid=score]');
  const wordRecs = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); return Object.keys(s.items).filter((k) => k.startsWith('w:') && s.items[k].hist.some((h) => h.ctx === 'vocab')).length; });
  check('word answers recorded on the word records', wordRecs === 20, wordRecs + ' words');
  // skills + mastery on the subject page, and the score page
  await pg.evaluate(() => { location.hash = '#/s/ma'; }); await pg.waitForSelector('[data-testid=skills]');
  /* A week she had finished grew a second set. Reading was one set of twelve a
     week until the 15th of September; it doubled that day and again on the 19th,
     so W1 and W2 went from 2/2 sets to 1/2 overnight with a new "Not started"
     row and no account of where it came from. She reported that as the site
     losing her work, twice, and she was right to — a number that changes on its
     own and explains nothing is indistinguishable from a bug.

     The dates come from `since`, which make_bundle keeps and which was seeded
     from the first commit each question appears in, so this asserts against the
     real history rather than a date typed here. */
  const grewRemote = drive.body;
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const grew = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const rcW1 = (b.subjects.rc || []).filter((i) => i.w === 'W1');
    const set2 = rcW1.slice(12);                       // second set of twelve
    const added = set2.map((i) => b.since[i.id]).sort().pop();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    // Set 1 finished well before Set 2's questions existed
    s.results['rc:W1:0'] = { n: 12, right: 12, at: '2026-09-01T10:00:00.000Z', wrong: [], picks: {} };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return { added, n: set2.length };
  });
  await pg.waitForTimeout(900);
  drive.body = await pg.evaluate(() => localStorage.getItem('isee.v1'));
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/s/rc'; });
  await pg.waitForSelector('[data-testid=skills]');
  await pg.waitForTimeout(600);
  const notes = await pg.$$eval('[data-testid=set-added]', (n) => n.map((e) => e.dataset.added));
  check('a set added after she finished the week says so, with the date it arrived',
    grew.n === 12 && !!grew.added && notes.includes(grew.added), `set 2 added ${grew.added} · notes ${notes.join(',') || 'none'}`);
  /* The two halves that keep it from becoming noise: a set she has done needs no
     account of itself, and a set that was there before she ever started is not
     something that "arrived" — every Verbal set predates her first answer. */
  const vrNotes = await pg.evaluate(async () => {
    location.hash = '#/s/vr';
    await new Promise((r) => setTimeout(r, 900));
    return [...document.querySelectorAll('[data-testid=set-added]')].length;
  });
  check('and a subject whose questions were all there from the start says nothing', vrNotes === 0, String(vrNotes));
  await pg.evaluate(() => { location.hash = '#/s/rc'; });
  await pg.waitForTimeout(700);
  const onDone = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('li')].filter((li) => /tap to see your answers/.test(li.innerText || ''));
    return rows.filter((li) => li.querySelector('[data-testid=set-added]')).length;
  });
  check('and a set she has finished never carries the note', onDone === 0, String(onDone));
  drive.body = grewRemote;

  check('subject page lists skill levels', (await pg.$$('[data-testid=skills] [data-level]')).length >= 3 && /Proficient|Familiar|Needs work/.test(await body(pg)));
  /* Every skill opens a page of every question in it (the owner, 5 October 2026: "to
     each skill, add link to all the covered questions … each skill should be openable
     and see list of questions"). The counts are read from the bundle, so the page has
     to list exactly the bank's questions on that skill — no more, no fewer. */
  console.log('== a skill opens its questions');
  {
  const bankCount = (sub, sk) => pg.evaluate(async ([sub, sk]) => {
    const b = await (await fetch('./content/bundle.json')).json();
    const kind = (it) => sub !== 'vr' ? (it.sk || 'General') : /most nearly means/i.test(it.q) ? 'Synonyms' : /_{3,}/.test(it.q) ? 'Sentence completion' : 'Words in context';
    return b.subjects[sub].filter((it) => kind(it) === sk).length;
  }, [sub, sk]);
  await pg.evaluate(() => { location.hash = '#/s/ma'; }); await pg.waitForSelector('[data-testid=skills]');
  await pg.click('[data-testid=skills-show-all]');
  const skLinks = await pg.$$eval('[data-testid=skill-link]', (els) => els.map((e) => ({ t: e.textContent.trim(), h: e.getAttribute('href') })));
  check('every skill on the subject page links to its own page', skLinks.length >= 15 && skLinks.every((l) => l.h === '#/skill/ma/' + encodeURIComponent(l.t)), JSON.stringify(skLinks.slice(0, 3)));
  await pg.click('[data-testid=skill-link]:text-is("Fractions")'); await pg.waitForSelector('[data-testid=skill-page]');
  const fracN = Number(await pg.$eval('[data-testid=skill-page]', (e) => e.dataset.n));
  check('a skill\'s page lists exactly the bank\'s questions on it', fracN > 0 && fracN === await bankCount('ma', 'Fractions'), `${fracN} listed`);
  await pg.click('[data-testid=skill-open-all]');
  check('and opening every part shows every one of them', (await pg.$$('[data-testid=skill-question]')).length === fracN);
  await pg.click('[data-testid=skill-question] >> nth=0 >> [data-testid=skill-question-answer]');
  const shownQ = await pg.$eval('[data-testid=skill-question] >> nth=0', (e) => ({ id: e.dataset.qid, key: [...e.querySelectorAll('li')].findIndex((li) => li.dataset.key === '1'), why: !!e.querySelector('[data-testid=skill-question-why]') }));
  const wantKey = await pg.evaluate(async (id) => { const b = await (await fetch('./content/bundle.json')).json(); const it = b.subjects.ma.find((q) => q.id === id); return 'ABCD'.indexOf(it.k); }, shownQ.id);
  check('a question\'s answer is a tap away, and it is the bank\'s key', shownQ.why && shownQ.key === wantKey, JSON.stringify(shownQ));
  /* A figure is part of the question, not decoration: a geometry item whose diagram is
     missing is unanswerable, not merely harder. Asserted here because this is where figures
     are — 181 bank items carry one, and QuestionRow is the single renderer behind this page,
     the vocabulary page, the week roll-up and the mock's missed-question report, so the row
     that draws one here draws one there. The skill is looked up rather than named: which
     skills own figures is a content decision, and a hard-coded name would go stale quietly. */
  const figSkill = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    for (const sub of ['ma', 'qr']) {
      const withFig = b.subjects[sub].filter((q) => q.f && q.sk);
      const by = {};
      for (const q of withFig) (by[q.sk] = by[q.sk] || []).push(q.id);
      const best = Object.keys(by).sort((a, c) => by[c].length - by[a].length)[0];
      if (best) return { sub, sk: best, ids: b.subjects[sub].filter((q) => q.sk === best && q.f).map((q) => q.id) };
    }
    return null;
  });
  check('some bank skill owns questions with figures', !!figSkill && figSkill.ids.length > 0,
    figSkill ? `${figSkill.sub} · ${figSkill.sk} · ${figSkill.ids.length}` : 'no bank skill has a figure');
  if (figSkill) {
    await pg.evaluate(({ sub, sk }) => { location.hash = `#/skill/${sub}/` + encodeURIComponent(sk); }, figSkill);
    await pg.waitForSelector('[data-testid=skill-page]');
    await pg.click('[data-testid=skill-open-all]');
    await pg.waitForSelector('[data-testid=skill-question]');
    const drew = await pg.evaluate((ids) => {
      let want = 0, got = 0;
      for (const row of document.querySelectorAll('[data-testid=skill-question]')) {
        if (!ids.includes(row.dataset.qid)) continue;
        want++; if (row.querySelector('[data-testid=figure]')) got++;
      }
      return { want, got };
    }, figSkill.ids);
    check('and a bank question with a figure draws it', drew.want > 0 && drew.got === drew.want,
      `${drew.want} listed questions have a figure · ${drew.got} drew one`);
  }
  await pg.evaluate(() => { location.hash = '#/skill/rc/' + encodeURIComponent('Organization/logic'); }); await pg.waitForSelector('[data-testid=skill-page]');
  check('a skill whose name has a slash in it opens too', Number(await pg.$eval('[data-testid=skill-page]', (e) => e.dataset.n)) === await bankCount('rc', 'Organization/logic'));
  await pg.click('[data-testid=skill-practice]'); await pg.waitForSelector('[data-testid=question]');
  const practiceQ = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid);
  check('Practice this skill asks a question of that skill', await pg.evaluate(async (id) => { const b = await (await fetch('./content/bundle.json')).json(); const it = b.subjects.rc.find((q) => q.id === id); return !!it && it.sk === 'Organization/logic'; }, practiceQ), practiceQ);
  /* A week added to after it was planned: each layer (x 1, the doubling; x 2, the word
     questions) gets sittings of its own after the layer before, so a sitting she has
     done keeps its questions whatever is added later. */
  const plusPlan = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const wk = b.subjects.vr.filter((i) => i.w === 'W7');   // a week nothing earlier in the suite has sat
    const layers = [...new Set(wk.map((i) => i.x || 0))].sort((a, b) => a - b);
    let at = 0;
    return layers.map((x) => { const qs = wk.filter((i) => (i.x || 0) === x), out = { x, at, first: qs[0].id }; at += Math.ceil(qs.length / 12); return out; });
  });
  // A full load: the practice run above is still open, and a run asks before it is left.
  const firsts = [];
  for (const l of plusPlan) {
    await pg.goto('http://localhost:8143/learning/#/run/vr/W7/' + l.at, { waitUntil: 'networkidle' }); await fromTheTop(pg);
    firsts.push(await pg.$eval('[data-testid=question]', (e) => e.dataset.qid));
  }
  check('a week\'s first sittings keep their questions, and each added layer comes after them in sittings of its own',
    plusPlan.length >= 1 && plusPlan.every((l, k) => firsts[k] === l.first), JSON.stringify({ firsts, plusPlan }));
  // A doubled week's word list runs to 40, and the row said "20–25 min" whatever the week held.
  await pg.goto('http://localhost:8143/learning/#/s/vr/W7', { waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=precision-row]');
  const precRow = await pg.$eval('[data-testid=precision-row]', (e) => e.textContent);
  const precWant = await pg.evaluate(async () => { const b = await (await fetch('./content/bundle.json')).json(); return { n: b.precision.W7.words.length, min: b.precision.W7.minutes }; });
  check('a week\'s precision row gives that week\'s own word count and time', precRow.includes(`${precWant.n} words`) && precRow.includes(precWant.min), precRow);
  }
  {
  /* The word bank (pages/vocab.jsx, lib/vocab.js). The owner, 6 October 2026: for each
     word, which questions cover it, and "done how many times, right/wrong". Its counts are
     her record's own, so they are checked against the record: the answers a review counts,
     never a corrections pass and never an answer a stand-in wrote onto the question (`via`). */
  const vw = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const lists = new Set(Object.values(b.precision).flatMap((p) => p.words.map((e) => String(e.word).toLowerCase().trim())));
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const CTX = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const counted = (id) => ((s.items[id] || {}).hist || []).filter((h) => CTX[h.ctx] && !h.via);
    const syn = b.subjects.vr.map((it) => ({ it, m: /^\s*([A-Z][A-Z'’\- ]*[A-Z])\s+most nearly means/.exec(it.q) })).filter((x) => x.m);
    const done = syn.find((x) => counted(x.it.id).length);
    return { lists: lists.size, word: done && done.m[1].toLowerCase(), id: done && done.it.id, n: done ? counted(done.it.id).length : 0,
      right: done ? counted(done.it.id).filter((h) => h.ok).length : 0, futile: (b.subjects.vr.find((it) => it.vw === 'futile') || {}).id };
  });
  await pg.goto('http://localhost:8143/learning/#/vocab', { waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=vocab-page]');
  await pg.click('[data-testid=vocab-show-lists]');
  /* The number the page is accountable for is the vocabulary, not every word that appears.
   *
   * It used to headline `rows.length` — 1,107 — which counts the single-word foils of all 573
   * sentence completions. A completion needs three wrong answers for the word it is really
   * asking about, so "toast", "maps", "streets" and "beside" entered the bank without anyone
   * choosing them as vocabulary; counting them as uncovered reported a 913-word gap and buried
   * the real one. The scope is the words the plan teaches or a question examines, and the foils
   * are reported separately, where how often she picked one is the thing worth knowing. */
  await pg.evaluate(() => { location.hash = '#/vocab'; }); await pg.waitForSelector('[data-testid=vocab-page]');
  const scope = await pg.$eval('[data-testid=vocab-page]', (e) => ({ n: +e.dataset.n, scope: +e.dataset.scope, foils: +e.dataset.foils }));
  check('the word bank counts the vocabulary, not every word that appears',
    scope.scope > 0 && scope.foils > 0 && scope.scope + scope.foils === scope.n && scope.scope < scope.n,
    `${scope.scope} tracked + ${scope.foils} foils = ${scope.n}`);
  const headline = (await pg.textContent('[data-testid=vocab-summary]')).replace(/\s+/g, ' ');
  check('and says so: the headline is the tracked count, never the row count',
    headline.includes(`${scope.scope} words tracked`) && !headline.includes(String(scope.n)),
    headline.trim().slice(0, 96));
  const chipScope = await pg.$eval('[data-testid=vocab-show-tested]', (e) => +e.dataset.n);
  const chipUntaught = await pg.$eval('[data-testid=vocab-show-untaught]', (e) => +e.dataset.n);
  const chipLists = await pg.$eval('[data-testid=vocab-show-lists]', (e) => +e.dataset.n);
  check('the tracked count is the button that lists those words, and splits into taught + not',
    chipScope === scope.scope && chipLists + chipUntaught === chipScope,
    `${chipLists} on a list + ${chipUntaught} examined only = ${chipScope}`);
  /* Every word the page is accountable for says what it means.
   *
   * 210 of the 530 did not. A word that is only ever the right answer to a sentence completion
   * is examined without ever being defined — "abolish", "acclaim", "meager" — so the row carried
   * the word, her score on it, and nothing she could learn from. The weekly lists are the other
   * way to fix that and they only reach the weeks still ahead of her, which on 8 October is four
   * of eight; a meaning reaches her whichever week the word came from. Read the title attribute,
   * which is where TallyRow puts the meaning, rather than the row text — a text heuristic flagged
   * "abruptly" and "absurd", which plainly do show one. */
  await pg.evaluate(() => { location.hash = '#/vocab'; }); await pg.waitForSelector('[data-testid=vocab-page]');
  await pg.click('[data-testid=vocab-show-tested]'); await pg.waitForTimeout(250);
  for (let k = 0; k < 40; k++) { const m = await pg.$('[data-testid=vocab-more]'); if (!m) break; await m.click(); await pg.waitForTimeout(70); }
  const meanings = await pg.$$eval('[data-testid=vocab-row]', (ns) => ns.map((n) => ({
    w: n.dataset.word, m: ((n.querySelector('span[title]') || {}).title || '').trim(),
  })));
  const mute = meanings.filter((r) => !r.m);
  check('every word the bank tracks says what it means',
    meanings.length > 0 && mute.length === 0,
    `${meanings.length} tracked · ${mute.length} silent${mute.length ? ': ' + mute.slice(0, 6).map((r) => r.w).join(', ') : ''}`);
  /* And a vocabulary entry is a word. Completions offer a phrase in a choice slot — "give up on",
     "her heart sank" — and those were landing in the bank as words, where they can be neither
     defined nor taught. */
  // A cluster her list actually carries — "imply / infer", "consent / consensus" — is one entry
  // with a slash in its key and is not what this is looking for.
  const phrases = meanings.filter((r) => r.w.includes(' ') && !r.w.includes('/'));
  check('and a phrase from a choice slot is not filed as a word', phrases.length === 0,
    phrases.slice(0, 4).map((r) => r.w).join(' | ') || 'none');
  // put the filter back: the check below reads the list count off data-shown
  await pg.click('[data-testid=vocab-show-lists]'); await pg.waitForTimeout(200);
  const onLists = Number(await pg.$eval('[data-testid=vocab-page]', (e) => e.dataset.shown));
  check('the word bank holds every word on her weekly lists', onLists === vw.lists, `${onLists} of ${vw.lists}`);
  check('the suite has an answered synonym to read the word bank against', !!vw.word, JSON.stringify(vw));
  if (vw.word) {
    await pg.click('[data-testid=vocab-show-all]');
    await pg.fill('[data-testid=vocab-search]', vw.word);
    await pg.waitForSelector(`[data-testid=vocab-row][data-word="${vw.word}"]`);
    await pg.click(`[data-testid=vocab-row][data-word="${vw.word}"] [data-testid=vocab-link]`); await pg.waitForSelector('[data-testid=word-page]');
    const row = await pg.$eval(`[data-testid=vocab-question][data-qid="${vw.id}"]`, (e) => ({ role: e.dataset.role, done: Number(e.dataset.done), right: Number(e.dataset.right) }));
    check('a word\'s page lists the question that asks it, with her answers on it as her record has them',
      row.role === 'asked' && row.done === vw.n && row.right === vw.right, JSON.stringify({ row, vw }));
    const tot = await pg.$eval('[data-testid=word-page]', (e) => ({ done: Number(e.dataset.done), right: Number(e.dataset.right), wrong: Number(e.dataset.wrong) }));
    const rows = await pg.$$eval('[data-testid=vocab-question][data-role=asked], [data-testid=vocab-question][data-role=quiz]', (els) => els.reduce((n, e) => n + Number(e.dataset.done || 0), 0));
    check('and the word\'s totals are its questions\' answers added up', tot.done === rows && tot.right + tot.wrong === tot.done && tot.done >= vw.n, JSON.stringify({ tot, rows }));
  }
  await pg.evaluate(() => { location.hash = '#/vocab/futile'; }); await pg.waitForSelector('[data-testid=word-page], [data-testid=word-page-missing]');
  check('a phrase completion is filed under the word its sentence turns on', !!vw.futile && !!(await pg.$(`[data-testid=vocab-question][data-qid="${vw.futile}"][data-role=asked]`)), vw.futile);
  }
  {
  /* A right answer can be marked as a guess (the owner, 6 October 2026: "need to allow the
     kids to mark the right answered question as guess or not"). It stays right in the set, is
     no evidence she knows it, and goes into the review pile for tomorrow; taking the mark back
     on the score card restores the schedule the right answer had earned. */
  await pg.goto('http://localhost:8143/learning/#/run/qr/W8/0', { waitUntil: 'networkidle' }); await fromTheTop(pg);
  const gq = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid);
  const gk = await pg.evaluate(async (id) => { const b = await (await fetch('./content/bundle.json')).json(); return 'ABCD'.indexOf(b.subjects.qr.find((q) => q.id === id).k); }, gq);
  await pg.click('[data-testid=guess-toggle]');
  check('"I\'m guessing" can be marked before she answers', (await pg.getAttribute('[data-testid=guess-toggle]', 'aria-pressed')) === 'true');
  await pg.click(`[data-testid=choice] >> nth=${gk}`);
  await pg.click('[data-testid=next]');
  await runThrough(pg, 0);
  await pg.waitForSelector('[data-testid=score]');
  const gRec = () => pg.evaluate((id) => { const s = JSON.parse(localStorage.getItem('isee.v1')); const r = s.items[id] || {}; const h = (r.hist || []).filter((x) => x.ok); return { guess: !!(h[h.length - 1] || {}).guess, due: r.due || null, cleared: r.cleared || null, step: r.step == null ? null : r.step, before: !!r.beforeGuess }; }, gq);
  const g1 = await gRec();
  check('a right answer marked as a guess stays right, is kept as a guess, and comes back for review tomorrow', g1.guess && !!g1.due && !g1.cleared && g1.step === 0 && g1.before, JSON.stringify(g1));
  const markSel = `[data-testid=guess-mark][data-qid="${gq}"]`;
  check('and the score card shows it marked', (await pg.getAttribute(markSel, 'data-on')) === '1');
  await pg.click(`${markSel} [data-testid=guess-mark-toggle]`); await pg.waitForSelector(`${markSel}[data-on="0"]`);
  const g2 = await gRec();
  check('taking the mark back restores what the right answer had earned', !g2.guess && !g2.due && !g2.before, JSON.stringify(g2));
  }
  {
  /* A skill and a word count her answers one way (lib/tally.js), and show them in the same
     shapes (components/tally.jsx). The owner, 6 October 2026: "to the skills, should follow the
     vocabulary list, to see more statistic data? or can you make the two features more
     consistent". Every number is held to her record, read by the rule the review runs on: an
     answer in a context that is evidence, given to that question — never a corrections pass,
     and never an answer a review stand-in wrote onto the question it stood in for (`via`). The
     record and the page are read in one synchronous turn, after the bundle has arrived, so a
     Drive merge cannot land between the two. Only reads: nothing here writes history. */
  console.log('== a skill and a word count her answers the same way');
  await pg.goto('http://localhost:8143/learning/#/s/ma', { waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=skills]');
  await pg.click('[data-testid=skills-show-all]'); await pg.waitForSelector('[data-testid=skills-show-all][aria-pressed=true]');
  const skList = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const C = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const own = (id) => ((s.items[id] || {}).hist || []).filter((h) => h && C[h.ctx] && !h.via);
    const want = {};
    for (const it of b.subjects.ma) {
      const w = want[it.sk || 'General'] || (want[it.sk || 'General'] = { q: 0, d: 0, r: 0, w: 0 });
      const hs = own(it.id); w.q++; w.d += hs.length; w.r += hs.filter((h) => h.ok).length; w.w += hs.filter((h) => !h.ok).length;
    }
    const rows = [...document.querySelectorAll('[data-testid=skill-row]')].map((e) => ({ sk: e.dataset.sk, q: +e.dataset.questions, d: +e.dataset.done, r: +e.dataset.right, w: +e.dataset.wrong }));
    const off = rows.filter((x) => !want[x.sk] || ['q', 'd', 'r', 'w'].some((k) => want[x.sk][k] !== x[k]));
    return { n: rows.length, skills: Object.keys(want).length, done: rows.reduce((a, x) => a + x.d, 0),
      off: off.map((x) => `${x.sk}: page ${JSON.stringify(x)} record ${JSON.stringify(want[x.sk])}`) };
  });
  check('every skill on a subject page lists its questions and her answers on them, as her record has them',
    skList.n === skList.skills && skList.done > 0 && skList.off.length === 0, skList.off.join(' | ') || `${skList.n} skills, ${skList.done} answers`);
  const skShows = {};
  for (const id of ['practiced', 'missed', 'untried']) {
    await pg.click(`[data-testid=skills-show-${id}]`); await pg.waitForSelector(`[data-testid=skills-show-${id}][aria-pressed=true]`);
    skShows[id] = await pg.evaluate((x) => ({ n: +document.querySelector(`[data-testid=skills-show-${x}]`).dataset.n,
      rows: [...document.querySelectorAll('[data-testid=skill-row]')].map((e) => ({ d: +e.dataset.done, w: +e.dataset.wrong })) }), id);
  }
  check('and its filters keep what they say, as many as their buttons count: Practiced answered, Missed answered wrong, Not tried yet untouched',
    Object.values(skShows).every((x) => x.rows.length === x.n) && skShows.practiced.n > 0 && skShows.missed.n > 0
      && skShows.practiced.rows.every((x) => x.d > 0) && skShows.missed.rows.every((x) => x.w > 0) && skShows.untried.rows.every((x) => x.d === 0),
    Object.entries(skShows).map(([k, v]) => `${k} ${v.n}/${v.rows.length}`).join(' · '));
  await pg.click('[data-testid=skills-show-all]');
  await pg.click('[data-testid=skill-link]:text-is("Fractions")'); await pg.waitForSelector('[data-testid=skill-stats]');
  const frac = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const C = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const own = (id) => ((s.items[id] || {}).hist || []).filter((h) => h && C[h.ctx] && !h.via);
    const res = b.subjects.ma.filter((it) => it.sk === 'Fractions').map((it) => { const hs = own(it.id), r = hs.filter((h) => h.ok).length; return { id: it.id, d: hs.length, r, w: hs.length - r }; });
    const sum = (k) => res.reduce((a, x) => a + x[k], 0);
    const head = document.querySelector('[data-testid=skill-stats]').dataset;
    const btn = (id) => +document.querySelector(`[data-testid=skill-show-${id}]`).dataset.n;
    return {
      want: { q: res.length, d: sum('d'), r: sum('r'), w: sum('w') },
      head: { q: +head.questions, d: +head.done, r: +head.right, w: +head.wrong },
      buttons: { all: btn('all'), tried: btn('tried'), missed: btn('missed'), untried: btn('untried') },
      counts: { all: res.length, tried: res.filter((x) => x.d).length, missed: res.filter((x) => x.w).length, untried: res.filter((x) => !x.d).length },
      res,
    };
  });
  check("a skill's page opens on a word page's numbers — questions, answers she gave, right, wrong — as her record has them",
    frac.want.q > 0 && frac.want.d > 0 && JSON.stringify(frac.head) === JSON.stringify(frac.want), JSON.stringify({ head: frac.head, record: frac.want }));
  check('and its filters count her questions from the same answers', JSON.stringify(frac.buttons) === JSON.stringify(frac.counts),
    JSON.stringify({ buttons: frac.buttons, record: frac.counts }));
  await pg.click('[data-testid=skill-show-missed]'); await pg.waitForSelector('[data-testid=skill-show-missed][aria-pressed=true]');
  const missRows = await pg.$$eval('[data-testid=skill-question]', (els) => els.map((e) => ({ id: e.dataset.qid, d: +e.dataset.done, r: +e.dataset.right, w: +e.dataset.wrong })));
  const missWant = frac.res.filter((x) => x.w);
  check('Missed opens the parts that hold a miss and lists exactly the questions she has answered wrong, each with its own answers',
    missWant.length > 0 && missRows.length === missWant.length
      && missRows.every((x) => { const y = frac.res.find((q) => q.id === x.id); return !!y && y.w > 0 && y.d === x.d && y.r === x.r && y.w === x.w; }),
    `${missRows.length} listed, ${missWant.length} in her record`);
  /* One question, two pages. A synonym is asked on its word's page and on the Synonyms skill's,
     and both rows have to say the same thing. Taken, where there is one, from a question a review
     credited through its stand-ins earlier in this suite, so the `via` answers are in its record
     and both pages are seen to leave them out. */
  const pair = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const C = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const all = (id) => ((s.items[id] || {}).hist || []).filter((h) => h && C[h.ctx]);
    const own = (id) => all(id).filter((h) => !h.via);
    const syn = b.subjects.vr.map((it) => ({ it, m: /^\s*([A-Z][A-Z'’\- ]*[A-Z])\s+most nearly means/.exec(it.q) })).filter((x) => x.m && own(x.it.id).length);
    const x = syn.find((y) => all(y.it.id).length > own(y.it.id).length) || syn[0];
    if (!x) return null;
    const hs = own(x.it.id), r = hs.filter((h) => h.ok).length;
    return { id: x.it.id, word: x.m[1].toLowerCase(), d: hs.length, r, w: hs.length - r, withVia: all(x.it.id).length };
  });
  check('the suite has an answered synonym to read on both pages', !!pair, JSON.stringify(pair));
  if (pair) {
    const rowOf = (sel, line) => pg.$eval(sel, (e, l) => ({ d: +e.dataset.done, r: +e.dataset.right, w: +e.dataset.wrong, line: (e.querySelector(`[data-testid=${l}]`) || {}).textContent }), line);
    await pg.evaluate((w) => { location.hash = '#/vocab/' + encodeURIComponent(w); }, pair.word);
    await pg.waitForSelector(`[data-testid=vocab-question][data-qid="${pair.id}"]`);
    const onWord = await rowOf(`[data-testid=vocab-question][data-qid="${pair.id}"]`, 'vocab-question-result');
    await pg.evaluate(() => { location.hash = '#/skill/vr/Synonyms'; }); await pg.waitForSelector('[data-testid=skill-show-tried]');
    await pg.click('[data-testid=skill-show-tried]');
    await pg.waitForSelector(`[data-testid=skill-question][data-qid="${pair.id}"]`);
    const onSkill = await rowOf(`[data-testid=skill-question][data-qid="${pair.id}"]`, 'skill-question-result');
    check("one question reads the same on its word's page and on its skill's page, and neither counts what a stand-in wrote onto it",
      onWord.d === pair.d && onWord.r === pair.r && onWord.w === pair.w && JSON.stringify(onWord) === JSON.stringify(onSkill),
      JSON.stringify({ pair, onWord, onSkill }) + (pair.withVia > pair.d ? ' · stand-in answers left out' : ' · no stand-in answer on it'));
  }
  /* Vocabulary on the Score page, beside the number and not in it. Each count is the word
     bank's own, so it has to equal the number on the button that lists those words; the quiz
     line is read off her record; and the readiness number keeps its six parts. */
  await pg.evaluate(() => { location.hash = '#/vocab'; }); await pg.waitForSelector('[data-testid=vocab-show-lists]');
  const chips = await pg.evaluate(() => ({
    ...Object.fromEntries([...document.querySelectorAll('[data-testid^=vocab-show-]')].map((e) => [e.dataset.testid.slice('vocab-show-'.length), +e.dataset.n])),
    answered: +((/answered questions on (\d+) of them/.exec(document.querySelector('[data-testid=vocab-summary]').textContent) || [])[1]),
  }));
  await pg.evaluate(() => { location.hash = '#/score'; }); await pg.waitForSelector('[data-testid=vocab-standing]');
  /* Coverage beside the number (the design doc of 11 October 2026, P4). Each count
     is the skill pages' own: a question is met when she answered it herself in a
     learning context — never a corrections pass, never a stand-in's answer written
     onto it — so the card is recomputed here from her record and the bundle, by
     that rule, and cannot say more than the Not tried yet lists do. */
  await pg.waitForSelector('[data-testid=coverage-row]');
  const covCard = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const CTX = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const skillOf = (sub, it) => sub !== 'vr' ? (it.sk || 'General') : (it.sk === 'Synonyms' || it.sk === 'Sentence completion') ? it.sk : /most nearly means/i.test(it.q || '') ? 'Synonyms' : /_{3,}/.test(it.q || '') ? 'Sentence completion' : 'Words in context';
    const met = (id) => (((s.items || {})[id] || {}).hist || []).some((h) => h && CTX[h.ctx] && !h.via);
    const want = {};
    for (const sub of ['vr', 'qr', 'ma', 'rc']) {
      const t = {};
      for (const it of b.subjects[sub]) (t[skillOf(sub, it)] = t[skillOf(sub, it)] || []).push(it.id);
      const skills = Object.keys(t), skillsMet = skills.filter((k) => t[k].some(met));
      want[sub] = `${skillsMet.length}/${skills.length} ${b.subjects[sub].filter((it) => met(it.id)).length}/${b.subjects[sub].length}`;
    }
    const got = {};
    for (const r of document.querySelectorAll('[data-testid=coverage-row]')) got[r.dataset.sub] = `${r.dataset.skillsMet}/${r.dataset.skills} ${r.dataset.questionsMet}/${r.dataset.questions}`;
    return { want, got, text: (document.querySelector('[data-testid=coverage-standing]') || {}).textContent || '' };
  });
  check('the coverage card counts what she has met the way the skill pages count it, per subject',
    ['vr', 'qr', 'ma', 'rc'].every((sub) => covCard.got[sub] === covCard.want[sub]) && /No part of its own in the readiness number/.test(covCard.text),
    JSON.stringify({ want: covCard.want, got: covCard.got }));
  const standing = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const C = { set: 1, review: 1, mixed: 1, mock: 1, vocab: 1, again: 1 };
    const first = new Map();
    for (const wk of Object.keys(b.precision)) for (const e of b.precision[wk].words) { const k = String(e.word).toLowerCase().trim(); if (!first.has(k)) first.set(k, e.word); }
    let quizRight = 0;
    for (const w of first.values()) { const hs = ((s.items['w:' + w] || {}).hist || []).filter((h) => h && C[h.ctx] && !h.via); if (hs.length && hs[hs.length - 1].ok) quizRight++; }
    const card = document.querySelector('[data-testid=vocab-standing]');
    const parts = [...document.querySelector('[data-testid=score-parts]').children].map((li) => (li.textContent || '').replace(/\s+/g, ' '));
    return { card: { ...card.dataset }, text: card.textContent, record: { lists: first.size, quizRight }, parts };
  });
  const sc = standing.card;
  check("the Score page counts her words by the word bank's rules: each number is the one on that list's button",
    +sc.lists === chips.lists && +sc.tested === chips.tested && +sc.missed === chips.missed && +sc.answered === chips.answered && +sc.lists === standing.record.lists,
    JSON.stringify({ card: { lists: sc.lists, tested: sc.tested, missed: sc.missed, answered: sc.answered }, chips }));
  check('and a list word counts as quizzed right when her last answer on its quiz was right', +sc.quizRight === standing.record.quizRight && +sc.known <= +sc.lists,
    `card ${sc.quizRight}, record ${standing.record.quizRight}, known ${sc.known}`);
  check('vocabulary sits beside the readiness number, not in it: still six parts, none of them words',
    standing.parts.length === 6 && standing.parts.every((p) => !/vocab|word/i.test(p)) && /No part of its own in the readiness number/.test(standing.text),
    standing.parts.join(' | '));
  const toBank = await pg.click('[data-testid=vocab-standing-open]')
    .then(() => pg.waitForSelector('[data-testid=vocab-page]', { timeout: 10000 })).then(() => true).catch(() => false);
  check('and its link opens the word bank', toBank, await pg.evaluate(() => location.hash));
  }
  await pg.evaluate(() => { location.hash = '#/score'; }); await pg.waitForSelector('text=How the number is built');
  check('score page explains the parts and lists subjects', /Accuracy · 30%/.test(await body(pg)) && /comes? from attempts, not accuracy/.test(await body(pg)));
  // checklist carries the new items
  await pg.evaluate(() => { location.hash = '#/checklist/W2'; }); await pg.waitForSelector('[data-testid=ck-item]');
  const ck2 = await body(pg);
  /* The reasons behind a set's misses, on the row that reports them. She taps
     them on the score card; until now the only way to read one back was to
     reopen the set and scroll the questions, so 6/9 was the whole story a week
     later. The invariant is the check: every miss is either a named reason or
     one not said yet, and the row has to add up to the misses it is about —
     otherwise a reason quietly goes missing and the line still looks right. */
  /* The remote is emptied so the merge on the next load cannot put the
     pre-seed records back over the top. It is restored to what the page is
     holding afterwards rather than to the snapshot taken here: handing the app
     back a document older than its own state leaves a stale remote sitting in
     front of every later check, which is how this took a book off the shelf
     three hundred lines further down. */
  drive.body = JSON.stringify({ schema: 4, results: {} });
  const seededTags = await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    const causes = ['misread', 'careless', 'know'];
    const out = [];
    for (const key of Object.keys(s.results)) {
      if (!key.includes(':W1:')) continue;
      const w = s.results[key].wrong || [];
      if (w.length < 2) continue;
      w.forEach((id, i) => { if (i < 2) s.items[id] = { ...(s.items[id] || { hist: [] }), tag: causes[i] }; });
      out.push({ key, misses: w.length });
    }
    localStorage.setItem('isee.v1', JSON.stringify(s));
    return out;
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.evaluate(() => { location.hash = '#/checklist/W1'; });
  await pg.waitForSelector('[data-testid=ck-item]');
  await pg.waitForTimeout(500);
  const tally = await pg.$$eval('[data-testid=set-tags]', (n) => n.map((e) => ({
    n: +e.dataset.n,
    named: [...e.querySelectorAll('[data-testid=set-tag]')].reduce((a, b) => a + +b.dataset.count, 0),
    untagged: +((e.querySelector('[data-testid=set-untagged]') || {}).dataset || { n: 0 }).n,
    causes: [...e.querySelectorAll('[data-testid=set-tag]')].map((b) => b.dataset.cause).join(','),
  })));
  check('a finished set says why its misses went wrong, not just how many',
    tally.length >= 2 && tally.some((t) => t.causes.includes('misread')), JSON.stringify(tally.slice(0, 3)));
  check('and the reasons account for every miss on that row, with none invented',
    tally.length > 0 && tally.every((t) => t.named + t.untagged === t.n), JSON.stringify(tally.slice(0, 4)));
  /* Each reason has to LOOK like a different reason.
   *
   * These were four outline chips in a row, which is four identical grey ovals:
   * the counts were right and the shape of the week was invisible until you read
   * every word. The colours come from CAUSES now, one hue each, shared with the
   * Review page's bar — and a purely visual rule is exactly the kind a refactor
   * flattens without anything going red, so the distinctness is asserted rather
   * than left to the next screenshot. Computed colour, not class names, because
   * the class names are what a refactor changes. */
  const hues = await pg.$$eval('[data-testid=set-tags]', (rows) => rows
    .map((e) => [...e.querySelectorAll('[data-testid=set-tag]')].map((b) => ({ cause: b.dataset.cause, fg: getComputedStyle(b).color })))
    .filter((r) => r.length > 1));
  const muddled = hues.filter((r) => new Set(r.map((c) => c.fg)).size !== r.length);
  check('two reasons on one row never wear the same colour',
    hues.length > 0 && muddled.length === 0,
    hues.length ? JSON.stringify(hues[0]) : 'no row had two reasons to compare');
  // and the slot for a miss nobody has explained is legible rather than a whisper
  const untag = await pg.$eval('[data-testid=set-untagged]', (e) => ({
    style: getComputedStyle(e).borderStyle, fg: getComputedStyle(e).color, muted: getComputedStyle(document.body).getPropertyValue('--muted-foreground'),
  })).catch(() => null);
  check('a miss with no reason yet reads as an empty slot, not a whisper',
    !!untag && untag.style === 'dashed', JSON.stringify(untag));

  /* A set with nothing wrong has nothing to explain, and must not draw an empty
     row saying so. */
  const clean = await pg.evaluate(() => [...document.querySelectorAll('[data-testid=ck-item]')]
    .filter((li) => /Set \d+ — /.test(li.textContent) && /(\d+)\/\1\b/.test(li.textContent.replace(/\s+/g, ' ')))
    .filter((li) => li.querySelector('[data-testid=set-tags]')).length);
  check('a set she got all right explains nothing, because there is nothing to explain', clean === 0, String(clean));
  drive.body = await pg.evaluate(() => localStorage.getItem('isee.v1'));
  await pg.evaluate(() => { location.hash = '#/checklist/W2'; });
  await pg.waitForSelector('[data-testid=ck-item]');

  check('week checklist has the word quiz and the mixed set', /Word quiz/.test(ck2) && /mixed set/.test(ck2),
    `quiz=${/Word quiz/.test(ck2)} mixed=${/mixed set/.test(ck2)}`);

  console.log('== AoPS pointers');
  await pg.evaluate(() => { location.hash = '#/s/ma'; }); await pg.waitForSelector('[data-testid=skills]');
  const hints = await pg.$$eval('[data-testid=aops-hint]', (n) => n.map((x) => x.dataset.skill));
  check('weak maths skills carry the AoPS chapter that teaches them', hints.includes('Percent') && hints.includes('Fractions'), hints.join(', '));
  // The badge says what it opens — Alcumus, and the focus topic to set there,
  // because Alcumus has no per-topic deep link and the topic name is the
  // instruction. The Beast Academy chapter is still carried, on data-ba, and is
  // named in the tooltip as the book it is.
  check('the pointer names the Alcumus focus topic to set', /Alcumus · Percents/.test(await pg.textContent('[data-testid=skills]')));
  check('and still carries the Beast Academy unit, whole', /5D · Percents/.test((await pg.$$eval('[data-testid=aops-hint]', (n) => n.map((x) => x.dataset.ba || ''))).join(' | ')));
  await pg.evaluate(() => { location.hash = '#/s/vr'; }); await pg.waitForSelector('[data-testid=skills]');
  check('verbal gets no AoPS pointer, because there is no honest one', (await pg.$$('[data-testid=aops-hint]')).length === 0);
  await pg.evaluate(() => { location.hash = '#/review'; }); await pg.waitForSelector('[data-testid=review-ma]');
  /* The chapter used to be a second block below the lesson, printing "Alcumus"
     in its body. It is a badge inside the lesson now, in the same row as the
     free sites, so the check reads what the badge says and where it goes rather
     than a word that moved into its tooltip. */
  const revAops = await pg.$('[data-testid=review-ma] [data-testid=aops-hint]');
  const revAopsTxt = revAops ? (await revAops.textContent()).replace(/\s+/g, ' ').trim() : '';
  const revAopsHref = revAops ? await revAops.evaluate((a) => a.href) : '';
  check('the review pile names the focus topic for its worst maths skill',
    !!revAops && /Alcumus · .+/.test(revAopsTxt) && /artofproblemsolving\.com\/alcumus/.test(revAopsHref), revAopsTxt);
  /* Marked free, because that is what the link opens: AoPS say Alcumus is free
     and aops.json has said "free with an AoPS account" since it was written.
     The rule the old check was reaching for is still the rule — a paid thing may
     never be marked free — so the half that matters now is that the badge marked
     free does not name the book. The Beast Academy chapter rides data-ba and the
     tooltip, where it is called a book and called not free. */
  check('and it is marked free, because Alcumus is what the link opens',
    revAops && (await revAops.evaluate((a) => a.dataset.free)) === '1' && /free/.test(revAopsTxt), revAopsTxt);
  check('and the badge marked free never advertises the book',
    !/Beast Academy/.test(revAopsTxt) && !/\b\dD\b/.test(revAopsTxt), revAopsTxt);

  /* The links on the lesson cards are deep links now, and a deep link is a claim
     about somebody else's site that nothing in this repo can re-check on its own.
     What it CAN check is the shape, which is where the one bad link came from: a
     bare https://www.khanacademy.org/a/<slug> with no course path in it, which is
     what a search engine hands you when it has the slug and not the page. Khan
     serves articles, videos and exercises under a course, so a url of that shape
     is a link nobody has actually opened. Read from the bundle rather than the
     page, because every card's links have to hold, not the four on screen. */
  const learnDoc = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'content', 'bundle.json'), 'utf8')).learn;
  const allLinks = Object.entries(learnDoc.skills).flatMap(([sk, c]) => (c.links || []).map((l) => ({ sk, ...l })));
  const urls = allLinks.filter((l) => l.url);
  check('every lesson link is https or a search, never http', allLinks.every((l) => !l.url || l.url.startsWith('https://')), String(urls.length) + ' urls');
  const bare = urls.filter((l) => /khanacademy\.org\/[ave]\//.test(l.url));
  check('no Khan link is a bare slug with no course path — the shape a search engine invents',
    bare.length === 0, bare.map((l) => l.sk + ': ' + l.url).join(' | '));
  /* Stronger than it used to be, and for a reason found by trying to finish the
     job. This asked only that a link without a url still carried a search, so a
     badge could not go nowhere. But the row draws a search-only entry exactly
     like a deep link — same icon, same site name, same "free" — so "BBC
     Bitesize" could open a search results page while looking like a lesson. Two
     of them did. A site with no on-topic page for a skill is now simply not
     listed on that skill, and the card's own Search the web badge is the search,
     under its own name. */
  const noUrl = allLinks.filter((l) => !l.url);
  check('no lesson link is a search wearing a lesson\'s clothes', noUrl.length === 0, noUrl.map((l) => l.sk + ': ' + l.name).join(' | '));

  console.log('== reading log');
  await pg.evaluate(() => { location.hash = '#/books'; }); await pg.waitForSelector('[data-testid=book]');
  const bk = await body(pg);
  check('her three books are on the shelf', /Little Women/.test(bk) && /Charlie and the Chocolate Factory/.test(bk) && /Harry Potter and the Sorcerer's Stone/.test(bk));
  check('Harry Potter starts where she is, page 77, chapter 5', (await pg.$eval('[data-testid=book][data-id=harry-potter-1]', (e) => e.dataset.status)) === 'reading' && /page 77/.test(bk) && /chapter 5/.test(bk));
  // a starter book added to the content later still lands on a shelf that was seeded before it existed
  const dropped = await setLs(pg,
    () => { const s = JSON.parse(localStorage.getItem('isee.v1')); delete s.books['harry-potter-1']; s.books['little-women'].removed = false; localStorage.setItem('isee.v1', JSON.stringify(s)); },
    () => { const s = JSON.parse(localStorage.getItem('isee.v1')); return !s.books['harry-potter-1'] && s.books['little-women'].removed === false; });
  check('a book can be taken out of the record to see it seeded again', dropped);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book][data-id=harry-potter-1]');
  check('seeding is additive after the first time', true);
  const off = await setLs(pg,
    () => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.books['harry-potter-1'].removed = true; localStorage.setItem('isee.v1', JSON.stringify(s)); },
    () => JSON.parse(localStorage.getItem('isee.v1')).books['harry-potter-1'].removed === true);
  check('the shelf remembers a book being taken off it', off);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book]');
  check('but a book she took off the shelf stays off', (await pg.$('[data-testid=book][data-id=harry-potter-1]')) === null,
    // said out loud, because the last time this went red it said nothing at all
    JSON.stringify(await pg.evaluate(() => ((JSON.parse(localStorage.getItem('isee.v1')).books || {})['harry-potter-1'] || {}))));
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); delete s.books['harry-potter-1'].removed; localStorage.setItem('isee.v1', JSON.stringify(s)); });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book][data-id=harry-potter-1]');
  check('Little Women is the one she is reading', (await pg.$eval('[data-testid=book][data-id=little-women]', (e) => e.dataset.status)) === 'reading');
  check('Charlie is finished', (await pg.$eval('[data-testid=book][data-id=charlie]', (e) => e.dataset.status)) === 'finished');
  // docs/cats.md §8 asks the reading page for a cat that settles on the book she
  // is actually reading. It is a Signal, so the checks are about where the stage
  // comes from, not about a cat being present: reading days on that book, a
  // finished book at full brightness however thin its log, and no cat at all on
  // one she has not opened.
  const catOn = async (id) => pg.$eval(`[data-testid=book][data-id=${id}]`, (e) => { const g = e.querySelector('[data-testid=glim]'); return g ? g.dataset.stage : null; });
  check('a cat has settled on the book she is reading', (await catOn('little-women')) === 'Flickering', String(await catOn('little-women')));
  check('and it stays on a book she has finished, at full brightness even with no log behind it', (await catOn('charlie')) === 'Radiant', String(await catOn('charlie')));
  check('a book is always the same cat', (await pg.$eval('[data-testid=book][data-id=charlie] >> [data-testid=glim]', (e) => e.dataset.word)) === 'Charlie and the Chocolate Factory');
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.books['harry-potter-1'].status = 'want'; localStorage.setItem('isee.v1', JSON.stringify(s)); });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book][data-id=harry-potter-1]');
  check('a book she has not opened yet has no cat on it', (await catOn('harry-potter-1')) === null, String(await catOn('harry-potter-1')));
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.books['harry-potter-1'].status = 'reading'; localStorage.setItem('isee.v1', JSON.stringify(s)); });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book][data-id=harry-potter-1]');
  check('suggested next reads offered', (await pg.$$('[data-testid=suggestion]')).length >= 8 && /inference/.test(bk));
  // The slow blink is acknowledgement (docs/cats.md §4), so it has to be absent
  // until something has genuinely been written and present afterwards. Both
  // halves, or an animation that fires on every render passes the second one.
  const blinked = async () => (await pg.$('[data-testid=book][data-id=little-women] >> [data-testid=glim-blink]')) !== null;
  check('nothing has blinked before she logs anything', !(await blinked()));
  await pg.click('[data-testid=log-little-women]');
  await pg.waitForSelector('[data-testid=log-little-women]:has-text("Read today")');
  check('a reading day is logged with one tap', /1 reading day/.test(await body(pg)));
  check('and the book\'s cat slow-blinks once the day is actually written', await blinked());
  check('her first logged day is visible on the cat, not only in the count', (await catOn('little-women')) === 'Steady', String(await catOn('little-women')));
  const readPts = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const b = s.books['little-women']; return { n: (b.sessions || []).length, on: (b.sessions || [])[0] && (b.sessions || [])[0].on } });
  // Her reading day is the local calendar day (lib/books.js dayOf), not the UTC one, or an
  // evening tap west of Greenwich would be filed under tomorrow.
  const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  check('the session is stored against today', readPts.n === 1 && readPts.on === localDay(), JSON.stringify(readPts));
  await pg.click('[data-testid=book][data-id=little-women] >> [data-testid=word-add]');
  await pg.fill('[data-testid=book][data-id=little-women] >> [data-testid=word-add]', 'garret');
  await pg.press('[data-testid=book][data-id=little-women] >> [data-testid=word-add]', 'Enter');
  await pg.waitForSelector('[data-testid=book-word]');
  check('words she looked up are kept with the book', /garret/.test(await body(pg)));
  await pg.fill('[data-testid=book][data-id=little-women] >> [data-testid=page-total]', '449');
  await pg.fill('[data-testid=book][data-id=little-women] >> [data-testid=page-now]', '120');
  await pg.waitForTimeout(200);
  check('page numbers give a progress bar', /page 120 of 449/.test(await body(pg)));
  // a day she forgot to tap: log it after the fact, and it counts on that day, not today
  const yday = await pg.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await pg.fill('[data-testid=book][data-id=little-women] >> [data-testid=log-date]', yday);
  await pg.fill('[data-testid=book][data-id=little-women] >> [data-testid=log-page]', '90');
  await pg.click('[data-testid=book][data-id=little-women] >> [data-testid=log-add]');
  await pg.waitForTimeout(200);
  const back = await pg.evaluate((y) => { const s = JSON.parse(localStorage.getItem('isee.v1')); const b = s.books['little-women']; const ses = b.sessions.find((x) => x.on === y); return { n: b.sessions.length, on: ses && ses.on, at: ses && ses.at.slice(0, 10), page: b.page, order: b.sessions.map((x) => x.on) }; }, yday);
  check('a back-dated reading day is stored on that day and does not move the page back', back.n === 2 && back.on === yday && back.page === 120 && back.order[0] === yday && /2 reading days/.test(await body(pg)), JSON.stringify(back));
  check('and a second day never takes brightness back off it', (await catOn('little-women')) === 'Steady', String(await catOn('little-women')));
  check('the date picker cannot go into the future', await pg.$eval('[data-testid=book][data-id=little-women] >> [data-testid=log-date]', (i) => { const d = new Date(); return i.max === `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }));
  // tapping a logged day loads it for editing — it must never delete on one tap
  const bk1 = '[data-testid=book][data-id=little-women]';
  await pg.click(`${bk1} >> [data-testid=sessions] >> button[data-on="${yday}"]`);
  await pg.waitForTimeout(150);
  check('tapping a logged day loads it instead of deleting it', (await pg.$eval(`${bk1} >> [data-testid=log-date]`, (i) => i.value)) === yday
    && (await pg.$eval(`${bk1} >> [data-testid=log-page]`, (i) => i.value)) === '90'
    && /Editing/.test(await pg.textContent(`${bk1} >> [data-testid=book-detail]`))
    && await pg.evaluate((y) => JSON.parse(localStorage.getItem('isee.v1')).books['little-women'].sessions.some((x) => x.on === y), yday));
  // and the loaded day can be corrected
  await pg.fill(`${bk1} >> [data-testid=log-page]`, '95');
  await pg.click(`${bk1} >> [data-testid=log-add]`);
  await pg.waitForTimeout(200);
  check('editing a logged day updates it, without adding a second one', await pg.evaluate((y) => { const s = JSON.parse(localStorage.getItem('isee.v1')).books['little-women'].sessions; return s.length === 2 && s.find((x) => x.on === y).page === 95; }, yday));
  // removing is its own button, only offered while a day is loaded
  await pg.click(`${bk1} >> [data-testid=sessions] >> button[data-on="${yday}"]`);
  await pg.waitForSelector(`${bk1} >> [data-testid=log-remove]`);
  await pg.click(`${bk1} >> [data-testid=log-remove]`);
  await pg.waitForTimeout(200);
  check('Remove this day is what actually deletes it, and the form goes back to today', await pg.evaluate((y) => { const s = JSON.parse(localStorage.getItem('isee.v1')).books['little-women'].sessions; return s.length === 1 && !s.some((x) => x.on === y); }, yday)
    && (await pg.$eval(`${bk1} >> [data-testid=log-date]`, (i) => { const d = new Date(); return i.value === `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })));
  check('the page label says it is a bookmark, not a count', /reached.*that day/.test(await pg.textContent(`${bk1} >> [data-testid=book-detail]`)) && /Read to page/.test(await pg.textContent(`${bk1} >> [data-testid=book-detail]`)));
  check('adding her own book lives with the suggestions, not on the shelf', (await pg.$('[data-testid=book-own] [data-testid=book-title]')) !== null && (await pg.$eval('[data-testid=book-add]', (b) => b.disabled)));
  await pg.click('[data-testid=suggestion] >> nth=0 >> button');
  await pg.waitForTimeout(200);
  check('a suggestion joins the shelf', (await pg.$$('[data-testid=book]')).length === 4);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=book]');
  check('the shelf survives a reload', (await pg.$$('[data-testid=book]')).length === 4);
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=reading-card]');
  check('dashboard reading card shows the current book', /Little Women/.test(await pg.textContent('[data-testid=reading-card]')));

  console.log('== dashboard');
  const dash = await body(pg);
  check('Today card leads with the next set and a Continue button', (await pg.$('[data-testid=continue]')) !== null && /Today/.test(dash) && /Set \d/.test(dash));
  const todayJobs = await pg.$$eval('[data-testid=today-jobs] li', (n) => n.map((x) => x.textContent.trim()));
  const todayHead = (await pg.textContent('[data-testid=today] [data-slot=card-title]')).trim();
  check('Today lists what else is outstanding, without repeating the headline', todayJobs.length >= 1 && !todayJobs.some((t) => t.startsWith(todayHead)), todayJobs.join(' | '));
  check('one accuracy number on the dashboard', (dash.match(/\d+% correct across every finished set/g) || []).length === 1 && !/Accuracy · 30%/.test(dash));
  check('readiness card keeps the score, subjects and the advice', (await pg.$('[data-testid=readiness-score]')) !== null && (await pg.$('[data-testid=readiness-advice]')) !== null);
  check('subjects are one card of rows', (await pg.$$('[data-testid=subject-row]')).length === 5);
  check('the accuracy chart appears once two weeks have data', /Accuracy by week/.test(dash));
  const sideNext = (await pg.textContent('[data-testid=continue-practice]')).replace(/\s+/g, ' ');
  const headline = (await pg.textContent('[data-testid=today] [data-slot=card-title]')).trim();
  check('sidebar Continue names what it will open, and agrees with Today', sideNext.includes(headline), `${sideNext} | ${headline}`);
  await pg.click('[data-testid=continue-practice]'); await pg.waitForTimeout(300);
  check('Continue opens something pending, not the dashboard', !['#/', ''].includes(await pg.evaluate(() => location.hash)), await pg.evaluate(() => location.hash));
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=today]');
  check('checklist carries a count of what is left this week', /^\d+$/.test((await pg.textContent('[data-testid=week-left]')).trim()));
  check('rewards shows a dot for new badges, not a standing number', (await pg.$('[data-testid=rewards-new]')) !== null && !/\d/.test(await pg.textContent('[data-testid=rewards-new]')));
  // Drive would merge the other weeks straight back in — which is the point of the
  // merge — so the remote copy has to be emptied too for this one check.
  const remoteWas = drive.body; drive.body = JSON.stringify({ schema: 4, results: {} });
  const oneWeek = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); const keep = {}; for (const k of Object.keys(s.results)) if (k.includes(':W1:')) keep[k] = s.results[k]; const copy = { ...s, results: keep }; sessionStorage.setItem('stash', JSON.stringify(s)); localStorage.setItem('isee.v1', JSON.stringify(copy)); return Object.keys(keep).length });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=today]');
  check('with one week of data the chart is hidden instead of near-empty', !/Accuracy by week/.test(await body(pg)), oneWeek + ' W1 sets');
  drive.body = remoteWas;
  await pg.evaluate(() => { localStorage.setItem('isee.v1', sessionStorage.getItem('stash')) });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=today]');

  console.log('== rewards');
  await pg.evaluate(() => { location.hash = '#/rewards'; }); await pg.waitForSelector('[data-testid=level]');
  const rw = await body(pg);
  check('level + points + badge count', /Level \d+ · \w+/.test(rw) && /\d+\s+\S+ made/.test(rw) && /\d+ of \d+ badges/.test(rw));
  const earned = await pg.$$('[data-testid=badge][data-done="1"]');
  check('badges earned from the work already done', earned.length >= 5, earned.length + ' earned');
  check('finishing a book earned a reading badge', /Cover to cover/.test(rw) && (await pg.$('[data-testid=badge][data-id=book-1][data-done="1"]')) !== null);
  check('locked badges show progress toward them', (await pg.$$('[data-testid=badge][data-done="0"]')).length >= 10);
  // The gathering: cats come to the warm. docs/cats.md §8 gives this page one
  // line — "Hum is warmth, and the cats gather where it is" — and the whole of
  // the design is in which number it counts. It counts the LEVEL, which
  // lib/rewards.js derives from lifetime earning and not from the balance, so
  // that claiming a reward can never empty the page. The obvious build, one cat
  // per so-many Hum to spend, would do exactly that, and "no cat leaves" is the
  // third of the four guardrails.
  const gathered = await pg.$eval('[data-testid=gathering]', (e) => +e.dataset.n).catch(() => null);
  const lvl = +(/Level (\d+)/.exec(await body(pg)) || [0, 0])[1];
  check('cats have come to the warm, one for each level she has reached',
    gathered !== null && gathered === lvl, `${gathered} cats at level ${lvl}`);
  // Every one is a cat she has actually met, drawn at the brightness her own
  // record says — the same two rules the Den draws by. A cat here that she had
  // never met, or one lit brighter than her mastery, would be the page
  // flattering her, which is rule 3.
  const warmStages = await pg.$$eval('[data-testid=gathering] [data-testid=glim]', (n) => n.map((e) => e.dataset.stage));
  check('and each is drawn at the brightness her own record gives it',
    warmStages.length === gathered && warmStages.every((x) => ['Unseen', 'Glimpsed', 'Flickering', 'Steady', 'Bright', 'Radiant'].includes(x)),
    warmStages.join(','));

  const before = +(await pg.textContent('[data-testid=wallet-balance]'));
  await pg.click('text=Pick Friday\'s movie · 150');
  await pg.waitForSelector('[data-testid=reward-item]');
  check('a suggested reward goes on the shelf', /Pick Friday's movie/.test(await body(pg)));
  await pg.click('[data-testid^=claim-]');
  await pg.waitForSelector('[data-testid=claim-row]');
  const after = +(await pg.textContent('[data-testid=wallet-balance]'));
  check('claiming spends points but never the level', after === before - 150 && /Level \d/.test(await body(pg)), `${before} -> ${after}`);
  // The guardrail, asserted rather than trusted: she has just spent 150 Hum, and
  // not one cat has gone. If this ever fails it will be because somebody keyed
  // the gathering to the balance, which reads as the animals leaving when she
  // buys something — a cat taken away as the price of a reward.
  const stillHere = await pg.$eval('[data-testid=gathering]', (e) => +e.dataset.n).catch(() => null);
  check('and spending sends no cat away — no cat leaves, ever',
    stillHere === gathered, `${gathered} before, ${stillHere} after spending 150`);
  await pg.click('[data-testid=mark-given]');
  await pg.waitForSelector('[data-testid=claim-row][data-status=given]');
  check('parent can mark a reward as given', /Given/.test(await body(pg)));
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=claim-row]');
  check('shelf, claim and badges survive a reload', /Pick Friday's movie/.test(await body(pg)) && (await pg.$$('[data-testid=badge][data-done="1"]')).length >= 5);
  await pg.evaluate(() => { location.hash = '#/'; }); await pg.waitForSelector('[data-testid=rewards-card]');
  const card = await pg.textContent('[data-testid=rewards-card]');
  check('dashboard rewards card shows the level and the closest badge', /Level \d/.test(card) && /to spend/.test(card) && (await pg.$('[data-testid=next-badge]')) !== null);
  const pinned = await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.results = {}; localStorage.setItem('isee.v1', JSON.stringify(s)); return Object.keys(s.badges).length; });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=rewards-card]');
  check('a badge stays earned even if the work behind it is gone', (await pg.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('isee.v1')).badges).length)) === pinned, pinned + ' pinned');

  /* ---- one wallet, and it has to add up ----
     Hum made is derived live from her records; Hum spent is a ledger of absolute
     costs. The two come apart: two devices that have not seen each other's
     purchases each say yes, and merging keeps both (hard rule 1), while undoing
     work lowers earnings a purchase was already paid out of. Clamping the
     difference to zero hid it — a real wallet read "552 made · 560 spent · 0 to
     spend", and every Hum she earned after that disappeared into the hole. */
  const walletOf = async () => {
    const t = await body(pg);
    const n = (re) => +((t.match(re) || [])[1] || 0);
    // the Rewards page has to account for BOTH halves of the one wallet: a lump
    // "spent so far" left the Hum that went into rooms invisible here, so the
    // page could not be reconciled with the Claimed list underneath it
    const onRewards = n(/· (\d+) spent on rewards/), onRooms = n(/· (\d+) on the Den/);
    return { made: n(/(\d+) \S+ made/), onRewards, onRooms, spent: onRewards + onRooms, bal: +(await pg.textContent('[data-testid=wallet-balance]')) };
  };
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    for (let i = 0; i < 12; i++) s.results['wallet-test:' + i] = { n: 8, right: 8, at: '2026-09-01T10:00:00Z', wrong: [] };
    // the same room recorded twice, the way two devices that were apart record it
    s.base['spend:twin-a'] = { item: 'word-lab', cost: 60, at: '2026-09-02T10:00:00Z' };
    s.base['spend:twin-b'] = { item: 'word-lab', cost: 60, at: '2026-09-02T11:00:00Z' };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    location.hash = '#/base';
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=rooms]');
  const spendLine = await pg.textContent('[data-testid=base-spend]');
  check('the same room recorded twice is still paid for once', /· 60 spent on things they need/.test(spendLine), spendLine.trim());
  // a purchase the other device had already made unaffordable
  // Held through setLs: written bare and reloaded at once, this lost to a save the page already
  // had queued once in three runs on 4 November, and the rewards page then had no claim to show.
  await setLs(pg, () => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.rewards['item:day-out'] = { name: 'A day out', cost: 900, at: '2026-09-02T09:00:00Z' };
    s.rewards['claim:day-out'] = { rewardId: 'day-out', name: 'A day out', cost: 900, status: 'claimed', claimedAt: '2026-09-03T10:00:00Z', at: '2026-09-03T10:00:00Z' };
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => !!(JSON.parse(localStorage.getItem('isee.v1')).rewards || {})['claim:day-out']);
  await pg.evaluate(() => { location.hash = '#/rewards'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=wallet-balance]');
  const over = await walletOf();
  // keyed on the number and the control, never the world's nouns — those are still hers to change
  check('the rewards page says what the rooms took, not only what was claimed', over.onRooms === 60 && (await pg.$('[data-testid=to-base]')) !== null, JSON.stringify(over));
  check('a spend can never take Hum she never made', over.spent <= over.made && over.bal >= 0, JSON.stringify(over));
  check('and made minus spent is exactly what is left to spend', over.made - over.spent === over.bal, JSON.stringify(over));
  const partial = (await body(pg)).match(/\d+ of 900 pts/);
  check('a claim that could not be met in full says what it actually took', !!partial, (partial || ['no partial claim shown'])[0]);
  // The claim stands (nothing is repossessed), and the shortfall is written off
  // rather than charged to work she does afterwards.
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.results['wallet-test:after'] = { n: 8, right: 8, at: new Date().toISOString(), wrong: [] };
    localStorage.setItem('isee.v1', JSON.stringify(s));
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=wallet-balance]');
  const after10 = await walletOf();
  check('Hum earned after an overspend is hers, not swallowed paying it off', after10.bal === over.bal + 10, `${JSON.stringify(over)} -> ${JSON.stringify(after10)}`);
  check('and the reward stays claimed — nothing is repossessed', /A day out/.test(await body(pg)) && (await pg.$('[data-testid=claim-row]')) !== null);

  /* ---- everything below runs LAST, and must stay last ----
     These sections write learner records (word casts, throwaway review history).
     The stubbed Drive keeps whatever they write and the merge unions it back on
     the next reload — hard rule 1 working exactly as designed — so a check
     earlier in the file that counts records exactly will see the extra ones and
     fail. Add new state-writing sections here, not in the middle. */
  console.log('== Wordkeep (runs last: casting writes word records)');
  await pg.evaluate(() => { location.hash = '#/quest'; });
  await pg.waitForSelector('[data-testid=inscription]');
  const ins = await pg.textContent('[data-testid=inscription]');
  check('a gate is a real sentence with the word taken out', /_{3,}/.test(ins) && ins.trim().length > 25, ins.trim().slice(0, 60));
  const hand = await pg.$$eval('[data-testid=spell]', (n) => n.map((e) => e.dataset.word));
  check('the hand is six different spells', hand.length === 6 && new Set(hand.map((w) => w.toLowerCase())).size === 6, hand.join(','));
  // Every name in the hand wears its own face, so the cat at the gate can be
  // recognised as the one she named without reading a word.
  const faces = await pg.$$eval('[data-testid=spell] [data-testid=glim]', (n) => n.map((e) => e.dataset.word + ':' + e.dataset.coat));
  check('every name in the hand is a face', faces.length === hand.length && new Set(faces).size === faces.length, faces.slice(0, 2).join(' | '));
  check('and nothing is standing at the gate until she calls', (await pg.$('[data-testid=gate] ~ [data-testid=glim]')) === null);
  // Cast a wrong spell: the world must say what THAT word does, not just "wrong".
  const called = hand[0];
  await pg.click('[data-testid=spell] >> nth=0');
  await pg.waitForSelector('[data-testid=cast-result]');
  const arrived = await pg.$eval('[data-testid=gate] ~ [data-testid=glim]', (e) => e.dataset.word + ':' + e.dataset.coat);
  check('the cat that turned up is the one she actually called, same face and all',
    arrived.startsWith(called + ':') && faces.includes(arrived), arrived + ' after calling ' + called);
  // It walks in. docs/cats.md §4: a cat never fades up on the spot, because a
  // thing that materialises where it stands is an image appearing rather than
  // somebody arriving — and this cat used to do exactly that (`pop`, scaled out
  // of nothing, in place). The walk carries no opacity at all: the cat starts
  // outside its own square and the SVG viewport clips it, so there is nothing to
  // fade and nothing to get wrong.
  const walk = await pg.$eval('[data-testid=gate] ~ [data-testid=glim] [data-testid=glim-arrive]', (e) => {
    const cs = getComputedStyle(e);
    return { name: cs.animationName, dir: cs.getPropertyValue('--glim-in').trim() };
  }).catch(() => null);
  check('the cat at the gate walks in rather than appearing on the spot',
    !!walk && walk.name === 'glim-arrive', walk ? walk.name : 'no arrival wrapper');
  // Direction comes off the same hash bit that mirrors the tail, so a given cat
  // always comes from its own side and goes on doing so forever. The value is
  // the point, not which side it picked.
  check('and it comes from one definite side, which is the cat\'s own',
    !!walk && (walk.dir === '1' || walk.dir === '-1'), walk ? `--glim-in: ${walk.dir}` : 'none');
  // The guard CLAUDE.md asks for and nothing has ever actually made: the global
  // reduced-motion rule deletes every animation outright with `!important`, so
  // the resting frame is the whole of what that reader sees. An entrance written
  // frame-one-first would leave her cat stranded thirty units off the side of
  // its own box, permanently, and it would be invisible on the machine it was
  // written on. Here the last frame is `transform: none`, so what survives the
  // deletion is a cat sitting where it belongs.
  await pg.emulateMedia({ reducedMotion: 'reduce' });
  const resting = await pg.$eval('[data-testid=gate] ~ [data-testid=glim] [data-testid=glim-arrive]',
    (e) => getComputedStyle(e).transform);
  check('and with motion reduced it is simply sitting there, not stranded off the edge',
    resting === 'none' || resting === 'matrix(1, 0, 0, 1, 0, 0)', resting);
  await pg.emulateMedia({ reducedMotion: null });
  const castMsg = (await pg.textContent('[data-testid=cast-result]')).replace(/\s+/g, ' ');
  const opened = /It comes when you call/.test(castMsg);
  check('a cast is recorded as ordinary vocabulary practice', await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    return Object.keys(s.items).some((k) => k.startsWith('w:') && (s.items[k].hist || []).some((h) => h.ctx === 'vocab'));
  }));
  if (!opened) {
    check('calling the wrong name brings that cat instead, and says what it means', /so that is who turned up/i.test(castMsg), castMsg.slice(0, 90));
    const want = (/It was after\s+([\w-]+)/.exec(castMsg) || [])[1];
    check('and it names the cat the sentence was after', !!want && hand.some((w) => w.toLowerCase() === want.toLowerCase()), want + ' in ' + hand.join(','));
    // the day's gates are deterministic, so a reload gives the same gate back
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=inscription]');
    await pg.click(`[data-testid=spell][data-word="${want}"]`);
    await pg.waitForSelector('[data-testid=cast-result]');
    check('calling the right name brings that cat', /It comes when you call/.test(await pg.textContent('[data-testid=cast-result]')));
  } else {
    check('calling the right name brings that cat', true);
  }


  console.log('== the currency cannot be farmed (runs last: it writes throwaway history)');
  // Two review answers to the same question on the same day must pay once; on
  // different days they pay twice. Written against the store directly so the
  // rule is tested, not the route that happens to reach it today.
  const spark = await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    return { id: 'SPARK-TEST-ITEM', base: '[]' };
  });
  const withHist = async (hist) => {
    await pg.evaluate(({ id, hist }) => {
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      s.items[id] = { ...s.items[id], hist };
      localStorage.setItem('isee.v1', JSON.stringify(s));
      location.hash = '#/score';           // land somewhere the total is printed
    }, { id: spark.id, hist });
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=sparks-note]');
    const t = await pg.textContent('[data-testid=sparks-note]');
    // noun-agnostic: the currency's name is still a placeholder Sheila may change
    const m = /\d+ this week · (\d+) all time/.exec(t);
    if (!m) throw new Error('could not read the all-time total from: ' + t);
    return +m[1];
  };
  const once = await withHist([{ at: '2026-09-02T10:00:00Z', ok: true, ms: 1000, ctx: 'review', pick: 'A' }]);
  const twiceSameDay = await withHist([
    { at: '2026-09-02T10:00:00Z', ok: true, ms: 1000, ctx: 'review', pick: 'A' },
    { at: '2026-09-02T18:00:00Z', ok: true, ms: 1000, ctx: 'review', pick: 'A' },
  ]);
  const twoDays = await withHist([
    { at: '2026-09-02T10:00:00Z', ok: true, ms: 1000, ctx: 'review', pick: 'A' },
    { at: '2026-09-03T10:00:00Z', ok: true, ms: 1000, ctx: 'review', pick: 'A' },
  ]);
  check('redoing a review question the same day earns nothing extra', twiceSameDay === once, `${once} -> ${twiceSameDay}`);
  check('answering it again on another day still earns', twoDays === once + 1, `${once} -> ${twoDays}`);
  // put her real history back before anything else reads it
  await pg.evaluate(({ id, hist }) => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items[id] = { ...s.items[id], hist: JSON.parse(hist) };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    location.hash = '#/';
  }, { id: spark.id, hist: spark.base });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=today]');

  console.log('== the weekly plan can reach the Wordwood (runs last: casting writes records)');
  // The bug this closes: the Wordwood was only reachable from the sidebar, so a
  // week could be finished without the weekly plan ever pointing at it.
  await pg.evaluate(() => { location.hash = '#/quest/W1'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=inscription], [data-testid=quest-all]');
  const weekWood = (await pg.$('[data-testid=inscription]')) !== null;
  check('a week has its own walk', weekWood || (await pg.$('[data-testid=quest-all]')) !== null, weekWood ? 'walkable' : 'offers the whole wood instead');
  if (weekWood) {
    const wkHand = await pg.$$eval('[data-testid=spell]', (n) => n.map((e) => e.dataset.word.toLowerCase()));
    check('and its hand is six different names', wkHand.length === 6 && new Set(wkHand).size === 6, wkHand.join(','));
  }
  // The plan row appears only when a walk would actually work, and it is not an
  // `auto` task — a game she is required to play stops being one, and the same
  // vocabulary evidence must not be charged for twice.
  await pg.evaluate(() => { location.hash = '#/checklist/W1'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=ck-add]');
  const planText = await body(pg);
  check('the weekly plan points at the Wordwood', !weekWood || /call this week/i.test(planText), weekWood ? 'row present' : 'no walk to point at');
  // Not an `auto` task: only auto rows are counted by the plan's percentage, so
  // playing is never owed and the same vocabulary evidence is not charged twice.
  // The row still reports a walk — it just does not put one on the bill.
  const woodPlanRow = await pg.$$eval('[data-testid=ck-item]', (n) => {
    const row = n.find((e) => /call this week/i.test(e.textContent || ''));
    return row ? { auto: row.dataset.auto === '1', badge: /\bauto\b/.test(row.textContent || '') } : null;
  });
  check('and playing it is never owed', !weekWood || (woodPlanRow && !woodPlanRow.auto && !woodPlanRow.badge), JSON.stringify(woodPlanRow));

  console.log('== the review pile shows who is waiting (runs last: it makes a word due)');
  // Make one word genuinely overdue rather than hoping the suite has left one
  // lying about, so this checks the page instead of checking the fixture.
  await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    s.items['w:candid'] = { hist: [{ at: '2026-09-01T10:00:00Z', ok: false, ms: 4000, ctx: 'vocab', pick: 'B' }], step: 0, due: '2026-09-02T00:00:00Z', at: '2026-09-01T10:00:00Z' };
    localStorage.setItem('isee.v1', JSON.stringify(s));
    location.hash = '#/review';
  });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=at-the-door-vr]');
  const door = await pg.$$eval('[data-testid=at-the-door-vr] [data-testid=glim]', (n) => n.map((e) => e.dataset.word));
  check('a word waiting at the door is drawn as the cat it is', door.includes('candid'), door.slice(0, 5).join(','));
  check('and only words — a Quantitative item is not a cat and is not drawn as one',
    (await pg.$$('[data-testid=at-the-door-qr] [data-testid=glim]')).length === 0);

  // Three separate bugs have now been the same bug: a day read off an ISO string
  // is Greenwich's day, and every day this app compares or shows is hers. Testing
  // it in the machine's own timezone is what let all three through — west of
  // Greenwich the two agree until the late afternoon, so the checks were green
  // every morning. This runs in a timezone fourteen hours ahead, where they
  // disagree for almost the whole day, and asserts the one number with no room
  // for interpretation: a test set for today reads as today.
  console.log('== the day is hers, not Greenwich\'s (runs in a shifted timezone)');
  {
    // Which side to stand on depends on the hour the suite runs: a +14 timezone
    // is a day ahead of UTC only in UTC's afternoon and evening, and -11 is a day
    // behind it only in the morning. Picking by the clock means the two never
    // agree, so this check cannot go quietly green at three in the afternoon.
    const tz = new Date().getUTCHours() < 11 ? 'Pacific/Midway' : 'Pacific/Kiritimati';
    const far = await b.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: tz });
    await stubGoogle(far);
    const fp = await far.newPage();
    await fp.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' });
    await signIn(fp);
    // The gate opens the moment the token lands, with the first sync still in
    // flight — and that sync ends by writing the state it loaded back out. Edit
    // localStorage underneath it and the write is simply overwritten, so the
    // reload below finds no test date and the countdown asks for one instead of
    // reading "Today". Let the sync land, and let its 1200 ms push debounce
    // drain, before touching the file underneath it.
    await fp.waitForSelector('button:has-text("Saved to Drive")', { timeout: 20000 });
    await fp.waitForTimeout(1600);
    const localToday = await fp.evaluate(() => {
      const d = new Date();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      s.testDate = day;
      localStorage.setItem('isee.v1', JSON.stringify(s));
      return { day, utc: new Date().toISOString().slice(0, 10) };
    });
    check('the timezone really does disagree with UTC, or this proves nothing',
      localToday.day !== localToday.utc, `${tz}: local ${localToday.day} vs UTC ${localToday.utc}`);
    await fp.evaluate(() => { location.hash = '#/calendar'; });
    await fp.reload({ waitUntil: 'networkidle' });
    // Read the countdown element itself, not the page. The word "Today" also
    // appears on the timeline marker, and matching the body text passed happily
    // against the broken version — the check has to name the number it means.
    // 20s, like the other reload-and-render waits in this file, and not the 8s
    // this used to carry. Eight seconds was comfortable when it was written and
    // is not now: the bundle has grown by a third in one stretch of content work
    // (765KB to just over 1MB), and a fetch-and-parse that long sits inside this
    // wait. A timeout tuned against a smaller bundle is the same fault as a sleep
    // tuned on an idle machine and a set count typed in by hand — a constant that
    // silently tightens as the thing it measures grows. It passed alone and
    // failed in the loaded gate, which is the signature.
    await fp.waitForSelector('[data-testid=test-countdown]', { timeout: 20000 });
    const countdown = (await fp.textContent('[data-testid=test-countdown]')).trim();
    check('a test date of today reads as Today, not as a day either side of it',
      countdown === 'Today', countdown);
    await far.close();
  }

  console.log('== the cats have voices (runs last: it replaces AudioContext)');
  // The only way to check synthesised sound is to record what it asks the audio
  // hardware for. The stub has to be installed before the page loads, because
  // the real context is built once and cached — hence addInitScript + reload,
  // and hence this running last: every page after it is deaf.
  await pg.addInitScript(() => {
    window.__NOTES__ = [];
    const sink = { connect: (n) => n };
    class FakeCtx {
      constructor() { this.currentTime = 0; this.state = 'running'; this.destination = sink; }
      resume() {}
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (n) => n }; }
      createOscillator() {
        const o = { type: '', frequency: { setValueAtTime: (f) => window.__NOTES__.push(f), exponentialRampToValueAtTime() {} }, connect: (n) => n, start() {}, stop() {} };
        return o;
      }
      // A cat's mouth. Its frequencies are formants, NOT notes: pushing them into
      // __NOTES__ would make the page look like it sang a dozen pitches off the
      // scale and fail the pentatonic check with its own vowels. Counted
      // separately instead, so a call can be shown to have gone through a mouth.
      createBiquadFilter() {
        window.__FORMANTS__ = (window.__FORMANTS__ || 0) + 1;
        return {
          type: '', Q: { value: 0 },
          // Only the FIRST value each filter is given is recorded, in __MOUTH__:
          // that is the shape the mouth is in when the note begins, which is the
          // one thing about a vowel path that is checkable from outside. The
          // ramps stay unrecorded on purpose — asserting the whole path would
          // pin the vowel table, and the vowels are a tuning question that
          // should be free to change without a test to argue with.
          frequency: {
            setValueAtTime: (f) => { (window.__MOUTH__ = window.__MOUTH__ || []).push(Math.round(f)); },
            linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
          },
          connect: (n) => n,
        };
      }
    }
    window.AudioContext = FakeCtx;
    window.webkitAudioContext = FakeCtx;
  });
  await pg.evaluate(() => { location.hash = '#/quest'; });
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=spell]');
  // Find out which name this gate wants. The day's gates are deterministic, so
  // a reload gives the same gate back and we can call it deliberately right and
  // deliberately wrong and compare what each one sounds like.
  const listen = async (word) => {
    await pg.evaluate(() => { location.hash = '#/quest'; });
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=spell]');
    await pg.evaluate(() => { window.__NOTES__ = []; window.__MOUTH__ = []; });
    await pg.click(`[data-testid=spell][data-word="${word}"]`);
    await pg.waitForSelector('[data-testid=cast-result]');
    return {
      notes: await pg.evaluate(() => window.__NOTES__.slice()),
      mouth: await pg.evaluate(() => (window.__MOUTH__ || []).slice()),
      text: (await pg.textContent('[data-testid=cast-result]')).replace(/\s+/g, ' '),
    };
  };
  const names = await pg.$$eval('[data-testid=spell]', (n) => n.map((e) => e.dataset.word));
  const firstTry = await listen(names[0]);
  const wanted = /It comes when you call/.test(firstTry.text) ? names[0] : (/It was after\s+([\w-]+)/.exec(firstTry.text) || [])[1];
  const wrong = names.find((w) => w !== wanted);
  const right = wanted === names[0] ? firstTry : await listen(wanted);
  const other = wrong === names[0] ? firstTry : await listen(wrong);

  check('the right cat answers in two notes, and they rise', right.notes.length === 2 && right.notes[1] > right.notes[0], right.notes.map((f) => Math.round(f)).join(' -> '));
  // The call begins with the mouth shut — the `m`. An `m` is not a burst but a
  // nasal: voicing continues, the lips stay closed, and everything above the
  // murmur is gone. So the first thing either formant is ever set to must be the
  // closed pair, not a vowel: a call that opens on a vowel is a cat saying "eow".
  //
  // This is also the line that proves the mouth cost nothing: timbre is free and
  // pitch is load-bearing, so however the vowels are tuned, the check above must
  // keep reporting exactly two notes. If a future mouth ever starts an
  // oscillator, that one fails and this one will not — which is the right way
  // round, because the scale is the guarantee and the vowel is the decoration.
  check('and it opens its mouth to do it: the call starts closed, on an m',
    right.mouth.slice(0, 2).join(',') === '250,420', right.mouth.slice(0, 4).join(',') || 'silent');
  // Every pitch any cat sings must belong to ONE pentatonic set, or two cats can
  // land a semitone apart — the sour interval the scale exists to rule out.
  // Checked as pitch classes off C5, so the octave a cat lives in stays free.
  const PENT = [0, 2, 4, 7, 9];
  const pitches = [...right.notes, ...other.notes].map((f) => ((Math.round(12 * Math.log2(f / 523.25)) % 12) + 12) % 12);
  check('and every note any cat sings is in the one shared scale',
    pitches.length > 2 && pitches.every((c) => PENT.includes(c)), pitches.join(','));
  check('calling the wrong name sounds like somebody else, not like an error',
    other.notes.join() !== right.notes.join() && other.notes.length > 0,
    `${wanted}: ${right.notes.map((f) => Math.round(f)).join(',')} · ${wrong}: ${other.notes.map((f) => Math.round(f)).join(',')}`);
  // The two checks above are the safety property for the mouth: a call goes
  // through vowel formants now, and the pitches it sings are the ones it always
  // sang. This one proves the mouth was actually there — without it the formant
  // work could silently stop happening and every pitch assertion would still
  // pass, which is the failure this stub was extended to make visible.
  check('and it sings through a mouth: two formants per note, not a bare beep',
    (await pg.evaluate(() => window.__FORMANTS__ || 0)) >= 4,
    `${await pg.evaluate(() => window.__FORMANTS__ || 0)} filters`);

  // Muting has to mean silence, everywhere, including the cats.
  await pg.click('[data-testid=mute-toggle]');
  await pg.evaluate(() => { window.__NOTES__ = []; });
  await pg.click('[data-testid=quest-next]');
  await pg.waitForSelector('[data-testid=spell]');
  await pg.click('[data-testid=spell] >> nth=0');
  await pg.waitForSelector('[data-testid=cast-result]');
  check('muted means silent, cats included', (await pg.evaluate(() => window.__NOTES__.length)) === 0);
  await pg.click('[data-testid=mute-toggle]');

  // Sound belongs to events involving a cat and to nothing else. A noise on every
  // touch stops reading as a cat and starts reading as nagging, and it turns the
  // mute switch from a courtesy into a requirement — so moving around the site
  // must be silent, unmuted, on every page that is not a gate.
  await pg.evaluate(() => { window.__NOTES__ = []; });
  for (const h of ['#/', '#/checklist', '#/review', '#/base', '#/rewards', '#/books', '#/score', '#/calendar']) {
    await pg.evaluate((x) => { location.hash = x; }, h);
    await pg.waitForTimeout(120);
  }
  check('navigating the site is silent — sound is for cats, not for chrome',
    (await pg.evaluate(() => window.__NOTES__.length)) === 0,
    `${await pg.evaluate(() => window.__NOTES__.length)} notes across 8 pages`);

  /* A walk has to leave a mark. It did not: a gate for a cluster entry recorded
   * the NAME it called ("w:elaborate"), while every reader of a word keys on the
   * entry ("w:elaborate / intricate"). `findItem` cannot resolve a bare name and
   * `reviewQueue` skips what it cannot resolve, so nine of W2's twenty gates
   * wrote evidence that fed nothing — a cluster word she got wrong never came
   * back — and the checklist row read the same line before and after. */
  console.log('== the Wordwood actually records the walk');
  // Through setLs, not a bare evaluate: the page's own flush can land between this
  // edit and the reload and save the store back without it, which left W2 with no
  // rated words and no gate to cast — a 30-second timeout on 5 October with nothing
  // in the diff near the wood (CLAUDE.md, "A check that reads a Drive status").
  const wwSeeded = await setLs(pg, async () => {
    const bundle = await (await fetch('./content/bundle.json')).json();
    const s = JSON.parse(localStorage.getItem('isee.v1') || '{}');
    s.precision = s.precision || {};
    const w = {};
    for (const e of (bundle.precision.W2.words || [])) w[e.word] = { text: 'in my own words: ' + e.word, conf: 2, at: '2026-09-08T10:00:00.000Z' };
    s.precision.W2 = { words: w, submitted: true, submittedAt: '2026-09-08T10:00:00.000Z', at: '2026-09-08T10:00:00.000Z' };
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, () => { const s = JSON.parse(localStorage.getItem('isee.v1') || '{}'); const p = s.precision && s.precision.W2; return !!(p && p.submitted && Object.keys(p.words || {}).length); });
  check('the W2 words are rated, and stay rated past the page\'s own save', wwSeeded === true);
  await pg.reload({ waitUntil: 'networkidle' });
  /* Earlier sections have already walked the wood, so measure the delta — and
     measure it in ATTEMPTS, not in ids that are new. Counting new ids quietly
     assumes no gate has ever been cast before, which stops being true the moment
     the seeded history and the clock put one of this week's words through the
     wood on an earlier day: the walk still records five attempts, four of the
     ids are merely not new, and the check fails on the calendar rather than on
     anything about the wood. It broke on 15 September having passed on the 14th.
     Attempts is also what the check says it counts. */
  const vocabCounts = () => pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1') || '{}');
    const out = {};
    for (const id of Object.keys(s.items || {})) {
      const n = ((s.items[id].hist) || []).filter((h) => h.ctx === 'vocab').length;
      if (n) out[id] = n;
    }
    return out;
  });
  const vocabBefore = await vocabCounts();
  await pg.evaluate(() => { location.hash = '#/quest/W2'; });
  await pg.waitForSelector('[data-testid=spell]');
  let walked = 0;
  for (let k = 0; k < 8; k++) {
    if (!(await pg.$('[data-testid=spell]'))) break;
    await pg.click('[data-testid=spell] >> nth=0');
    await pg.waitForSelector('[data-testid=cast-result]');
    walked++;
    await pg.click('[data-testid=quest-next]');
    await pg.waitForTimeout(200);
    if (await pg.$('[data-testid=quest-done]')) break;
  }
  const vocabAfter = await vocabCounts();
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const added = sum(vocabAfter) - sum(vocabBefore);
  const fresh = Object.keys(vocabAfter).filter((id) => (vocabAfter[id] || 0) > (vocabBefore[id] || 0));
  const cast = await pg.evaluate((ids) => {
    const s = JSON.parse(localStorage.getItem('isee.v1') || '{}');
    return { ids, due: ids.filter((id) => s.items[id] && s.items[id].due && !s.items[id].cleared) };
  }, fresh);
  check('a walk records one vocabulary attempt per gate', walked === 5 && added === walked, `${walked} gates -> ${added} attempts on ${cast.ids.length} words`);
  check('and W2 is the cluster week, so some of them are cluster entries', cast.ids.some((id) => id.includes(' / ')), cast.ids.join(' | '));
  // W2 is the cluster week: nine of its gates call one side of a pair.
  check('a cluster gate records against its entry, not the bare name it called',
    cast.ids.every((id) => !/^w:(imply|infer|objective|subjective|rigid|rigorous|stable|stationary|superior|inferior|elaborate|intricate|consent|consensus|prominent|painstaking|industrious|prejudice|biased)$/.test(id)),
    cast.ids.join(' | '));
  // Not a cosmetic id: an unresolvable record is dropped by the review queue, so
  // the word she got wrong would never be shown to her again.
  const pileHas = await pg.evaluate((ids) => {
    const s = JSON.parse(localStorage.getItem('isee.v1') || '{}');
    return ids.length === 0 || ids.every((id) => !!s.items[id]);
  }, cast.due);
  check('every word missed at a gate is a record the review pile can resolve', pileHas, cast.due.join(' | '));
  await pg.evaluate(() => { location.hash = '#/checklist/W2'; });
  await pg.waitForSelector('[data-testid=ck-item]');
  const woodRow = (await pg.$$eval('[data-testid=ck-item]', (ls) => ls.map((l) => l.dataset.done + '|' + l.textContent.replace(/\s+/g, ' ')))).find((t) => /Wordwood/.test(t)) || '';
  check('the checklist says she walked it, and how far', /^1\|/.test(woodRow) && /\d+ of 20 called/.test(woodRow), woodRow.slice(0, 100));

  /* Naming her own mistake. The shared explanation can only describe the correct
   * route: told "perimeter = 2(10+3) = 26" after picking 30, she still does not
   * learn that 30 was the area. `why` is authored per wrong choice and shown
   * before the explanation. Checked on a real item rather than a fixture, so
   * this fails if the bundle stops carrying the field. */
  console.log('== a wrong choice is told what it was');
  const target = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const q = b.subjects.ma.find((x) => x.id === 'MA-SEP-029');
    if (!q || !q.y) return null;
    // the decoy that IS the area — the mistake this question exists to catch
    const wrong = 'ABCD'.split('').find((L) => q.y[L] && /area/i.test(q.y[L]));
    const set = b.subjects.ma.filter((x) => x.w === q.w);
    return { idx: set.indexOf(q), pick: 'ABCD'.indexOf(wrong), text: q.y[wrong], why: q.y };
  });
  check('the bundle carries the per-choice why', target && /area/i.test(target.text), target ? target.text : 'no `y` on MA-SEP-029');
  await pg.evaluate(() => { location.hash = '#/run/ma/W2/0'; });
  await fromTheTop(pg);
  // walk to MA-SEP-029 and pick the area
  for (let k = 0; k < target.idx; k++) { await pg.click('[data-testid=choice] >> nth=0'); await pg.click('[data-testid=next]'); await pg.waitForTimeout(120); }
  const onIt = await pg.textContent('[data-testid=question]');
  check('reached the banner question', /banner/i.test(onIt), onIt.slice(0, 60));
  await pg.click(`[data-testid=choice] >> nth=${target.pick}`);
  await pg.waitForSelector('[data-testid=reveal]');
  const shown = await pg.textContent('[data-testid=why]').catch(() => '');
  check('picking the area on a perimeter question says so', /area/i.test(shown), shown.slice(0, 110));
  const order = await pg.evaluate(() => {
    const r = document.querySelector('[data-testid=reveal]');
    return [...r.querySelectorAll('p')].map((p) => p.dataset.testid || 'explanation');
  });
  check('and it comes before the explanation, not after', order.indexOf('why') >= 0 && order.indexOf('why') < order.indexOf('explanation'), order.join(' -> '));

  /* Readiness has six parts and none of them is the essay, which is right — the
   * ISEE returns no score for the writing sample, so a number here would measure
   * that she wrote one rather than how well. The page used to say nothing at
   * all, which is a different kind of wrong: a "Test-ready" badge that has never
   * looked at an essay overclaims by omission. */
  console.log('== essays are counted beside the number, never inside it');
  await pg.evaluate(() => { location.hash = '#/score'; });
  await pg.waitForSelector('[data-testid=essay-standing]');
  const strip = (await pg.textContent('[data-testid=essay-standing]')).replace(/\s+/g, ' ');
  check('the Score page says where the essays stand', /\d+ of \d+ weekly · \d+ of \d+ mock/.test(strip), strip.slice(0, 80));
  check('and says plainly that it is outside the number', /not part of the readiness number/i.test(strip) && /no score/i.test(strip), strip.slice(0, 150));
  // Sourced *and* dated: this claim was once written from search results alone, which is
  // how a wrong fact reaches a parent looking cited. The date is what says someone opened
  // the page, so it is asserted by shape, not value — re-checking updates it freely.
  check('with the claim sourced, like every other outside fact', /admission\.org/.test(strip));
  check('and dated, so the sourcing says someone actually read it', /Checked \d{4}-\d{2}-\d{2}/.test(strip), strip.slice(-60));
  check('and an honest line when nothing has been reviewed', /Last reviewed|No essay has been reviewed/.test(strip));
  const parts = await pg.$$eval('[data-testid=part-row], [data-testid=readiness] *', () => 0).catch(() => 0);
  const scoreBody = (await pg.textContent('body')).replace(/\s+/g, ' ');
  const built = scoreBody.slice(scoreBody.indexOf('How the number is built'), scoreBody.indexOf('Week by week'));
  check('the breakdown itself still has no essay part', built.length > 40 && !/essay/i.test(built), built.slice(0, 90));

  /* The week's numbers are in the browser already. Mailing them out and waiting
   * for somebody to tap an import link was ferrying something across a gap that
   * was never there; the digest that arrives by mail should carry the judgement
   * and nothing else. */
  console.log('== the week counts itself');
  await pg.evaluate(() => { location.hash = '#/checklist/W2'; });
  await pg.waitForSelector('[data-testid=week-recap]');
  const recap = (await pg.textContent('[data-testid=week-recap]')).replace(/\s+/g, ' ');
  check('the week shows what it held without anyone importing anything', /\d+ \/ \d+/.test(recap) && /Active days/.test(recap), recap.slice(0, 120));
  // Hard rule 4 in the place it matters most: a week with nothing answered
  // reports no accuracy at all rather than a discouraging nought per cent.
  check('a week with nothing answered reports no percentage, not 0%', /Accuracy\s*—\s*no answers yet/.test(recap), recap.slice(0, 120));
  /* Honest numbers, hard rule 4: a week that has not begun reports nothing at all rather
     than a discouraging row of noughts. It needs no fixture — and must not build one,
     because rewriting `results` here emptied every check that came after it.
     This named W6, which was in the future on the day it was written and opened on
     12 October 2026, so the check went red on a date nobody chose with nothing in the diff
     to explain it — the second time this file has been caught that way. The week is looked
     up from the plan's own start dates now. If every week has started the check fails
     saying so, which is true and worth knowing: the plan has run out, not the page. */
  /* And it did run out: on 11 December 2026 every week had begun. So the clock is pinned now, in
     a browser of its own, to the second day of the plan's first week, and the week looked at is
     the one after it, which cannot have started. */
  const starts = JSON.parse(fs.readFileSync(path.join(DIST, 'content/bundle.json'), 'utf8')).starts;
  const planOrder = Object.keys(starts).sort((x, y) => starts[x].localeCompare(starts[y]));
  const laterWk = planOrder[1] || null;
  check('the plan has a week after its first', !!laterWk, planOrder.join(','));
  if (laterWk) {
    const wc = await b.newContext({ viewport: { width: 1280, height: 900 } });
    const wDay = new Date(starts[planOrder[0]] + 'T10:00:00'); wDay.setDate(wDay.getDate() + 1);
    await wc.clock.install({ time: wDay });
    await stubGoogle(wc);
    const wp = await wc.newPage();
    await wp.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' });
    await signIn(wp);
    await wp.evaluate((w) => { location.hash = '#/checklist/' + w; }, laterWk);
    await wp.waitForSelector('[data-testid=week-recap]');
    await wp.waitForTimeout(300);
    const later = (await wp.textContent('[data-testid=week-recap]')).replace(/\s+/g, ' ');
    check('a week that has not started yet says nothing at all',
      /has not started yet/.test(later) && !/Accuracy/.test(later), `${laterWk}: ${later.slice(0, 80)}`);
    await wc.close();
  }

  /* Sheila answers before she has finished reading. paceFlag's "fast and wrong"
   * fires at half the section budget — seventeen seconds on Verbal — which is
   * far too slack to catch it. readFloor is the harder question: could she have
   * read this at all? */
  console.log('== answering before reading is named, and can be held back');
  // The two link invariants, checked against the bundle itself rather than by
  // navigating to a Reading set — that navigation was flaky for reasons that
  // had nothing to do with what it was asserting.
  const links = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const aops = new Set(Object.keys(b.aops.skills));
    const maths = new Set();
    for (const s of ['qr', 'ma']) for (const q of b.subjects[s]) if (q.sk) maths.add(q.sk);
    const rc = b.subjects.rc[0];
    return { mathsSkills: maths.size, covered: [...maths].filter((k) => aops.has(k)).length,
             rcCovered: b.subjects.rc.some((q) => aops.has(q.sk)), rcStem: rc.q, rcSkill: rc.sk };
  });
  check('essentially every maths skill already carries the chapter that teaches it',
    links.covered >= links.mathsSkills - 1, `${links.covered} of ${links.mathsSkills}`);
  check('and nothing outside maths does, so Reading needs the search fallback', !links.rcCovered);

  // Maths: forty-four of forty-five skills already carry the chapter that
  // teaches them, and a named Beast Academy unit beats a web search.
  await pg.goto('http://localhost:8143/learning/#/run/ma/W2/0', { waitUntil: 'networkidle' });
  await fromTheTop(pg);
  let rushedSeen = false;
  for (let k = 0; k < 12; k++) {
    if (!(await pg.$('[data-testid=question]'))) break;
    await pg.click('[data-testid=choice] >> nth=0');
    await pg.waitForSelector('[data-testid=reveal]');
    if (await pg.$('[data-testid=rushed]')) { rushedSeen = true; break; }
    await pg.click('[data-testid=next]');
    await pg.waitForTimeout(120);
  }
  check('answering faster than the question can be read says so', rushedSeen,
    rushedSeen ? await pg.textContent('[data-testid=rushed]') : 'never flagged');

  /* AoPS is a subscription: Beast Academy and the Prealgebra book both cost
   * money. A child whose family does not buy them had no way back into a
   * question she got wrong, so the first thing on a miss is ours — bundled,
   * free, offline — and the chapter is the extra beside it. */
  // Reachable at the moment of the miss, but folded: she may never scroll back
  // to the score card, and a miss was already stacking six blocks at her.
  check('the lesson is offered on the miss itself, folded', !!(await pg.$('[data-testid=learn-open]')) && !(await pg.$('[data-testid=learn-card]')),
    await pg.textContent('[data-testid=learn-open]').catch(() => 'no opener'));
  await pg.click('[data-testid=learn-open]');
  await pg.waitForSelector('[data-testid=learn-card]');
  check('and opens in place when she asks for it', !!(await pg.$('[data-testid=learn-trap]')));
  // The lesson lives where she reviews mistakes. Finish the set and look.
  for (let k = 0; k < 14; k++) {
    if (!(await pg.$('[data-testid=question]'))) break;
    /* Bounded on purpose. A `.catch()` on a Playwright click does not make it
       fail fast — it still waits the full thirty seconds for the element to
       become enabled, so a disabled Next inside a fourteen-turn loop is seven
       minutes of silence before the suite says a word. */
    await pg.click('[data-testid=choice] >> nth=0', { timeout: 4000 }).catch(() => {});
    const ready = await pg.$eval('[data-testid=next]', (b) => !b.disabled).catch(() => false);
    if (!ready) break;
    await pg.click('[data-testid=next]', { timeout: 4000 }).catch(() => {});
    await pg.waitForTimeout(150);
  }
  await pg.waitForSelector('[data-testid=score]', { timeout: 20000 });
  const lc = await pg.textContent('[data-testid=learn-card]').catch(() => '');
  check('every missed question teaches its skill, for free', !!lc && /\w/.test(lc), lc.replace(/\s+/g, ' ').slice(0, 100));
  /* Open on the ones she missed, folded on the ones she did not. Knowing the
     answer and knowing the method are different things, and a folded line costs
     nothing to walk past — but it used to not be there at all, so a question
     she guessed right had no way back to how it is done. */
  /* Unscoped on purpose: data-testid=score is the headline card alone, and the
     per-question rows are its siblings. Scoping to it matched nothing, which is
     how the older form of this check passed while asserting nothing at all. */
  const openSkills = await pg.$$eval('[data-testid=learn-card]', (n) => n.map((e) => e.dataset.skill));
  const foldedSkills = await pg.$$eval('[data-testid=learn-open]', (n) => n.map((e) => e.dataset.skill));
  check('and it is already open where she reviews mistakes', openSkills.length > 0, openSkills.join(', '));
  check('a question she got right is offered the lesson too, folded', foldedSkills.length > 0, foldedSkills.join(', '));
  /* The skill's own cat heads the lesson — the same animal the Glimbook holds,
     at the brightness the engine really reports. It is drawn the same on a right
     answer and a wrong one: a cat is never a verdict, and never dims for a miss. */
  const catStages = await pg.$$eval('[data-testid=learn-card] [data-testid=glim]', (n) => n.map((e) => e.dataset.word + ':' + e.dataset.stage));
  check('the lesson is headed by the skill\'s own cat, at its real brightness',
    catStages.length === openSkills.length && catStages.every((x) => /^ma:.+:(Steady|Bright|Radiant)$/.test(x)), catStages.slice(0, 3).join(', '));
  // Every maths and Reading skill in the bank teaches itself. A new question
  // carrying a skill nobody has written a card for should fail here, loudly,
  // rather than quietly falling through to a web search.
  const cover = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const have = new Set(Object.keys(b.learn.skills));
    const alias = b.learn.aliases || {};
    /* The same widening the app does: exact name, lowercased name, then the part
       before the dash. Mirrors learnName() in src/lib/aops.js. */
    const resolves = (sk) => {
      if (!sk) return false;
      if (have.has(sk)) return true;
      const low = String(sk).trim().toLowerCase();
      const hit = alias[low] || alias[low.split(/[\u2014\u2013]/)[0].trim()];
      return !!hit && have.has(hit);
    };
    /* Verbal practice questions are tagged with the word, not the skill, so the
       app reads their shape instead — mirrors skillOf() in src/lib/engine.js. */
    const vrSkill = (q) => (/most nearly means/i.test(q.q || '') ? 'Synonyms' : /_{3,}/.test(q.q || '') ? 'Sentence completion' : 'Words in context');
    const need = new Set();
    for (const s of ['vr', 'qr', 'ma', 'rc']) for (const q of b.subjects[s]) need.add(s === 'vr' ? vrSkill(q) : q.sk);
    for (const form of Object.values(b.mockItems)) for (const [sec, arr] of Object.entries(form))
      for (const q of arr) need.add(sec === 'VR' ? vrSkill(q) : q.sk);
    return { total: need.size, missing: [...need].filter((k) => !resolves(k)) };
  });
  /* Practice AND mock. The mock papers tag a question the way a paper does
     ("percent reasoning—reverse discount"), and when this check looked only at
     the practice bank, all 508 mock questions asked for a card, got null, and
     rendered nothing — with the code reading as though the lesson were there. */
  check('every question in the house can be taught, practice and mock alike', cover.missing.length === 0,
    `${cover.total - cover.missing.length} of ${cover.total}${cover.missing.length ? ' · missing ' + cover.missing.slice(0, 5).join(', ') : ''}`);
  const freeMarks = await pg.$$eval('[data-testid=learn-link]', (n) => n.map((e) => e.dataset.free));
  check('every outside link says whether it costs money', freeMarks.length > 0 && freeMarks.every((f) => f === '1' || f === '0'), freeMarks.join(','));
  /* A miss cannot test her twice: she knows that question's answer now. So the
     miss offers a DIFFERENT question on the same skill, which is the only "try
     again" worth having — and it has to be a real question she has not answered,
     not the one she just saw with the key still on the screen. */
  const tryBtn = await pg.$('[data-testid=try-another]');
  const missedId = tryBtn ? await tryBtn.getAttribute('data-qid') : null;
  const tryLabel = tryBtn ? (await tryBtn.textContent()).trim() : '';
  check('a missed question offers another of its own kind', !!tryBtn && /^Try another .+ question$/.test(tryLabel), tryLabel);
  check('and a question she got right does not', (await pg.$$('[data-testid=try-another]')).length === (await pg.$$('[data-testid=learn-card]')).length,
    `${(await pg.$$('[data-testid=try-another]')).length} offered · ${(await pg.$$('[data-testid=learn-card]')).length} missed`);
  await tryBtn.click();
  await pg.waitForSelector('[data-testid=question]', { timeout: 20000 });
  const againQ = (await pg.textContent('[data-testid=question]')).trim();
  const againId = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid || '').catch(() => '');
  check('it opens a different question, not the one she just missed', !!againId && againId !== missedId, `${missedId} -> ${againId || againQ.slice(0, 40)}`);
  check('and the page says which skill it is another of', /Another .+ question/.test(await body(pg)));
  /* It counts. Corrections do not, because there she has just been shown the
     key; here she has not, so a right answer is evidence and a wrong one has to
     come back round in the review pile. */
  await pg.click('[data-testid=choice] >> nth=0', { timeout: 4000 }).catch(() => {});
  await pg.waitForTimeout(250);
  await pg.click('[data-testid=next]', { timeout: 4000 }).catch(() => {});
  await pg.waitForTimeout(500);
  const logged = await pg.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('isee.v1'));
    return Object.values(s.items).filter((r) => (r.hist || []).some((h) => h.ctx === 'again')).length;
  });
  check('the answer she gives there is recorded as real practice', logged >= 1, `${logged} record(s) with ctx "again"`);
  await pg.goBack(); await pg.waitForTimeout(400);

  /* Khan Academy is free and every skill has a page there, so the link on a miss
     is the lesson itself, not a search she has to read her way through first. A
     card that loses its URL silently degrades to a Google page — which looks fine
     on screen — so the bundle is checked directly, and so is the rendered href. */
  const khan = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const cards = Object.entries(b.learn.skills);
    const bad = [];
    for (const [name, c] of cards) {
      const k = (c.links || []).find((l) => l.name === 'Khan Academy');
      if (!k) bad.push(name + ': no Khan link');
      else if (!/^https:\/\/www\.khanacademy\.org\/[a-z]/.test(k.url || '')) bad.push(name + ': ' + (k.url || 'no url'));
      else if (!k.free) bad.push(name + ': marked paid');
    }
    return { total: cards.length, bad };
  });
  check('every skill links straight to its free Khan Academy lesson', khan.bad.length === 0,
    `${khan.total - khan.bad.length} of ${khan.total}${khan.bad.length ? ' · ' + khan.bad.slice(0, 3).join(' | ') : ''}`);
  /* A link that names one site and opens another is the worst kind of wrong here:
     the badge is what tells her whether the next tap costs money. So every URL we
     carry has to be on the host whose name is printed on it. */
  const hosts = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const HOST = { 'Khan Academy': 'khanacademy.org', 'Math is Fun': 'mathsisfun.com', 'BBC Bitesize': 'bbc.co.uk', 'ReadWriteThink': 'readwritethink.org' };
    const bad = [];
    let direct = 0;
    for (const [name, c] of Object.entries(b.learn.skills))
      for (const l of c.links || []) {
        if (!l.url) continue;
        direct++;
        const want = HOST[l.name];
        if (!want || !new URL(l.url).hostname.endsWith(want)) bad.push(`${name}/${l.name} → ${l.url}`);
      }
    return { direct, bad };
  });
  check('a link that names a site opens that site', hosts.bad.length === 0, `${hosts.direct} direct links · ${hosts.bad.slice(0, 2).join(' | ')}`);
  const khanHref = await pg.$$eval('[data-testid=learn-link]', (n) => {
    const hit = n.find((a) => /Khan Academy/.test(a.textContent || ''));
    return hit ? hit.href : '';
  }).catch(() => '');
  check('and the miss opens the lesson, not a search page', /khanacademy\.org\//.test(khanHref) && !/google\.com/.test(khanHref), khanHref.slice(0, 110));
  /* The chapter and the search used to be alternatives, and the search used to
     be a loose line under the card. They are four badges in one row now — ours,
     the free sites, the chapter, the search — because they are four answers to
     one question, and arranging them at three different heights said they were
     three different kinds of thing. */
  const routes = await pg.$$eval('[data-testid=learn-card] a[data-free]', (n) => n.map((a) => (a.textContent || '').replace(/\s+/g, ' ').trim()));
  check('every way out of a maths miss sits in the card, in one row',
    routes.some((t) => /^Khan Academy/.test(t)) && routes.some((t) => /^Alcumus · /.test(t)) && routes.some((t) => /^Search the web/.test(t)),
    routes.join(' | '));

  /* The search searches the idea, never the question, because an ISEE stem typed
     verbatim finds homework-answer sites that teach nothing and hand her the
     key. Verbal is where it matters most: the words are the question. */
  await pg.goto('http://localhost:8143/learning/#/run/vr/W3/0', { waitUntil: 'networkidle' });
  await fromTheTop(pg);
  const stem = (await pg.textContent('[data-testid=question]')).trim();
  for (let k = 0; k < 14; k++) {
    if (!(await pg.$('[data-testid=question]'))) break;
    await pg.click('[data-testid=choice] >> nth=0', { timeout: 4000 }).catch(() => {});
    const ready = await pg.$eval('[data-testid=next]', (b) => !b.disabled).catch(() => false);
    if (!ready) break;
    await pg.click('[data-testid=next]', { timeout: 4000 }).catch(() => {});
    await pg.waitForTimeout(150);
  }
  await pg.waitForSelector('[data-testid=score]', { timeout: 20000 });
  const learn = await pg.getAttribute('[data-testid=learn-more]', 'href').catch(() => null);
  check('a verbal miss can still be searched wider', /^https:\/\/www\.google\.com\/search\?q=/.test(learn || ''), learn);
  check('and it searches the idea, not the question',
    !!learn && !decodeURIComponent(learn.split('q=')[1] || '').includes(stem.slice(0, 25)),
    decodeURIComponent((learn || '').split('q=')[1] || ''));

  /* Reading Comprehension is where this check was blind, and blind in the one
     place it was most needed. The floor counted the stem and the choices, so a
     Reading question scored a median floor of about fourteen seconds while the
     passage above it takes about forty-one to read — there was no answer fast
     enough to trip it. Two Reading sets went by on 27 September at medians of
     14 and 21 seconds a question with the check silent throughout, and every
     miss in them was tagged "careless" by the one person it exists to tell
     otherwise.
     The second half of this is the part a naive fix gets wrong. Every passage
     carries six questions and she reads it at the first of them, so charging
     all six would call her rushed for answering the second in twenty seconds,
     which is not rushing. The passage is named on the question she meets it
     at, and not on the next one. */
  await pg.goto('http://localhost:8143/learning/#/run/rc/W2/0', { waitUntil: 'networkidle' });
  await fromTheTop(pg);
  const passage1 = await pg.textContent('[data-testid=passage]');
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.waitForSelector('[data-testid=reveal]');
  const rcFirst = (await pg.$('[data-testid=rushed]')) ? await pg.textContent('[data-testid=rushed]') : '';
  check('a Reading question answered before the passage could be read says so', /passage/.test(rcFirst), rcFirst || 'never flagged');
  await pg.click('[data-testid=next]');
  await pg.waitForSelector('[data-testid=question]');
  const passage2 = await pg.textContent('[data-testid=passage]');
  check('the next question is on the same passage, so this proves something', passage1 === passage2 && !!passage1);
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.waitForSelector('[data-testid=reveal]');
  const rcSecond = (await pg.$('[data-testid=rushed]')) ? await pg.textContent('[data-testid=rushed]') : '';
  check('and the passage is not charged against it a second time', !/passage/.test(rcSecond),
    rcSecond ? `flagged on the stem alone: ${rcSecond.slice(0, 60)}…` : 'answered above the stem floor, so not flagged at all');

  await pg.goto('http://localhost:8143/learning/#/run/ma/W3/0', { waitUntil: 'networkidle' });
  await fromTheTop(pg);
  // Careful mode is opt-in: a timer she did not ask for that stops her
  // answering is a punishment, not a help.
  check('careful mode is off until she turns it on', !(await pg.$('[data-testid=holding]')));
  await pg.click('[data-testid=careful-toggle]');
  await pg.waitForTimeout(300);
  const heldNow = await pg.$('[data-testid=holding]');
  check('with it on, the choices wait until the question has been readable', !!heldNow,
    heldNow ? (await pg.textContent('[data-testid=holding]')).replace(/\s+/g, ' ') : 'not holding');
  await pg.click('[data-testid=careful-toggle]');

  /* And the hold is as long as the reading actually is. Careful mode waits out
     the same floor the rushed flag measures against, so on the question where
     she meets a passage it holds for the passage too — about three times a
     maths stem. That is the point of the mode rather than a side effect of it,
     but it is a big enough number to be worth pinning: if this ever reads the
     same on both, the floor has gone blind on Reading again. */
  const holdOf = async (route) => {
    await pg.goto(`http://localhost:8143/learning/#${route}`, { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=question]');
    // Careful is a stored preference, so turn it on by reading the button
    // rather than by clicking and hoping — a blind toggle turns it back off
    // on the second route and reports a hold of zero.
    if (/off/.test(await pg.textContent('[data-testid=careful-toggle]'))) {
      await pg.click('[data-testid=careful-toggle]');
      await pg.waitForSelector('[data-testid=careful-toggle]:has-text("Careful on")', { timeout: 5000 });
    }
    await pg.waitForSelector('[data-testid=holding]', { timeout: 5000 }).catch(() => {});
    const t = await pg.textContent('[data-testid=holding]').catch(() => '');
    return +((t.match(/(\d+)s/) || [])[1] || 0);
  };
  /* Sets nothing earlier in this file has answered: the hold only shows on a
     question still unanswered, and a set this suite already worked through
     comes back with its picks restored and never holds at all. */
  const mathsHold = await holdOf('/run/ma/W3/0');
  const readingHold = await holdOf('/run/rc/W6/0');
  check('careful mode waits out the passage too, not just the question',
    readingHold > mathsHold * 2, `maths ${mathsHold}s vs reading ${readingHold}s`);
  await pg.click('[data-testid=careful-toggle]');

  /* ---- a set put down halfway ----
   *
   *  The Runner kept every answer in React state and wrote nothing at all until
   *  the last question, so a set abandoned at nine of twelve came back empty:
   *  twenty minutes of work gone, no error, and the week still calling it "Not
   *  started". Reported from the word quiz, but the word quiz only inherits it —
   *  every run on the site goes through this component.
   *
   *  The set is chosen rather than named because this suite has already worked
   *  its way through a good deal of Maths by now, and a half-finished set is
   *  only half-finished if nothing has finished it. */
  const halfKey = await pg.evaluate(() => {
    const res = JSON.parse(localStorage.getItem('isee.v1')).results || {};
    for (const w of ['W8', 'W7', 'W6', 'W5', 'W4']) for (const n of [1, 0]) { const k = `ma:${w}:${n}`; if (!res[k]) return k; }
    return null;
  });
  check('there is an untouched set to put down halfway', !!halfKey, String(halfKey));
  if (halfKey) {
    const [, hw, hn] = halfKey.split(':');
    const RUN = `http://localhost:8143/learning/#/run/ma/${hw}/${hn}`;
    await pg.goto(RUN, { waitUntil: 'networkidle' });
    await fromTheTop(pg);
    const firstStem = (await pg.textContent('[data-testid=question]')).trim();
    let firstPick = null;
    for (let k = 0; k < 5; k++) {
      const idx = k % 4;
      const texts = await pg.$$eval('[data-testid=choice]', (n) => n.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
      if (k === 0) firstPick = texts[idx];
      await pg.click(`[data-testid=choice] >> nth=${idx}`);
      await pg.click('[data-testid=next]');
      await pg.waitForFunction((want) => { const c = document.querySelector('[data-testid=counter]'); return c && c.textContent.trim().startsWith(String(want)); }, k + 2, { timeout: 10000 });
    }
    // She quits. A hash-only goto is a same-document navigation, so the store is
    // still sitting in memory and a resume proved by one would prove nothing
    // about a phone that went to sleep — the reload is the check.
    await pg.goto('http://localhost:8143/learning/#/', { waitUntil: 'networkidle' });
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=today]', { timeout: 15000 });
    const draft = await pg.evaluate((k) => (JSON.parse(localStorage.getItem('isee.v1')).drafts || {})[k], halfKey);
    check('an unfinished set is written down as she answers', !!draft && draft.answered === 5 && draft.picks.filter((p) => p != null).length === 5,
      JSON.stringify(draft && draft.picks));
    // and NOT to Drive: an additive merge cannot say "this was finished
    // somewhere else", so a synced draft would come back and offer to resume a
    // set she had already handed in.
    check('a draft stays on the device that made it', !/"drafts"/.test(drive.body));

    await pg.goto(`http://localhost:8143/learning/#/s/ma/${hw}`, { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=set-part]', { timeout: 8000 });
    check('the week stops calling a half-done set "Not started"',
      (await pg.getAttribute('[data-testid=set-part]', 'data-answered')) === '5' && /5\/12 so far/.test(await pg.textContent('[data-testid=set-part]')),
      (await pg.textContent('[data-testid=set-part]')).trim());

    await pg.goto(RUN, { waitUntil: 'networkidle' });
    /* It opens as the five she answered rather than as question six. Dropping her
       straight back in showed her nothing of the sitting — the owner's "I need to do
       it again to pass to the next question" — so the answers come first and carrying
       on is one tap. What that tap must not cost her is her place. */
    await pg.waitForSelector('[data-testid=score]', { timeout: 20000 });
    check('a set put down halfway reopens as what she answered',
      (await pg.getAttribute('[data-testid=partial-so-far]', 'data-answered')) === '5'
      && (await pg.$$('[data-testid=every-question-choices]')).length === 5,
      `${await pg.getAttribute('[data-testid=partial-so-far]', 'data-answered')} on the card · ${(await pg.$$('[data-testid=every-question-choices]')).length} questions listed`);
    await pg.click('[data-testid=carry-on]');
    await pg.waitForSelector('[data-testid=question]');
    check('coming back lands on the question she had reached', (await pg.textContent('[data-testid=counter]')).trim().startsWith('6'),
      (await pg.textContent('[data-testid=counter]')).trim());
    for (let k = 0; k < 5; k++) { await pg.keyboard.press('Backspace'); await pg.waitForTimeout(120); }
    const checkedText = await pg.$eval('[data-testid=choice][data-state=checked]', (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => null);
    check('and the answers waiting there are the ones she actually gave',
      (await pg.textContent('[data-testid=question]')).trim() === firstStem && checkedText === firstPick,
      `${checkedText} vs ${firstPick}`);

    await runThrough(pg, 0, 20);
    await pg.waitForSelector('[data-testid=score]', { timeout: 20000 });
    const after = await pg.evaluate((k) => { const s = JSON.parse(localStorage.getItem('isee.v1')); return { draft: (s.drafts || {})[k], res: s.results[k] }; }, halfKey);
    check('finishing it files the real record and throws the draft away', !after.draft && !!after.res && after.res.n === 12, JSON.stringify(after.draft || {}));
  }

  /* The guard that matters more than the resume. Answers are restored BY
     POSITION, and three of the four kinds of run here build their questions
     fresh — the word quiz shuffles its choices from the day's seed, mixed
     practice from what she has reached. A draft applied to a different set of
     questions would not lose an answer, it would invent one: a "C" against a
     question whose C is no longer the option she tapped. So a draft that does
     not match exactly is dropped, and the set starts clean. */
  await pg.goto('http://localhost:8143/learning/#/precision/W1/quiz', { waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=question]', { timeout: 10000 });
  for (let k = 0; k < 3; k++) {
    await pg.click('[data-testid=choice] >> nth=0');
    await pg.click('[data-testid=next]');
    await pg.waitForFunction((want) => { const c = document.querySelector('[data-testid=counter]'); return c && c.textContent.trim().startsWith(String(want)); }, k + 2, { timeout: 10000 });
  }
  await pg.goto('http://localhost:8143/learning/#/precision/W1', { waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=word-quiz]');
  check('the word quiz says it has something of hers waiting', /Carry on the word quiz · 3 answered/.test((await pg.textContent('[data-testid=word-quiz]')).replace(/\s+/g, ' ')),
    (await pg.textContent('[data-testid=word-quiz]')).replace(/\s+/g, ' ').trim());
  await pg.click('[data-testid=word-quiz]');
  await pg.waitForSelector('[data-testid=question]');
  check('and opening it again carries on rather than starting over', (await pg.textContent('[data-testid=counter]')).trim().startsWith('4'),
    (await pg.textContent('[data-testid=counter]')).trim());
  // Now make the questions no longer the questions the draft was taken against.
  // Off the quiz page first: the run that is on screen holds the draft in
  // memory and writes it out again as it leaves, so editing underneath it
  // simply gets overwritten — which is how the first version of this check
  // passed the resume it was supposed to be refusing.
  await pg.goto('http://localhost:8143/learning/#/', { waitUntil: 'networkidle' });
  /* And then wait for it to stop writing. A load ends in a Drive pull, a merge
     and a debounced push, and every one of those saves the whole of
     localStorage from memory — so an edit made the moment the page looked idle
     was simply undone a second later, and the check passed a resume it was
     meant to be refusing. Written, read back, and only believed once it holds. */
  /* Through setLs, which holds the edit past the store's save window. This loop believed one
     read 400 ms after the write, and the quiz it had just left still had a save queued: replayed
     on its own, the stale mark read back at 400 and 800 ms and was saved over by 1.6 s, on main
     as on any branch. The check passed whenever the reload below happened to beat that save. */
  const stale = await setLs(pg,
    () => { const s = JSON.parse(localStorage.getItem('isee.v1')); s.drafts['vocab:W1'].sig = 'stale:20'; localStorage.setItem('isee.v1', JSON.stringify(s)); },
    () => (JSON.parse(localStorage.getItem('isee.v1')).drafts['vocab:W1'] || {}).sig === 'stale:20');
  check('the draft can be made to look like one taken against other questions', stale);
  // and read back from disk rather than from the copy the page is still holding
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=today]', { timeout: 15000 });
  await pg.goto('http://localhost:8143/learning/#/precision/W1/quiz', { waitUntil: 'networkidle' });
  await pg.waitForSelector('[data-testid=question]');
  check('a draft that no longer matches the questions is dropped, not applied by position',
    (await pg.textContent('[data-testid=counter]')).trim().startsWith('1')
    && (await pg.$('[data-testid=choice][data-state=checked]')) === null,
    (await pg.textContent('[data-testid=counter]')).trim());

  /* The two formats of the real paper the site could not show until 4 October
     2026: a passage with numbered lines, and a question read off a figure
     (docs/isee-item-spec.md). Found from the bundle rather than by id, so the
     check follows whichever form carries them, and it fails outright when none
     does — a spec no form is written to is a spec nobody follows. The raw
     `[¶1]`/`[S3]` authoring tags that Mock 2 and Mock 3 printed on her screen for
     a month are asserted absent here, on the page, not only in the file. */
  console.log('== numbered lines and figures');
  const spec = await pg.evaluate(async () => {
    const b = await (await fetch('content/bundle.json')).json();
    const out = { passage: null, figure: null, tagged: [] };
    const lineCount = (x) => x.trim().split(/\n\s*\n/).filter((p) => p.trim()).reduce((n, p) => n + p.split('\n').length, 0);
    for (const form of Object.keys(b.mockItems)) for (const sec of Object.keys(b.mockItems[form])) b.mockItems[form][sec].forEach((q, i) => {
      const p = q.p && b.passages[q.p];
      if (!out.passage && p && p.l) out.passage = { form, sec, i, id: q.p, lines: lineCount(p.x) };
      if (!out.figure && q.f) out.figure = { form, sec, i, type: q.f.type };
      if (p && /\[(¶|S)\d+\]/.test(p.x)) out.tagged.push(q.p);
    });
    return out;
  });
  check('some mock passage is line-numbered and some mock item carries a figure', !!spec.passage && !!spec.figure, JSON.stringify({ p: spec.passage, f: spec.figure }));
  check('no mock passage carries an authoring tag', spec.tagged.length === 0, [...new Set(spec.tagged)].join(','));
  const openAt = async ({ form, sec, i }) => {
    await pg.evaluate(({ form, sec }) => {
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      s.mocks[form] = s.mocks[form] || { sections: {} }; s.mocks[form].sections = s.mocks[form].sections || {};
      s.mocks[form].sections[sec] = { started: Date.now() - 60000, endsAt: Date.now() + 20 * 60000, picks: {}, flags: {}, times: {} };
      localStorage.setItem('isee.v1', JSON.stringify(s)); location.hash = `#/mock/${form}/${sec}`;
    }, { form, sec });
    await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=mock-timer]');
    await pg.click('text=All questions'); await pg.click(`[data-testid=mock-jump][data-i="${i}"]`);
    await pg.waitForSelector('[data-testid=question]');
  };
  if (spec.passage) {
    await openAt(spec.passage);
    await pg.waitForSelector('[data-testid=passage][data-lines]');
    const nLines = (await pg.$$('[data-testid=passage-line]')).length;
    const firstN = await pg.$eval('[data-testid=passage-line]', (e) => e.dataset.n);
    check('the passage prints every authored line with its number, from 1', nLines === spec.passage.lines && firstN === '1', `${nLines} lines on screen, ${spec.passage.lines} authored, first numbered ${firstN}`);
    check('and nothing on the page is an authoring tag', !/\[(¶|S)\d+\]/.test(await body(pg)));
  }
  if (spec.figure) {
    await openAt(spec.figure);
    await pg.waitForSelector('[data-testid=figure]');
    const fig = await pg.$eval('[data-testid=figure]', (e) => ({ type: e.dataset.type, drawn: !!(e.querySelector('svg') || e.querySelector('table')) }));
    check('the figure is drawn under the question, of the type the item declares', fig.type === spec.figure.type && fig.drawn, JSON.stringify(fig));
    await pg.screenshot({ path: 'shot-figure.png', fullPage: false });
    // The verification habit's other two looks, taken here so they exist on every
    // run: phone width, and dark mode, where an SVG drawn in hard-coded colours
    // would vanish into the background.
    await pg.setViewportSize({ width: 390, height: 844 }); await pg.emulateMedia({ colorScheme: 'dark' });
    await pg.waitForTimeout(300); await pg.screenshot({ path: 'shot-figure-phone-dark.png', fullPage: false });
    if (spec.passage) { await openAt(spec.passage); await pg.waitForSelector('[data-testid=passage][data-lines]'); await pg.screenshot({ path: 'shot-passage-phone-dark.png', fullPage: false }); }
    await pg.emulateMedia({ colorScheme: 'light' }); await pg.setViewportSize({ width: 1280, height: 900 });
  }

  /* The figure, on the same card. Sat last, after every check that counts her work, because
     finishing a set writes evidence and a check that reads a week's totals should not have a
     set appear underneath it. The set is looked up rather than named: which sets hold figures
     follows from the content, and a hard-coded W5/6 would go stale the next time a week is
     added to. */
  const figSet = await pg.evaluate(async () => {
    const b = await (await fetch('./content/bundle.json')).json();
    const SET = 12;
    for (const sub of ['qr', 'ma']) {
      const weeks = [...new Set(b.subjects[sub].map((q) => q.w).filter(Boolean))].sort();
      for (const w of weeks) {
        const items = b.subjects[sub].filter((q) => q.w === w);
        const layers = [...new Set(items.map((q) => q.x || 0))].sort((a, c) => a - c);
        let at = 0;
        for (const x of layers) {
          const qs = items.filter((q) => (q.x || 0) === x);
          const k = Math.max(1, Math.ceil(qs.length / SET)), size = Math.ceil(qs.length / k);
          for (let i = 0; i < k; i++) {
            const chunk = qs.slice(i * size, (i + 1) * size);
            const f = chunk.filter((q) => q.f).length;
            if (f === chunk.length && chunk.length) return { sub, w, at, n: chunk.length };
            at++;
          }
        }
      }
    }
    return null;
  });
  check('some plan set is entirely questions with figures', !!figSet,
    figSet ? `${figSet.sub} ${figSet.w} set ${figSet.at} · ${figSet.n} questions` : 'none found');
  if (figSet) {
    await pg.goto(`http://localhost:8143/learning/#/run/${figSet.sub}/${figSet.w}/${figSet.at}`, { waitUntil: 'networkidle' });
    await fromTheTop(pg);
    await runThrough(pg, 1);
    await pg.waitForSelector('[data-testid=score]');
    const drew = await pg.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid=every-question-choices]')].map((o) => o.closest('[data-slot=card]'));
      return { cards: cards.length, figs: cards.filter((c) => c.querySelector('[data-testid=figure]')).length };
    });
    check('and a finished question with a figure draws it on the score card',
      drew.cards === figSet.n && drew.figs === drew.cards,
      `${drew.cards} cards · ${drew.figs} drew their figure`);
  }

  /* A half-finished second attempt, which is where the owner's "the site is totally broken"
     came from. A draft beats a finished result on purpose — she was part-way through, and
     the score card is not where she was — but it used to say nothing and offer nothing, so
     one answer given on a Try again and then walked away from turned that set into question
     1 of 10 for ever, with the recorded result still underneath and unreachable. Two sets
     side by side behaved differently for a reason nothing on the page disclosed.
     The set finished just above is reused rather than sitting another one. */
  if (figSet) {
    const url = `http://localhost:8143/learning/#/run/${figSet.sub}/${figSet.w}/${figSet.at}`;
    const look = () => pg.evaluate(() => ({
      score: !!document.querySelector('[data-testid=score]'),
      live: !!document.querySelector('[data-testid=question]'),
      banner: !!document.querySelector('[data-testid=second-attempt]'),
      carry: !!document.querySelector('[data-testid=carry-on]'),
    }));
    await pg.click('[data-testid=retry]');
    await pg.waitForSelector('[data-testid=question]');
    await pg.click('[data-testid=choice] >> nth=1');
    await pg.click('[data-testid=next]');
    await pg.waitForTimeout(400);
    await pg.goto('http://localhost:8143/learning/#/checklist/' + figSet.w, { waitUntil: 'networkidle' });
    await pg.goto(url, { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=question]');
    const stuck = await look();
    check('a set with an attempt part-way through reopens on the attempt, and says so',
      stuck.live && !stuck.score && stuck.banner, JSON.stringify(stuck));
    await pg.click('[data-testid=see-recorded]');
    await pg.waitForSelector('[data-testid=score]');
    const outAgain = await look();
    check('and the recorded result is one tap away, with the attempt still there',
      outAgain.score && !outAgain.live && outAgain.carry, JSON.stringify(outAgain));
    await pg.click('[data-testid=carry-on]');
    await pg.waitForSelector('[data-testid=question]');
    const backIn = await look();
    check('and carrying on returns to it rather than starting over',
      backIn.live && backIn.banner, JSON.stringify(backIn));
    /* It must not have cost her the attempt: the draft is still the thing that opens.
       An escape hatch that quietly dropped the half-done set would be worse than none. */
    await pg.goto(url, { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=question]');
    const kept = await pg.evaluate(() => {
      const c = document.querySelector('[data-testid=counter]');
      return { counter: c ? c.textContent.trim() : null, banner: !!document.querySelector('[data-testid=second-attempt]') };
    });
    check('and the attempt survives the round trip', kept.banner && kept.counter !== '1 / ' + figSet.n,
      `${kept.counter} · banner ${kept.banner}`);
  }
  console.log('== scratch paper');
  /* The real test hands her blank paper for the maths sections and nothing here
     did. The pad is paper, not a record: per question while the page is open,
     never saved, and the only thing remembered is whether she wants it open.
     Sets W7 is used because nothing above reaches it; a set the suite has
     already finished opens on its score card, not on a question. */
  const inked = () => pg.$eval('[data-testid=scratch-canvas]', (c) => { const x = c.getContext('2d'); const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
  const strokes = () => pg.getAttribute('[data-testid=scratch-canvas]', 'data-strokes');
  const draw = async (x0, y0, x1, y1) => { const b = await pg.$eval('[data-testid=scratch-canvas]', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y }; }); await pg.mouse.move(b.x + x0, b.y + y0); await pg.mouse.down(); await pg.mouse.move(b.x + x1, b.y + y1, { steps: 8 }); await pg.mouse.up(); };
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); delete s.scratch; localStorage.setItem('isee.v1', JSON.stringify(s)); location.hash = '#/run/ma/W7/0'; });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=choice]');
  check('a maths set opens with scratch paper under the choices', !!(await pg.$('[data-testid=scratch-canvas]')) && /Scratch on/.test(await pg.textContent('[data-testid=scratch-toggle]')));
  check('it starts blank', (await inked()) === 0 && (await strokes()) === '0');
  await draw(20, 20, 160, 120);
  const inkAfterOne = await inked();
  check('a stroke leaves ink and is counted', inkAfterOne > 50 && (await strokes()) === '1', `${inkAfterOne} px`);
  await pg.click('[data-testid=scratch-undo]');
  check('undo takes the stroke back', (await inked()) === 0 && (await strokes()) === '0');
  await draw(20, 20, 160, 120); await draw(30, 100, 180, 30);
  const inkTwo = await inked();
  await pg.click('[data-testid=scratch-eraser]'); await draw(10, 10, 190, 130);
  check('the rubber removes ink without emptying the sheet', (await inked()) < inkTwo && (await inked()) > 0 && (await strokes()) === '3', `${inkTwo} → ${await inked()} px`);
  await pg.click('[data-testid=scratch-clear]');
  check('clear empties the sheet', (await inked()) === 0 && (await strokes()) === '0');
  await pg.click('[data-testid=scratch-pen]'); await draw(20, 20, 160, 120);
  await pg.click('[data-testid=choice] >> nth=0');
  await pg.click('[data-testid=next]'); await pg.waitForFunction(() => /^2 /.test(document.querySelector('[data-testid=counter]')?.textContent || ''));
  check('the next question has a clean sheet', (await inked()) === 0 && (await strokes()) === '0');
  const backBtn = (await pg.$('[data-testid=back]')) || (await pg.$('button:has-text("Back")'));
  if (backBtn) {
    await backBtn.click(); await pg.waitForFunction(() => /^1 /.test(document.querySelector('[data-testid=counter]')?.textContent || ''));
    check('going back brings that question\'s working back', (await inked()) > 50 && (await strokes()) === '1');
  } else check('going back brings that question\'s working back', false, 'no Back control found in the runner');
  // Not a bare wait for a choice: by the time this runs, an earlier check may have answered part
  // of this set (it is the open week's first Verbal set from 9 November), and then the url opens
  // as the list of what she answered — the trap named in CLAUDE.md. fromTheTop gets to question one.
  await pg.evaluate(() => { location.hash = '#/run/vr/W7/0'; }); await fromTheTop(pg);
  check('a verbal set opens without it', !(await pg.$('[data-testid=scratch-canvas]')) && /Scratch off/.test(await pg.textContent('[data-testid=scratch-toggle]')));
  await pg.click('[data-testid=scratch-toggle]'); await pg.waitForSelector('[data-testid=scratch-canvas]');
  await pg.reload({ waitUntil: 'networkidle' }); await fromTheTop(pg);
  check('turned on, it stays on after a reload', !!(await pg.$('[data-testid=scratch-canvas]')));
  check('but nothing drawn is kept — a reload is a fresh pad', (await strokes()) === '0');
  // a source check, like the nouns one: what body() sends cannot be seen from inside the page
  check('and the preference is not part of what goes to Drive', await pg.evaluate(() => JSON.parse(localStorage.getItem('isee.v1')).scratch === true) && !/scratch/.test(fs.readFileSync(path.join(__dirname, 'src/lib/store.js'), 'utf8').match(/body\(\) \{[\s\S]*?\n  \},/)[0]));
  // back to "never chosen": clear the stored choice and reload so memory agrees
  await pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('isee.v1')); delete s.scratch; localStorage.setItem('isee.v1', JSON.stringify(s)); });
  await pg.reload({ waitUntil: 'networkidle' }); await fromTheTop(pg);
  await pg.evaluate(() => { location.hash = '#/mock/M03/MA'; }); await pg.waitForSelector('[data-testid=mock-start]'); await pg.click('[data-testid=mock-start]');
  await pg.waitForSelector('[data-testid=question]');
  check('a mock maths section has the paper too', !!(await pg.$('[data-testid=scratch-canvas]')));
  const ctxP = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await stubGoogle(ctxP);
  const pp = await ctxP.newPage(); await pp.goto('http://localhost:8143/learning/', { waitUntil: 'networkidle' }); await signIn(pp);
  await pp.evaluate(() => { location.hash = '#/run/ma/W7/0'; }); await pp.waitForSelector('[data-testid=scratch-canvas]');
  check('on a phone the sheet fits without sideways scroll', await pp.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.querySelector('[data-testid=scratch-canvas]').clientWidth <= 390));
  await ctxP.close();

  /* A set she began and put down. Sat last, like the figure set above, because it leaves
     answers on three questions behind it.

     A sitting is only scored when it is finished, so a set put down part-way wrote no
     result — and a page that reads done-ness off the result therefore had nothing to show:
     the sets page said "0 of 16" on a week she had worked, and reopening the set dropped
     her into question four with no sign of the three she had done. That is the owner's
     "still not seeing the past results", and it is the half of "a sitting she walks away
     from still records what she answered" that recording alone does not fix. Her answers
     are in her own records and those sync, so both computers can show the sitting; the
     check below is the proof that they do. */
  const open = await (async () => {
    for (const sub of ['vr', 'qr', 'ma', 'rc']) {
      for (const w of ['W6', 'W7', 'W8', 'W5']) {
        for (let n = 0; n < 3; n++) {
          const free = await pg.evaluate((k) => !((JSON.parse(localStorage.getItem('isee.v1')) || {}).results || {})[k], `${sub}:${w}:${n}`);
          if (!free) continue;
          await pg.goto(`http://localhost:8143/learning/#/run/${sub}/${w}/${n}`, { waitUntil: 'networkidle' });
          await pg.waitForTimeout(400);
          const c = await pg.$('[data-testid=counter]');
          const total = c ? +(await c.textContent()).split('/')[1].trim() : 0;
          if (await pg.$('[data-testid=question]') && total >= 5) return { sub, w, n, total };
        }
      }
    }
    return null;
  })();
  check('some plan set is still unsat, to put down part-way', !!open, open ? `${open.sub} ${open.w} set ${open.n + 1} · ${open.total} questions` : 'none found');
  if (open) {
    const url = `http://localhost:8143/learning/#/run/${open.sub}/${open.w}/${open.n}`;
    for (let k = 0; k < 3; k++) {
      const before = await pg.textContent('[data-testid=counter]');
      await pg.click('[data-testid=choice] >> nth=0');
      await pg.click('[data-testid=next]');
      await pg.waitForFunction((x) => { const c = document.querySelector('[data-testid=counter]'); return !c || c.textContent !== x; }, before, { timeout: 15000 });
    }
    await pg.goto(`http://localhost:8143/learning/#/s/${open.sub}/${open.w}`, { waitUntil: 'networkidle' });
    await pg.waitForTimeout(900);
    const row = (await body(pg)).match(/\d+ questions · \d+ of \d+ answered[^\n]*/);
    check('the sets page says how far into it she got', !!row && row[0].includes(`3 of ${open.total} answered`), (row || ['no part-done row'])[0]);
    await pg.goto(`http://localhost:8143/learning/#/checklist/${open.w}`, { waitUntil: 'networkidle' });
    await pg.waitForTimeout(700);
    const chkRow = (await body(pg)).match(/3\/\d+ answered/);
    check('and so does the checklist, without ticking it off', !!chkRow && chkRow[0] === `3/${open.total} answered`, (chkRow || ['no part-done row'])[0]);

    await pg.goto(url, { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=score]', { timeout: 15000 });
    const card = await pg.evaluate(() => {
      const p = document.querySelector('[data-testid=partial-so-far]');
      return {
        answered: p && p.dataset.answered, total: p && p.dataset.total,
        rows: document.querySelectorAll('[data-testid=every-question-choices]').length,
        asks: document.querySelectorAll('[data-testid=every-question-answer]').length,
        keys: document.querySelectorAll('[data-testid=every-question-choices] li[data-key]').length,
        carry: (document.querySelector('[data-testid=carry-on]') || {}).textContent || '',
        pct: /%/.test(document.querySelector('[data-testid=score]').innerText),
      };
    });
    check('reopening it shows what she answered rather than the next question',
      card.answered === '3' && card.total === String(open.total) && card.rows === 3,
      `${card.answered} of ${card.total} answered · ${card.rows} shown`);
    /* The questions she has not reached are not on the card at all. Every missed card
       carries a "show the answer", so listing one would hand her the answers to the rest
       of the set on her way back into it — and a key marked on a row she never saw is the
       same leak by another route. A key may show only where her own pick was the key. */
    check('and nothing she has not reached is shown, or its answer given away',
      card.keys === card.rows - card.asks, `${card.rows} rows · ${card.asks} still to ask · ${card.keys} keys marked`);
    check('an unfinished sitting is not scored or judged', !card.pct && /to go/.test(card.carry), `${card.carry.trim()} · percentage shown: ${card.pct}`);
    await pg.click('[data-testid=carry-on]');
    await pg.waitForSelector('[data-testid=question]');
    check('and carrying on starts at the first question she has not answered',
      (await pg.textContent('[data-testid=counter]')).trim() === `4 / ${open.total}`,
      (await pg.textContent('[data-testid=counter]')).trim());
  }
  /* A review, a mixed set and a skill practice are built out of questions she HAS answered
     in their own week sets. Reading "what has she answered of these?" there would answer
     "all of them" and open a review she has not started as a sitting already done. */
  await pg.goto('http://localhost:8143/learning/#/review/vr', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(1200);
  const asReview = await pg.evaluate(() => ({ score: !!document.querySelector('[data-testid=score]'), live: !!document.querySelector('[data-testid=question]'), empty: !document.querySelector('[data-testid=question], [data-testid=score]') }));
  check('a review is never read as a sitting she has already answered', !asReview.score, JSON.stringify(asReview));
  console.log('== every question in one list, and a redo of the wrong ones');
  /* The owner, 4 November 2026: "I need to redo the wrong questions, first, then is the similar
     questions", "a centralized or easier way to double check the wrong questions", and a subject
     page that is "a long list" filtered by skill, status "or any other dimension". Two questions
     on one Maths skill are seeded: one missed in its set, one missed and then answered right on
     a second attempt. Only the first still needs a redo, and a redo must leave the review pile
     exactly where it was — it is the question she has seen the answer to, so it is not evidence. */
  {
    const bun = JSON.parse(fs.readFileSync(path.join(DIST, 'content/bundle.json'), 'utf8'));
    const w6 = bun.subjects.ma.filter((it) => it.w === 'W6');
    const sk = w6[0].sk, same = w6.filter((it) => it.sk === sk);
    const [miss, fixed] = same, keyIdx = (it) => 'ABCD'.indexOf(it.k);
    const t1 = new Date(Date.now() - 3 * 86400e3).toISOString(), t2 = new Date(Date.now() - 2 * 86400e3).toISOString();
    const due = new Date(Date.now() + 86400e3).toISOString();
    const wrongOf = (it) => 'ABCD'[(keyIdx(it) + 1) % 4];
    const seeded = await setLs(pg, ([a, b, ka, kb, wa, wb, t1, t2, due]) => {
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      s.items[a] = { hist: [{ at: t1, ok: false, ms: 30000, pick: wa, ctx: 'set' }], step: 0, streak: 0, due, cleared: null, misses: 1, lastMiss: t1 };
      s.items[b] = { hist: [{ at: t1, ok: false, ms: 30000, pick: wb, ctx: 'set' }, { at: t2, ok: true, ms: 30000, pick: kb, ctx: 'set' }], step: 1, streak: 1, due, cleared: null, misses: 1, lastMiss: t1 };
      localStorage.setItem('isee.v1', JSON.stringify(s));
    }, ([a, b]) => { const it = JSON.parse(localStorage.getItem('isee.v1')).items || {}; return ((it[a] || {}).hist || []).length === 1 && ((it[b] || {}).hist || []).length === 2 && it[a].hist[0].ctx === 'set'; },
      12000, [miss.id, fixed.id, miss.k, fixed.k, wrongOf(miss), wrongOf(fixed), t1, t2, due]);
    check('the redo fixture holds past the page flush', seeded === true);

    // A reload, not only a new address: setLs holds what is on disk, and the page reads the copy
    // it loaded until it loads again.
    await pg.goto('http://localhost:8143/learning/#/s/ma', { waitUntil: 'networkidle' });
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=subject-questions]');
    /* One list, not two (the owner, 6 November 2026: "it should be merged into #/questions with
       subject preselected"): the subject page keeps no list of its own and opens that one. */
    check('a subject page has no question list of its own', (await pg.$('[data-testid=qlist]')) === null);
    await pg.click('[data-testid=subject-questions]');
    await pg.waitForSelector('[data-testid=qlist]');
    const opened0 = await pg.$eval('[data-testid=qlist]', (e) => ({ ...e.dataset }));
    check('and opens the one list with its subject already chosen', opened0.sub === 'ma' && (await pg.$eval('[data-testid=qlist-sub]', (e) => e.value)) === 'ma', JSON.stringify(opened0));
    await pg.click('[data-testid=qlist-show-all]');
    const allN = await pg.$eval('[data-testid=qlist]', (e) => +e.dataset.n);
    check('which starts on every question in the subject, the plan\'s and any paper she sat here', allN >= bun.subjects.ma.length, `${allN} rows, ${bun.subjects.ma.length} in the bank`);
    await pg.selectOption('[data-testid=qlist-skill]', sk);
    await pg.click('[data-testid=qlist-show-missed]');
    await pg.selectOption('[data-testid=qlist-week]', 'W6');
    const rows = await pg.$$eval('[data-testid=qlist-row]', (n) => n.map((e) => ({ id: e.dataset.qid, sk: e.dataset.sk, wk: e.dataset.wk, redo: e.dataset.toRedo })));
    check('three filters at once: a skill, the missed ones, one week', rows.length >= 2 && rows.every((r) => r.sk === sk && r.wk === 'W6'), `${rows.length} rows · ${JSON.stringify(rows.slice(0, 3))}`);
    const rowOf = (id) => rows.find((r) => r.id === id) || {};
    check('a question missed and since answered right is not waiting to redo; one only missed is', rowOf(miss.id).redo === '1' && rowOf(fixed.id).redo === '0', JSON.stringify([rowOf(miss.id), rowOf(fixed.id)]));
    check('and every answer on the list is hidden until tapped', (await pg.$$('[data-testid=qlist-row-why]')).length === 0);
    const hash = await pg.evaluate(() => location.hash);
    const hq = new URLSearchParams(hash.split('?')[1] || '');
    // Missed is the list's default, and a default is left out of the address, so no status there is Missed.
    check('the filters are kept in the address', hq.get('sub') === 'ma' && (hq.get('status') || 'missed') === 'missed' && hq.get('sk') === sk && hq.get('wk') === 'W6', hash);
    await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=qlist]');
    const kept = await pg.$eval('[data-testid=qlist]', (e) => ({ ...e.dataset }));
    check('so going back to the page finds them as they were', kept.sub === 'ma' && kept.status === 'missed' && kept.sk === sk && kept.wk === 'W6', JSON.stringify(kept));

    const toRedo = +kept.toRedo;
    // Redo works on what the list shows (12 December 2026), so Missed offers both questions,
    // and narrowing to To redo is how to ask only the one still waiting.
    check('Redo on the missed list offers every question on it she has answered', +(await pg.$eval('[data-testid=qlist-redo]', (e) => e.dataset.n)) === 2,
      await pg.$eval('[data-testid=qlist-redo]', (e) => e.textContent));
    await pg.click('[data-testid=qlist-show-redo]');
    await pg.waitForFunction(() => (document.querySelector('[data-testid=qlist]') || {}).dataset?.status === 'redo');
    const before = await pg.evaluate((id) => { const r = JSON.parse(localStorage.getItem('isee.v1')).items[id]; return { due: r.due, step: r.step, cleared: r.cleared, misses: r.misses }; }, miss.id);
    await pg.click('[data-testid=qlist-redo]');
    await pg.waitForSelector('[data-testid=question]');
    const counter = (await pg.textContent('[data-testid=counter]')).trim();
    check('Redo asks only the ones still waiting to redo under those filters', counter === `1 / ${toRedo}`, `${counter} · ${toRedo} waiting`);
    const asked = [];
    for (let k = 0; k < toRedo; k++) {
      const qid = await pg.$eval('[data-testid=question]', (e) => e.dataset.qid);
      asked.push(qid);
      const it = bun.subjects.ma.find((x) => x.id === qid);
      const c = await pg.textContent('[data-testid=counter]');
      await pg.click(`[data-testid=choice] >> nth=${it ? keyIdx(it) : 0}`);
      await pg.click('[data-testid=next]');
      await pg.waitForFunction((b) => { const x = document.querySelector('[data-testid=counter]'); return !x || x.textContent !== b || !!document.querySelector('[data-testid=score]'); }, c, { timeout: 10000 });
    }
    await pg.waitForSelector('[data-testid=score]');
    check('it asks the question she got wrong itself, and not the one she has since got right', asked.includes(miss.id) && !asked.includes(fixed.id), asked.join(', '));
    const after = await pg.evaluate((id) => { const r = JSON.parse(localStorage.getItem('isee.v1')).items[id]; return { due: r.due, step: r.step, cleared: r.cleared, misses: r.misses, last: r.hist[r.hist.length - 1] }; }, miss.id);
    check('a redo is written to her record as a redo', after.last.ctx === 'redo' && after.last.ok === true, JSON.stringify(after.last));
    check('and leaves the review pile exactly where it was', after.due === before.due && after.step === before.step && after.cleared === before.cleared && after.misses === before.misses, JSON.stringify([before, after]));

    await pg.goto('http://localhost:8143/learning/#/questions?sub=ma&status=missed&wk=W6&sk=' + encodeURIComponent(sk), { waitUntil: 'networkidle' });
    await pg.waitForSelector(`[data-testid=qlist-row][data-qid="${miss.id}"]`);
    const row = await pg.$eval(`[data-testid=qlist-row][data-qid="${miss.id}"]`, (e) => ({ redo: e.dataset.toRedo, done: e.dataset.done, note: (e.querySelector('[data-testid=qlist-redone]') || {}).dataset }));
    check('once redone right it is off "to redo", and the row says when and how', row.redo === '0' && row.note && row.note.ok === '1', JSON.stringify(row));
    check('and a redo is not counted as an answer on the question: it proves nothing she has seen answered', row.done === '1', JSON.stringify(row));

    /* Similar ones: other questions on the listed questions' skills, never a listed one, asked as
       Try another asks them, so an answer counts for the skill and touches no miss in the pile. */
    await pg.click('[data-testid=qlist-similar]');
    await pg.waitForSelector('[data-testid=question]');
    const sim = await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }));
    const simIt = bun.subjects.ma.find((x) => x.id === sim.qid);
    check('Similar ones asks another question on the same skill, not one on the list', !!simIt && simIt.sk === sk && sim.qid !== miss.id && sim.qid !== fixed.id && !sim.standsFor,
      JSON.stringify({ ...sim, sk: simIt && simIt.sk }));
    const simC = await pg.textContent('[data-testid=counter]');
    await pg.click(`[data-testid=choice] >> nth=${keyIdx(simIt)}`);
    await pg.click('[data-testid=next]');
    await pg.waitForFunction((b) => { const x = document.querySelector('[data-testid=counter]'); return !x || x.textContent !== b || !!document.querySelector('[data-testid=score]'); }, simC, { timeout: 10000 });
    await pg.goto('http://localhost:8143/learning/#/review', { waitUntil: 'networkidle' });
    const simLast = await pg.evaluate((id) => { const r = (JSON.parse(localStorage.getItem('isee.v1')).items || {})[id] || {}; const h = r.hist || []; return h[h.length - 1] || null; }, sim.qid);
    check('and the answer is written as Try another writes it, evidence about the skill', !!simLast && simLast.ctx === 'again' && simLast.ok === true && !simLast.via, JSON.stringify(simLast));

    /* The Review page, with or without anything due, offers the missed questions to work on now. */
    await pg.waitForSelector('[data-testid=missed-practice]');
    const mp = await pg.$eval('[data-testid=missed-practice]', (e) => ({ missed: +e.dataset.missed, twice: +e.dataset.twice }));
    check('the Review page offers her missed questions whatever is due', mp.missed > 0, JSON.stringify(mp));
    await pg.click('[data-testid=missed-practice-redo]');
    await pg.waitForSelector('[data-testid=question]');
    const mq = await pg.evaluate(() => ({ hash: location.hash, qid: document.querySelector('[data-testid=question]').dataset.qid }));
    const mqRes = await pg.evaluate((id) => { const r = (JSON.parse(localStorage.getItem('isee.v1')).items || {})[id] || {}; return (r.hist || []).filter((h) => !h.via && h.ctx !== 'redo' && h.ctx !== 'corr' && h.ctx !== 'slip' && h.ok === false).length; }, mq.qid);
    check('and Redo there starts on a question she has missed', mqRes >= (mp.twice ? 2 : 1) && /status=(twice|missed)/.test(mq.hash), JSON.stringify({ ...mq, wrong: mqRes }));
    await pg.goto('http://localhost:8143/learning/#/review', { waitUntil: 'networkidle' });

    await pg.goto('http://localhost:8143/learning/#/questions', { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=qlist]');
    const unsat = await pg.evaluate(async () => {
      const b = await (await fetch('content/bundle.json')).json();
      const s = JSON.parse(localStorage.getItem('isee.v1'));
      return Object.keys(b.mockItems || {}).filter((f) => !(s.mocks || {})[f]);
    });
    await pg.click('[data-testid=qlist-show-all]');
    const mockWks = await pg.$$eval('[data-testid=qlist-week] option', (n) => n.map((o) => o.value));
    check('a paper she has not sat is not a list to read through beforehand', unsat.every((f) => !mockWks.includes(f)), `unsat ${unsat.join(',')} · places ${mockWks.join(',')}`);
    const listMissed = async (sub) => {
      await pg.goto(`http://localhost:8143/learning/#/questions?sub=${sub}&status=missed`, { waitUntil: 'networkidle' });
      await pg.waitForSelector('[data-testid=qlist]');
      return pg.$eval('[data-testid=qlist]', (e) => ({ n: +e.dataset.n, redo: +e.dataset.toRedo }));
    };
    const maList = await listMissed('ma');
    await pg.goto('http://localhost:8143/learning/#/score', { waitUntil: 'networkidle' });
    await pg.waitForSelector('[data-testid=wrong-standing]');
    const maCard = await pg.$eval('[data-testid=wrong-row][data-sub=ma]', (e) => ({ n: +e.dataset.missed, redo: +e.dataset.redo }));
    check('the Score page counts the wrong questions by the list\'s own rules', maCard.n === maList.n && maCard.redo === maList.redo, `card ${JSON.stringify(maCard)} · list ${JSON.stringify(maList)}`);
    await pg.click('[data-testid=wrong-row][data-sub=ma] [data-testid=wrong-missed]');
    await pg.waitForSelector('[data-testid=qlist]');
    const opened = await pg.$eval('[data-testid=qlist]', (e) => ({ ...e.dataset }));
    check('and each number opens exactly those questions', opened.sub === 'ma' && opened.status === 'missed' && +opened.n === maCard.n, JSON.stringify(opened));

    await pg.goto('http://localhost:8143/learning/#/review', { waitUntil: 'networkidle' });
    await pg.waitForTimeout(800);
    const door = await pg.$$eval('[data-testid^=redo-first-]', (n) => n.map((e) => ({ t: e.dataset.testid, n: +e.dataset.n })));
    check('the review offers the wrong questions themselves before the similar ones', door.length > 0, JSON.stringify(door));
    if (door.length) {
      const sub = door[0].t.replace('redo-first-', '');
      await pg.click(`[data-testid=redo-first-${sub}]`);
      await pg.waitForSelector('[data-testid=question]');
      const c = (await pg.textContent('[data-testid=counter]')).trim();
      const q0 = await pg.$eval('[data-testid=question]', (e) => ({ qid: e.dataset.qid, standsFor: e.dataset.standsFor || null }));
      check('and it asks them as themselves, one per miss the next sitting lets in', c === `1 / ${door[0].n}` && !q0.standsFor, `${c} · ${JSON.stringify(q0)}`);
    }
  }
  console.log('== the day after the test');
  /* The countdown kept counting past zero: on 26 October, two days after the
     ISEE, the dashboard read "-2 days until Sheila's ISEE." A date that has
     passed is a date that happened, and the line should say so. */
  // Dates come from the page's own clock, which is the one the dashboard
  // reads; and the store is edited through setLs, because a bare write under a
  // live page is saved over by its next flush (see setLs).
  const setTestDate = async (daysAgo) => setLs(pg, (n) => {
    const s = JSON.parse(localStorage.getItem('isee.v1')), d = new Date(); d.setDate(d.getDate() - n);
    s.testDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    localStorage.setItem('isee.v1', JSON.stringify(s));
  }, (n) => {
    const d = new Date(); d.setDate(d.getDate() - n);
    return JSON.parse(localStorage.getItem('isee.v1')).testDate === `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, 12000, daysAgo);
  await setTestDate(2);
  await pg.evaluate(() => { location.hash = '#/'; });
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=countdown]');
  const cd = await pg.textContent('[data-testid=countdown]');
  check('a test date two days ago is said to have happened, not counted to minus two', /was 2 days ago/.test(cd) && !/-2 days/.test(cd), cd);
  await setTestDate(0);
  await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForSelector('[data-testid=countdown]');
  check('and on the day itself it says today', /is today/.test(await pg.textContent('[data-testid=countdown]')));

  check('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
  await pg.screenshot({ path: 'shot-calendar.png', fullPage: false });
  await b.close(); srv.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nall feature checks passed'); process.exit(failures ? 1 : 0);
})();
