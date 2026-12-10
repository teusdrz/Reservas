import { createHash } from 'node:crypto';
import { type ErrorCode } from '../../../shared/domain/error-codes';
import { ValidationError } from '../../../shared/domain/errors';

export const IDEMPOTENCY_KEY_MAX_LENGTH = 64;
/** ASCII visível: evita chaves com caracteres de controle/ambíguos em logs e índices. */
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]+$/;

export function parseIdempotencyKey(raw: string | undefined): string {
  const key = raw?.trim() ?? '';
  if (key === '') throw new ValidationError('Cabeçalho Idempotency-Key é obrigatório');
  if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new ValidationError(
      `Idempotency-Key deve ter no máximo ${IDEMPOTENCY_KEY_MAX_LENGTH} caracteres`,
    );
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new ValidationError('Idempotency-Key deve conter apenas caracteres ASCII visíveis');
  }
  return key;
}

/**
 * Impressão digital da requisição: evento + corpo canônico. A mesma chave com outro
 * evento ou outros assentos é "corpo diferente" (422).
 */
export function requestFingerprint(eventId: string, seatIds: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify({ eventId, seatIds })).digest('hex');
}

export type StoredOutcome =
  | { readonly type: 'RESERVATION'; readonly reservationId: string }
  | { readonly type: 'ERROR'; readonly code: ErrorCode; readonly message: string };

export interface IdempotencyRecord {
  readonly key: string;
  readonly fingerprint: string;
  readonly state: 'IN_PROGRESS' | 'COMPLETED';
  /** Token de posse (fencing): só o dono atual pode concluir o registro. */
  readonly ownerToken: string;
  readonly leaseExpiresAt: Date;
  readonly outcome: StoredOutcome | null;
}

export type IdempotencyDecision =
  | { readonly kind: 'MISMATCH' }
  | { readonly kind: 'REPLAY'; readonly outcome: StoredOutcome }
  | { readonly kind: 'WAIT' }
  | { readonly kind: 'TAKE_OVER' };

/**
 * Decide o que fazer quando a chave já existe. Função pura (testada em unidade):
 * - corpo diferente                     → 422
 * - concluída                           → devolve o mesmo resultado
 * - em andamento com lease válido       → aguarda (ou 409 após o timeout)
 * - em andamento com lease vencido      → o dono anterior caiu: assume a posse
 */
export function decideOnExistingKey(
  record: IdempotencyRecord,
  fingerprint: string,
  now: Date,
): IdempotencyDecision {
  if (record.fingerprint !== fingerprint) return { kind: 'MISMATCH' };
  if (record.state === 'COMPLETED' && record.outcome) {
    return { kind: 'REPLAY', outcome: record.outcome };
  }
  if (record.leaseExpiresAt.getTime() <= now.getTime()) return { kind: 'TAKE_OVER' };
  return { kind: 'WAIT' };
}
