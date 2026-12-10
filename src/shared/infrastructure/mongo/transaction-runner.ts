import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ClientSession, MongoClient, TransactionOptions } from 'mongodb';
import { fullJitterBackoff, sleep } from '../../application/backoff';
import { MetricsRegistry } from '../observability/metrics.registry';
import { hasErrorLabel } from './mongo-errors';
import { MONGO_CLIENT } from './mongo.tokens';

const TRANSACTION_OPTIONS: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
  maxCommitTimeMS: 5_000,
};

const MAX_ATTEMPTS = 10;
const MAX_COMMIT_ATTEMPTS = 3;
const RETRY_BACKOFF = { baseMs: 5, maxMs: 250 } as const;

/**
 * Executor de transações com retry LIMITADO e jitter.
 *
 * Sob disputa, duas transações que tocam o mesmo assento geram WriteConflict
 * (TransientTransactionError). Repetimos com backoff aleatório; na nova tentativa o
 * perdedor enxerga o assento já HELD e falha com 409 de forma determinística.
 * Diferente de `session.withTransaction` (que repete por até 120s), aqui o limite é
 * explícito, para não segurar conexões e latência indefinidamente.
 */
@Injectable()
export class MongoTransactionRunner {
  private readonly logger = new Logger(MongoTransactionRunner.name);

  constructor(
    @Inject(MONGO_CLIENT) private readonly client: MongoClient,
    private readonly metrics: MetricsRegistry,
  ) {}

  async run<T>(operation: string, work: (session: ClientSession) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const session = this.client.startSession();
      try {
        session.startTransaction(TRANSACTION_OPTIONS);
        const result = await work(session);
        await this.commit(session);
        return result;
      } catch (error) {
        await abortQuietly(session);
        if (hasErrorLabel(error, 'TransientTransactionError') && attempt < MAX_ATTEMPTS) {
          this.metrics.transactionRetries.inc({ operation });
          await sleep(fullJitterBackoff(attempt, RETRY_BACKOFF));
          continue;
        }
        if (hasErrorLabel(error, 'TransientTransactionError')) {
          this.logger.warn({ msg: 'transaction retries exhausted', operation, attempts: attempt });
        }
        throw error;
      } finally {
        await session.endSession();
      }
    }
  }

  private async commit(session: ClientSession): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await session.commitTransaction();
        return;
      } catch (error) {
        // Resultado do commit desconhecido (ex.: failover): o commit é idempotente.
        if (hasErrorLabel(error, 'UnknownTransactionCommitResult') && attempt < MAX_COMMIT_ATTEMPTS)
          continue;
        throw error;
      }
    }
  }
}

async function abortQuietly(session: ClientSession): Promise<void> {
  if (!session.inTransaction()) return;
  try {
    await session.abortTransaction();
  } catch {
    // abort é best-effort: o servidor aborta sozinho transações órfãs.
  }
}
