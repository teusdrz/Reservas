/** Porta de tempo: torna regras temporais (expiração, TTL) determinísticas em teste. */
export abstract class Clock {
  abstract now(): Date;
}

export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}
