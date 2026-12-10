/**
 * ============================================================================
 *  DISPATCH-LITE: Emergency Unit Dispatch Simulator
 * ============================================================================
 *
 *  Background
 *  ----------
 *  You've joined a team that builds software for a regional emergency
 *  dispatch centre. When a call comes in, a dispatcher logs an incident
 *  (location, severity 1-5, and the unit types it needs). The system picks
 *  the nearest available units and sends them. When the crew finishes, the
 *  incident is resolved and its units go back into the available pool.
 *
 *  Everything lives in this one file. `main()` at the bottom drives a
 *  scripted "shift" through `ConsoleUI`, which stands in for the
 *  dispatcher's screen. Not everything in this file is relevant to the
 *  tasks. Part of the exercise is working out what matters.
 *
 *  Run with:   npx tsx dispatch.ts
 *
 *  Part 1: Bug
 *  -----------
 *  A dispatcher reports that the app crashes partway through their shift.
 *  Run the program, find the root cause and fix it. Be ready to explain
 *  WHY it happened, not just what you changed.
 *
 *  Part 2: Feature
 *  ---------------
 *  At the moment, if an incident can't be fully staffed when it's reported,
 *  it sits in PENDING until a dispatcher re-dispatches it by hand.
 *  Supervisors want this automated:
 *
 *    - Whenever a unit becomes AVAILABLE (because an incident was resolved
 *      or because a unit returned to service), the system should try to
 *      dispatch PENDING incidents.
 *    - Higher-severity incidents go first. Ties go to the incident that has
 *      been waiting longest.
 *
 *  By the end of the scripted shift, no incident should be left PENDING if
 *  there were units available to staff it.
 *
 *  Part 3: Discussion
 *  ------------------
 *  Your interviewer will give you some context about how the dispatch
 *  centre uses this tool, then ask a few questions. No code is needed for
 *  this part.
 * ============================================================================
 */

// ---- Domain types ------------------------------------------------------

enum UnitType { AMBULANCE = "AMBULANCE", FIRE = "FIRE", POLICE = "POLICE" }
enum UnitStatus {
  AVAILABLE = "AVAILABLE", EN_ROUTE = "EN_ROUTE", ON_SCENE = "ON_SCENE", OUT_OF_SERVICE = "OUT_OF_SERVICE",
}
enum IncidentStatus {
  PENDING = "PENDING", DISPATCHED = "DISPATCHED", ON_SCENE = "ON_SCENE", RESOLVED = "RESOLVED", CANCELLED = "CANCELLED",
}

interface Coord { x: number; y: number }
interface Station { id: string; name: string; location: Coord }

interface Unit {
  id: string;
  callsign: string;
  type: UnitType;
  stationId: string;
  location: Coord;
  status: UnitStatus;
  assignedIncidentId: string | null;
}

type Severity = 1 | 2 | 3 | 4 | 5;

interface Incident {
  id: string;
  description: string;
  location: Coord;
  severity: Severity;
  requiredUnits: UnitType[];
  status: IncidentStatus;
  reportedAt: number;
  dispatchedAt: number | null;
  resolvedAt: number | null;
}

type NewIncident = Pick<Incident, "description" | "location" | "severity" | "requiredUnits">;

type DomainEvent =
  | { type: "incident.reported"; incidentId: string; at: number }
  | { type: "incident.dispatched"; incidentId: string; unitIds: string[]; at: number }
  | { type: "incident.resolved"; incidentId: string; at: number }
  | { type: "unit.status_changed"; unitId: string; from: UnitStatus; to: UnitStatus; at: number };

type EventType = DomainEvent["type"];
type EventOfType<K extends EventType> = Extract<DomainEvent, { type: K }>;

// ---- Infrastructure: clock, ids, logging -------------------------------

/** Simulated clock in minutes since the start of the shift (20:00). */
class SimulatedClock {
  private minutes = 0;
  private static readonly SHIFT_START_HOUR = 20;

  now(): number { return this.minutes; }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    const total = SimulatedClock.SHIFT_START_HOUR * 60 + t;
    const h = Math.floor(total / 60) % 24;
    const m = total % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
}

