// =============================================================================
// Line Maintenance Control: Overnight Checks
// -----------------------------------------------------------------------------
// Runs the night shift at an airline's maintenance base. Aircraft arrive in the
// evening, get worked on overnight, and must be released to service before
// their first departure the next morning.
//
//   1. Maintenance Control opens Work Orders (WOs) against each aircraft.
//      A WO is a list of tasks, each needing a skill and possibly a part.
//   2. The ShiftPlanner hands tasks to free technicians with the right skill,
//      most urgent departure first, issuing parts from Stores.
//   3. Finished tasks are either self-certified by the technician or, for
//      Required Inspection Items (RII), wait for an inspector to buy them back.
//   4. At shift close-out, inspectors buy back outstanding RII tasks, fully
//      signed-off WOs are closed, and aircraft with no open WOs are released.
//   5. The departure board shows which morning flights are affected.
//
// Run:  node line-maintenance.ts                               (Node 23.6+)
//       node --experimental-strip-types line-maintenance.ts    (Node 22.6+)
// =============================================================================

// ---- Domain types -----------------------------------------------------------

type Skill = "AIRFRAME" | "AVIONICS" | "POWERPLANT";
type TaskStatus = "OPEN" | "AWAITING_PARTS" | "IN_WORK" | "AWAITING_INSPECTION" | "SIGNED_OFF";
type WorkOrderStatus = "OPEN" | "CLOSED";
type AircraftStatus = "IN_CHECK" | "RELEASED";

interface Aircraft {
  tail: string;
  model: string;
  status: AircraftStatus;
  flight: string;
  departureAt: number;
  releasedAt?: number;
}

interface Part {
  partNumber: string;
  description: string;
  onHand: number;
}

interface Task {
  id: string;
  woId: string;
  description: string;
  skill: Skill;
  minutes: number;
  requiresInspection: boolean;
  partNumber?: string;
  partQty: number;
  partsIssued: boolean;
  status: TaskStatus;
  technicianId?: string;
  startedAt?: number;
  finishedAt?: number;
  signedOffBy?: string;
  signedOffAt?: number;
}

interface WorkOrder {
  id: string;
  tail: string;
  title: string;
  status: WorkOrderStatus;
  openedAt: number;
  closedAt?: number;
  tasks: Task[];
}

interface Technician {
  id: string;
  name: string;
  skills: Skill[];
  inspector: boolean;
  busyUntil: number;
  currentTaskId?: string;
}

interface TaskSpec {
  description: string;
  skill: Skill;
  minutes: number;
  requiresInspection?: boolean;
  partNumber?: string;
  partQty?: number;
}

const SHIFT_START = 22 * 60; // 22:00
const MINUTES_PER_DAY = 24 * 60;

/** "06:10" -> minutes since midnight of the shift's start day (early-morning times roll into the next day). */
function parseTime(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const minutes = h * 60 + m;
  return minutes < SHIFT_START ? minutes + MINUTES_PER_DAY : minutes;
}

// ---- Infrastructure ---------------------------------------------------------

class Clock {
  private minutes = SHIFT_START;

  now(): number {
    return this.minutes;
  }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    const h = Math.floor((t % MINUTES_PER_DAY) / 60);
    const m = t % 60;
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
  private warnings = 0;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  info(source: string, message: string): void {
    console.log(`${this.clock.format()} [INFO] ${source.padEnd(8)} ${message}`);
  }

  warn(source: string, message: string): void {
    this.warnings++;
    console.log(`${this.clock.format()} [WARN] ${source.padEnd(8)} ${message}`);
  }

  warningCount(): number {
    return this.warnings;
  }
}

// ---- Fleet, stores and crew -------------------------------------------------

class Fleet {
  private readonly aircraft = new Map<string, Aircraft>();

  arrive(tail: string, model: string, flight: string, departure: string): Aircraft {
    const record: Aircraft = { tail, model, status: "IN_CHECK", flight, departureAt: parseTime(departure) };
    this.aircraft.set(tail, record);
    return record;
  }

  get(tail: string): Aircraft {
    const aircraft = this.aircraft.get(tail);
    if (!aircraft) throw new Error(`Unknown aircraft ${tail}`);
    return aircraft;
  }

  inCheck(): Aircraft[] {
    return [...this.aircraft.values()].filter((a) => a.status === "IN_CHECK");
  }

