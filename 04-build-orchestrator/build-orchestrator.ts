// =============================================================================
// Dataset Build Orchestrator
// -----------------------------------------------------------------------------
// Schedules the jobs that rebuild datasets on a data platform. Each derived
// dataset is produced by one job from one or more upstream datasets.
//
//   1. A user requests a Build of a target dataset. The BuildPlanner walks
//      upstream and creates one job per dataset that is out of date.
//   2. A job WAITS until every upstream job in the build has succeeded.
//   3. QUEUED jobs run on a small shared WorkerPool.
//   4. Failed jobs are retried with exponential backoff on a dedicated
//      RetryLane, up to maxAttempts.
//   5. A job that fails permanently cancels everything downstream of it.
//   6. A build finishes once every one of its jobs is in a terminal state.
//
// Run:  node build-orchestrator.ts                               (Node 23.6+)
//       node --experimental-strip-types build-orchestrator.ts    (Node 22.6+)
// =============================================================================

// ---- Domain types -----------------------------------------------------------

type JobStatus = "WAITING" | "QUEUED" | "RUNNING" | "RETRY_SCHEDULED" | "SUCCEEDED" | "FAILED" | "CANCELLED";
type BuildStatus = "RUNNING" | "SUCCEEDED" | "FAILED";

interface Dataset {
  path: string;
  owner: string;
  upstream: string[];
  source: boolean; // raw ingested data: never rebuilt by the orchestrator
  runtimeMinutes: number;
  lastBuiltAt?: number;
}

interface Job {
  id: string;
  buildId: string;
  dataset: string;
  dependsOn: string[];
  dependents: string[];
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runEndsAt?: number;
  nextAttemptAt?: number;
  startedAt?: number;
  finishedAt?: number;
  lastError?: string;
}

interface Build {
  id: string;
  target: string;
  requestedBy: string;
  status: BuildStatus;
  jobIds: string[];
  createdAt: number;
  finishedAt?: number;
}

interface Outcome { ok: boolean; error?: string }

const TERMINAL: JobStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED"];
const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BASE_MINUTES = 5;

// ---- Infrastructure ---------------------------------------------------------

class Clock {
  private minutes = 6 * 60;

  now(): number {
    return this.minutes;
  }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    const h = Math.floor((((t % 1440) + 1440) % 1440) / 60);
    const m = ((t % 60) + 60) % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
}

class IdGenerator {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}-${String(n).padStart(3, "0")}`;
  }
}

class EventLog {
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  info(source: string, message: string): void {
    console.log(`${this.clock.format()} [INFO] ${source.padEnd(8)} ${message}`);
  }

  warn(source: string, message: string): void {
    console.log(`${this.clock.format()} [WARN] ${source.padEnd(8)} ${message}`);
  }
}

// ---- Datasets ---------------------------------------------------------------

class DatasetCatalog {
  private readonly datasets = new Map<string, Dataset>();

  register(dataset: Dataset): void {
    for (const up of dataset.upstream) {
      if (!this.datasets.has(up)) throw new Error(`${dataset.path}: unknown upstream ${up}`);
    }
    this.datasets.set(dataset.path, dataset);
  }

  get(path: string): Dataset {
    const dataset = this.datasets.get(path);
    if (!dataset) throw new Error(`Unknown dataset ${path}`);
    return dataset;
  }

  markBuilt(path: string, at: number): void {
    this.get(path).lastBuiltAt = at;
  }

  /**
   * A derived dataset is stale if it has never been built, or if any upstream
   * dataset changed after it was last built, or if any upstream is itself stale.
   */
  isStale(path: string): boolean {
    const dataset = this.get(path);
    if (dataset.source) return false;
    if (dataset.lastBuiltAt === undefined) return true;
    const builtAt = dataset.lastBuiltAt;
    return dataset.upstream.some((up) => (this.get(up).lastBuiltAt ?? -Infinity) > builtAt || this.isStale(up));
  }

  downstreamOf(path: string): Dataset[] {
    return [...this.datasets.values()].filter((d) => d.upstream.includes(path));
  }

  all(): Dataset[] {
    return [...this.datasets.values()];
  }
}

/** Simulates the compute layer. Tests can make datasets fail a set number of times, or always. */
class FaultInjector {
  private readonly transient = new Map<string, { remaining: number; error: string }>();
  private readonly permanent = new Map<string, string>();

  failTimes(path: string, times: number, error: string): void {
    this.transient.set(path, { remaining: times, error });
  }

  failAlways(path: string, error: string): void {
    this.permanent.set(path, error);
  }

  outcomeFor(path: string): Outcome {
    const permanent = this.permanent.get(path);
    if (permanent) return { ok: false, error: permanent };
    const transient = this.transient.get(path);
    if (transient && transient.remaining > 0) {
      transient.remaining--;
      return { ok: false, error: transient.error };
    }
    return { ok: true };
  }
}

// ---- Jobs and builds --------------------------------------------------------

class JobStore {
  private readonly jobs = new Map<string, Job>();
  private readonly builds = new Map<string, Build>();

  addBuild(build: Build): void {
    this.builds.set(build.id, build);
  }

  addJob(job: Job): void {
    this.jobs.set(job.id, job);
  }

  job(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown job ${id}`);
    return job;
  }

  build(id: string): Build {
    const build = this.builds.get(id);
    if (!build) throw new Error(`Unknown build ${id}`);
    return build;
  }

  jobsFor(buildId: string): Job[] {
    return this.build(buildId).jobIds.map((id) => this.job(id));
  }

  withStatus(...statuses: JobStatus[]): Job[] {
    return [...this.jobs.values()].filter((j) => statuses.includes(j.status));
  }

  allBuilds(): Build[] {
    return [...this.builds.values()];
  }
}

