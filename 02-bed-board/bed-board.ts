// =============================================================================
// Hospital Patient Flow: ED-to-Inpatient Bed Board
// -----------------------------------------------------------------------------
// Tracks patients in the Emergency Department (ED) who are waiting for an
// inpatient bed, and the state of every inpatient bed in the hospital.
//
//   1. Once an ED doctor decides to admit, the patient joins the admission queue.
//   2. Every cycle the BedBoard places waiting patients into suitable beds,
//      most acute first.
//   3. Discharged patients free their bed, which must be cleaned before reuse.
//   4. Environmental Services (EVS) cleaners turn dirty beds around.
//   5. The Reporter prints the board for the bed-flow huddle.
//
// Run:  node bed-board.ts                               (Node 23.6+)
//       node --experimental-strip-types bed-board.ts    (Node 22.6+)
// =============================================================================

// ---- Domain types -----------------------------------------------------------

type BedType = "ICU" | "TELEMETRY" | "MED_SURG" | "PEDS";
type BedStatus = "AVAILABLE" | "OCCUPIED" | "DIRTY" | "CLEANING" | "BLOCKED";
type PatientStatus = "WAITING" | "PLACED" | "DISCHARGED";
type Isolation = "NONE" | "CONTACT" | "AIRBORNE";
type Acuity = 1 | 2 | 3 | 4 | 5; // 1 = most urgent (ESI scale)

interface Unit {
  code: string;
  name: string;
  bedType: BedType;
  nursesOnShift: number;
  patientsPerNurse: number;
}

interface Bed {
  id: string;
  unitCode: string;
  type: BedType;
  status: BedStatus;
  negativePressure: boolean;
  patientMrn?: string;
}

interface Patient {
  mrn: string;
  name: string;
  age: number;
  acuity: Acuity;
  needs: BedType;
  isolation: Isolation;
  status: PatientStatus;
  admitDecisionAt: number;
  placedAt?: number;
  bedId?: string;
  dischargedAt?: number;
}

interface CleaningJob {
  id: string;
  bedId: string;
  terminalClean: boolean;
  requestedAt: number;
  startedAt?: number;
  dueAt?: number;
  finishedAt?: number;
  cleaner?: string;
}

interface Placement { mrn: string; bedId: string; at: number; overflow: boolean }
interface BedMatch { bed: Bed; overflow: boolean }
type NewPatient = Omit<Patient, "status" | "admitDecisionAt">;

const ADULT_AGE = 18;
const STANDARD_CLEAN_MINUTES = 30;
const TERMINAL_CLEAN_MINUTES = 75; // isolation rooms get a full terminal clean
const ICU_RESERVE_BEDS = 1; // step-ups into ICU must leave this many ICU beds free
const BOARDING_ALERT_MINUTES = 240;

// ---- Infrastructure ---------------------------------------------------------

class Clock {
  private minutes: number;

  constructor(startMinutes: number) {
    this.minutes = startMinutes;
  }

  now(): number {
    return this.minutes;
  }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    const h = Math.floor((t % 1440) / 60);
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
  private readonly counts = new Map<string, number>();

  constructor(clock: Clock) {
    this.clock = clock;
  }

  info(source: string, message: string): void { this.write("INFO", source, message); }
  warn(source: string, message: string): void { this.write("WARN", source, message); }

  count(level: string): number {
    return this.counts.get(level) ?? 0;
  }

  private write(level: string, source: string, message: string): void {
    this.counts.set(level, this.count(level) + 1);
    console.log(`${this.clock.format()} [${level.padEnd(4)}] ${source.padEnd(7)} ${message}`);
  }
}

// ---- Beds and units ---------------------------------------------------------

class Census {
  private readonly units = new Map<string, Unit>();
  private readonly beds = new Map<string, Bed>();

  addUnit(unit: Unit, bedCount: number, negativePressureBeds = 0): void {
    this.units.set(unit.code, unit);
    for (let i = 1; i <= bedCount; i++) {
      const id = `${unit.code}-${String(i).padStart(2, "0")}`;
      this.beds.set(id, {
        id,
        unitCode: unit.code,
        type: unit.bedType,
        status: "AVAILABLE",
        negativePressure: i <= negativePressureBeds,
      });
    }
  }

  unit(code: string): Unit {
    const unit = this.units.get(code);
    if (!unit) throw new Error(`Unknown unit ${code}`);
    return unit;
  }

