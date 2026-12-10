// =============================================================================
// Relief Depot Operations System
// -----------------------------------------------------------------------------
// Coordinates the flow of emergency supplies from a central relief depot to
// shelters across the affected region.
//
//   1. Shelters submit SupplyRequests (one or more lines of SKU + quantity).
//   2. The Allocator reserves depot inventory against each request line,
//      most urgent requests first.
//   3. The PickPlanner turns reservations into PickTasks for depot staff.
//   4. When every pick for a request is finished, the request is STAGED.
//   5. The DispatchManager groups staged requests by zone and loads trucks.
//   6. Drivers confirm delivery; requests are closed out and trucks return.
//
// Run:  node relief-depot.ts                               (Node 23.6+)
//       node --experimental-strip-types relief-depot.ts    (Node 22.6+)
// =============================================================================

// ---- Domain types -----------------------------------------------------------

type Priority = "CRITICAL" | "HIGH" | "NORMAL" | "LOW";

type RequestStatus =
  | "SUBMITTED"
  | "UNFULFILLABLE"
  | "PICKING"
  | "STAGED"
  | "DISPATCHED"
  | "DELIVERED"
  | "DELIVERY_EXCEPTION"
  | "CANCELLED";

type PickTaskStatus = "OPEN" | "IN_PROGRESS" | "DONE" | "SHORT" | "CANCELLED";
type TruckStatus = "AVAILABLE" | "EN_ROUTE" | "RETURNING";
type ShipmentStatus = "EN_ROUTE" | "DELIVERED";
type SkuCategory = "WATER" | "FOOD" | "MEDICAL" | "SHELTER" | "HYGIENE";

interface Sku {
  code: string;
  name: string;
  category: SkuCategory;
  unitWeightKg: number;
}

interface InventoryRecord {
  skuCode: string;
  location: string;
  onHand: number;
  reserved: number;
}

interface RequestLine {
  lineId: string;
  skuCode: string;
  requestedQty: number;
  allocatedQty: number;
  pickedQty: number;
  deliveredQty: number;
}

interface SupplyRequest {
  id: string;
  shelterId: string;
  priority: Priority;
  status: RequestStatus;
  lines: RequestLine[];
  createdAt: number;
  updatedAt: number;
  notes: string[];
}

interface Shelter {
  id: string;
  name: string;
  zone: string;
  occupancy: number;
}

interface PickTask {
  id: string;
  requestId: string;
  lineId: string;
  skuCode: string;
  location: string;
  qty: number;
  pickedQty: number;
  status: PickTaskStatus;
  assignee?: string;
}

interface Truck {
  id: string;
  capacityKg: number;
  status: TruckStatus;
  availableAt: number;
  currentShipmentId?: string;
}

interface Shipment {
  id: string;
  truckId: string;
  zone: string;
  requestIds: string[];
  totalWeightKg: number;
  status: ShipmentStatus;
  departedAt: number;
  deliveredAt?: number;
}

interface Reservation { skuCode: string; location: string; qty: number }
interface LineReservation { lineId: string; reservation: Reservation }
interface DeliveryShortage { requestId: string; lineId: string; missingQty: number }
interface RequestItem { skuCode: string; qty: number }

const PRIORITY_RANK: Record<Priority, number> = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

// One-way driving time from the depot to each zone, in minutes.
const ZONE_TRAVEL_MINUTES: Record<string, number> = { NORTH: 45, EAST: 30, SOUTH: 60, WEST: 25 };
const DEFAULT_TRAVEL_MINUTES = 60;

function byUrgency(a: SupplyRequest, b: SupplyRequest): number {
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.createdAt - b.createdAt;
}

function roundKg(kg: number): number {
  return Math.round(kg * 10) / 10;
}

// ---- Infrastructure ---------------------------------------------------------

class SimClock {
  private minutes = 0;