class BuildPlanner {
  private readonly catalog: DatasetCatalog;
  private readonly store: JobStore;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly log: EventLog;

  constructor(catalog: DatasetCatalog, store: JobStore, clock: Clock, ids: IdGenerator, log: EventLog) {
    this.catalog = catalog;
    this.store = store;
    this.clock = clock;
    this.ids = ids;
    this.log = log;
  }

  /**
   * Create a build for `target`. Walks upstream depth-first; a dataset gets a
   * job if it is stale, if `force` is set, or if anything upstream of it is
   * being rebuilt in this build.
   */
  plan(target: string, requestedBy: string, force = false): Build {
    const build: Build = {
      id: this.ids.next("B"),
      target,
      requestedBy,
      status: "RUNNING",
      jobIds: [],
      createdAt: this.clock.now(),
    };
    this.store.addBuild(build);

    const jobByDataset = new Map<string, string | undefined>();
    const visiting = new Set<string>();

    const visit = (path: string): string | undefined => {
      if (jobByDataset.has(path)) return jobByDataset.get(path);
      if (visiting.has(path)) throw new Error(`Dependency cycle at ${path}`);
      visiting.add(path);

      const dataset = this.catalog.get(path);
      const upstreamJobs = dataset.upstream.map(visit).filter((id): id is string => id !== undefined);
      visiting.delete(path);

      const needed = !dataset.source && (force || upstreamJobs.length > 0 || this.catalog.isStale(path));
      if (!needed) {
        jobByDataset.set(path, undefined);
        return undefined;
      }

      const job: Job = {
        id: this.ids.next("J"),
        buildId: build.id,
        dataset: path,
        dependsOn: upstreamJobs,
        dependents: [],
        status: upstreamJobs.length === 0 ? "QUEUED" : "WAITING",
        attempts: 0,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
      };
      for (const upId of upstreamJobs) this.store.job(upId).dependents.push(job.id);
      this.store.addJob(job);
      build.jobIds.push(job.id);
      jobByDataset.set(path, job.id);
      return job.id;
    };

    visit(target);
    if (build.jobIds.length === 0) {
      build.status = "SUCCEEDED";
      build.finishedAt = this.clock.now();
      this.log.info("planner", `${build.id}: ${target} is already up to date`);
    } else {
      this.log.info("planner", `${build.id}: ${target} for ${requestedBy}, ${build.jobIds.length} job(s)`);
    }
    return build;
  }
}

// ---- Job lifecycle ----------------------------------------------------------

class JobLifecycle {
  private readonly store: JobStore;
  private readonly catalog: DatasetCatalog;
  private readonly clock: Clock;
  private readonly log: EventLog;

