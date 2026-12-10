# Set 3: Aircraft Line Maintenance

File: `line-maintenance.ts` (about 510 lines). Run it with `node line-maintenance.ts`.

An airline's maintenance base works aircraft overnight. Work orders hold tasks that need skills and parts; some tasks are Required Inspection Items (RII) that a second, independent inspector must "buy back". At shift close-out, finished work orders are closed and aircraft are released for their morning flights.

Don't open anything in `solutions/` until you've attempted the matching part.

---

## Part 1: Find the bug (20–25 min)

> **From the operations control centre:**
> "N321 missed its 06:10 departure, which means 180 passengers rebooked. The
> night shift says both jobs on it were done and bought back by an inspector
> before close-out, and the logs agree. N455 being delayed is fine, since
> we know the fuel pump hasn't arrived. But this N321 thing doesn't happen
> every night, and nobody can explain it."

Find the root cause, explain it, make the smallest fix, and re-run. Be ready to say why it only happens on *some* nights.

**Hard mode:** skip the quote and work it out from the output alone.

Solution: `solutions/1-bug.md`

---

## Part 2: Implement a small feature (pick one, 20–25 min)

### 2A: Defer a task (MEL deferral)
Some minor defects can legally be deferred so the aircraft can fly, with an approval and a deadline (for example, a broken reading light).
- Which tasks must *never* be deferrable?
- Who can approve, and what does the aircraft's status look like afterwards?

Solution: `solutions/2A-deferral.md`

### 2B: "Why isn't this aircraft released?"
Ops controllers phone the hangar at 05:00 asking why a tail isn't released. Give them a plain-English explanation.
- What's blocking each open work order: parts, people, inspection, or just paperwork?
- What wording helps a controller decide whether to swap aircraft?

Solution: `solutions/2B-why-not-released.md`

### 2C: Estimated release time on the departure board
"DELAYED - MAINTENANCE" isn't enough. When a part is on its way, show an estimate.
- How do you build an estimate from what the system knows? How honest is it?
- What do you show when there's no estimate at all?

Solution: `solutions/2C-release-estimate.md`
