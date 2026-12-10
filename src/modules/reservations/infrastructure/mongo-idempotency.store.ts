import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import type { IdempotencyKeyDocument } from '../../../shared/infrastructure/mongo/documents';
import { MongoCollections } from '../../../shared/infrastructure/mongo/mongo-collections';
import { isDuplicateKeyError } from '../../../shared/infrastructure/mongo/mongo-errors';
import type { IdempotencyRecord, StoredOutcome } from '../domain/idempotency';
import { type AcquireResult, IdempotencyStore } from '../application/ports';

/**
 * Idempotência distribuída: o `_id` do documento é a própria chave, então o índice
 * único primário do MongoDB decide quem é o primeiro — entre todas as réplicas.
 */
@Injectable()
export class MongoIdempotencyStore extends IdempotencyStore {
  constructor(
    private readonly collections: MongoCollections,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  async tryAcquire(input: {
    key: string;
    fingerprint: string;
    ownerToken: string;
    leaseExpiresAt: Date;
    now: Date;
  }): Promise<AcquireResult> {
    try {
      await this.collections.idempotencyKeys.insertOne({
        _id: input.key,
        fingerprint: input.fingerprint,
        state: 'IN_PROGRESS',
        ownerToken: input.ownerToken,
        leaseExpiresAt: input.leaseExpiresAt,
        outcome: null,
        createdAt: input.now,
        updatedAt: input.now,
        expiresAt: new Date(input.now.getTime() + this.config.idempotency.retentionSeconds * 1_000),
      });
      return { acquired: true };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const existing = await this.collections.idempotencyKeys.findOne({ _id: input.key });
      return { acquired: false, existing: existing ? toRecord(existing) : null };
    }
  }

  async takeOver(
    key: string,
    previousOwnerToken: string,
    newOwnerToken: string,
    leaseExpiresAt: Date,
  ): Promise<boolean> {
    const result = await this.collections.idempotencyKeys.updateOne(
      { _id: key, ownerToken: previousOwnerToken, state: 'IN_PROGRESS' },
      { $set: { ownerToken: newOwnerToken, leaseExpiresAt, updatedAt: new Date() } },
    );
    return result.modifiedCount === 1;
  }

  async complete(
    key: string,
    ownerToken: string,
    outcome: StoredOutcome,
    now: Date,
  ): Promise<boolean> {
    const result = await this.collections.idempotencyKeys.updateOne(
      { _id: key, ownerToken, state: 'IN_PROGRESS' },
      { $set: { state: 'COMPLETED', outcome, updatedAt: now } },
    );
    return result.modifiedCount === 1;
  }

  async release(key: string, ownerToken: string): Promise<void> {
    await this.collections.idempotencyKeys.deleteOne({
      _id: key,
      ownerToken,
      state: 'IN_PROGRESS',
    });
  }
}

function toRecord(document: IdempotencyKeyDocument): IdempotencyRecord {
  return {
    key: document._id,
    fingerprint: document.fingerprint,
    state: document.state,
    ownerToken: document.ownerToken,
    leaseExpiresAt: document.leaseExpiresAt,
    outcome: document.outcome,
  };
}
