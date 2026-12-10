import { Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';
import type { OutboxDocument } from '../../shared/infrastructure/mongo/documents';
import { MongoCollections } from '../../shared/infrastructure/mongo/mongo-collections';
import { toObjectId } from '../../shared/infrastructure/mongo/object-id';

export interface ClaimedMessage {
  readonly id: string;
  readonly type: string;
  readonly exchange: string;
  readonly routingKey: string;
  readonly payload: string;
  readonly traceCarrier: Record<string, string>;
  readonly attempts: number;
  readonly createdAt: Date;
}

/**
 * Fila de saída persistida no MongoDB. "Claim" por lease: a réplica que reivindica
 * empurra `availableAt` para o futuro; se ela cair, o lease vence e outra réplica
 * publica. Duplicatas são possíveis (at-least-once) e o consumidor é idempotente.
 */
@Injectable()
export class MongoOutboxStore {
  constructor(private readonly collections: MongoCollections) {}

  claimNext(now: Date, leaseMs: number, owner: string): Promise<ClaimedMessage | null> {
    return this.claim({ status: 'PENDING', availableAt: { $lte: now } }, now, leaseMs, owner);
  }

  claimById(
    messageId: string,
    now: Date,
    leaseMs: number,
    owner: string,
  ): Promise<ClaimedMessage | null> {
    const _id = toObjectId(messageId);
    if (!_id) return Promise.resolve(null);
    return this.claim({ _id, status: 'PENDING', availableAt: { $lte: now } }, now, leaseMs, owner);
  }

  async markPublished(messageId: string, now: Date): Promise<void> {
    const _id = toObjectId(messageId);
    if (!_id) return;
    await this.collections.outbox.updateOne(
      { _id, status: 'PENDING' },
      { $set: { status: 'PUBLISHED', publishedAt: now }, $unset: { lastError: '' } },
    );
  }

  async reschedule(messageId: string, availableAt: Date, error: string): Promise<void> {
    const _id = toObjectId(messageId);
    if (!_id) return;
    await this.collections.outbox.updateOne(
      { _id, status: 'PENDING' },
      { $set: { availableAt, lastError: error.slice(0, 500) } },
    );
  }

  countPending(): Promise<number> {
    return this.collections.outbox.countDocuments({ status: 'PENDING' });
  }

  private async claim(
    filter: Filter<OutboxDocument>,
    now: Date,
    leaseMs: number,
    owner: string,
  ): Promise<ClaimedMessage | null> {
    const document = await this.collections.outbox.findOneAndUpdate(
      filter,
      {
        $set: { availableAt: new Date(now.getTime() + leaseMs), claimedBy: owner },
        $inc: { attempts: 1 },
      },
      { sort: { availableAt: 1 }, returnDocument: 'after' },
    );
    if (!document) return null;
    return {
      id: document._id.toHexString(),
      type: document.type,
      exchange: document.exchange,
      routingKey: document.routingKey,
      payload: document.payload,
      traceCarrier: document.traceCarrier,
      attempts: document.attempts,
      createdAt: document.createdAt,
    };
  }
}