  all(): Aircraft[] {
    return [...this.aircraft.values()].sort((a, b) => a.departureAt - b.departureAt);
  }
}

class Stores {
  private readonly parts = new Map<string, Part>();
  private readonly log: EventLog;

  constructor(log: EventLog) {
    this.log = log;
  }

  stock(partNumber: string, description: string, qty: number): void {
    const existing = this.parts.get(partNumber);
    if (existing) existing.onHand += qty;
    else this.parts.set(partNumber, { partNumber, description, onHand: qty });
  }

  /** Issue parts to a task. Returns false (and issues nothing) if there are not enough on the shelf. */
  issue(partNumber: string, qty: number): boolean {
    const part = this.parts.get(partNumber);
    if (!part || part.onHand < qty) return false;
    part.onHand -= qty;
    this.log.info("stores", `Issued ${qty} x ${partNumber} (${part.description}), ${part.onHand} left`);
    return true;
  }
}

class Crew {
  private readonly technicians = new Map<string, Technician>();

  add(id: string, name: string, skills: Skill[], inspector = false): void {
    this.technicians.set(id, { id, name, skills, inspector, busyUntil: 0 });
  }

  get(id: string): Technician {
    const tech = this.technicians.get(id);
    if (!tech) throw new Error(`Unknown technician ${id}`);
    return tech;
  }

  freeWith(skill: Skill, now: number): Technician | undefined {
    return [...this.technicians.values()].find(
      (t) => t.currentTaskId === undefined && t.busyUntil <= now && t.skills.includes(skill),
    );
  }

  /** An RII must be bought back by an inspector who did not do the work. */
  inspectorFor(task: Task): Technician | undefined {
    return [...this.technicians.values()].find((t) => t.inspector && t.id !== task.technicianId);
  }

  all(): Technician[] {
    return [...this.technicians.values()];
  }
}

// ---- Work orders ------------------------------------------------------------

class WorkOrderBook {
  private readonly open: WorkOrder[] = [];
  private readonly closed: WorkOrder[] = [];
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly log: EventLog;

  constructor(clock: Clock, ids: IdGenerator, log: EventLog) {
    this.clock = clock;
    this.ids = ids;
    this.log = log;
  }

  openWorkOrder(tail: string, title: string, specs: TaskSpec[]): WorkOrder {
    if (specs.length === 0) throw new Error("A work order needs at least one task");
    const woId = this.ids.next("WO");
    const tasks: Task[] = specs.map((spec) => ({
      id: this.ids.next("TSK"),
      woId,
      description: spec.description,
      skill: spec.skill,
      minutes: spec.minutes,
      requiresInspection: spec.requiresInspection ?? false,
      partNumber: spec.partNumber,
      partQty: spec.partQty ?? (spec.partNumber ? 1 : 0),
      partsIssued: false,
      status: "OPEN",
    }));
    const wo: WorkOrder = { id: woId, tail, title, status: "OPEN", openedAt: this.clock.now(), tasks };
    this.open.push(wo);
    this.log.info("control", `${woId} opened on ${tail}: ${title} (${tasks.length} task(s))`);
    return wo;
  }

  openFor(tail: string): WorkOrder[] {
    return this.open.filter((wo) => wo.tail === tail);
  }

  allOrders(): WorkOrder[] {
    return [...this.closed, ...this.open].sort((a, b) => a.id.localeCompare(b.id));
  }

  openTasks(): Task[] {
    return this.open.flatMap((wo) => wo.tasks);
  }

  workOrder(id: string): WorkOrder {
    const wo = this.open.find((w) => w.id === id) ?? this.closed.find((w) => w.id === id);
    if (!wo) throw new Error(`Unknown work order ${id}`);
    return wo;
  }

  /** Move fully signed-off work orders from the open list to the closed list. */
  sweepClosed(): WorkOrder[] {
    const now = this.clock.now();
    const swept: WorkOrder[] = [];
    this.open.forEach((wo, index) => {
      if (wo.tasks.every((t) => t.status === "SIGNED_OFF")) {
        wo.status = "CLOSED";
        wo.closedAt = now;
        this.open.splice(index, 1);
        this.closed.push(wo);
        swept.push(wo);
      }
    });
    for (const wo of swept) this.log.info("control", `${wo.id} closed (${wo.tail})`);
    return swept;
  }
}