  now(): number {
    return this.minutes;
  }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    const h = Math.floor(t / 60);
    const m = t % 60;
    return `T+${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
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

type LogLevel = "INFO" | "WARN" | "ERROR";
interface LogEntry { at: number; level: LogLevel; source: string; message: string }

class EventLog {
  private readonly clock: SimClock;
  private readonly entries: LogEntry[] = [];
  private readonly echo: boolean;

  constructor(clock: SimClock, echo = true) {
    this.clock = clock;
    this.echo = echo;
  }

  info(source: string, message: string): void { this.write("INFO", source, message); }
  warn(source: string, message: string): void { this.write("WARN", source, message); }
  error(source: string, message: string): void { this.write("ERROR", source, message); }

  count(level: LogLevel): number {
    return this.entries.filter((e) => e.level === level).length;
  }

  private write(level: LogLevel, source: string, message: string): void {
    const entry: LogEntry = { at: this.clock.now(), level, source, message };
    this.entries.push(entry);
    if (this.echo) {
      console.log(`${this.clock.format(entry.at)} [${level.padEnd(5)}] ${source.padEnd(10)} ${message}`);
    }
  }
}

// ---- Reference data ---------------------------------------------------------

class Catalog {
  private readonly skus = new Map<string, Sku>();

  add(sku: Sku): void {
    if (this.skus.has(sku.code)) throw new Error(`Duplicate SKU ${sku.code}`);
    this.skus.set(sku.code, sku);
  }

  has(code: string): boolean {
    return this.skus.has(code);
  }

  get(code: string): Sku {
    const sku = this.skus.get(code);
    if (!sku) throw new Error(`Unknown SKU ${code}`);
    return sku;
  }

  weightOf(code: string, qty: number): number {
    return roundKg(this.get(code).unitWeightKg * qty);
  }
}

class ShelterRegistry {
  private readonly shelters = new Map<string, Shelter>();

  add(shelter: Shelter): void {
    if (!(shelter.zone in ZONE_TRAVEL_MINUTES)) {
      throw new Error(`Shelter ${shelter.id} is in unknown zone ${shelter.zone}`);
    }
    this.shelters.set(shelter.id, shelter);
  }

  get(id: string): Shelter {
    const shelter = this.shelters.get(id);
    if (!shelter) throw new Error(`Unknown shelter ${id}`);
    return shelter;
  }
}

/** Shared services every component needs. */
interface DepotContext {
  clock: SimClock;
  ids: IdGenerator;
  log: EventLog;
  catalog: Catalog;
  shelters: ShelterRegistry;
}

// ---- Inventory --------------------------------------------------------------

class InventoryService {
  private readonly records: InventoryRecord[] = [];
  private readonly ctx: DepotContext;

  constructor(ctx: DepotContext) {
    this.ctx = ctx;
  }

  receive(skuCode: string, location: string, qty: number): void {
    if (qty <= 0) throw new Error("Received quantity must be positive");
    const existing = this.find(skuCode, location);
    if (existing) {
      existing.onHand += qty;
    } else {
      this.records.push({ skuCode, location, onHand: qty, reserved: 0 });
    }
    this.ctx.log.info("inventory", `Received ${qty} x ${skuCode} into ${location}`);
  }

  available(skuCode: string): number {
    return this.recordsFor(skuCode).reduce((sum, r) => sum + (r.onHand - r.reserved), 0);
  }

  /**
   * Reserve up to `qty` units of a SKU, drawing from the locations with the
   * most free stock first so picks are consolidated. Returns the reservations
   * actually made, which may total less than `qty` if stock is short.
   */
  reserve(skuCode: string, qty: number): Reservation[] {
    const made: Reservation[] = [];
    let remaining = qty;
    const candidates = this.recordsFor(skuCode)
      .filter((r) => r.onHand - r.reserved > 0)
      .sort((a, b) => b.onHand - b.reserved - (a.onHand - a.reserved));

    for (const record of candidates) {
      if (remaining === 0) break;
      const take = Math.min(remaining, record.onHand - record.reserved);
      record.reserved += take;
      remaining -= take;
      made.push({ skuCode, location: record.location, qty: take });
    }
    return made;
  }

  /** Give reserved units back to the free pool (the reservation is no longer needed). */
  release(skuCode: string, location: string, qty: number): void {
    const record = this.mustFind(skuCode, location);
    if (qty > record.reserved) {
      throw new Error(`Cannot release ${qty} x ${skuCode} at ${location}: only ${record.reserved} reserved`);
    }
    record.reserved -= qty;
  }

  /**
   * Physically remove picked stock from a location. The units were already
   * reserved, so onHand and reserved go down together.
   */
  consume(skuCode: string, location: string, qty: number): void {
    const record = this.mustFind(skuCode, location);
    if (qty > record.reserved) {
      throw new Error(`Cannot consume ${qty} x ${skuCode} at ${location}: only ${record.reserved} reserved`);
    }
    record.onHand -= qty;
    record.reserved -= qty;
  }

  /**
   * Reserved stock turned out not to exist (damaged, missing from the bin).
   * It is removed from the books rather than released, otherwise the
   * allocator would keep promising units nobody can find.
   */
  writeOff(skuCode: string, location: string, qty: number, reason: string): void {
    const record = this.mustFind(skuCode, location);
    const amount = Math.min(qty, record.reserved);
    record.onHand -= amount;
    record.reserved -= amount;
    this.ctx.log.warn("inventory", `Wrote off ${amount} x ${skuCode} at ${location} (${reason})`);
  }

  snapshot(): InventoryRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  private recordsFor(skuCode: string): InventoryRecord[] {
    return this.records.filter((r) => r.skuCode === skuCode);
  }

  private find(skuCode: string, location: string): InventoryRecord | undefined {
    return this.records.find((r) => r.skuCode === skuCode && r.location === location);
  }

  private mustFind(skuCode: string, location: string): InventoryRecord {
    const record = this.find(skuCode, location);
    if (!record) throw new Error(`No inventory record for ${skuCode} at ${location}`);
    return record;
  }
}

// ---- Requests ---------------------------------------------------------------

class RequestStore {
  private readonly requests = new Map<string, SupplyRequest>();
  private readonly ctx: DepotContext;

  constructor(ctx: DepotContext) {
    this.ctx = ctx;
  }

  create(shelterId: string, priority: Priority, items: RequestItem[]): SupplyRequest {
    const id = this.ctx.ids.next("REQ");
    const now = this.ctx.clock.now();
    const request: SupplyRequest = {
      id,
      shelterId,
      priority,
      status: "SUBMITTED",
      lines: items.map((item, i) => ({
        lineId: `${id}/${i + 1}`,
        skuCode: item.skuCode,
        requestedQty: item.qty,
        allocatedQty: 0,
        pickedQty: 0,
        deliveredQty: 0,
      })),
      createdAt: now,
      updatedAt: now,
      notes: [],
    };
    this.requests.set(id, request);
    return request;
  }

  get(id: string): SupplyRequest {
    const request = this.requests.get(id);
    if (!request) throw new Error(`Unknown request ${id}`);
    return request;
  }

  /**
   * Apply a partial update. Requests are stored as immutable snapshots so a
   * caller holding an older copy (e.g. the reporter mid-render) never sees a
   * half-applied change. The new snapshot is returned.
   */
  update(id: string, patch: Partial<Omit<SupplyRequest, "id" | "createdAt">>): SupplyRequest {
    const existing = this.get(id);
    const updated: SupplyRequest = { ...existing, ...patch, updatedAt: this.ctx.clock.now() };
    this.requests.set(id, updated);
    return updated;
  }

  updateLine(id: string, lineId: string, patch: Partial<Omit<RequestLine, "lineId" | "skuCode">>): SupplyRequest {
    const existing = this.get(id);
    if (!existing.lines.some((l) => l.lineId === lineId)) {
      throw new Error(`Request ${id} has no line ${lineId}`);
    }
    const lines = existing.lines.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l));
    return this.update(id, { lines });
  }

  addNote(id: string, note: string): SupplyRequest {
    const existing = this.get(id);
    return this.update(id, { notes: [...existing.notes, `${this.ctx.clock.format()} ${note}`] });
  }

  withStatus(...statuses: RequestStatus[]): SupplyRequest[] {
    return [...this.requests.values()].filter((r) => statuses.includes(r.status));
  }

  all(): SupplyRequest[] {
    return [...this.requests.values()];
  }
}

// ---- Picking ----------------------------------------------------------------

class PickPlanner {
  private readonly tasks = new Map<string, PickTask>();
  private readonly ctx: DepotContext;
  private readonly requests: RequestStore;
  private readonly inventory: InventoryService;

  constructor(ctx: DepotContext, requests: RequestStore, inventory: InventoryService) {
    this.ctx = ctx;
    this.requests = requests;
    this.inventory = inventory;
  }

  createTasks(requestId: string, reservations: LineReservation[]): PickTask[] {
    const created = reservations.map(({ lineId, reservation }) => {
      const task: PickTask = {
        id: this.ctx.ids.next("PICK"),
        requestId,
        lineId,
        skuCode: reservation.skuCode,
        location: reservation.location,
        qty: reservation.qty,
        pickedQty: 0,
        status: "OPEN",
      };
      this.tasks.set(task.id, task);
      return task;
    });
    this.requests.update(requestId, { status: "PICKING" });
    this.ctx.log.info("picking", `${requestId}: created ${created.length} pick task(s)`);
    return created;
  }

  cancelTasks(requestId: string) {
    const tasks = this.tasksFor(requestId);
    for (const task of tasks) {
      switch (task.status) {
        case 'OPEN':
          this.inventory.release(task.skuCode, task.location, task.qty);
          break;
        case 'DONE': case 'SHORT':
          if (task.pickedQty > 0) this.inventory.receive(task.skuCode, task.location, task.pickedQty);
          break;
        case 'IN_PROGRESS':
          console.log(`Task ${task.id} is in progress, it will be cancelled when the picker finishes.`);
          continue;
        default:
          console.log(`Task ${task.id} cancelled.`)
      }
      this.tasks.set(task.id, { ...task, status: 'CANCELLED' });
    }
  }

  /**
   * Hand the oldest open task to a picker. The allocator creates tasks in
   * urgency order, so creation order is good enough as a work queue.
   */
  assignNext(picker: string): PickTask | undefined {
    const next = [...this.tasks.values()].find((t) => t.status === "OPEN");
    if (!next) return undefined;
    next.status = "IN_PROGRESS";
    next.assignee = picker;
    return next;
  }

  /**
   * Record the outcome of a pick. If the picker could not find the full
   * quantity the task is closed as SHORT and the missing units are written off.
   */
  completeTask(taskId: string, pickedQty: number): void {
    const task = this.mustGet(taskId);
    if (task.status !== "IN_PROGRESS") {
      throw new Error(`Task ${taskId} is ${task.status}, expected IN_PROGRESS`);
    }
    if (pickedQty < 0 || pickedQty > task.qty) {
      throw new Error(`Invalid picked quantity ${pickedQty} for ${taskId} (expected 0-${task.qty})`);
    }
    if (this.requests.get(task.requestId).status === 'CANCELLED') {
      task.status = 'CANCELLED';
      this.inventory.release(task.skuCode, task.location, task.qty);
      return;
    }
    task.pickedQty = pickedQty;
    if (pickedQty > 0) this.inventory.consume(task.skuCode, task.location, pickedQty);

    const shortfall = task.qty - pickedQty;
    if (shortfall > 0) {
      task.status = "SHORT";
      this.inventory.writeOff(task.skuCode, task.location, shortfall, `short pick on ${task.id}`);
      this.ctx.log.warn("picking", `${task.id}: short by ${shortfall} x ${task.skuCode} at ${task.location}`);
    } else {
      task.status = "DONE";
    }

    const line = this.requests.get(task.requestId).lines.find((l) => l.lineId === task.lineId);
    if (!line) throw new Error(`Task ${task.id} refers to missing line ${task.lineId}`);
    this.requests.updateLine(task.requestId, task.lineId, {
      pickedQty: line.pickedQty + pickedQty,
      allocatedQty: line.allocatedQty - shortfall,
    });

    if (this.isPickingComplete(task.requestId)) {
      const picked = this.requests.get(task.requestId).lines.reduce((sum, l) => sum + l.pickedQty, 0);
      const status: RequestStatus = picked > 0 ? "STAGED" : "UNFULFILLABLE";
      this.requests.update(task.requestId, { status });
      this.ctx.log.info("picking", `${task.requestId}: all picks complete -> ${status}`);
    }
  }

  tasksFor(requestId: string): PickTask[] {
    return [...this.tasks.values()].filter((t) => t.requestId === requestId);
  }

  private isPickingComplete(requestId: string): boolean {
    return this.tasksFor(requestId).every((t) => t.status === "DONE" || t.status === "SHORT");
  }

  private mustGet(taskId: string): PickTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown pick task ${taskId}`);
    return task;
  }
}