  constructor(store: JobStore, catalog: DatasetCatalog, clock: Clock, log: EventLog) {
    this.store = store;
    this.catalog = catalog;
    this.clock = clock;
    this.log = log;
  }

  /** Record success, release any dependents whose inputs are now all ready, and check the build. */
  succeed(job: Job): void {
    const now = this.clock.now();
    job.status = "SUCCEEDED";
    job.finishedAt = now;
    this.catalog.markBuilt(job.dataset, now);
    this.log.info("job", `${job.id} ${job.dataset} succeeded (attempt ${job.attempts})`);

    for (const depId of job.dependents) {
      const dependent = this.store.job(depId);
      const ready = dependent.dependsOn.every((id) => this.store.job(id).status === "SUCCEEDED");
      if (dependent.status === "WAITING" && ready) {
        dependent.status = "QUEUED";
        this.log.info("job", `${dependent.id} ${dependent.dataset} is ready`);
      }
    }
    this.checkBuild(job.buildId);
  }

  /** Permanent failure: cancel everything downstream in the same build. */
  fail(job: Job, error: string): void {
    job.status = "FAILED";
    job.finishedAt = this.clock.now();
    job.lastError = error;
    this.log.warn("job", `${job.id} ${job.dataset} FAILED after ${job.attempts} attempt(s): ${error}`);
    this.cancelDownstream(job);
    this.checkBuild(job.buildId);
  }

  checkBuild(buildId: string): void {
    const build = this.store.build(buildId);
    if (build.status !== "RUNNING") return;
    const jobs = this.store.jobsFor(buildId);
    if (!jobs.every((j) => TERMINAL.includes(j.status))) return;

    build.status = jobs.every((j) => j.status === "SUCCEEDED") ? "SUCCEEDED" : "FAILED";
    build.finishedAt = this.clock.now();
    this.log.info("build", `${build.id} ${build.target} finished: ${build.status}`);
  }

  private cancelDownstream(job: Job): void {
    for (const depId of job.dependents) {
      const dependent = this.store.job(depId);
      if (dependent.status !== "WAITING") continue;
      dependent.status = "CANCELLED";
      dependent.finishedAt = this.clock.now();
      dependent.lastError = `upstream ${job.dataset} failed`;
      this.log.warn("job", `${dependent.id} ${dependent.dataset} cancelled`);
      this.cancelDownstream(dependent);
    }
  }
}

// ---- Execution --------------------------------------------------------------

class RetryLane {
  private readonly scheduled: Job[] = [];
  private current?: Job;
  private retrySuccesses = 0;
  private readonly lifecycle: JobLifecycle;
  private readonly catalog: DatasetCatalog;
  private readonly faults: FaultInjector;
  private readonly clock: Clock;
  private readonly log: EventLog;

  constructor(lifecycle: JobLifecycle, catalog: DatasetCatalog, faults: FaultInjector, clock: Clock, log: EventLog) {
    this.lifecycle = lifecycle;
    this.catalog = catalog;
    this.faults = faults;
    this.clock = clock;
    this.log = log;
  }

  /** Back off exponentially: 5, 10, 20... minutes after the attempt that just failed. */
  schedule(job: Job, error: string): void {
    const delay = RETRY_BASE_MINUTES * 2 ** (job.attempts - 1);
    job.status = "RETRY_SCHEDULED";
    job.lastError = error;
    job.nextAttemptAt = this.clock.now() + delay;
    this.scheduled.push(job);
    this.log.warn("retry", `${job.id} ${job.dataset} failed (${error}); retry in ${delay} min`);
  }

