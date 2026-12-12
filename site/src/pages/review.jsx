import * as React from "react"
import { CalendarClock, Play, RotateCcw, ShieldCheck, Shuffle, Sparkles } from "lucide-react"

import { ORDER, SUBJ, fmtDate } from "@/lib/content"
import { W } from "@/lib/world"
import { CAUSES, CAUSE_TONE, CHECKIN_DAYS, INTERVALS, causeBreakdown, missProfile, reviewItems, reviewQueue, skillCat, skillOf, wordStatus } from "@/lib/engine"
import { Glim } from "@/components/glim"
import { WORD_GLOW } from "@/lib/glim"
import { sfx } from "@/lib/sfx"
import { go, href, queryString } from "@/lib/router"
import { useStore } from "@/lib/store"
import { questionRows, redoOf, redoneToday, withResults } from "@/lib/questions"
import { Badge } from "@zhangqi444/ui/ui/badge"
import { Button } from "@zhangqi444/ui/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@zhangqi444/ui/ui/card"
import { LearnCard } from "@/components/learn-card"

/** Small horizontal breakdown of misses by cause. */
export function CauseBar({ profile, className }) {
  const total = CAUSES.reduce((n, c) => n + (profile[c.id] || 0), 0) + (profile.untagged || 0)
  if (!total) return null
  // from CAUSES, so the bar, its legend and the checklist chips cannot drift apart
  const tone = { ...CAUSE_TONE, untagged: "bg-muted-foreground/30" }
  return (
    <div className={className} data-testid="cause-bar">
      <div className="flex h-2 w-full overflow-hidden rounded-full">
        {[...CAUSES.map((c) => c.id), "untagged"].map((k) => profile[k] ? <span key={k} className={tone[k]} style={{ width: `${(profile[k] / total) * 100}%` }} /> : null)}
      </div>
      <div className="text-muted-foreground mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {CAUSES.map((c) => profile[c.id] ? <span key={c.id}><span className={`mr-1 inline-block size-2 rounded-full align-middle ${tone[c.id]}`} />{c.label} · {profile[c.id]}</span> : null)}
        {profile.untagged ? <span><span className={`mr-1 inline-block size-2 rounded-full align-middle ${tone.untagged}`} />untagged · {profile.untagged}</span> : null}
      </div>
    </div>
  )
}

/** Her missed questions, to work on now, whatever the pile says. The owner, 12 December 2026: "now
 *  there is no pending review, but I still have 2_missed 141 and overall missed 514. how can we
 *  review them now? not just view them". The pile only ever offered what was due, so on a day
 *  nothing was due the page said everyone was home and had no way to the five hundred questions
 *  behind that. This starts from the ones missed twice or more, which are the ones not sticking;
 *  the list it links to narrows any other way. Counted by the question list's own rules. */
function MissedPractice() {
  const rows = withResults(questionRows()).filter((r) => r.res.wrong > 0)
  const twice = rows.filter((r) => r.res.wrong >= 2).length
  if (!rows.length) return null
  const status = twice ? "twice" : "missed", n = twice || rows.length
  const run = (mode) => go("/redo" + queryString({ status, mode, from: "/review" }))
  return (
    <Card className="gap-3 py-5" data-testid="missed-practice" data-missed={rows.length} data-twice={twice}>
      <CardHeader className="px-5">
        <CardTitle className="text-base">The ones you missed</CardTitle>
        <CardDescription>
          {rows.length} questions missed so far{twice ? `, ${twice} of them more than once` : ""}. Work on them any day, not only when they come back:{" "}
          {twice ? "starting with the ones missed more than once." : "all of them."}{" "}
          <a href={href("/questions" + queryString({ status }))} className="hover:text-primary underline decoration-dotted underline-offset-4" data-testid="missed-practice-list">See them</a>
        </CardDescription>
      </CardHeader>
      <CardFooter className="flex-wrap gap-2 px-5">
        <Button size="sm" onClick={() => run()} data-testid="missed-practice-redo"><RotateCcw /> Redo {Math.min(n, 24)}{n > 24 ? ` of ${n}` : ""}</Button>
        <Button size="sm" variant="outline" onClick={() => run("similar")} data-testid="missed-practice-similar"><Shuffle /> Similar ones</Button>
      </CardFooter>
    </Card>
  )
}