// ---- Shift planning ---------------------------------------------------------

class ShiftPlanner {
  private readonly clock: Clock;
  private readonly fleet: Fleet;
  private readonly book: WorkOrderBook;
  private readonly crew: Crew;
  private readonly stores: Stores;
  private readonly log: EventLog;

  constructor(clock: Clock, fleet: Fleet, book: WorkOrderBook, crew: Crew, stores: Stores, log: EventLog) {
    this.clock = clock;
    this.fleet = fleet;
    this.book = book;
    this.crew = crew;
    this.stores = stores;
    this.log = log;
  }

  /** Finish any task whose work time is up. */
  completeFinishedWork(): void {
    const now = this.clock.now();
    for (const tech of this.crew.all()) {
      if (tech.currentTaskId === undefined || tech.busyUntil > now) continue;
      const task = this.book.openTasks().find((t) => t.id === tech.currentTaskId);
      tech.currentTaskId = undefined;
      if (!task) continue;

      task.finishedAt = now;
      if (task.requiresInspection) {
        task.status = "AWAITING_INSPECTION";
        this.log.info("planner", `${task.id} done by ${tech.name}, awaiting RII buy-back`);
      } else {
        this.signOff(task, tech);
      }
    }
  }

  /** Hand open tasks to free technicians, earliest departure first. */
  assignWork(): void {
    const now = this.clock.now();
    const pending = this.book
      .openTasks()
      .filter((t) => t.status === "OPEN" || t.status === "AWAITING_PARTS")
      .sort((a, b) => this.departureOf(a) - this.departureOf(b));

    for (const task of pending) {
      if (task.partNumber && !task.partsIssued) {
        if (!this.stores.issue(task.partNumber, task.partQty)) {
          if (task.status !== "AWAITING_PARTS") {
            task.status = "AWAITING_PARTS";
            this.log.warn("planner", `${task.id} waiting on ${task.partQty} x ${task.partNumber}`);
          }
          continue;
        }
        task.partsIssued = true;
        task.status = "OPEN";
      }

      const tech = this.crew.freeWith(task.skill, now);
      if (!tech) continue;
      task.status = "IN_WORK";
      task.technicianId = tech.id;
      task.startedAt = now;
      tech.currentTaskId = task.id;
      tech.busyUntil = now + task.minutes;
      this.log.info("planner", `${tech.name} started ${task.id} "${task.description}" until ${this.clock.format(tech.busyUntil)}`);
    }
  }

  /** Inspectors buy back every task waiting on an RII inspection. */
  inspectionRound(): void {
    for (const task of this.book.openTasks().filter((t) => t.status === "AWAITING_INSPECTION")) {
      const inspector = this.crew.inspectorFor(task);
      if (!inspector) {
        this.log.warn("planner", `No eligible inspector for ${task.id}`);
        continue;
      }
      this.signOff(task, inspector);
    }
  }

  private signOff(task: Task, by: Technician): void {
    task.status = "SIGNED_OFF";
    task.signedOffBy = by.id;
    task.signedOffAt = this.clock.now();
    this.log.info("planner", `${task.id} signed off by ${by.name}`);
  }

  private departureOf(task: Task): number {
    return this.fleet.get(this.book.workOrder(task.woId).tail).departureAt;
  }
}

// ---- Maintenance Control facade ---------------------------------------------

class MaintenanceControl {
  readonly clock = new Clock();
  readonly ids = new IdGenerator();
  readonly log: EventLog;
  readonly fleet = new Fleet();
  readonly crew = new Crew();
  readonly stores: Stores;
  readonly book: WorkOrderBook;
  readonly planner: ShiftPlanner;

  constructor() {
    this.log = new EventLog(this.clock);
    this.stores = new Stores(this.log);
    this.book = new WorkOrderBook(this.clock, this.ids, this.log);
    this.planner = new ShiftPlanner(this.clock, this.fleet, this.book, this.crew, this.stores, this.log);
  }

  /** Work the shift in fixed steps until the given clock time. */
  workUntil(hhmm: string, step = 15): void {
    const end = parseTime(hhmm);
    while (this.clock.now() < end) {
      this.clock.advance(Math.min(step, end - this.clock.now()));
      this.planner.completeFinishedWork();
      this.planner.assignWork();
    }
  }