  tick(): void {
    const now = this.clock.now();
    const job = this.current;
    if (job && job.runEndsAt !== undefined && job.runEndsAt <= now) {
      this.current = undefined;
      const outcome = this.faults.outcomeFor(job.dataset);
      if (outcome.ok) {
        // Retries are counted separately for the reliability dashboard, so the
        // success is recorded here rather than via the normal completion path.
        job.status = "SUCCEEDED";
        job.finishedAt = now;
        this.catalog.markBuilt(job.dataset, now);
        this.retrySuccesses++;
        this.log.info("retry", `${job.id} ${job.dataset} succeeded on attempt ${job.attempts}`);
      } else if (job.attempts < job.maxAttempts) {
        this.schedule(job, outcome.error ?? "unknown error");
      } else {
        this.lifecycle.fail(job, outcome.error ?? "unknown error");
      }
    }

    if (this.current) return;
    this.scheduled.sort((a, b) => (a.nextAttemptAt ?? 0) - (b.nextAttemptAt ?? 0));
    const due = this.scheduled[0];
    if (!due || (due.nextAttemptAt ?? 0) > now) return;
    this.scheduled.shift();
    this.start(due);
  }

  busy(): boolean {
    return this.current !== undefined || this.scheduled.length > 0;
  }

  successCount(): number {
    return this.retrySuccesses;
  }

  private start(job: Job): void {
    const now = this.clock.now();
    job.attempts++;
    job.status = "RUNNING";
    job.startedAt = now;
    job.runEndsAt = now + this.catalog.get(job.dataset).runtimeMinutes;
    this.current = job;
    this.log.info("retry", `${job.id} ${job.dataset} attempt ${job.attempts} started`);
  }
}

class WorkerPool {
  private readonly running: Job[] = [];
  private readonly size: number;
  private readonly store: JobStore;
  private readonly lifecycle: JobLifecycle;
  private readonly retries: RetryLane;
  private readonly catalog: DatasetCatalog;
  private readonly faults: FaultInjector;
  private readonly clock: Clock;
  private readonly log: EventLog;

  constructor(
    size: number,
    store: JobStore,
    lifecycle: JobLifecycle,
    retries: RetryLane,
    catalog: DatasetCatalog,
    faults: FaultInjector,
    clock: Clock,
    log: EventLog,
  ) {
    this.size = size;
    this.store = store;
    this.lifecycle = lifecycle;
    this.retries = retries;
    this.catalog = catalog;
    this.faults = faults;
    this.clock = clock;
    this.log = log;
  }

  /** Finish jobs whose runtime is up, then fill free workers from the queue in FIFO order. */
  tick(): void {
    const now = this.clock.now();
    for (const job of this.running.filter((j) => j.runEndsAt !== undefined && j.runEndsAt <= now)) {
      this.running.splice(this.running.indexOf(job), 1);
      const outcome = this.faults.outcomeFor(job.dataset);
      if (outcome.ok) this.lifecycle.succeed(job);
      else if (job.attempts < job.maxAttempts) this.retries.schedule(job, outcome.error ?? "unknown error");
      else this.lifecycle.fail(job, outcome.error ?? "unknown error");
    }

    for (const job of this.store.withStatus("QUEUED")) {
      if (this.running.length >= this.size) break;
      job.attempts++;
      job.status = "RUNNING";
      job.startedAt = now;
      job.runEndsAt = now + this.catalog.get(job.dataset).runtimeMinutes;
      this.running.push(job);
      this.log.info("worker", `${job.id} ${job.dataset} started (${this.running.length}/${this.size} workers busy)`);
    }
  }

  busy(): boolean {
    return this.running.length > 0;
  }
}

// ---- Facade -----------------------------------------------------------------

class Orchestrator {
  readonly clock = new Clock();
  readonly ids = new IdGenerator();
  readonly log: EventLog;
  readonly catalog = new DatasetCatalog();
  readonly faults = new FaultInjector();
  readonly store = new JobStore();
  readonly planner: BuildPlanner;
  readonly lifecycle: JobLifecycle;
  readonly retries: RetryLane;
  readonly workers: WorkerPool;

  constructor(workerCount: number) {
    this.log = new EventLog(this.clock);
    this.planner = new BuildPlanner(this.catalog, this.store, this.clock, this.ids, this.log);
    this.lifecycle = new JobLifecycle(this.store, this.catalog, this.clock, this.log);
    this.retries = new RetryLane(this.lifecycle, this.catalog, this.faults, this.clock, this.log);
    this.workers = new WorkerPool(
      workerCount, this.store, this.lifecycle, this.retries, this.catalog, this.faults, this.clock, this.log,
    );
  }