// ---- Allocation -------------------------------------------------------------

class Allocator {
  private readonly ctx: DepotContext;
  private readonly requests: RequestStore;
  private readonly inventory: InventoryService;
  private readonly planner: PickPlanner;

  constructor(ctx: DepotContext, requests: RequestStore, inventory: InventoryService, planner: PickPlanner) {
    this.ctx = ctx;
    this.requests = requests;
    this.inventory = inventory;
    this.planner = planner;
  }

  /** Allocate stock to every SUBMITTED request, most urgent first. */
  run(): void {
    const queue = this.requests.withStatus("SUBMITTED").sort(byUrgency);
    for (const request of queue) this.allocate(request.id);
  }

  private allocate(requestId: string): void {
    let request = this.requests.get(requestId);
    const reservations: LineReservation[] = [];

    for (const line of request.lines) {
      const outstanding = line.requestedQty - line.allocatedQty;
      if (outstanding <= 0) continue;

      const made = this.inventory.reserve(line.skuCode, outstanding);
      const reservedQty = made.reduce((sum, r) => sum + r.qty, 0);
      request = this.requests.updateLine(requestId, line.lineId, {
        allocatedQty: line.allocatedQty + reservedQty,
      });
      for (const reservation of made) reservations.push({ lineId: line.lineId, reservation });

      if (reservedQty < outstanding) {
        this.ctx.log.warn("allocator", `${requestId}: only ${reservedQty}/${outstanding} x ${line.skuCode} available`);
      }
    }

    const requested = request.lines.reduce((sum, l) => sum + l.requestedQty, 0);
    const allocated = request.lines.reduce((sum, l) => sum + l.allocatedQty, 0);
    this.ctx.log.info("allocator", `${requestId} (${request.priority}): allocated ${allocated}/${requested} units`);

    if (reservations.length === 0) {
      this.requests.update(requestId, { status: "UNFULFILLABLE" });
      this.requests.addNote(requestId, "No stock available for any line");
      return;
    }
    if (allocated < requested) {
      this.requests.addNote(requestId, `Partially allocated: ${allocated} of ${requested} units`);
    }
    this.planner.createTasks(requestId, reservations);
  }

