# Set 1: Relief Depot Operations

File: `relief-depot.ts` (about 970 lines; the longest set, so it's good skim practice). Run it with `node relief-depot.ts`.

An emergency relief depot supplies shelters: requests come in, stock is allocated by priority, pickers pick it (some stock turns out to be flood-damaged), trucks are loaded by zone, and drivers confirm deliveries.

Don't open anything in `solutions/` until you've attempted the matching part.

---

## Part 1: Find the bug (20–25 min)

> **From the operations team:**
> "Drivers are confirming their drop-offs and the shelters say they've received
> everything, but the system still won't mark requests as delivered. Every
> single delivery ends up in the reconciliation queue, even ones where the
> driver reported no problems. Our coordinators are drowning in false alarms."

Find the root cause, explain it before you change anything, make the smallest fix, and re-run. Then say whether the same pattern could be hiding elsewhere in the file.

**Hard mode:** skip the quote and work it out from the summary alone.

Solution: `solutions/1-bug.md`

---

## Part 2: Implement a small feature (pick one, 20–25 min)

### 2A: Cancel a request
Coordinators sometimes submit duplicates, or their needs change (for example, the shelter is evacuated).
- What happens to stock that's reserved but not picked yet? What about stock that's already been picked?
- When should cancelling be refused, and how does the coordinator find out why?
- What if a picker is holding the items right now?

Solution: `solutions/2A-cancel-request.md`

### 2B: Retry when stock arrives
A request that comes back `UNFULFILLABLE` stays that way forever, even after a resupply arrives (see the last request in the simulation).
- Which requests should be retried, and in what order?
- What about requests that were only *partially* filled and have already shipped?

Solution: `solutions/2B-retry-on-restock.md`

### 2C: A status message for shelter coordinators
Coordinators call the depot constantly asking "where's my stuff?". Turn a request into a plain-English status message they could read on a phone.
- What do they need to know: where it is, when it arrives, and what isn't coming and why?
- Which internal details should *not* be shown?

Solution: `solutions/2C-status-message.md`

---

Want another go at this file? `solutions/extra-variants.md` has ways to re-break it (it spoils those new bugs).