  bed(id: string): Bed {
    const bed = this.beds.get(id);
    if (!bed) throw new Error(`Unknown bed ${id}`);
    return bed;
  }

  allUnits(): Unit[] {
    return [...this.units.values()];
  }

  bedsInUnit(unitCode: string): Bed[] {
    return [...this.beds.values()].filter((b) => b.unitCode === unitCode);
  }

  available(type: BedType): Bed[] {
    return [...this.beds.values()].filter((b) => b.type === type && b.status === "AVAILABLE");
  }

  occupiedInUnit(unitCode: string): number {
    return this.bedsInUnit(unitCode).filter((b) => b.status === "OCCUPIED").length;
  }

  /** A unit can only take patients its nurses on shift can safely cover. */
  hasStaffedCapacity(unitCode: string): boolean {
    const unit = this.unit(unitCode);
    return this.occupiedInUnit(unitCode) < unit.nursesOnShift * unit.patientsPerNurse;
  }
}

// ---- Admission queue --------------------------------------------------------

class AdmissionQueue {
  private readonly patients = new Map<string, Patient>();

  add(patient: NewPatient, at: number): Patient {
    if (this.patients.has(patient.mrn)) throw new Error(`Patient ${patient.mrn} already on the board`);
    const record: Patient = { ...patient, status: "WAITING", admitDecisionAt: at };
    this.patients.set(record.mrn, record);
    return record;
  }

  get(mrn: string): Patient {
    const patient = this.patients.get(mrn);
    if (!patient) throw new Error(`Unknown patient ${mrn}`);
    return patient;
  }

  /** Waiting patients, most acute first (acuity 1 is most urgent), then longest wait. */
  waiting(): Patient[] {
    return [...this.patients.values()]
      .filter((p) => p.status === "WAITING")
      .sort((a, b) => a.acuity - b.acuity || a.admitDecisionAt - b.admitDecisionAt);
  }

  all(): Patient[] {
    return [...this.patients.values()];
  }
}

// ---- Environmental Services (cleaning) --------------------------------------

class EvsService {
  private readonly jobs: CleaningJob[] = [];
  private readonly cleaners = new Map<string, string | undefined>(); // cleaner -> current job id
  private readonly clock: Clock;
  private readonly census: Census;
  private readonly ids: IdGenerator;
  private readonly log: EventLog;

  constructor(clock: Clock, census: Census, ids: IdGenerator, log: EventLog) {
    this.clock = clock;
    this.census = census;
    this.ids = ids;
    this.log = log;
  }

  addCleaner(name: string): void {
    this.cleaners.set(name, undefined);
  }

  request(bedId: string, terminalClean: boolean): CleaningJob {
    const bed = this.census.bed(bedId);
    bed.status = "DIRTY";
    const job: CleaningJob = { id: this.ids.next("EVS"), bedId, terminalClean, requestedAt: this.clock.now() };
    this.jobs.push(job);
    this.log.info("evs", `${job.id}: ${bedId} needs a ${terminalClean ? "terminal" : "standard"} clean`);
    return job;
  }

  /** Finish jobs that are due, then hand queued jobs to free cleaners, oldest request first. */
  tick(): void {
    const now = this.clock.now();
    for (const job of this.jobs) {
      if (job.dueAt !== undefined && job.finishedAt === undefined && job.dueAt <= now) this.finish(job);
    }

    const queued = this.jobs
      .filter((j) => j.startedAt === undefined)
      .sort((a, b) => a.requestedAt - b.requestedAt);
    for (const job of queued) {
      const cleaner = this.freeCleaner();
      if (!cleaner) break;
      this.start(job, cleaner);
    }
  }

  pending(): CleaningJob[] {
    return this.jobs.filter((j) => j.finishedAt === undefined);
  }

  private start(job: CleaningJob, cleaner: string): void {
    const now = this.clock.now();
    job.startedAt = now;
    job.cleaner = cleaner;
    job.dueAt = now + (job.terminalClean ? TERMINAL_CLEAN_MINUTES : STANDARD_CLEAN_MINUTES);
    this.cleaners.set(cleaner, job.id);
    this.census.bed(job.bedId).status = "CLEANING";
    this.log.info("evs", `${cleaner} started ${job.id} (${job.bedId}), done by ${this.clock.format(job.dueAt)}`);
  }

