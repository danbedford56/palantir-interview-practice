# Set 4: Dataset Build Orchestrator

File: `build-orchestrator.ts` (about 600 lines). Run it with `node build-orchestrator.ts`.

A data platform rebuilds derived datasets (cleaned tables, models, dashboards) from raw data. A build plans one job per out-of-date dataset, runs jobs on a small worker pool once their upstream jobs succeed, retries flaky jobs with backoff, and cancels everything downstream of a permanent failure.

Don't open anything in `solutions/` until you've attempted the matching part.

---

## Part 1: Find the bug (20–25 min)

> **From the BI team:**
> "The exec dashboard didn't refresh this morning, so the CEO is looking at
> yesterday's numbers. The build for it has said RUNNING for hours. Every
> upstream job we can see is green. The finance build failing is a known
> schema issue, so ignore that one."

Find the root cause, explain it, make the smallest fix, and re-run. Bonus: explain why `/model/fleet_utilisation` *did* run but `/model/order_fulfilment` didn't, even though both depend on `/clean/shipments`.

**Hard mode:** skip the quote and work it out from the output alone.

Solution: `solutions/1-bug.md`

---

## Part 2: Implement a small feature (pick one, 20–25 min)

### 2A: Cancel a build
A user realises they kicked off the wrong build and wants to stop it.
- What happens to jobs that are running right now, waiting, or scheduled for a retry?
- What should the user be told?

Solution: `solutions/2A-cancel-build.md`

### 2B: Re-run from failure
After the finance team fixes the schema break, they want to re-run their failed build *without* rebuilding everything that already succeeded.
- Can you reuse something that already exists in the code?
- What builds should be allowed to re-run?

Solution: `solutions/2B-rerun-failed.md`

### 2C: Tell downstream owners
When a job fails permanently, the owners of every affected downstream dataset should hear about it. That includes owners outside this build.
- Who exactly is affected? How do you group the messages?
- What does a useful notification say, and what does it *not* ask the reader to do?

Solution: `solutions/2C-impact-notice.md`