  /**
   * @deprecated First-fit allocation used before the priority queue was
   * introduced. Kept for comparison while ops validate the new behaviour.
   * Not called anywhere.
   */
  allocateFirstFit(requestIds: string[]): number {
    let fullyAllocated = 0;
    for (let i = 1; i < requestIds.length; i++) {
      const request = this.requests.get(requestIds[i]);
      const fits = request.lines.every((l) => this.inventory.available(l.skuCode) > l.requestedQty);
      if (fits) fullyAllocated++;
    }
    return fullyAllocated;
  }
}

// ---- Dispatch ---------------------------------------------------------------

class DispatchManager {
  private readonly trucks = new Map<string, Truck>();
  private readonly shipments = new Map<string, Shipment>();
  private readonly ctx: DepotContext;
  private readonly requests: RequestStore;

  constructor(ctx: DepotContext, requests: RequestStore) {
    this.ctx = ctx;
    this.requests = requests;
  }

  addTruck(id: string, capacityKg: number): void {
    this.trucks.set(id, { id, capacityKg, status: "AVAILABLE", availableAt: 0 });
  }

  /** Bring back any trucks whose return trip has finished. */
  tick(): void {
    const now = this.ctx.clock.now();
    for (const truck of this.trucks.values()) {
      if (truck.status === "RETURNING" && truck.availableAt <= now) {
        truck.status = "AVAILABLE";
        this.ctx.log.info("dispatch", `${truck.id} back at depot`);
      }
    }
  }