  private finish(job: CleaningJob): void {
    job.finishedAt = this.clock.now();
    if (job.cleaner) this.cleaners.set(job.cleaner, undefined);
    this.census.bed(job.bedId).status = "AVAILABLE";
    this.log.info("evs", `${job.bedId} is clean and available`);
  }

  private freeCleaner(): string | undefined {
    for (const [name, jobId] of this.cleaners) {
      if (jobId === undefined) return name;
    }
    return undefined;
  }
}

// ---- Bed placement ----------------------------------------------------------

class BedBoard {
  private readonly placements: Placement[] = [];
  private readonly boardingAlerts = new Set<string>();
  private readonly clock: Clock;
  private readonly census: Census;
  private readonly queue: AdmissionQueue;
  private readonly evs: EvsService;
  private readonly log: EventLog;

  constructor(clock: Clock, census: Census, queue: AdmissionQueue, evs: EvsService, log: EventLog) {
    this.clock = clock;
    this.census = census;
    this.queue = queue;
    this.evs = evs;
    this.log = log;
  }

  /** Put an existing inpatient (admitted before the board went live) straight into a bed. */
  seedInpatient(patient: NewPatient, bedId: string): void {
    const record = this.queue.add(patient, this.clock.now());
    const bed = this.census.bed(bedId);
    if (bed.status !== "AVAILABLE") throw new Error(`Cannot seed ${record.mrn} into ${bedId}: ${bed.status}`);
    this.occupy(record, bed);
  }

  /**
   * Walk the queue most-acute first and place everyone we can. A patient with
   * no suitable bed right now stays WAITING (boarding in the ED) and is
   * retried on the next cycle.
   */
  placeWaiting(): Placement[] {
    const made: Placement[] = [];
    for (const patient of this.queue.waiting()) {
      const match = this.findBed(patient);
      if (!match) {
        this.flagBoarding(patient);
        break;
      }
      made.push(this.assign(patient, match));
    }
    return made;
  }

  /**
   * Bed-matching rules agreed with nursing leadership:
   *  - Under-18s only go to PEDS, whatever service they were admitted to.
   *  - Airborne isolation needs a negative-pressure room.
   *  - ICU patients only go to ICU.
   *  - TELEMETRY may step up into ICU, but never takes the last ICU_RESERVE_BEDS.
   *  - MED_SURG may overflow into TELEMETRY.
   *  - The receiving unit must have staffed capacity.
   */
  findBed(patient: Patient): BedMatch | undefined {
    const needs: BedType = patient.age < ADULT_AGE ? "PEDS" : patient.needs;
    const options: { type: BedType; overflow: boolean }[] = [{ type: needs, overflow: false }];
    if (needs === "TELEMETRY") options.push({ type: "ICU", overflow: true });
    if (needs === "MED_SURG") options.push({ type: "TELEMETRY", overflow: true });

    for (const option of options) {
      if (option.type === "ICU" && option.overflow && this.census.available("ICU").length <= ICU_RESERVE_BEDS) {
        continue;
      }
      const candidates = this.census
        .available(option.type)
        .filter((b) => patient.isolation !== "AIRBORNE" || b.negativePressure)
        .filter((b) => this.census.hasStaffedCapacity(b.unitCode))
        // Keep negative-pressure rooms for the patients who need them.
        .sort((a, b) => Number(a.negativePressure) - Number(b.negativePressure) || a.id.localeCompare(b.id));
      if (candidates.length > 0) return { bed: candidates[0], overflow: option.overflow };
    }
    return undefined;
  }

  discharge(mrn: string): void {
    const patient = this.queue.get(mrn);
    if (patient.status !== "PLACED" || !patient.bedId) {
      throw new Error(`Cannot discharge ${mrn}: patient is ${patient.status}`);
    }
    const bed = this.census.bed(patient.bedId);
    bed.patientMrn = undefined;
    patient.status = "DISCHARGED";
    patient.dischargedAt = this.clock.now();
    this.log.info("board", `${mrn} discharged from ${bed.id}`);
    this.evs.request(bed.id, patient.isolation !== "NONE");
  }

  allPlacements(): Placement[] {
    return [...this.placements];
  }