  /**
   * End-of-shift close-out run by the duty manager: final RII buy-backs, close
   * finished work orders, release every aircraft with no open work orders.
   */
  closeOutShift(): void {
    this.log.info("control", "--- Shift close-out ---");
    this.planner.completeFinishedWork();
    this.planner.inspectionRound();
    this.book.sweepClosed();

    for (const aircraft of this.fleet.inCheck()) {
      const open = this.book.openFor(aircraft.tail);
      if (open.length === 0) {
        aircraft.status = "RELEASED";
        aircraft.releasedAt = this.clock.now();
        this.log.info("control", `${aircraft.tail} released to service`);
      } else {
        this.log.warn("control", `${aircraft.tail} NOT released: ${open.map((wo) => wo.id).join(", ")} still open`);
      }
    }
  }

  printDepartureBoard(): void {
    console.log("\n================ MORNING DEPARTURES ================");
    for (const a of this.fleet.all()) {
      const state = a.status === "RELEASED" ? "ON TIME" : "DELAYED - MAINTENANCE";
      console.log(`  ${this.clock.format(a.departureAt)}  ${a.flight.padEnd(7)} ${a.tail.padEnd(6)} ${a.model.padEnd(9)} ${state}`);
    }

    console.log("\nWork orders:");
    for (const wo of this.book.allOrders()) {
      const tasks = wo.tasks.map((t) => `${t.id}:${t.status}`).join("  ");
      console.log(`  ${wo.id}  ${wo.tail.padEnd(6)} ${wo.status.padEnd(7)} ${wo.title}`);
      console.log(`           ${tasks}`);
    }
    console.log(`\nWarnings: ${this.log.warningCount()}`);
    console.log("====================================================\n");
  }
}

// ---- Simulation -------------------------------------------------------------

function runSimulation(): MaintenanceControl {
  const mc = new MaintenanceControl();

  mc.crew.add("T1", "Alex", ["AIRFRAME", "POWERPLANT"]);
  mc.crew.add("T2", "Bea", ["AVIONICS"]);
  mc.crew.add("T3", "Dana", ["AIRFRAME"], true);
  mc.crew.add("T4", "Marcus", ["POWERPLANT", "AVIONICS"], true);

  mc.stores.stock("TIRE-MLG", "Main gear tyre assembly", 2);
  mc.stores.stock("SD-220", "Lavatory smoke detector", 3);
  mc.stores.stock("FP-77", "Engine-driven fuel pump", 0);

  mc.fleet.arrive("N207", "A320", "XA101", "06:00");
  mc.fleet.arrive("N321", "A321", "XA215", "06:10");
  mc.fleet.arrive("N455", "B737-8", "XA330", "06:30");
  mc.fleet.arrive("N118", "A320", "XA412", "07:00");

  mc.book.openWorkOrder("N207", "Daily check findings", [
    { description: "Replace #3 main gear tyre", skill: "AIRFRAME", minutes: 60, partNumber: "TIRE-MLG" },
    { description: "Load nav database cycle 2611", skill: "AVIONICS", minutes: 30 },
  ]);
  mc.book.openWorkOrder("N321", "Bird strike: #2 engine borescope", [
    { description: "Borescope #2 engine HPC stages 1-3", skill: "POWERPLANT", minutes: 120, requiresInspection: true },
  ]);
  mc.book.openWorkOrder("N321", "Elevator trim cable tension check", [
    { description: "Check and adjust elevator trim cable tension", skill: "AIRFRAME", minutes: 90, requiresInspection: true },
  ]);
  mc.book.openWorkOrder("N455", "Low fuel pressure #1 engine", [
    { description: "Replace #1 engine-driven fuel pump", skill: "POWERPLANT", minutes: 180, requiresInspection: true, partNumber: "FP-77" },
  ]);
  mc.book.openWorkOrder("N118", "Cabin defect: aft lav smoke detector", [
    { description: "Replace aft lav smoke detector", skill: "AVIONICS", minutes: 45, partNumber: "SD-220" },
    { description: "Operational test of lav smoke detection", skill: "AVIONICS", minutes: 20 },
  ]);

  mc.workUntil("05:00");
  mc.closeOutShift();
  mc.printDepartureBoard();
  return mc;
}

runSimulation();