  /**
   * Load staged requests onto available trucks. Requests are grouped by
   * destination zone so a truck only drives to one zone per trip, then packed
   * greedily (most urgent first) up to the truck's weight capacity.
   */
  planLoads(): Shipment[] {
    this.tick();
    const created: Shipment[] = [];

    const byZone = new Map<string, SupplyRequest[]>();
    for (const request of this.requests.withStatus("STAGED")) {
      const zone = this.ctx.shelters.get(request.shelterId).zone;
      const bucket = byZone.get(zone) ?? [];
      bucket.push(request);
      byZone.set(zone, bucket);
    }

    for (const [zone, staged] of byZone) {
      staged.sort(byUrgency);

      while (staged.length > 0) {
        const truck = this.nextAvailableTruck();
        if (!truck) {
          this.ctx.log.warn("dispatch", `No trucks available for ${staged.length} staged request(s) to ${zone}`);
          break;
        }

        // TODO(ops): greedy packing can leave capacity unused; revisit if trucks become the bottleneck.
        const load: SupplyRequest[] = [];
        let weight = 0;
        for (const request of [...staged]) {
          const w = this.pickedWeight(request);
          if (weight + w > truck.capacityKg) continue;
          load.push(request);
          weight = roundKg(weight + w);
          staged.splice(staged.indexOf(request), 1);
        }

        if (load.length === 0) {
          // nextAvailableTruck returns the largest free truck, so nothing free right now can take it.
          const heaviest = staged.shift()!;
          this.ctx.log.warn(
            "dispatch",
            `${heaviest.id} (${this.pickedWeight(heaviest)}kg) too heavy for ${truck.id}; waiting for a larger truck`,
          );
          continue;
        }

        created.push(this.dispatch(truck, zone, load, weight));
      }
    }
    return created;
  }

