# Set 3, Part 1: The bug (SPOILER)

.

.

.

.

.

---

**Where:** `WorkOrderBook.sweepClosed` (around line 287).

```ts
this.open.forEach((wo, index) => {
  if (wo.tasks.every((t) => t.status === "SIGNED_OFF")) {
    ...
    this.open.splice(index, 1);   // <-- removing from the array you're iterating
    ...
  }
});
```

**Why:** `forEach` walks by index. When WO-001 (index 0) is spliced out, WO-002 slides down to index 0, but `forEach` moves on to index 1, which is now WO-003. **WO-002 is never checked.** It stays in `open` with status `OPEN` even though its only task is `SIGNED_OFF`, and `closeOutShift` sees an open work order on N321 and refuses to release it.

**Why only some nights:** it only bites when two *adjacent* work orders in the open list both finish in the same sweep. If WO-001 had closed on an earlier sweep, or the order of the list were different, nothing would be skipped. Explaining this is the senior-level part of the answer.

**Fix (any of these):**
```ts
const swept = this.open.filter((wo) => wo.tasks.every((t) => t.status === "SIGNED_OFF"));
for (const wo of swept) {
  wo.status = "CLOSED";
  wo.closedAt = now;
  this.open.splice(this.open.indexOf(wo), 1);
  this.closed.push(wo);
}
```
Iterating backwards (`for (let i = this.open.length - 1; i >= 0; i--)`) also works.

**Expected after the fix:** WO-002 closes, N321 is released at 05:00 and shows ON TIME. N455 is still DELAYED, correctly, because its fuel pump is AWAITING_PARTS.

**Clues worth naming aloud**
- The report shows `WO-002 OPEN` with `TSK-003:SIGNED_OFF`: an open work order whose tasks are all complete.
- The close-out log lists WO-001, WO-003 and WO-005 closing. Every *other* one, which is the classic fingerprint of skip-on-splice.

**Red herrings (correct code)**

| Where | Why it looks wrong | Why it's fine |
|---|---|---|
| `parseTime` adds a day for times before 22:00 | Looks hacky | Morning departures are *after* the 22:00 shift start. Without it, 06:10 would sort before 22:00. |
| `Crew.inspectorFor`: `t.id !== task.technicianId` | Why exclude? | RII rule: the person who did the work can't inspect it. Dana and Marcus buy back each other's work. |
| `assignWork` sets `AWAITING_PARTS` → `OPEN` | Status flip-flop | Parts are only issued once (`partsIssued`), and the task returns to OPEN so a tech can pick it up. |
| `completeFinishedWork`: `busyUntil > now` → `continue` | `>=`? | A tech whose time is exactly up has finished. |
| `assignWork` `continue`s when no tech is free | Should it `break`? | No: a later task may need a different skill, so `continue` is correct. Contrast this with the bug. |
| N455 not released | Looks like the same bug | Legitimately waiting on part FP-77. |
