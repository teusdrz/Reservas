import { Clock } from '../../src/shared/domain/clock';

/** Relógio controlável para testes de regras temporais. */
export class MutableClock extends Clock {
  constructor(private current: Date = new Date('2026-12-04T15:00:00.000Z')) {
    super();
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  set(date: Date): void {
    this.current = new Date(date.getTime());
  }
}
