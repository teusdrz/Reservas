import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { fullJitterBackoff } from '../../shared/application/backoff';
import { Clock } from '../../shared/domain/clock';
import { MessagePublisher } from '../../shared/infrastructure/messaging/message-publisher';
import { MetricsRegistry } from '../../shared/infrastructure/observability/metrics.registry';
import {
  SpanKind,
  captureTraceCarrier,
  contextFromCarrier,
  inSpan,
} from '../../shared/infrastructure/observability/tracing';
import { OutboxDispatcher } from '../reservations/application/ports';
import { type ClaimedMessage, MongoOutboxStore } from './mongo-outbox.store';

const PUBLISH_RETRY_BACKOFF = { baseMs: 500, maxMs: 30_000 } as const;
type PublishPath = 'fast' | 'relay';

/**
 * Transactional Outbox — relay.
 *
 * - Caminho rápido: logo após o commit, a própria requisição dispara a publicação
 *   (latência mínima até o worker).
 * - Caminho garantido: um loop de polling (em todas as réplicas da API) publica o que
 *   ficou para trás — inclusive se o processo morreu entre o commit e a publicação.
 */
@Injectable()
export class OutboxRelay
  extends OutboxDispatcher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly inFlight = new Set<Promise<void>>();
  private timer?: NodeJS.Timeout;
  private currentTick?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly store: MongoOutboxStore,
    private readonly publisher: MessagePublisher,
    private readonly metrics: MetricsRegistry,
    private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.currentTick;
    await Promise.allSettled([...this.inFlight]);
  }

  dispatchSoon(messageId: string): void {
    if (this.stopped) return;
    const task = this.dispatchById(messageId)
      .catch((error: unknown) =>
        this.logger.warn({
          msg: 'fast-path dispatch failed; relay will retry',
          messageId,
          err: error,
        }),
      )
      .finally(() => this.inFlight.delete(task));
    this.inFlight.add(task);
  }

  private async dispatchById(messageId: string): Promise<void> {
    const { leaseMs } = this.config.outbox;
    const message = await this.store.claimById(
      messageId,
      this.clock.now(),
      leaseMs,
      this.config.instanceId,
    );
    if (message) await this.publish(message, 'fast');
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.currentTick = this.tick()
        .then((drainedFullBatch) =>
          this.schedule(drainedFullBatch ? 0 : this.config.outbox.pollIntervalMs),
        )
        .finally(() => {
          this.currentTick = undefined;
        });
    }, delayMs);
  }

  /** @returns true quando processou um lote cheio (provável backlog: roda de novo já). */
  private async tick(): Promise<boolean> {
    const { batchSize, leaseMs } = this.config.outbox;
    let processed = 0;
    try {
      while (processed < batchSize && !this.stopped) {
        const message = await this.store.claimNext(
          this.clock.now(),
          leaseMs,
          this.config.instanceId,
        );
        if (!message) break;
        await this.publish(message, 'relay');
        processed++;
      }
      this.metrics.outboxPending.set(await this.store.countPending());
    } catch (error) {
      this.logger.error({ msg: 'outbox relay tick failed', err: error });
    }
    return processed === batchSize;
  }

  private async publish(message: ClaimedMessage, path: PublishPath): Promise<void> {
    await inSpan(
      `${message.routingKey} publish`,
      {
        kind: SpanKind.PRODUCER,
        parent: contextFromCarrier(message.traceCarrier),
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'publish',
          'messaging.destination.name': message.exchange,
          'messaging.rabbitmq.destination.routing_key': message.routingKey,
          'messaging.message.id': message.id,
          'outbox.path': path,
          'outbox.attempt': message.attempts,
        },
      },
      async (span) => {
        try {
          await this.publisher.publish(message.exchange, message.routingKey, {
            body: Buffer.from(message.payload),
            messageId: message.id,
            type: message.type,
            // traceparent do span PRODUCER: o consumo no worker vira filho deste span.
            headers: { ...captureTraceCarrier(), 'x-attempt': 1 },
          });
        } catch (error) {
          this.metrics.outboxPublishFailures.inc();
          span.recordException(error instanceof Error ? error : new Error(String(error)));
          const retryAt = new Date(
            this.clock.now().getTime() + fullJitterBackoff(message.attempts, PUBLISH_RETRY_BACKOFF),
          );
          await this.store.reschedule(
            message.id,
            retryAt,
            error instanceof Error ? error.message : String(error),
          );
          this.logger.warn({
            msg: 'outbox publish failed; rescheduled',
            messageId: message.id,
            retryAt,
            err: error,
          });
          return;
        }
        const now = this.clock.now();
        await this.store.markPublished(message.id, now);
        this.metrics.outboxPublished.inc({ path });
        this.metrics.outboxLag.observe(
          Math.max(0, (now.getTime() - message.createdAt.getTime()) / 1_000),
        );
      },
    );
  }
}
