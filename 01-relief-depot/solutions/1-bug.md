# Set 1, Part 1: The bug (SPOILER)

.

.

.

.

.

---

**Where:** `DispatchManager.confirmDelivery` (around line 678 of `relief-depot.ts`).

```ts
const request = this.requests.get(requestId);          // snapshot A
for (const line of request.lines) {
  this.requests.updateLine(requestId, line.lineId, {    // store now holds snapshot B, C, ...
    deliveredQty: Math.max(0, line.pickedQty - missing),
  });
}
if (this.isFullyDelivered(request)) {                   // <-- still checking snapshot A
```

**Why it happens:** `RequestStore.update()` (line ~387) never mutates. It builds a new object and replaces the old one in the map (see its doc comment about "immutable snapshots"). So `request` still holds the stale pre-delivery copy, where every `deliveredQty` is `0`. `isFullyDelivered` checks `0 >= pickedQty`, which is false for every line that shipped anything. Every request therefore goes to `DELIVERY_EXCEPTION`.

**Clue in the output:** the summary's **Deliv** column shows the right numbers, because the line updates *did* persist. Only the status is wrong. That tells you the write path works and the *decision* is made on bad data.

**Fix (one line):**
```ts
if (this.isFullyDelivered(this.requests.get(requestId))) {
```
(Or capture the return value of the last `updateLine`, the way `Allocator.allocate` does with `request = this.requests.updateLine(...)`.)

**Expected summary after the fix:**
```
REQ-001  Riverside Arena            DELIVERED
REQ-002  Northgate High School      DELIVERY_EXCEPTION   <- correct: driver reported 5 crushed hygiene kits
REQ-003  Eastside Community Centre  DELIVERED
REQ-004  St. Brigid's Church Hall   DELIVERED
REQ-005  Westfield Library          DELIVERED
REQ-006  Eastside Community Centre  UNFULFILLABLE        <- correct: insulin ran out
```

**Strong things to say aloud:**
- "The rest of the codebase re-fetches after updates, or uses the returned snapshot. This is the one place that doesn't." Then grep for other `requests.get(` calls followed by updates. (`PickPlanner.completeTask` re-fetches correctly, and `dispatch()` uses `addNote`, which re-reads.)
- "A longer-term fix is to make this class of bug impossible: return the new snapshot from every write and lint for it, or make `RequestStore` mutate in place behind a lock-free API." Mention it, but don't do it in the interview.
- Ask how you'd verify it: a regression test that confirms delivery with no shortages and asserts `DELIVERED`.

### Red herrings (correct code that looks suspicious)

| Where | Why it looks wrong | Why it's fine |
|---|---|---|
| `Allocator.allocate`: reassigns `request` while doing `for (const line of request.lines)` | Mutating the thing you're iterating | `for…of` captured the *original* array, and each line is only updated once, so `line.allocatedQty` (old) + `reservedQty` is correct. This is the *right* way to use the store. |
| `InventoryService.consume` decrements both `onHand` and `reserved` | Looks like double counting | Picked units were reserved, so they leave both buckets. |
| `PickPlanner.completeTask`: `writeOff` instead of `release` on short picks | "Shouldn't we give the stock back?" | The stock physically isn't there. Releasing it would make the allocator promise phantom units. |
| `Allocator.allocateFirstFit`: `i = 1` and `>` vs `>=` | Two obvious bugs | Dead code (`@deprecated`, never called). Point it out in one sentence and move on. Don't fix it. |
| `planLoads` TODO about greedy packing | A TODO near the symptom | Suboptimal but correct, and unrelated to delivery status. |
| `planLoads` `staged.shift()` when nothing fits | Looks like it drops a request | The request stays `STAGED` in the store and is picked up on the next `planLoads()` (that's what happens to REQ-004 in wave 2). |
| `isPickingComplete` treats `SHORT` as finished | Is SHORT really terminal? | Yes. The shortfall is written off and `allocatedQty` reduced, so the task is closed. |

### Legitimate observations (not the bug, but good to mention)
- `assignNext` takes tasks in creation order. A CRITICAL request that arrives *after* a big LOW request has been allocated will wait behind it. Raise it as a product question.
- `describeForShelter`-style messages (Part 2C) will say a short-picked item was "out of stock" when it was really damaged. The system doesn't keep the *reason* for a shortage on the line.