  /**
   * Driver confirms the drop-off. Anything the shelter did not receive
   * (damaged in transit, missing from the load) is reported as a shortage.
   * A request is closed out as DELIVERED only if everything that was picked
   * for it arrived; otherwise it is flagged for reconciliation.
   */
  confirmDelivery(shipmentId: string, shortages: DeliveryShortage[] = []): void {
    const shipment = this.mustGetShipment(shipmentId);
    if (shipment.status !== "EN_ROUTE") throw new Error(`${shipmentId} is not en route`);
    const now = this.ctx.clock.now();

    for (const requestId of shipment.requestIds) {
      const request = this.requests.get(requestId);
      for (const line of request.lines) {
        const missing = shortages
          .filter((s) => s.requestId === requestId && s.lineId === line.lineId)
          .reduce((sum, s) => sum + s.missingQty, 0);
        this.requests.updateLine(requestId, line.lineId, {
          deliveredQty: Math.max(0, line.pickedQty - missing),
        });
      }
      if (this.isFullyDelivered(this.requests.get(requestId))) {
        this.requests.update(requestId, { status: "DELIVERED" });
      } else {
        this.requests.update(requestId, { status: "DELIVERY_EXCEPTION" });
        this.requests.addNote(requestId, `Delivery on ${shipmentId} incomplete, flagged for reconciliation`);
      }
    }

    shipment.status = "DELIVERED";
    shipment.deliveredAt = now;

    const truck = this.mustGetTruck(shipment.truckId);
    truck.status = "RETURNING";
    truck.currentShipmentId = undefined;
    truck.availableAt = now + (ZONE_TRAVEL_MINUTES[shipment.zone] ?? DEFAULT_TRAVEL_MINUTES);
    this.ctx.log.info("dispatch", `${shipmentId} delivered in ${shipment.zone}; ${truck.id} returning`);
  }

  /** Weight of what was actually picked for a request (not what was asked for). */
  pickedWeight(request: SupplyRequest): number {
    return roundKg(request.lines.reduce((sum, l) => sum + this.ctx.catalog.weightOf(l.skuCode, l.pickedQty), 0));
  }

  private dispatch(truck: Truck, zone: string, load: SupplyRequest[], weight: number): Shipment {
    const shipment: Shipment = {
      id: this.ctx.ids.next("SHIP"),
      truckId: truck.id,
      zone,
      requestIds: load.map((r) => r.id),
      totalWeightKg: weight,
      status: "EN_ROUTE",
      departedAt: this.ctx.clock.now(),
    };
    this.shipments.set(shipment.id, shipment);
    truck.status = "EN_ROUTE";
    truck.currentShipmentId = shipment.id;

    for (const request of load) {
      this.requests.update(request.id, { status: "DISPATCHED" });
      this.requests.addNote(request.id, `Dispatched on ${shipment.id} (${truck.id})`);
    }
    this.ctx.log.info("dispatch", `${shipment.id}: ${truck.id} -> ${zone} with ${load.length} request(s), ${weight}kg`);
    return shipment;
  }

  private isFullyDelivered(request: SupplyRequest): boolean {
    return request.lines.every((l) => l.deliveredQty >= l.pickedQty);
  }

  private nextAvailableTruck(): Truck | undefined {
    return [...this.trucks.values()]
      .filter((t) => t.status === "AVAILABLE")
      .sort((a, b) => b.capacityKg - a.capacityKg)[0];
  }

  private mustGetShipment(id: string): Shipment {
    const shipment = this.shipments.get(id);
    if (!shipment) throw new Error(`Unknown shipment ${id}`);
    return shipment;
  }

  private mustGetTruck(id: string): Truck {
    const truck = this.trucks.get(id);
    if (!truck) throw new Error(`Unknown truck ${id}`);
    return truck;
  }
}

// ---- Reporting --------------------------------------------------------------

class Reporter {
  private readonly ctx: DepotContext;
  private readonly requests: RequestStore;
  private readonly inventory: InventoryService;

  constructor(ctx: DepotContext, requests: RequestStore, inventory: InventoryService) {
    this.ctx = ctx;
    this.requests = requests;
    this.inventory = inventory;
  }

  printSummary(): void {
    const all = this.requests.all();
    const total = (r: SupplyRequest, f: (l: RequestLine) => number) => r.lines.reduce((s, l) => s + f(l), 0);
    const num = (n: number, width: number) => String(n).padStart(width);
    console.log("\n================ DEPOT SUMMARY ================");

    const counts = new Map<RequestStatus, number>();
    for (const r of all) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
    console.log("Requests by status:");
    for (const [status, n] of counts) console.log(`  ${status.padEnd(20)} ${n}`);

    console.log("\nRequests:");
    console.log("  ID       Shelter                      Priority  Status               Req  Alloc  Pick  Deliv");
    for (const r of all) {
      const shelter = this.ctx.shelters.get(r.shelterId);
      console.log(
        `  ${r.id}  ${shelter.name.padEnd(28)} ${r.priority.padEnd(9)} ${r.status.padEnd(20)} ` +
          `${num(total(r, (l) => l.requestedQty), 4)} ${num(total(r, (l) => l.allocatedQty), 6)} ` +
          `${num(total(r, (l) => l.pickedQty), 5)} ${num(total(r, (l) => l.deliveredQty), 6)}`,
      );
    }

    const requested = all.reduce((s, r) => s + total(r, (l) => l.requestedQty), 0);
    const delivered = all.reduce((s, r) => s + total(r, (l) => l.deliveredQty), 0);
    const fillRate = requested === 0 ? 0 : Math.round((delivered / requested) * 1000) / 10;
    console.log(`\nUnit fill rate: ${delivered}/${requested} (${fillRate}%)`);

    console.log("\nRemaining stock:");
    for (const rec of this.inventory.snapshot()) {
      console.log(`  ${rec.skuCode.padEnd(8)} @ ${rec.location.padEnd(7)} on hand ${num(rec.onHand, 4)}  reserved ${rec.reserved}`);
    }

    console.log(`\nWarnings: ${this.ctx.log.count("WARN")}   Errors: ${this.ctx.log.count("ERROR")}`);
    console.log("===============================================\n");
  }
}

