# Set 4, Part 1: The bug (SPOILER)

.

.

.

.

.

---

**Where:** `RetryLane.tick`, the success branch (around line 405).

```ts
if (outcome.ok) {
  // Retries are counted separately for the reliability dashboard, so the
  // success is recorded here rather than via the normal completion path.
  job.status = "SUCCEEDED";
  job.finishedAt = now;
  this.catalog.markBuilt(job.dataset, now);
  this.retrySuccesses++;
  this.log.info(...);
}
```

**Why:** The normal path, `JobLifecycle.succeed`, does three things: it marks the job SUCCEEDED, **releases dependents whose inputs are now all ready** (WAITING → QUEUED), and **checks whether the build is finished**. The retry path copies only the first part. So when a job succeeds *on a retry*, nothing downstream is woken up and the build is never re-checked. The comment is a plausible-sounding justification for the duplication, which is exactly how this kind of bug gets past review.

**The bonus question:** `fleet_utilisation` depends on J-005 (`/clean/telemetry`) and J-002 (`/clean/shipments`). J-002 finished first via the retry lane, without notifying anyone. Then J-005 finished via the *normal* path, which checked its dependents, saw that both inputs were SUCCEEDED, and released `fleet_utilisation`. `order_fulfilment`'s last input to finish was J-002, so nothing ever checked it. **The bug only bites when the retried job is the *last* upstream to finish**, which is why it looks intermittent.

**Fix:**
```ts
if (outcome.ok) {
  this.retrySuccesses++;
  this.lifecycle.succeed(job);
}
```
The metric is still counted separately, so there's no double counting.

**Expected after the fix:** B-001 finishes `SUCCEEDED` (about 100 min), all 7 jobs green. B-002 still `FAILED` because of the real schema break, with `customer_ltv` CANCELLED. No watchdog warnings.

**Red herrings (correct code)**

| Where | Why it looks wrong | Why it's fine |
|---|---|---|
| `schedule`: `RETRY_BASE_MINUTES * 2 ** (job.attempts - 1)` | Off-by-one? | `attempts` is already 1 after the first run, so the delays are 5, 10, 20 min. |
| `job.attempts < job.maxAttempts` | `<=`? | With max 3, attempts 1 and 2 retry and attempt 3 is final. That matches the log ("FAILED after 3 attempt(s)"). |
| `isStale` uses `?? -Infinity` | Weird | An upstream with no build time can't make you stale. |
| `plan` adds jobs when `upstreamJobs.length > 0` even if not stale | Over-building? | If anything upstream is being rebuilt, this dataset will be out of date once it finishes. |
| `cancelDownstream` only cancels `WAITING` jobs | Misses QUEUED/RUNNING? | A dependent can't be QUEUED or RUNNING while an upstream hasn't succeeded. |
| `WorkerPool.tick` `break`s when workers are full | Same as other break bugs? | Correct: no free worker means none for later jobs either. |
| `downstreamOf` is never called | Dead code? | Unused helper, and harmless. It's handy for 2C. |
