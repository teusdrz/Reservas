/** Porta de aleatoriedade: permite testes determinísticos do gateway simulado. */
export abstract class RandomSource {
  /** Número em [0, 1). */
  abstract next(): number;
}

export class MathRandomSource extends RandomSource {
  next(): number {
    return Math.random();
  }
}
