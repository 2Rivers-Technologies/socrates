import { randomUUID } from 'node:crypto';

export interface SpendRecordEvent {
  reservationId: string;
  actualUsd: number;
  idempotencyKey?: string;
  spentMtdUsd: number;
  recordedAt: string;
}

export interface SpendBudgetGateOptions {
  monthlyCapUsd: number;
  initialSpentMtdUsd?: number;
  onRecordSpend?: (event: SpendRecordEvent) => void | Promise<void>;
}

export interface BudgetSnapshot {
  monthlyCapUsd: number;
  spentMtdUsd: number;
  reservedInFlightUsd: number;
  remainingUsd: number;
}

export class BudgetCapExceededError extends Error {
  readonly monthlyCapUsd: number;
  readonly spentMtdUsd: number;
  readonly reservedInFlightUsd: number;
  readonly requestedUsd: number;

  constructor(params: {
    monthlyCapUsd: number;
    spentMtdUsd: number;
    reservedInFlightUsd: number;
    requestedUsd: number;
  }) {
    super(
      `Monthly budget cap exceeded: spent=$${params.spentMtdUsd.toFixed(4)} + reserved=$${params.reservedInFlightUsd.toFixed(4)} + requested=$${params.requestedUsd.toFixed(4)} > cap=$${params.monthlyCapUsd.toFixed(4)}`,
    );
    this.name = 'BudgetCapExceededError';
    this.monthlyCapUsd = params.monthlyCapUsd;
    this.spentMtdUsd = params.spentMtdUsd;
    this.reservedInFlightUsd = params.reservedInFlightUsd;
    this.requestedUsd = params.requestedUsd;
  }
}

function toMicroUsd(usd: number): number {
  return Math.round(usd * 1_000_000);
}

function fromMicroUsd(micro: number): number {
  return micro / 1_000_000;
}

export class SpendBudgetGate {
  private monthlyCapMicro: number;
  private spentMtdMicro: number;
  private readonly reservations = new Map<string, number>();
  private readonly settledIdempotencyKeys = new Set<string>();
  private readonly onRecordSpend?: (event: SpendRecordEvent) => void | Promise<void>;

  constructor(options: SpendBudgetGateOptions) {
    if (!Number.isFinite(options.monthlyCapUsd) || options.monthlyCapUsd < 0) {
      throw new RangeError('monthlyCapUsd must be a non-negative finite number');
    }
    const initialSpent = options.initialSpentMtdUsd ?? 0;
    if (!Number.isFinite(initialSpent) || initialSpent < 0) {
      throw new RangeError('initialSpentMtdUsd must be a non-negative finite number');
    }

    this.monthlyCapMicro = toMicroUsd(options.monthlyCapUsd);
    this.spentMtdMicro = toMicroUsd(initialSpent);
    this.onRecordSpend = options.onRecordSpend;
  }

  private getReservedInFlightMicro(): number {
    let sum = 0;
    for (const amount of this.reservations.values()) {
      sum += amount;
    }
    return sum;
  }

  /**
   * Synchronous atomic reservation check (Carbon #12).
   * Throws BudgetCapExceededError BEFORE any async dispatch so parallel calls
   * can never race past the monthly cap.
   */
  reserve(estimatedUsd: number): { reservationId: string } {
    if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
      throw new RangeError('estimatedUsd must be a non-negative finite number');
    }

    const estimatedMicro = toMicroUsd(estimatedUsd);
    const reservedMicro = this.getReservedInFlightMicro();

    if (this.spentMtdMicro + reservedMicro + estimatedMicro > this.monthlyCapMicro) {
      throw new BudgetCapExceededError({
        monthlyCapUsd: fromMicroUsd(this.monthlyCapMicro),
        spentMtdUsd: fromMicroUsd(this.spentMtdMicro),
        reservedInFlightUsd: fromMicroUsd(reservedMicro),
        requestedUsd: estimatedUsd,
      });
    }

    const reservationId = randomUUID();
    this.reservations.set(reservationId, estimatedMicro);
    return { reservationId };
  }

  /**
   * Settles a reservation with actual spend.
   * When `idempotencyKey` is supplied (e.g. 15s live_voice heartbeats),
   * `actualUsd` is added to `spentMtdUsd` at most once per unique key.
   */
  settle(
    reservationId: string,
    actualUsd: number,
    idempotencyKey?: string,
  ): { settled: boolean; duplicate: boolean; spentMtdUsd: number } {
    if (!Number.isFinite(actualUsd) || actualUsd < 0) {
      throw new RangeError('actualUsd must be a non-negative finite number');
    }

    this.reservations.delete(reservationId);

    if (idempotencyKey !== undefined) {
      if (this.settledIdempotencyKeys.has(idempotencyKey)) {
        return {
          settled: false,
          duplicate: true,
          spentMtdUsd: fromMicroUsd(this.spentMtdMicro),
        };
      }
      this.settledIdempotencyKeys.add(idempotencyKey);
    }

    this.spentMtdMicro += toMicroUsd(actualUsd);
    const spentMtdUsd = fromMicroUsd(this.spentMtdMicro);

    if (this.onRecordSpend) {
      void this.onRecordSpend({
        reservationId,
        actualUsd,
        idempotencyKey,
        spentMtdUsd,
        recordedAt: new Date().toISOString(),
      });
    }

    return {
      settled: true,
      duplicate: false,
      spentMtdUsd,
    };
  }

  /**
   * Releases an unused reservation on error or abort.
   */
  release(reservationId: string): boolean {
    return this.reservations.delete(reservationId);
  }

  setMonthlyCapUsd(monthlyCapUsd: number): void {
    if (!Number.isFinite(monthlyCapUsd) || monthlyCapUsd < 0) {
      throw new RangeError('monthlyCapUsd must be a non-negative finite number');
    }
    this.monthlyCapMicro = toMicroUsd(monthlyCapUsd);
  }

  getSnapshot(): BudgetSnapshot {
    const reservedMicro = this.getReservedInFlightMicro();
    const remainingMicro = Math.max(
      0,
      this.monthlyCapMicro - this.spentMtdMicro - reservedMicro,
    );

    return {
      monthlyCapUsd: fromMicroUsd(this.monthlyCapMicro),
      spentMtdUsd: fromMicroUsd(this.spentMtdMicro),
      reservedInFlightUsd: fromMicroUsd(reservedMicro),
      remainingUsd: fromMicroUsd(remainingMicro),
    };
  }
}
