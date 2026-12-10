# Set 4, 2A: Cancel a build (model answer)

Types:
```ts
type BuildStatus = "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
```

`RetryLane` must drop cancelled jobs from its schedule. Make `scheduled` non-readonly and filter at the top of the start section of `tick`:
```ts
private scheduled: Job[] = [];
...
if (this.current) return;
this.scheduled = this.scheduled.filter((j) => j.status === "RETRY_SCHEDULED");
```

Add to `Orchestrator`:
```ts
cancelBuild(buildId: string, by: string): { ok: boolean; message: string } {
  const build = this.store.build(buildId);
  if (build.status !== "RUNNING") return { ok: false, message: `${buildId} has already finished (${build.status})` };
  const now = this.clock.now();
  const jobs = this.store.jobsFor(buildId);
  const running = jobs.filter((j) => j.status === "RUNNING").length;
  for (const job of jobs.filter((j) => ["WAITING", "QUEUED", "RETRY_SCHEDULED"].includes(j.status))) {
    job.status = "CANCELLED";
    job.finishedAt = now;
    job.lastError = `build cancelled by ${by}`;
  }
  build.status = "CANCELLED";
  build.finishedAt = now;
  this.log.warn("build", `${buildId} cancelled by ${by}`);
  return {
    ok: true,
    message: `${buildId} cancelled. ${running} running job(s) will finish and keep their output; nothing new will start.`,
  };
}
```

**Why this is enough:** when a running job finishes, `JobLifecycle.succeed` only releases dependents that are `WAITING` (they're now CANCELLED), and `checkBuild` returns early because the build isn't `RUNNING`. Walking through that out loud shows you understand the existing flow.

**Talking points**
- **Running jobs: let them finish or kill them?** Letting them finish is simpler and their output is still valid data. Killing saves compute but risks half-written datasets. State the choice and why.
- Tell the user *exactly* what will still happen ("2 running jobs will finish").
- **Who may cancel?** Probably the requester or an admin. Record `by` either way.
- Cancelling a build someone else depends on: if two builds shared jobs, cancelling one shouldn't break the other. Today jobs aren't shared, but say it.
- Cancelling twice gives a clear "already finished" message, not an exception.
