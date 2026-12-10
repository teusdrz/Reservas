import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Channel, ConsumeMessage } from 'amqplib';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { sleep } from '../../../shared/application/backoff';
import { HealthService } from '../../../shared/infrastructure/health/health.service';
import { MessagePublisher } from '../../../shared/infrastructure/messaging/message-publisher';
import { RabbitMqConnection } from '../../../shared/infrastructure/messaging/rabbitmq.connection';
import { Topology } from '../../../shared/infrastructure/messaging/topology';
import { MetricsRegistry } from '../../../shared/infrastructure/observability/metrics.registry';
import {
  SpanKind,
  captureTraceCarrier,
  contextFromCarrier,
  inSpan,
} from '../../../shared/infrastructure/observability/tracing';
import { isReservationCreatedV1 } from '../../reservations/domain/reservation-created.event';
import { ProcessPaymentUseCase } from '../application/process-payment.use-case';
import { TransientPaymentError } from '../domain/payment-gateway';

const ATTEMPT_HEADER = 'x-attempt';

class PoisonMessageError extends Error {
  constructor(reason: string) {
    super(`Mensagem inválida: ${reason}`);
    this.name = 'PoisonMessageError';
  }
}

/**
 * Consumidor de ReservationCreated.
 *
 * Semântica: at-least-once + consumidor idempotente = efeito exactly-once.
 * - ack manual somente após liquidar a reserva no banco. Se o worker morrer no meio,
 *   a mensagem não confirmada volta para a fila e outro worker processa.
 * - falha transitória → fila de retry com atraso crescente; esgotou → DLQ.
 * - mensagem malformada (venenosa) → DLQ direto, sem retry.
 * - SIGTERM → para de consumir e espera as mensagens em andamento terminarem.
 */
