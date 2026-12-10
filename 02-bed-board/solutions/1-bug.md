# Set 2, Part 1: The bug (SPOILER)

.

.

.

.

.

---

**Where:** `BedBoard.placeWaiting` (around line 327).

```ts
for (const patient of this.queue.waiting()) {
  const match = this.findBed(patient);
  if (!match) {
    this.flagBoarding(patient);
    break;          // <-- should be `continue`
  }
  ...
}
```

**Why:** The queue is sorted most-acute first. The acuity-1 ICU patient (P-1002) is at the front, and ICU is full, so `findBed` returns nothing and `break` exits the loop. **Nobody behind them is even considered**, even though 5 East has empty beds. The doc comment says the opposite: a patient with no bed "stays WAITING and is retried on the next cycle". When an ICU bed frees up at 14:40, P-1002 is placed and the loop finally reaches everyone else, so they all get beds at once. That matches the supervisor's description exactly.

**Fix:** `break` → `continue`.

**Expected after the fix:** P-1003, P-1004, P-1005, P-1006 and P-1007 are each placed about 15 minutes after their admit decision. P-1002 still waits about 7h for ICU, which is correct because ICU really is full, and still triggers the boarding alert. The midday huddle shows only P-1002 as a boarder.

**Clues worth naming aloud**
- In the midday huddle, med-surg patients are waiting while 5 East shows `AVAILABLE` beds.
- Only **one** patient ever gets a boarding alert, even though several waited over 4h. `flagBoarding` is only reached for the first unplaceable patient.
- Everyone is placed at 14:40, the same minute ICU-02 becomes clean.

**Red herrings (correct code)**

| Where | Why it looks wrong | Why it's fine |
|---|---|---|
| `EvsService.tick`: `if (!cleaner) break;` | Same `break` pattern as the bug! | If there are no free cleaners for this job, there are none for later jobs either, so stopping is correct. Contrasting the two is a great thing to say aloud. |
| `waiting()` sorts `a.acuity - b.acuity` ascending | Looks reversed | ESI acuity 1 is the *most* urgent, so ascending is correct. |
| `findBed`: `available("ICU").length <= ICU_RESERVE_BEDS` | Off-by-one? | Step-up is only allowed when it leaves at least one ICU bed free. With 1 available, `1 <= 1` blocks it, which is correct. |
| `patient.age < ADULT_AGE` | Should 18 be peds? | 18 is an adult. P-1007 (age 18) correctly goes to 5 East. |
| `hasStaffedCapacity` uses `<` | `<=`? | Occupied must be *below* the cap before adding one more. |
| Sorting by `Number(a.negativePressure)` | Odd | Puts normal rooms first so negative-pressure rooms are saved for airborne-isolation patients. |

**Bonus observation (not the bug):** a *design* question is whether head-of-line blocking was ever intended, for example to stop a lower-acuity patient taking the last telemetry bed that a higher-acuity patient might step down into. Asking "was this deliberate?" before changing it is a strong move.
