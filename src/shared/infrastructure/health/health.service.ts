import { Inject, Injectable, type BeforeApplicationShutdown } from '@nestjs/common';
import type { Db } from 'mongodb';
import { RabbitMqConnection } from '../messaging/rabbitmq.connection';
import { MONGO_DB } from '../mongo/mongo.tokens';

export type CheckStatus = 'up' | 'down';
export interface ReadinessReport {
  readonly status: 'ok' | 'unavailable';
  readonly checks: Record<string, CheckStatus>;
}

type Check = () => Promise<boolean> | boolean;

const CHECK_TIMEOUT_MS = 1_000;

/**
 * Liveness ≠ readiness:
 * - live: o processo responde (não depende de dependências — evita restart em cascata
 *   quando o banco oscila);
 * - ready: pode receber tráfego (Mongo e RabbitMQ acessíveis e não está drenando).
 */
@Injectable()
export class HealthService implements BeforeApplicationShutdown {
  private draining = false;
  private readonly checks = new Map<string, Check>();

  constructor(
    @Inject(MONGO_DB) private readonly db: Db,
    private readonly rabbit: RabbitMqConnection,
  ) {
    this.checks.set('mongodb', async () => (await this.db.command({ ping: 1 })).ok === 1);
    this.checks.set('rabbitmq', () => this.rabbit.isConnected());
  }

  addCheck(name: string, check: Check): void {
    this.checks.set(name, check);
  }

  beforeApplicationShutdown(): void {
    this.draining = true;
  }

  liveness(): { status: 'ok' } {
    return { status: 'ok' };
  }

  async readiness(): Promise<ReadinessReport> {
    const entries = await Promise.all(
      [...this.checks.entries()].map(
        async ([name, check]) => [name, await runCheck(check)] as const,
      ),
    );
    const checks: Record<string, CheckStatus> = Object.fromEntries(entries);
    checks.lifecycle = this.draining ? 'down' : 'up';
    const ok = Object.values(checks).every((status) => status === 'up');
    return { status: ok ? 'ok' : 'unavailable', checks };
  }
}

async function runCheck(check: Check): Promise<CheckStatus> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
    });
    return (await Promise.race([Promise.resolve(check()), timeout])) ? 'up' : 'down';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}
