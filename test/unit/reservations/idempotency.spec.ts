import {
  type IdempotencyRecord,
  decideOnExistingKey,
  parseIdempotencyKey,
  requestFingerprint,
} from '../../../src/modules/reservations/domain/idempotency';
import { ValidationError } from '../../../src/shared/domain/errors';

const NOW = new Date('2026-12-04T15:00:00.000Z');

function record(overrides: Partial<IdempotencyRecord> = {}): IdempotencyRecord {
  return {
    key: 'k',
    fingerprint: 'fp',
    state: 'IN_PROGRESS',
    ownerToken: 'owner',
    leaseExpiresAt: new Date(NOW.getTime() + 10_000),
    outcome: null,
    ...overrides,
  };
}

describe('idempotency', () => {
  describe('parseIdempotencyKey', () => {
    it('aceita chaves de até 64 caracteres', () => {
      expect(parseIdempotencyKey('  abc-123  ')).toBe('abc-123');
      expect(parseIdempotencyKey('x'.repeat(64))).toHaveLength(64);
    });

    it.each([undefined, '', '   ', 'x'.repeat(65), 'com espaço', 'tab\tkey'])(
      'rejeita %p',
      (raw) => {
        expect(() => parseIdempotencyKey(raw)).toThrow(ValidationError);
      },
    );
  });

  describe('requestFingerprint', () => {
    it('é estável para o mesmo corpo', () => {
      expect(requestFingerprint('e1', ['A1', 'A2'])).toBe(requestFingerprint('e1', ['A1', 'A2']));
    });

    it('muda com evento, assentos ou ordem', () => {
      const base = requestFingerprint('e1', ['A1', 'A2']);
      expect(requestFingerprint('e2', ['A1', 'A2'])).not.toBe(base);
      expect(requestFingerprint('e1', ['A1', 'A3'])).not.toBe(base);
      expect(requestFingerprint('e1', ['A2', 'A1'])).not.toBe(base);
    });
  });

  describe('decideOnExistingKey', () => {
    it('corpo diferente → MISMATCH (422), mesmo se concluída', () => {
      const completed = record({
        state: 'COMPLETED',
        outcome: { type: 'RESERVATION', reservationId: 'r' },
      });
      expect(decideOnExistingKey(completed, 'other', NOW)).toEqual({ kind: 'MISMATCH' });
    });

    it('concluída → REPLAY do mesmo resultado', () => {
      const outcome = { type: 'RESERVATION', reservationId: 'r1' } as const;
      expect(decideOnExistingKey(record({ state: 'COMPLETED', outcome }), 'fp', NOW)).toEqual({
        kind: 'REPLAY',
        outcome,
      });
    });

    it('em andamento com lease válido → WAIT', () => {
      expect(decideOnExistingKey(record(), 'fp', NOW)).toEqual({ kind: 'WAIT' });
    });

    it('em andamento com lease vencido → TAKE_OVER (dono anterior caiu)', () => {
      expect(decideOnExistingKey(record({ leaseExpiresAt: NOW }), 'fp', NOW)).toEqual({
        kind: 'TAKE_OVER',
      });
    });
  });
});