  requestBuild(target: string, requestedBy: string, force = false): Build {
    return this.planner.plan(target, requestedBy, force);
  }

  /** Step the system until nothing is running or queued, or the time limit is hit. */
  runUntilIdle(maxMinutes: number, step = 5): void {
    const deadline = this.clock.now() + maxMinutes;
    do {
      this.clock.advance(step);
      this.retries.tick();
      this.workers.tick();
    } while (this.clock.now() < deadline && !this.idle());

    if (!this.idle()) return;
    for (const build of this.store.allBuilds().filter((b) => b.status === "RUNNING")) {
      const waiting = this.store.jobsFor(build.id).filter((j) => j.status === "WAITING").length;
      this.log.warn("watchdog", `Scheduler idle but ${build.id} is still RUNNING (${waiting} job(s) WAITING)`);
    }
  }

  private idle(): boolean {
    return !this.workers.busy() && !this.retries.busy() && this.store.withStatus("QUEUED").length === 0;
  }

  printReport(): void {
    console.log("\n================ BUILD REPORT ================");
    for (const build of this.store.allBuilds()) {
      const took = build.finishedAt === undefined ? "-" : `${build.finishedAt - build.createdAt} min`;
      console.log(`\n${build.id}  ${build.target}  (${build.requestedBy})  ${build.status}  ${took}`);
      for (const job of this.store.jobsFor(build.id)) {
        const deps = job.dependsOn.length === 0 ? "" : `  <- ${job.dependsOn.join(", ")}`;
        const err = job.lastError ? `  [${job.lastError}]` : "";
        console.log(`  ${job.id}  ${job.status.padEnd(15)} x${job.attempts}  ${job.dataset}${deps}${err}`);
      }
    }
    console.log(`\nRetry successes: ${this.retries.successCount()}`);
    console.log("==============================================\n");
  }
}

// ---- Simulation -------------------------------------------------------------

function runSimulation(): Orchestrator {
  const orch = new Orchestrator(2);
  const yesterday = -10 * 60;
  const ingest = 5 * 60; // raw data landed at 05:00 today

  const source = (path: string, owner: string) =>
    orch.catalog.register({ path, owner, upstream: [], source: true, runtimeMinutes: 0, lastBuiltAt: ingest });
  const derived = (path: string, owner: string, upstream: string[], runtimeMinutes: number) =>
    orch.catalog.register({ path, owner, upstream, source: false, runtimeMinutes, lastBuiltAt: yesterday });

  source("/raw/erp/orders", "erp-ingest");
  source("/raw/erp/customers", "erp-ingest");
  source("/raw/erp/payments", "erp-ingest");
  source("/raw/wms/shipments", "wms-ingest");
  source("/raw/iot/truck_telemetry", "iot-ingest");

  derived("/clean/orders", "data-eng", ["/raw/erp/orders"], 20);
  derived("/clean/customers", "data-eng", ["/raw/erp/customers"], 10);
  derived("/clean/payments", "finance-data", ["/raw/erp/payments"], 15);
  derived("/clean/shipments", "logistics-data", ["/raw/wms/shipments"], 25);
  derived("/clean/telemetry", "fleet-data", ["/raw/iot/truck_telemetry"], 40);
  derived("/model/order_fulfilment", "ops-analytics", ["/clean/orders", "/clean/shipments", "/clean/customers"], 30);
  derived("/model/fleet_utilisation", "fleet-data", ["/clean/telemetry", "/clean/shipments"], 20);
  derived("/model/customer_ltv", "finance-data", ["/clean/customers", "/clean/payments"], 25);
  derived("/reports/exec_dashboard", "bi-team", ["/model/order_fulfilment", "/model/fleet_utilisation"], 10);

  // The shipments cluster loses an executor on the first run; /clean/payments has a real schema break.
  orch.faults.failTimes("/clean/shipments", 1, "executor lost");
  orch.faults.failAlways("/clean/payments", "column 'amount_usd' not found");

  orch.requestBuild("/reports/exec_dashboard", "priya@ops");
  orch.runUntilIdle(60);
  orch.requestBuild("/model/customer_ltv", "sam@finance");
  orch.runUntilIdle(240);

  orch.printReport();
  return orch;
}

runSimulation();
