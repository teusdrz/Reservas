import { TransientPaymentError } from '../../../src/modules/payments/domain/payment-gateway';
import { SimulatedPaymentGateway } from '../../../src/modules/payments/infrastructure/simulated-payment-gateway';
import { RandomSource } from '../../../src/shared/application/random';

class SequenceRandom extends RandomSource {
  constructor(private readonly values: number[]) {
    super();
  }
  next(): number {
    const value = this.values.shift();
    if (value === undefined) throw new Error('sequência esgotada');
    return value;
  }
}

const config = { minLatencyMs: 200, maxLatencyMs: 1500, declineRate: 0.2, transientErrorRate: 0.1 };
const request = { reservationId: 'r', seatCount: 2 };

describe('SimulatedPaymentGateway', () => {
  it('espera uma latência dentro de [min, max]', async () => {
    const waits: number[] = [];
    const sleep = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    await new SimulatedPaymentGateway(config, new SequenceRandom([0, 0.5, 0.5]), sleep).charge(
      request,
    );
    await new SimulatedPaymentGateway(
      config,
      new SequenceRandom([0.9999999, 0.5, 0.5]),
      sleep,
    ).charge(request);
    expect(waits).toEqual([200, 1500]);
  });

  it('aprova quando o sorteio passa das taxas', async () => {
    const gateway = new SimulatedPaymentGateway(config, new SequenceRandom([0, 0.5, 0.5]), () =>
      Promise.resolve(),
    );
    await expect(gateway.charge(request)).resolves.toBe('APPROVED');
  });

  it('recusa com probabilidade PAYMENT_DECLINE_RATE', async () => {
    const gateway = new SimulatedPaymentGateway(config, new SequenceRandom([0, 0.5, 0.1]), () =>
      Promise.resolve(),
    );
    await expect(gateway.charge(request)).resolves.toBe('DECLINED');
  });

  it('lança falha transitória com probabilidade PAYMENT_TRANSIENT_ERROR_RATE', async () => {
    const gateway = new SimulatedPaymentGateway(config, new SequenceRandom([0, 0.05]), () =>
      Promise.resolve(),
    );
    await expect(gateway.charge(request)).rejects.toBeInstanceOf(TransientPaymentError);
  });

  it('taxa 1 recusa sempre; taxa 0 nunca recusa', async () => {
    const always = new SimulatedPaymentGateway(
      { ...config, declineRate: 1, transientErrorRate: 0 },
      new SequenceRandom([0, 0.5, 0.999]),
      () => Promise.resolve(),
    );
    const never = new SimulatedPaymentGateway(
      { ...config, declineRate: 0, transientErrorRate: 0 },
      new SequenceRandom([0, 0.5, 0]),
      () => Promise.resolve(),
    );
    await expect(always.charge(request)).resolves.toBe('DECLINED');
    await expect(never.charge(request)).resolves.toBe('APPROVED');
  });
});
