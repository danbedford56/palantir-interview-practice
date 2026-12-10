# Set 4, 2B: Re-run from failure (model answer)

Add to `Orchestrator`:
```ts
rerunFailed(buildId: string, by: string): { ok: boolean; message: string; build?: Build } {
  const previous = this.store.build(buildId);
  if (previous.status !== "FAILED") {
    return { ok: false, message: `${buildId} is ${previous.status}; only failed builds can be re-run` };
  }
  // Datasets that succeeded last time are now fresh, so a normal plan only picks up what is still stale.
  const build = this.planner.plan(previous.target, by);
  return {
    ok: true,
    message: `${build.id} re-runs ${buildId}: ${build.jobIds.length} job(s) instead of ${previous.jobIds.length}`,
    build,
  };
}
```

**The key insight to say aloud:** you don't need new "resume" logic. Every job that succeeded called `markBuilt`, so those datasets are no longer stale, and `BuildPlanner.plan` already skips anything that's fresh. The failed and cancelled datasets are still stale, so they're exactly what gets planned. That's about 8 lines instead of 40.

To try it in the simulation, remove the permanent fault (`(orch.faults as any).permanent.delete("/clean/payments")`) and call `orch.rerunFailed("B-002", "sam@finance")`, then `runUntilIdle(120)`. B-003 succeeds.

**Talking points**
- **Edge case: something upstream changed in between.** Because it re-plans from current staleness, the rerun automatically includes newly stale datasets. That's arguably more correct than replaying the old job list. Mention it.
- **Should a CANCELLED build be re-runnable?** Probably yes. It's a product decision, so ask.
- **Don't re-run blindly.** If the cause was a code or schema bug, re-running just fails again. The UI could show the last error and ask "Did you fix this?".
- Link the new build to the old one (`rerunOf: buildId`) for history. That's a one-field extension.