  private assign(patient: Patient, match: BedMatch): Placement {
    this.occupy(patient, match.bed);
    const placement: Placement = { mrn: patient.mrn, bedId: match.bed.id, at: this.clock.now(), overflow: match.overflow };
    this.placements.push(placement);
    const waited = placement.at - patient.admitDecisionAt;
    this.log.info(
      "board",
      `${patient.mrn} (acuity ${patient.acuity}, ${patient.needs}) -> ${match.bed.id}` +
        `${match.overflow ? " [overflow]" : ""} after ${waited} min`,
    );
    return placement;
  }

  private occupy(patient: Patient, bed: Bed): void {
    bed.status = "OCCUPIED";
    bed.patientMrn = patient.mrn;
    patient.status = "PLACED";
    patient.bedId = bed.id;
    patient.placedAt = this.clock.now();
  }

  private flagBoarding(patient: Patient): void {
    const waited = this.clock.now() - patient.admitDecisionAt;
    if (waited >= BOARDING_ALERT_MINUTES && !this.boardingAlerts.has(patient.mrn)) {
      this.boardingAlerts.add(patient.mrn);
      this.log.warn("board", `${patient.mrn} has boarded in the ED for ${waited} min; house supervisor paged`);
    }
  }
}

// ---- Reporting --------------------------------------------------------------

class Reporter {
  private readonly clock: Clock;
  private readonly census: Census;
  private readonly queue: AdmissionQueue;
  private readonly board: BedBoard;
  private readonly log: EventLog;

  constructor(clock: Clock, census: Census, queue: AdmissionQueue, board: BedBoard, log: EventLog) {
    this.clock = clock;
    this.census = census;
    this.queue = queue;
    this.board = board;
    this.log = log;
  }

  printHuddle(): void {
    const now = this.clock.now();
    console.log(`\n================ BED HUDDLE ${this.clock.format()} ================`);

    for (const unit of this.census.allUnits()) {
      const beds = this.census.bedsInUnit(unit.code);
      const cap = unit.nursesOnShift * unit.patientsPerNurse;
      const free = beds.filter((b) => b.status === "AVAILABLE").length;
      console.log(`\n${unit.name} (${unit.code}): ${free} available, staffed for ${cap}`);
      for (const bed of beds) {
        const who = bed.patientMrn ? ` ${bed.patientMrn}` : "";
        console.log(`  ${bed.id.padEnd(8)} ${bed.status.padEnd(10)}${bed.negativePressure ? " [NP]" : "     "}${who}`);
      }
    }

    console.log("\nED boarders (waiting for a bed):");
    const waiting = this.queue.waiting();
    if (waiting.length === 0) console.log("  none");
    for (const p of waiting) {
      console.log(
        `  ${p.mrn}  acuity ${p.acuity}  ${p.needs.padEnd(9)} ${p.isolation.padEnd(8)} waiting ${now - p.admitDecisionAt} min`,
      );
    }

    const placedFromEd = this.board.allPlacements();
    const waits = placedFromEd.map((pl) => pl.at - this.queue.get(pl.mrn).admitDecisionAt);
    const avg = waits.length === 0 ? 0 : Math.round(waits.reduce((s, w) => s + w, 0) / waits.length);
    console.log(`\nPlaced from ED: ${placedFromEd.length}   avg wait ${avg} min   longest ${Math.max(0, ...waits)} min`);
    console.log(`Warnings: ${this.log.count("WARN")}`);
    console.log("====================================================\n");
  }
}

// ---- Facade -----------------------------------------------------------------

class Hospital {
  readonly clock = new Clock(7 * 60);
  readonly ids = new IdGenerator();
  readonly log: EventLog;
  readonly census = new Census();
  readonly queue = new AdmissionQueue();
  readonly evs: EvsService;
  readonly board: BedBoard;
  readonly reporter: Reporter;

  constructor() {
    this.log = new EventLog(this.clock);
    this.evs = new EvsService(this.clock, this.census, this.ids, this.log);
    this.board = new BedBoard(this.clock, this.census, this.queue, this.evs, this.log);
    this.reporter = new Reporter(this.clock, this.census, this.queue, this.board, this.log);
  }

  decideToAdmit(patient: NewPatient): Patient {
    const record = this.queue.add(patient, this.clock.now());
    this.log.info("ed", `Admit decision: ${record.mrn} (${record.name}, ${record.age}y) acuity ${record.acuity} -> ${record.needs}`);
    return record;
  }