@Injectable()
export class ReservationCreatedConsumer
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(ReservationCreatedConsumer.name);
  private readonly inFlight = new Set<Promise<void>>();
  private consumer?: { channel: Channel; tag: string };
  private stopping = false;

  constructor(
    private readonly connection: RabbitMqConnection,
    private readonly publisher: MessagePublisher,
    private readonly processPayment: ProcessPaymentUseCase,
    private readonly metrics: MetricsRegistry,
    private readonly health: HealthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.health.addCheck('consumer', () => this.consumer !== undefined && !this.stopping);
    await this.connection.register((channel) => this.subscribe(channel));
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    const consumer = this.consumer;
    this.consumer = undefined;
    if (consumer) {
      await consumer.channel.cancel(consumer.tag).catch(() => undefined);
    }
    const pending = this.inFlight.size;
    if (pending > 0)
      this.logger.log({ msg: 'draining in-flight messages before shutdown', pending });
    const drained = await Promise.race([
      Promise.allSettled([...this.inFlight]).then(() => true),
      sleep(this.config.shutdown.graceMs).then(() => false),
    ]);
    if (!drained)
      this.logger.warn({
        msg: 'shutdown grace period elapsed; unacked messages will be redelivered',
      });
    await consumer?.channel.close().catch(() => undefined);
  }

  private async subscribe(channel: Channel): Promise<void> {
    if (this.stopping) return;
    await channel.prefetch(this.config.rabbitmq.prefetch);
    channel.on('close', () => {
      if (this.consumer?.channel === channel) this.consumer = undefined;
    });
    const { consumerTag } = await channel.consume(
      Topology.paymentsQueue,
      (message) => {
        if (!message) return; // cancelado pelo broker (ex.: fila removida)
        this.track(this.handle(channel, message));
      },
      { noAck: false },
    );
    this.consumer = { channel, tag: consumerTag };
    this.logger.log({
      msg: 'consuming',
      queue: Topology.paymentsQueue,
      prefetch: this.config.rabbitmq.prefetch,
    });
  }

  private track(task: Promise<void>): void {
    this.inFlight.add(task);
    this.metrics.inflightMessages.set(this.inFlight.size);
    void task.finally(() => {
      this.inFlight.delete(task);
      this.metrics.inflightMessages.set(this.inFlight.size);
    });
  }

  private async handle(channel: Channel, message: ConsumeMessage): Promise<void> {
    const headers = (message.properties.headers ?? {}) as Record<string, unknown>;
    const attempt = readAttempt(headers);

    await inSpan(
      `${Topology.paymentsQueue} process`,
      {
        kind: SpanKind.CONSUMER,
        parent: contextFromCarrier(headers),
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'process',
          'messaging.destination.name': Topology.paymentsQueue,
          'messaging.message.id': String(message.properties.messageId ?? ''),
          'messaging.rabbitmq.redelivered': message.fields.redelivered,
          'payment.attempt': attempt,
        },
      },
      async (span) => {
        try {
          const reservationId = parseReservationId(message.content);
          span.setAttribute('reservation.id', reservationId);
          const result = await this.processPayment.execute(reservationId);
          this.logger.log({ msg: 'reservation payment processed', reservationId, result, attempt });
          this.metrics.messagesProcessed.inc({ result: result.toLowerCase() });
          ack(channel, message);
        } catch (error) {
          span.recordException(error instanceof Error ? error : new Error(String(error)));
          await this.handleFailure(channel, message, attempt, error);
        }
      },
    );
  }

  private async handleFailure(
    channel: Channel,
    message: ConsumeMessage,
    attempt: number,
    error: unknown,
  ): Promise<void> {
    if (error instanceof PoisonMessageError) {
      this.logger.error({ msg: 'poison message sent to DLQ', err: error });
      this.metrics.messagesDeadLettered.inc({ reason: 'poison' });
      nack(channel, message); // a fila principal tem DLX → DLQ
      return;
    }

    const transient = error instanceof TransientPaymentError;
    const { retryDelaysMs, maxAttempts } = this.config.payment;
    const outgoing = {
      body: message.content,
      messageId: String(message.properties.messageId ?? ''),
      type: String(message.properties.type ?? 'ReservationCreated'),
    };

    try {
      if (attempt < maxAttempts) {
        const delayMs =
          retryDelaysMs[attempt - 1] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1_000;
        // Publica a nova tentativa (com confirmação) ANTES do ack: se cair entre os dois,
        // o pior caso é uma duplicata — que o consumidor idempotente descarta.
        await this.publisher.sendToQueue(Topology.retryQueue(delayMs), {
          ...outgoing,
          headers: { ...captureTraceCarrier(), [ATTEMPT_HEADER]: attempt + 1 },
        });
        this.metrics.messagesRetried.inc({ attempt: String(attempt) });
        this.logger.warn({
          msg: 'payment failed; scheduled retry',
          attempt,
          delayMs,
          transient,
          err: error,
        });
      } else {
        await this.publisher.sendToQueue(Topology.deadLetterQueue, {
          ...outgoing,
          headers: {
            ...captureTraceCarrier(),
            [ATTEMPT_HEADER]: attempt,
            'x-failure-reason': error instanceof Error ? error.message.slice(0, 250) : 'unknown',
          },
        });
        this.metrics.messagesDeadLettered.inc({
          reason: transient ? 'retries_exhausted' : 'unexpected_error',
        });
        this.logger.error({
          msg: 'retries exhausted; message sent to DLQ (hold expiration will release seats)',
          attempt,
          err: error,
        });
      }
      ack(channel, message);
    } catch (republishError) {
      // Broker indisponível para republicar: devolve à fila (o delivery-limit da quorum
      // queue impede loop infinito).
      this.logger.error({ msg: 'could not schedule retry; requeueing', err: republishError });
      nack(channel, message, true);
    }
  }
}

function readAttempt(headers: Record<string, unknown>): number {
  const value = Number(headers[ATTEMPT_HEADER]);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

function parseReservationId(content: Buffer): string {
  let payload: unknown;
  try {
    payload = JSON.parse(content.toString('utf8'));
  } catch {
    throw new PoisonMessageError('JSON inválido');
  }
  if (!isReservationCreatedV1(payload))
    throw new PoisonMessageError('contrato ReservationCreated v1 inválido');
  return payload.reservationId;
}

/** ack/nack em canal já fechado lança; a mensagem será reentregue pelo broker. */
function ack(channel: Channel, message: ConsumeMessage): void {
  try {
    channel.ack(message);
  } catch {
    // canal caiu: reentrega garantida pelo broker
  }
}

function nack(channel: Channel, message: ConsumeMessage, requeue = false): void {
  try {
    channel.nack(message, false, requeue);
  } catch {
    // canal caiu: reentrega garantida pelo broker
  }
}