// ---- Facade -----------------------------------------------------------------

class DepotOperations {
  readonly ctx: DepotContext;
  readonly inventory: InventoryService;
  readonly requests: RequestStore;
  readonly planner: PickPlanner;
  readonly allocator: Allocator;
  readonly dispatch: DispatchManager;
  readonly reporter: Reporter;

  constructor(echoLog = true) {
    const clock = new SimClock();
    this.ctx = {
      clock,
      ids: new IdGenerator(),
      log: new EventLog(clock, echoLog),
      catalog: new Catalog(),
      shelters: new ShelterRegistry(),
    };
    this.inventory = new InventoryService(this.ctx);
    this.requests = new RequestStore(this.ctx);
    this.planner = new PickPlanner(this.ctx, this.requests, this.inventory);
    this.allocator = new Allocator(this.ctx, this.requests, this.inventory, this.planner);
    this.dispatch = new DispatchManager(this.ctx, this.requests);
    this.reporter = new Reporter(this.ctx, this.requests, this.inventory);
  }

  submitRequest(shelterId: string, priority: Priority, items: RequestItem[]): SupplyRequest {
    const shelter = this.ctx.shelters.get(shelterId);
    if (items.length === 0) throw new Error("A request needs at least one line");
    for (const item of items) {
      if (!this.ctx.catalog.has(item.skuCode)) throw new Error(`Unknown SKU ${item.skuCode}`);
      if (!Number.isInteger(item.qty) || item.qty <= 0) throw new Error(`Invalid quantity for ${item.skuCode}`);
    }
    const request = this.requests.create(shelterId, priority, items);
    this.ctx.log.info("requests", `${request.id} submitted by ${shelter.name} (${priority}, ${items.length} line(s))`);
    return request;
  }

  cancelRequest(requestId: string) {
    const request = this.requests.get(requestId);
    switch (request.status) {
      case 'STAGED': case 'PICKING': case 'SUBMITTED': case 'UNFULFILLABLE': {
        console.log(`Cancelling request ${requestId}`);
        this.planner.cancelTasks(requestId);
        this.requests.update(requestId, { status: 'CANCELLED' });
        console.log(`Request ${requestId} has been cancelled.`);
        break;
      }
      default:
        console.log(`Request ${requestId} cannot be cancelled as it has status ${request.status}`);
    }
  }

  /**
   * Simulate depot staff working through the pick queue. `missingStock` maps
   * "SKU@LOCATION" to the number of units physically missing from that bin
   * even though the system thinks they are there.
   */
  runPickers(pickers: string[], missingStock: Map<string, number> = new Map()): void {
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const picker of pickers) {
        const task = this.planner.assignNext(picker);
        if (!task) continue;
        progressed = true;

        const key = `${task.skuCode}@${task.location}`;
        const missing = missingStock.get(key) ?? 0;
        const picked = Math.max(0, task.qty - missing);
        missingStock.set(key, missing - (task.qty - picked));

        this.ctx.clock.advance(5);
        this.planner.completeTask(task.id, picked);
      }
    }
  }
}

// ---- Simulation -------------------------------------------------------------

function shipmentTo(shipments: Shipment[], zone: string): Shipment {
  const shipment = shipments.find((s) => s.zone === zone);
  if (!shipment) throw new Error(`Expected a shipment to ${zone}`);
  return shipment;
}