  /** Advance the hospital in fixed steps; each step cleaners work and the board is re-run. */
  runFor(minutes: number, step = 15): void {
    for (let elapsed = 0; elapsed < minutes; elapsed += step) {
      this.clock.advance(step);
      this.evs.tick();
      this.board.placeWaiting();
    }
  }
}

// ---- Simulation -------------------------------------------------------------

function runSimulation(): Hospital {
  const h = new Hospital();
  h.census.addUnit({ code: "ICU", name: "Intensive Care", bedType: "ICU", nursesOnShift: 2, patientsPerNurse: 2 }, 4);
  h.census.addUnit({ code: "4W", name: "4 West Telemetry", bedType: "TELEMETRY", nursesOnShift: 2, patientsPerNurse: 3 }, 6);
  h.census.addUnit({ code: "5E", name: "5 East Med-Surg", bedType: "MED_SURG", nursesOnShift: 2, patientsPerNurse: 4 }, 8, 2);
  h.census.addUnit({ code: "PEDS", name: "Paediatrics", bedType: "PEDS", nursesOnShift: 1, patientsPerNurse: 2 }, 3);
  h.evs.addCleaner("Rosa");
  h.evs.addCleaner("Dev");

  // Overnight census: ICU is full.
  const seed = (mrn: string, name: string, age: number, needs: BedType, bedId: string, isolation: Isolation = "NONE") =>
    h.board.seedInpatient({ mrn, name, age, acuity: 3, needs, isolation }, bedId);
  seed("I-0001", "Harold Finch", 71, "ICU", "ICU-01");
  seed("I-0002", "Maria Lopez", 58, "ICU", "ICU-02", "CONTACT");
  seed("I-0003", "Ken Watanabe", 66, "ICU", "ICU-03");
  seed("I-0004", "Ada Obi", 49, "ICU", "ICU-04");
  seed("I-0005", "Tom Reyes", 62, "TELEMETRY", "4W-01");
  seed("I-0006", "Lena Fischer", 80, "TELEMETRY", "4W-02");
  seed("I-0007", "Sam Patel", 55, "TELEMETRY", "4W-03");
  seed("I-0008", "Grace Kim", 77, "TELEMETRY", "4W-04");
  seed("I-0009", "Omar Haddad", 45, "TELEMETRY", "4W-05");
  seed("I-0010", "Joy Mensah", 38, "MED_SURG", "5E-03");
  seed("I-0011", "Paul Novak", 69, "MED_SURG", "5E-04");
  seed("I-0012", "Ines Duarte", 52, "MED_SURG", "5E-05");
  seed("I-0013", "Leo Brandt", 7, "PEDS", "PEDS-01");

  h.runFor(10, 5);
  h.decideToAdmit({ mrn: "P-1001", name: "Nina Ward", age: 64, acuity: 4, needs: "MED_SURG", isolation: "NONE" });
  h.runFor(10, 5);
  h.decideToAdmit({ mrn: "P-1002", name: "Victor Hale", age: 73, acuity: 1, needs: "ICU", isolation: "NONE" });
  h.runFor(20, 5);
  h.decideToAdmit({ mrn: "P-1003", name: "Chloe Martin", age: 41, acuity: 3, needs: "MED_SURG", isolation: "NONE" });
  h.runFor(30);
  h.decideToAdmit({ mrn: "P-1004", name: "Mia Okafor", age: 9, acuity: 3, needs: "MED_SURG", isolation: "NONE" });
  h.runFor(30);
  h.decideToAdmit({ mrn: "P-1005", name: "Arjun Rao", age: 59, acuity: 2, needs: "TELEMETRY", isolation: "NONE" });
  h.runFor(30);
  h.decideToAdmit({ mrn: "P-1006", name: "Yusuf Demir", age: 34, acuity: 3, needs: "MED_SURG", isolation: "AIRBORNE" });
  h.runFor(30);
  h.board.discharge("I-0011");
  h.runFor(90);
  h.decideToAdmit({ mrn: "P-1007", name: "Beth Carter", age: 18, acuity: 4, needs: "MED_SURG", isolation: "CONTACT" });
  h.runFor(120);
  h.reporter.printHuddle(); // midday huddle

  // Early afternoon: a ventilated patient is stepped down and leaves ICU.
  h.board.discharge("I-0002");
  h.runFor(120);

  h.reporter.printHuddle();
  return h;
}

runSimulation();