export function Review() {
  useStore()
  const q = reviewQueue()
  const anyPile = q.due.length + q.scheduled.length + q.checkin.length
  const profile = missProfile()
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 md:gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Review</h1>
        <p className="text-muted-foreground max-w-prose text-sm">
          A {W.cat} whose name you got wrong does not run away. It comes and sits outside — after {INTERVALS[0]} day, then {INTERVALS[1]} — waiting to be called again. It will not ask you the same question again: each time, it asks two others that need the same thing you missed. Get both right on two different days and it moves in for good, with one look-in {CHECKIN_DAYS} days later. Words you rated shaky are out there too. Missing something is not a debt; it is how the world knows who to send back to you.
        </p>
        <p className="text-muted-foreground max-w-prose text-sm">
          Before you let them in, <span className="text-foreground font-medium">Redo them first</span> asks the very questions you missed, as they were, so you can see whether they make sense now. Then the others like them come in. Every wrong question, in every subject, is also on <a href="#/questions" className="hover:text-primary underline decoration-dotted underline-offset-4">one list</a>.
        </p>
      </div>

      {profile.total ? (
        <Card className="gap-3 py-5">
          <CardHeader className="px-5">
            <CardTitle className="text-base">Why misses happen</CardTitle>
            <CardDescription>{profile.total} questions missed so far{profile.untagged ? ` · ${profile.untagged} still untagged` : ""}{profile.sure ? ` · ${profile.sure} felt sure at the time` : ""}</CardDescription>
          </CardHeader>
          <CardContent className="px-5"><CauseBar profile={profile} /></CardContent>
        </Card>
      ) : null}

      <MissedPractice />

      {!anyPile ? (
        <Card className="items-center py-12 text-center" data-testid="review-empty">
          <CardHeader className="items-center">
            <Sparkles className="text-primary mb-2 size-8" />
            <CardTitle>Everyone is home</CardTitle>
            <CardDescription>Nobody is waiting outside. Finish a set and anything you miss will come and sit by the door.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => go("/")}>Back to dashboard</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 @2xl/main:grid-cols-2">
          {ORDER.map((s) => {
            const due = q.due.filter((x) => x.sub === s), sched = q.scheduled.filter((x) => x.sub === s), chk = q.checkin.filter((x) => x.sub === s)
            if (!due.length && !sched.length && !chk.length) return null
            const skills = {}
            due.forEach((x) => { const sk = x.src === "word" ? "Precision words" : skillOf(s, x.it); if (sk) skills[sk] = (skills[sk] || 0) + 1 })
            const top = Object.entries(skills).sort((a, b) => b[1] - a[1]).slice(0, 3)
            const next = sched[0]
            // The page has always SAID they were sitting at the door. Show them:
            // a due word is a real cat with a real name, and a row of faces is a
            // different thing to come back to than the number 19. Only words —
            // a Quantitative item is not a cat and pretending otherwise would be
            // the veneer again.
            const waiting = due.filter((x) => x.src === "word").map((x) => String(x.id).replace(/^w:/, "")).filter(Boolean)
            /* What each button will actually ask. A miss comes back as two other
               questions on its skill and a word as itself, so "Let 27 in" opened a
               run of 49 and nothing on the card said why (the owner, 6 October
               2026: "see let 27 in, but see 49 questions"). The cats at the door
               are still counted as cats; the work is counted as questions. */
            /* A sitting, not the whole backlog. `reviewItems` caps at REVIEW_SITTING, so the
               button has to say what THIS run covers — how many misses, how many questions —
               and the backlog is named separately rather than hidden behind a number that no
               longer matches it. "Let 146 in · 12 questions" would be a lie about both. */
            const qs = (mode) => (due.length || mode ? reviewItems(s, mode) : [])
            const sitDue = due.length ? qs() : [], sitAll = sched.length ? qs("all") : [], sitChk = chk.length ? qs("checkin") : []
            const covers = (run) => new Set(run.map((it) => it.standsFor || it.id)).size
            const nDue = sitDue.length, nAll = sitAll.length, nChk = sitChk.length
            const nq = (n) => `${n} question${n === 1 ? "" : "s"}`
            const queued = due.length - covers(sitDue)
            /* The wrong questions themselves, before the similar ones (the owner, 4 November 2026:
               "I need to redo the wrong questions, first, then is the similar questions"). Read off
               the sitting the next button opens, so it is exactly the misses that sitting covers. */
            const firsts = redoOf(sitDue), redone = redoneToday(firsts)
            return (
              <Card key={s} className="gap-4" data-testid={`review-${s}`}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <span className="inline-block size-2.5 rounded-full" style={{ background: SUBJ[s].color }} />
                    {SUBJ[s].name}
                  </CardTitle>
                  <CardDescription>
                    {due.length ? `${due.length} at the door · ${nq(nDue)} to answer` : "Nobody waiting today"}
                    {sched.length ? ` · ${sched.length} scheduled${next ? `, next ${fmtDate(next.rec.due)}` : ""}` : ""}
                    {chk.length ? ` · ${chk.length} check-in${chk.length === 1 ? "" : "s"}` : ""}
                  </CardDescription>
                  <CardAction>{due.length ? <Badge variant="warning" className="tabular-nums" data-testid={`due-${s}`}>{due.length}</Badge> : <Badge variant="outline" className="text-muted-foreground"><CalendarClock /> {sched.length}</Badge>}</CardAction>
                </CardHeader>
                {waiting.length ? (
                  <CardContent className="flex flex-wrap items-end gap-2" data-testid={`at-the-door-${s}`}>
                    {/* Eight is a row of faces; twelve is a crowd, and the count
                        beside it already says how many there really are. */}
                    {waiting.slice(0, 8).map((w) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => sfx("call", w)}
                        aria-label={`Hear ${w}`}
                        title={`${w} is waiting — tap to hear it`}
                        className="glim-hear focus-visible:ring-ring/50 flex w-14 flex-col items-center gap-0.5 rounded-lg transition-transform outline-none hover:scale-110 focus-visible:ring-[3px]"
                      >
                        <Glim word={w} stage={WORD_GLOW[wordStatus(w).status] || "Flickering"} className="size-10" title={w} />
                        <span className="w-full truncate text-center text-[10px] font-medium">{w}</span>
                      </button>
                    ))}
                    {waiting.length > 8 ? <span className="text-muted-foreground self-center text-xs">+{waiting.length - 8} more</span> : null}
                  </CardContent>
                ) : null}
                {top.length ? (
                  <CardContent className="flex flex-wrap gap-1.5">
                    {top.map(([sk, n]) => <Badge key={sk} variant="outline" className="font-normal">{sk} · {n}</Badge>)}
                  </CardContent>
                ) : null}
                {due.length ? <CardContent><CauseBar profile={causeBreakdown(due)} /></CardContent> : null}
                {(() => {
                  /* The skill she is missing most in this subject, taught here.
                     Ours first and unconditionally — it is free and it is the
                     whole point. The AoPS chapter used to be a second block
                     underneath, which made two cards out of one lesson; it is a
                     badge in this one's row now, beside the free sites and the
                     search, because they are all answers to the same question.
                     Two misses is the threshold: one is an accident, and a page
                     that teaches at you after a single slip is nagging. */
                  const worst = top.find(([, n]) => n >= 2)
                  if (!worst) return null
                  return (
                    <CardContent className="flex flex-col gap-2">
                      <LearnCard skill={worst[0]} sub={s} cat={skillCat(s === "vr" ? null : s, worst[0])} />
                    </CardContent>
                  )
                })()}
                <CardFooter className="flex-wrap gap-2">
                  {firsts.length ? (
                    <Button size="sm" variant={redone ? "ghost" : "outline"} onClick={() => go("/redo?door=" + s)} data-testid={`redo-first-${s}`} data-n={firsts.length} data-done={redone ? "1" : "0"}>
                      <RotateCcw /> {redone ? `Redone today · ${firsts.length}` : `Redo them first · ${firsts.length}`}
                    </Button>
                  ) : null}
                  {due.length ? <Button size="sm" onClick={() => go("/review/" + s)} data-testid={`start-review-${s}`}><Play /> Let {covers(sitDue)} in · {nq(nDue)}</Button> : null}
                  {queued > 0 ? <span className="text-muted-foreground self-center text-xs" data-testid={`queued-${s}`} data-n={queued}>{queued} more waiting their turn — oldest first</span> : null}
                  {sched.length ? <Button size="sm" variant={due.length ? "ghost" : "outline"} onClick={() => go(`/review/${s}/all`)}>Everything · {nq(nAll)}</Button> : null}
                  {chk.length ? <Button size="sm" variant="outline" onClick={() => go(`/review/${s}/checkin`)}><ShieldCheck /> Check-in · {nq(nChk)}</Button> : null}
                </CardFooter>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