class IdGenerator {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}-${n}`;
  }
}

type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

class Logger {
  private static readonly ORDER: LogLevel[] = ["DEBUG", "INFO", "WARN", "ERROR"];

  constructor(private readonly clock: SimulatedClock, private readonly minLevel: LogLevel = "INFO") {}

  debug(msg: string): void { this.log("DEBUG", msg); }
  info(msg: string): void { this.log("INFO", msg); }
  warn(msg: string): void { this.log("WARN", msg); }
  error(msg: string): void { this.log("ERROR", msg); }

  private log(level: LogLevel, msg: string): void {
    if (Logger.ORDER.indexOf(level) < Logger.ORDER.indexOf(this.minLevel)) return;
    console.log(`  [${this.clock.format()}] ${level.padEnd(5)} ${msg}`);
  }
}

// ---- Event bus ---------------------------------------------------------

type Handler<K extends EventType> = (event: EventOfType<K>) => void;

class EventBus {
  private readonly handlers = new Map<EventType, Array<(event: DomainEvent) => void>>();

  constructor(private readonly logger: Logger) {}

  subscribe<K extends EventType>(type: K, handler: Handler<K>): () => void {
    const list = this.handlers.get(type) ?? [];
    const erased = handler as (event: DomainEvent) => void;
    list.push(erased);
    this.handlers.set(type, list);
    return () => {
      const current = this.handlers.get(type) ?? [];
      this.handlers.set(type, current.filter((h) => h !== erased));
    };
  }

  publish(event: DomainEvent): void {
    const list = this.handlers.get(event.type) ?? [];
    this.logger.debug(`publish ${event.type} -> ${list.length} subscriber(s)`);
    // Copy so that handlers can (un)subscribe while we iterate.
    for (const handler of [...list]) {
      try {
        handler(event);
      } catch (err) {
        this.logger.error(`Subscriber failed while handling "${event.type}"`);
        throw err;
      }
    }
  }
}

// ---- Geography ---------------------------------------------------------

/** One grid square is 0.5 km. */
const KM_PER_GRID_UNIT = 0.5;
const AVERAGE_RESPONSE_SPEED_KMH = 48;

function gridDistance(a: Coord, b: Coord): number { return Math.hypot(a.x - b.x, a.y - b.y); }

function estimateEtaMinutes(from: Coord, to: Coord): number {
  const km = gridDistance(from, to) * KM_PER_GRID_UNIT;
  return Math.max(1, Math.round((km / AVERAGE_RESPONSE_SPEED_KMH) * 60));
}

function formatLocation(loc: Coord): string { return `(${loc.x}, ${loc.y})`; }

// ---- Unit registry -----------------------------------------------------

class UnitRegistry {
  private readonly units = new Map<string, Unit>();
  private readonly stations = new Map<string, Station>();

  constructor(private readonly bus: EventBus, private readonly clock: SimulatedClock) {}

  addStation(station: Station): void { this.stations.set(station.id, station); }

  getStation(id: string): Station {
    const station = this.stations.get(id);
    if (!station) throw new Error(`Unknown station ${id}`);
    return station;
  }

  register(unit: Unit): void {
    if (this.units.has(unit.id)) throw new Error(`Unit ${unit.id} already registered`);
    this.getStation(unit.stationId); // validate
    this.units.set(unit.id, { ...unit, location: { ...unit.location } });
  }

  get(id: string): Unit {
    const unit = this.units.get(id);
    if (!unit) throw new Error(`Unknown unit ${id}`);
    return unit;
  }

  all(): Unit[] { return [...this.units.values()]; }

  available(type?: UnitType): Unit[] {
    return this.all().filter((u) => u.status === UnitStatus.AVAILABLE && (type === undefined || u.type === type));
  }

  setStatus(id: string, status: UnitStatus, incidentId: string | null = null): void {
    const unit = this.get(id);
    const from = unit.status;
    if (from === status && unit.assignedIncidentId === incidentId) return;
    unit.status = status;
    unit.assignedIncidentId = incidentId;
    this.bus.publish({ type: "unit.status_changed", unitId: id, from, to: status, at: this.clock.now() });
  }

  moveTo(id: string, location: Coord): void { this.get(id).location = { ...location }; }
}

// ---- Incident store ----------------------------------------------------

class IncidentStore {
  private readonly incidents = new Map<string, Incident>();
  /** incidentId -> first unit to arrive, recorded when the incident goes ON_SCENE */
  private readonly arrivals = new Map<string, { unitId: string; at: number }>();

  constructor(private readonly bus: EventBus, private readonly clock: SimulatedClock, private readonly ids: IdGenerator) {}

  report(input: NewIncident): Incident {
    this.validate(input);
    const incident: Incident = {
      id: this.ids.next("INC"),
      description: input.description,
      location: { ...input.location },
      severity: input.severity,
      requiredUnits: [...input.requiredUnits],
      status: IncidentStatus.PENDING,
      reportedAt: this.clock.now(),
      dispatchedAt: null,
      resolvedAt: null,
    };
    this.incidents.set(incident.id, incident);
    this.bus.publish({ type: "incident.reported", incidentId: incident.id, at: incident.reportedAt });
    return incident;
  }

  get(id: string): Incident {
    const incident = this.incidents.get(id);
    if (!incident) throw new Error(`Unknown incident ${id}`);
    return incident;
  }

  list(): Incident[] { return [...this.incidents.values()]; }

  listByStatus(status: IncidentStatus): Incident[] { return this.list().filter((i) => i.status === status); }

  markDispatched(id: string, unitIds: string[]): void {
    const incident = this.get(id);
    incident.status = IncidentStatus.DISPATCHED;
    incident.dispatchedAt = this.clock.now();
    this.bus.publish({ type: "incident.dispatched", incidentId: id, unitIds, at: this.clock.now() });
  }

  markOnScene(id: string, firstUnitId: string): void {
    const incident = this.get(id);
    incident.status = IncidentStatus.ON_SCENE;
    this.arrivals.set(id, { unitId: firstUnitId, at: this.clock.now() });
  }

  /** Minutes from the call being reported to the first unit arriving. */
  responseMinutes(id: string): number {
    const arrival = this.arrivals.get(id)!;
    return arrival.at - this.get(id).reportedAt;
  }

  resolve(id: string): void {
    const incident = this.get(id);
    // Crews can be stood down en route (e.g. caller cancels), so DISPATCHED is allowed too.
    if (incident.status !== IncidentStatus.DISPATCHED && incident.status !== IncidentStatus.ON_SCENE) {
      throw new Error(`Cannot resolve ${id}: status is ${incident.status}`);
    }
    incident.status = IncidentStatus.RESOLVED;
    incident.resolvedAt = this.clock.now();
    this.bus.publish({ type: "incident.resolved", incidentId: id, at: incident.resolvedAt });
  }

  private validate(input: NewIncident): void {
    if (input.requiredUnits.length === 0) throw new Error("An incident must require at least one unit");
    if (input.severity < 1 || input.severity > 5) throw new Error(`Invalid severity ${input.severity}`);
    if (!input.description.trim()) throw new Error("Description is required");
  }
}

// ---- Dispatch policies -------------------------------------------------

interface DispatchPolicy {
  readonly name: string;
  /**
   * Returns one unit per entry in `incident.requiredUnits`, or null if the
   * incident cannot be fully staffed from `candidates`.
   */
  selectUnits(incident: Incident, candidates: Unit[]): Unit[] | null;
}

class NearestAvailablePolicy implements DispatchPolicy {
  readonly name = "nearest-available";

  selectUnits(incident: Incident, candidates: Unit[]): Unit[] | null {
    const chosen: Unit[] = [];
    const used = new Set<string>();
    for (const requiredType of incident.requiredUnits) {
      let best: Unit | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        if (candidate.type !== requiredType || used.has(candidate.id)) continue;
        const d = gridDistance(candidate.location, incident.location);
        if (d < bestDistance) {
          best = candidate;
          bestDistance = d;
        }
      }
      if (best === null) return null;
      chosen.push(best);
      used.add(best.id);
    }
    return chosen;
  }
}

/** Planned replacement for NearestAvailablePolicy. Blocked on road data. */
class TrafficAwarePolicy implements DispatchPolicy {
  readonly name = "traffic-aware";

  selectUnits(_incident: Incident, _candidates: Unit[]): Unit[] | null {
    throw new Error("TrafficAwarePolicy not implemented: waiting on road network feed (DISP-212)");
  }
}

// ---- Dispatcher --------------------------------------------------------

interface DispatchResult { incidentId: string; dispatched: boolean; unitIds: string[]; reason?: string }

class Dispatcher {
  /** incidentId -> unit ids currently assigned to it */
  private readonly assignments = new Map<string, string[]>();
  /** unitId -> sim time of last status change, used for idle-time reporting */
  private readonly lastStatusChangeAt = new Map<string, number>();

  constructor(
    private readonly registry: UnitRegistry,
    private readonly incidents: IncidentStore,
    private readonly policy: DispatchPolicy,
    private readonly clock: SimulatedClock,
    private readonly logger: Logger,
  ) {}

  dispatch(incidentId: string): DispatchResult {
    const incident = this.incidents.get(incidentId);
    if (incident.status !== IncidentStatus.PENDING) {
      return { incidentId, dispatched: false, unitIds: [], reason: `incident is ${incident.status}` };
    }
    const candidates = this.registry.available();
    const selected = this.policy.selectUnits(incident, candidates);
    if (selected === null) {
      const shortfall = this.describeShortfall(incident, candidates);
      this.logger.warn(`${incident.id} queued: insufficient units (${shortfall})`);
      return { incidentId, dispatched: false, unitIds: [], reason: `insufficient units: ${shortfall}` };
    }
    const unitIds = selected.map((u) => u.id);
    for (const unit of selected) {
      this.registry.setStatus(unit.id, UnitStatus.EN_ROUTE, incident.id);
      const eta = estimateEtaMinutes(unit.location, incident.location);
      this.logger.info(`${unit.callsign} (${unit.id}) -> ${incident.id}, ETA ${eta} min`);
    }
    this.assignments.set(incident.id, unitIds);
    this.incidents.markDispatched(incident.id, unitIds);
    return { incidentId, dispatched: true, unitIds };
  }

  unitArrived(unitId: string): void {
    const unit = this.registry.get(unitId);
    if (unit.status !== UnitStatus.EN_ROUTE || unit.assignedIncidentId === null) {
      throw new Error(`${unitId} is not en route (status ${unit.status})`);
    }
    const incident = this.incidents.get(unit.assignedIncidentId);
    this.registry.moveTo(unitId, incident.location);
    this.registry.setStatus(unitId, UnitStatus.ON_SCENE, incident.id);
    // The first crew to arrive moves the whole incident on scene.
    const isFirstOnScene = incident.status === IncidentStatus.ON_SCENE;
    if (isFirstOnScene) {
      this.incidents.markOnScene(incident.id, unitId);
    }
  }

  handleIncidentResolved(event: EventOfType<"incident.resolved">): void {
    const unitIds = this.assignments.get(event.incidentId) ?? [];
    for (const unitId of unitIds) {
      const unit = this.registry.get(unitId);
      if (unit.status === UnitStatus.OUT_OF_SERVICE) continue;
      this.registry.setStatus(unitId, UnitStatus.AVAILABLE, null);
    }
    this.assignments.delete(event.incidentId);
    const response = this.incidents.responseMinutes(event.incidentId);
    const released = unitIds.join(", ") || "no units";
    this.logger.info(`${event.incidentId} closed (response ${response}m), released ${released}`);
  }

  handleUnitStatusChanged = (event: EventOfType<"unit.status_changed">): void => {
    this.lastStatusChangeAt.set(event.unitId, event.at);
  };

  returnToService(unitId: string): void {
    const unit = this.registry.get(unitId);
    if (unit.status !== UnitStatus.OUT_OF_SERVICE) {
      throw new Error(`${unitId} is not out of service (status ${unit.status})`);
    }
    this.registry.setStatus(unitId, UnitStatus.AVAILABLE, null);
  }

  idleMinutes(unitId: string): number | null {
    const unit = this.registry.get(unitId);
    if (unit.status !== UnitStatus.AVAILABLE) return null;
    const since = this.lastStatusChangeAt.get(unitId) ?? 0;
    return this.clock.now() - since;
  }

  get policyName(): string { return this.policy.name; }

  private describeShortfall(incident: Incident, candidates: Unit[]): string {
    const needed = new Map<UnitType, number>();
    for (const t of incident.requiredUnits) { needed.set(t, (needed.get(t) ?? 0) + 1); }
    const parts: string[] = [];
    for (const [type, count] of needed) {
      const have = candidates.filter((c) => c.type === type).length;
      if (have < count) { parts.push(`${type} need ${count}, have ${have}`); }
    }
    return parts.join("; ");
  }
}

// ---- Audit log ---------------------------------------------------------

interface AuditEntry { at: number; type: EventType; subject: string; summary: string }

class AuditLog {
  private readonly entries: AuditEntry[] = [];

  record(event: DomainEvent): void {
    this.entries.push({
      at: event.at,
      type: event.type,
      subject: "incidentId" in event ? event.incidentId : event.unitId,
      summary: AuditLog.summarise(event),
    });
  }

  forSubject(id: string): AuditEntry[] { return this.entries.filter((e) => e.subject === id); }

  size(): number { return this.entries.length; }

  private static summarise(event: DomainEvent): string {
    switch (event.type) {
      case "incident.reported": return `${event.incidentId} reported`;
      case "incident.dispatched": return `${event.incidentId} dispatched with ${event.unitIds.join(", ")}`;
      case "incident.resolved": return `${event.incidentId} resolved`;
      case "unit.status_changed": return `${event.unitId} ${event.from} -> ${event.to}`;
    }
  }
}

// ---- Data ingestion (in progress, not wired up yet) --------------------

abstract class DataProcessor<TInput, TOutput> {
  protected readonly processedCount: number = 0;

  abstract validate(input: TInput): boolean;
  abstract transform(input: TInput): TOutput;

  process(input: TInput): TOutput {
    if (!this.validate(input)) throw new Error(`${this.constructor.name}: validation failed`);
    return this.transform(input);
  }
}

/** Bulk import of historical incidents from the old CAD system. */
class CsvIncidentImporter extends DataProcessor<string, NewIncident[]> {
  validate(input: string): boolean { return input.split("\n")[0]?.startsWith("description,address,severity") ?? false; }

  transform(_input: string): NewIncident[] {
    // TODO(DISP-198): parse rows, geocode addresses, map legacy unit codes
    throw new Error("CsvIncidentImporter.transform not implemented");
  }
}

// ---- Reporting ---------------------------------------------------------

class ShiftReport {
  constructor(
    private readonly incidents: IncidentStore,
    private readonly registry: UnitRegistry,
    private readonly dispatcher: Dispatcher,
    private readonly clock: SimulatedClock,
  ) {}

  render(): string {
    const lines: string[] = [];
    lines.push(`Shift report at ${this.clock.format()} (policy: ${this.dispatcher.policyName})`);
    lines.push("");
    lines.push("Incidents");
    lines.push("  ID      SEV  STATUS       WAIT        DESCRIPTION");
    for (const i of this.incidents.list()) {
      lines.push(
        `  ${i.id.padEnd(7)} ${String(i.severity).padEnd(4)} ${i.status.padEnd(12)} ` +
          `${this.waitLabel(i).padEnd(11)} ${i.description}`,
      );
    }
    lines.push("");
    lines.push("Units");
    lines.push("  ID      TYPE        STATUS          INCIDENT  IDLE");
    for (const u of this.registry.all()) {
      const idle = this.dispatcher.idleMinutes(u.id);
      lines.push(
        `  ${u.id.padEnd(7)} ${u.type.padEnd(11)} ${u.status.padEnd(15)} ` +
          `${(u.assignedIncidentId ?? "-").padEnd(9)} ${idle === null ? "-" : `${idle}m`}`,
      );
    }
    return lines.join("\n");
  }

  private waitLabel(i: Incident): string {
    if (i.dispatchedAt !== null) { return `${i.dispatchedAt - i.reportedAt}m`; }
    if (i.status === IncidentStatus.PENDING) { return `${this.clock.now() - i.reportedAt}m (open)`; }
    return "-";
  }
}

// ---- Composition root --------------------------------------------------

interface App {
  clock: SimulatedClock; logger: Logger; bus: EventBus; registry: UnitRegistry;
  incidents: IncidentStore; dispatcher: Dispatcher; audit: AuditLog;
}

const STATIONS: Station[] = [
  { id: "STN-N", name: "Northgate", location: { x: 0, y: 0 } },
  { id: "STN-S", name: "Southmead", location: { x: 0, y: 20 } },
  { id: "STN-E", name: "Eastbrook", location: { x: 15, y: 10 } },
];

const UNITS: Array<Omit<Unit, "location" | "assignedIncidentId">> = [
  { id: "AMB-1", callsign: "Medic 1", type: UnitType.AMBULANCE, stationId: "STN-N", status: UnitStatus.AVAILABLE },
  { id: "AMB-2", callsign: "Medic 2", type: UnitType.AMBULANCE, stationId: "STN-S", status: UnitStatus.OUT_OF_SERVICE },
  { id: "FIRE-1", callsign: "Engine 1", type: UnitType.FIRE, stationId: "STN-N", status: UnitStatus.AVAILABLE },
  { id: "FIRE-2", callsign: "Engine 2", type: UnitType.FIRE, stationId: "STN-E", status: UnitStatus.AVAILABLE },
  { id: "POL-1", callsign: "Patrol 1", type: UnitType.POLICE, stationId: "STN-E", status: UnitStatus.AVAILABLE },
  { id: "POL-2", callsign: "Patrol 2", type: UnitType.POLICE, stationId: "STN-S", status: UnitStatus.AVAILABLE },
];

function bootstrap(): App {
  const clock = new SimulatedClock();
  const logger = new Logger(clock, "INFO");
  const bus = new EventBus(logger);
  const ids = new IdGenerator();
  const registry = new UnitRegistry(bus, clock);
  const incidents = new IncidentStore(bus, clock, ids);
  const dispatcher = new Dispatcher(registry, incidents, new NearestAvailablePolicy(), clock, logger);
  const audit = new AuditLog();

  for (const station of STATIONS) { registry.addStation(station); }
  for (const seed of UNITS) {
    const station = registry.getStation(seed.stationId);
    registry.register({ ...seed, location: station.location, assignedIncidentId: null });
  }

  // Audit everything
  bus.subscribe("incident.reported", (e) => audit.record(e));
  bus.subscribe("incident.dispatched", (e) => audit.record(e));
  bus.subscribe("incident.resolved", (e) => audit.record(e));
  bus.subscribe("unit.status_changed", (e) => audit.record(e));

  // Dispatcher reacts to lifecycle events
  bus.subscribe("unit.status_changed", dispatcher.handleUnitStatusChanged);
  bus.subscribe("incident.resolved", (e) => dispatcher.handleIncidentResolved(e));

  return { clock, logger, bus, registry, incidents, dispatcher, audit };
}

// ---- Mock user interface -----------------------------------------------

class ConsoleUI {
  constructor(private readonly app: App) {}

  banner(title: string): void {
    console.log("=".repeat(72));
    console.log(` ${title}`);
    console.log("=".repeat(72));
  }

  reportIncident(input: NewIncident): string {
    const incident = this.app.incidents.report(input);
    this.say(
      `New call: "${incident.description}" at ${formatLocation(incident.location)}, ` +
        `severity ${incident.severity}, needs [${incident.requiredUnits.join(", ")}] -> ${incident.id}`,
    );
    const result = this.app.dispatcher.dispatch(incident.id);
    if (!result.dispatched) { this.say(`${incident.id} is waiting: ${result.reason}`); }
    return incident.id;
  }

  unitArrived(unitId: string): void {
    this.app.dispatcher.unitArrived(unitId);
    this.say(`${unitId} is on scene`);
  }

  resolveIncident(incidentId: string): void {
    this.say(`Crew reports ${incidentId} complete`);
    this.app.incidents.resolve(incidentId);
  }

  bringUnitOnline(unitId: string, reason: string): void {
    this.say(`${unitId} back in service: ${reason}`);
    this.app.dispatcher.returnToService(unitId);
  }

  wait(minutes: number): void { this.app.clock.advance(minutes); }

  printShiftReport(): void {
    const report = new ShiftReport(this.app.incidents, this.app.registry, this.app.dispatcher, this.app.clock);
    console.log("-".repeat(72));
    console.log(report.render());
    console.log("-".repeat(72));
    console.log(`Audit entries recorded: ${this.app.audit.size()}`);
  }

  private say(msg: string): void { console.log(`> [${this.app.clock.format()}] ${msg}`); }
}

// ---- Entry point: a scripted night shift -------------------------------

function main(): void {
  const app = bootstrap();
  const ui = new ConsoleUI(app);
  const { AMBULANCE, FIRE, POLICE } = UnitType;

  ui.banner("Westshire Dispatch: night shift");

  const collision = ui.reportIncident({
    description: "Two-car collision at A27 junction",
    location: { x: 2, y: 3 }, severity: 3, requiredUnits: [AMBULANCE, POLICE],
  });

  ui.wait(4);
  ui.reportIncident({
    description: "Kitchen fire spreading in terraced house",
    location: { x: 14, y: 12 }, severity: 5, requiredUnits: [FIRE, FIRE, AMBULANCE],
  });

  ui.wait(2);
  ui.reportIncident({
    description: "Elderly resident fall, conscious and breathing",
    location: { x: 1, y: 18 }, severity: 2, requiredUnits: [AMBULANCE],
  });

  ui.wait(6);
  ui.unitArrived("AMB-1");
  ui.unitArrived("POL-1");

  ui.wait(5);
  ui.bringUnitOnline("AMB-2", "restock complete");

  ui.wait(20);
  ui.resolveIncident(collision);

  ui.wait(10);
  ui.reportIncident({
    description: "Noise complaint, possible disturbance",
    location: { x: 3, y: 17 }, severity: 1, requiredUnits: [POLICE],
  });

  ui.wait(15);
  ui.printShiftReport();
}

main();
