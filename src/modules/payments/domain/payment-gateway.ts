export type PaymentDecision = 'APPROVED' | 'DECLINED';

export interface ChargeRequest {
  readonly reservationId: string;
  readonly seatCount: number;
}

/** Falha temporária (timeout, 5xx do adquirente): deve ser tentada novamente. */
export class TransientPaymentError extends Error {
  constructor(message = 'Falha transitória no gateway de pagamento') {
    super(message);
    this.name = 'TransientPaymentError';
  }
}

export abstract class PaymentGateway {
  /**
   * @returns decisão final do adquirente
   * @throws TransientPaymentError para falhas que podem ser repetidas
   */
  abstract charge(request: ChargeRequest): Promise<PaymentDecision>;
}