function runSimulation(): DepotOperations {
  const ops = new DepotOperations();
  const { clock, catalog, shelters } = ops.ctx;

  catalog.add({ code: "WTR-5L", name: "Bottled water 5L", category: "WATER", unitWeightKg: 5 });
  catalog.add({ code: "MRE-12", name: "Ration pack (12)", category: "FOOD", unitWeightKg: 8 });
  catalog.add({ code: "MED-KIT", name: "First aid kit", category: "MEDICAL", unitWeightKg: 2 });
  catalog.add({ code: "INSULIN", name: "Insulin cold pack", category: "MEDICAL", unitWeightKg: 1 });
  catalog.add({ code: "BLANKET", name: "Thermal blanket", category: "SHELTER", unitWeightKg: 1 });
  catalog.add({ code: "COT", name: "Folding cot", category: "SHELTER", unitWeightKg: 9 });
  catalog.add({ code: "HYG-KIT", name: "Hygiene kit", category: "HYGIENE", unitWeightKg: 1.5 });

  shelters.add({ id: "SH-N1", name: "Northgate High School", zone: "NORTH", occupancy: 340 });
  shelters.add({ id: "SH-N2", name: "St. Brigid's Church Hall", zone: "NORTH", occupancy: 120 });
  shelters.add({ id: "SH-E1", name: "Eastside Community Centre", zone: "EAST", occupancy: 210 });
  shelters.add({ id: "SH-S1", name: "Riverside Arena", zone: "SOUTH", occupancy: 600 });
  shelters.add({ id: "SH-W1", name: "Westfield Library", zone: "WEST", occupancy: 80 });

  ops.inventory.receive("WTR-5L", "A-01", 300);
  ops.inventory.receive("WTR-5L", "A-02", 150);
  ops.inventory.receive("MRE-12", "B-01", 120);
  ops.inventory.receive("MED-KIT", "C-01", 40);
  ops.inventory.receive("INSULIN", "COLD-1", 25);
  ops.inventory.receive("BLANKET", "D-01", 400);
  ops.inventory.receive("COT", "D-02", 60);
  ops.inventory.receive("HYG-KIT", "E-01", 200);

  ops.dispatch.addTruck("TRK-1", 2000);
  ops.dispatch.addTruck("TRK-2", 1200);
  ops.dispatch.addTruck("VAN-1", 600);

  // Wave 1: requests come in.
  clock.advance(10);
  ops.submitRequest("SH-S1", "HIGH", [
    { skuCode: "WTR-5L", qty: 200 }, { skuCode: "MRE-12", qty: 60 },
    { skuCode: "BLANKET", qty: 200 }, { skuCode: "COT", qty: 30 },
  ]);
  clock.advance(5);
  const northgate = ops.submitRequest("SH-N1", "NORMAL", [
    { skuCode: "WTR-5L", qty: 120 }, { skuCode: "HYG-KIT", qty: 100 }, { skuCode: "BLANKET", qty: 100 },
  ]);
  clock.advance(5);
  ops.submitRequest("SH-E1", "CRITICAL", [
    { skuCode: "INSULIN", qty: 20 }, { skuCode: "MED-KIT", qty: 15 }, { skuCode: "WTR-5L", qty: 60 },
  ]);
  clock.advance(5);
  ops.submitRequest("SH-N2", "NORMAL", [
    { skuCode: "WTR-5L", qty: 80 }, { skuCode: "MRE-12", qty: 40 }, { skuCode: "COT", qty: 20 },
  ]);
  clock.advance(5);
  ops.submitRequest("SH-W1", "LOW", [{ skuCode: "MED-KIT", qty: 30 }, { skuCode: "INSULIN", qty: 10 }]);

  ops.allocator.run();

  // Flood damage: 10 ration packs in bin B-01 are unusable.
  ops.runPickers(["Ana", "Ben", "Chidi"], new Map([["MRE-12@B-01", 10]]));

  clock.advance(10);
  const wave1 = ops.dispatch.planLoads();

  // Deliveries. Northgate's driver reports 5 hygiene kits crushed in transit.
  clock.advance(30);
  ops.dispatch.confirmDelivery(shipmentTo(wave1, "EAST").id);
  clock.advance(15);
  const hygieneLine = northgate.lines.find((l) => l.skuCode === "HYG-KIT")!;
  ops.dispatch.confirmDelivery(shipmentTo(wave1, "NORTH").id, [
    { requestId: northgate.id, lineId: hygieneLine.lineId, missingQty: 5 },
  ]);
  clock.advance(15);
  ops.dispatch.confirmDelivery(shipmentTo(wave1, "SOUTH").id);

  // Wave 2: trucks return and the remaining staged requests go out.
  clock.advance(60);
  const wave2 = ops.dispatch.planLoads();
  clock.advance(45);
  for (const shipment of wave2) ops.dispatch.confirmDelivery(shipment.id);

  // A late request after insulin has run out.
  clock.advance(20);
  ops.submitRequest("SH-E1", "HIGH", [{ skuCode: "INSULIN", qty: 10 }]);
  ops.allocator.run();

  ops.reporter.printSummary();
  return ops;
}

runSimulation();
