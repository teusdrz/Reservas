import { ValidationError } from '../../../shared/domain/errors';

export const EVENT_NAME_MAX_LENGTH = 200;

export interface EventSnapshot {
  readonly id: string;
  readonly name: string;
  readonly startsAt: Date;
  readonly rows: number;
  readonly seatsPerRow: number;
  /** Versão otimista: muda apenas em edições do evento, nunca por reservas. */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EventChanges {
  readonly name?: string;
  readonly startsAt?: Date;
}

/**
 * Instante ISO-8601 com data, hora e fuso obrigatórios (ex.: 2027-03-10T20:00:00Z).
 * Datas sem fuso são ambíguas e por isso rejeitadas.
 */
const ISO_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function parseInstant(raw: string, field = 'startsAt'): Date {
  const match = ISO_INSTANT_PATTERN.exec(raw);
  if (!match) {
    throw new ValidationError(
      `${field} deve ser uma data ISO-8601 com fuso (ex.: 2027-03-10T20:00:00Z)`,
    );
  }
  const [, year, month, day] = match;
  const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  // Date.parse aceita "2027-02-30" e "rola" para março; verificamos o calendário explicitamente.
  const isRealDate =
    calendarDate.getUTCFullYear() === Number(year) &&
    calendarDate.getUTCMonth() === Number(month) - 1 &&
    calendarDate.getUTCDate() === Number(day);
  const instant = new Date(raw);
  if (!isRealDate || Number.isNaN(instant.getTime())) {
    throw new ValidationError(`${field} não é uma data válida`);
  }
  return instant;
}

export function normalizeEventName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0 || name.length > EVENT_NAME_MAX_LENGTH) {
    throw new ValidationError(`name deve ter entre 1 e ${EVENT_NAME_MAX_LENGTH} caracteres`);
  }
  return name;
}

export function buildEventChanges(input: { name?: string; startsAt?: string }): EventChanges {
  if (input.name === undefined && input.startsAt === undefined) {
    throw new ValidationError('Informe ao menos um campo para edição: name e/ou startsAt');
  }
  return {
    ...(input.name !== undefined && { name: normalizeEventName(input.name) }),
    ...(input.startsAt !== undefined && { startsAt: parseInstant(input.startsAt) }),
  };
}

/** Representação canônica: sem milissegundos quando são zero (2027-03-10T20:00:00Z). */
export function formatInstant(date: Date): string {
  const iso = date.toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}
