import { type PaymentConfig } from '../../../config/app-config';
import { sleep } from '../../../shared/application/backoff';
import { type RandomSource } from '../../../shared/application/random';
import {
  type ChargeRequest,
  type PaymentDecision,
  PaymentGateway,
  TransientPaymentError,
} from '../domain/payment-gateway';

export type SleepFn = (ms: number) => Promise<void>;

/**
 * Gateway simulado: latência uniforme em [min, max], falha transitória com
 * probabilidade PAYMENT_TRANSIENT_ERROR_RATE e recusa com PAYMENT_DECLINE_RATE.
 */
export class SimulatedPaymentGateway extends PaymentGateway {
  constructor(
    private readonly config: Pick<
      PaymentConfig,
      'minLatencyMs' | 'maxLatencyMs' | 'declineRate' | 'transientErrorRate'
    >,
    private readonly random: RandomSource,
    private readonly wait: SleepFn = sleep,
  ) {
    super();
  }

  async charge(_request: ChargeRequest): Promise<PaymentDecision> {
    const { minLatencyMs, maxLatencyMs, declineRate, transientErrorRate } = this.config;
    const latency =
      minLatencyMs + Math.floor(this.random.next() * (maxLatencyMs - minLatencyMs + 1));
    await this.wait(latency);

    if (this.random.next() < transientErrorRate) throw new TransientPaymentError();
    return this.random.next() < declineRate ? 'DECLINED' : 'APPROVED';
  }
}
