import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { type Channel, type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { fullJitterBackoff, sleep } from '../../application/backoff';
import { assertTopology } from './topology';

export type ChannelSetup = (channel: Channel) => Promise<void>;

const STARTUP_MAX_ATTEMPTS = 30;
const RECONNECT_BACKOFF = { baseMs: 500, maxMs: 15_000 } as const;

/**
 * Conexão AMQP resiliente:
 * - na subida, tenta conectar com backoff (falha o processo se o broker não vier);
 * - em queda, reconecta em background e re-executa os "setups" registrados
 *   (consumidores voltam a consumir sozinhos, sem restart do container);
 * - publica por um ConfirmChannel dedicado (sem confirmação ≠ publicado).
 */
@Injectable()
export class RabbitMqConnection implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('RabbitMQ');
  private readonly setups: ChannelSetup[] = [];
  private model?: ChannelModel;
  private publishChannel?: ConfirmChannel;
  private closing = false;
  private reconnecting = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async onModuleInit(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.open();
        return;
      } catch (error) {
        if (attempt >= STARTUP_MAX_ATTEMPTS) throw error;
        const delay = 250 + fullJitterBackoff(attempt, RECONNECT_BACKOFF);
        this.logger.warn({
          msg: 'rabbitmq not reachable yet, retrying',
          attempt,
          delayMs: delay,
          err: error,
        });
        await sleep(delay);
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.closing = true;
    try {
      await this.model?.close();
    } catch {
      // conexão já fechada
    }
  }

  isConnected(): boolean {
    return this.model !== undefined && this.publishChannel !== undefined;
  }

  getPublishChannel(): ConfirmChannel {
    if (!this.publishChannel) throw new BrokerUnavailableError();
    return this.publishChannel;
  }

  /** Registra configuração de canal (ex.: consumidor) reaplicada a cada (re)conexão. */
  async register(setup: ChannelSetup): Promise<void> {
    this.setups.push(setup);
    if (this.model) await this.applySetup(this.model, setup);
  }

  private async open(): Promise<void> {
    const model = await connect(this.config.rabbitmq.url, {
      clientProperties: { connection_name: `${this.config.serviceName}@${this.config.instanceId}` },
    });
    model.on('error', (error: unknown) =>
      this.logger.error({ msg: 'rabbitmq connection error', err: error }),
    );

    try {
      const topologyChannel = await model.createChannel();
      await assertTopology(topologyChannel, this.config.payment.retryDelaysMs);
      await topologyChannel.close();

      const publishChannel = await model.createConfirmChannel();
      publishChannel.on('error', (error: unknown) =>
        this.logger.error({ msg: 'rabbitmq publish channel error', err: error }),
      );
      publishChannel.on('close', () => {
        if (this.publishChannel === publishChannel) this.publishChannel = undefined;
      });

      this.model = model;
      this.publishChannel = publishChannel;
      for (const setup of this.setups) await this.applySetup(model, setup);
    } catch (error) {
      // Conexão parcialmente configurada: fecha para não vazar sockets entre tentativas.
      this.model = undefined;
      this.publishChannel = undefined;
      await model.close().catch(() => undefined);
      throw error;
    }
    // Quedas só são observadas depois de pronta; falhas na subida ficam com o retry.
    model.on('close', () => this.onConnectionClosed());
    this.logger.log('rabbitmq connected and topology asserted');
  }

  private async applySetup(model: ChannelModel, setup: ChannelSetup): Promise<void> {
    const channel = await model.createChannel();
    channel.on('error', (error: unknown) =>
      this.logger.error({ msg: 'rabbitmq channel error', err: error }),
    );
    await setup(channel);
  }

  private onConnectionClosed(): void {
    this.model = undefined;
    this.publishChannel = undefined;
    if (this.closing || this.reconnecting) return;
    this.logger.warn('rabbitmq connection closed; reconnecting in background');
    void this.reconnectLoop();
  }

  private async reconnectLoop(): Promise<void> {
    this.reconnecting = true;
    try {
      for (let attempt = 1; !this.closing; attempt++) {
        await sleep(250 + fullJitterBackoff(attempt, RECONNECT_BACKOFF));
        if (this.closing) return;
        try {
          await this.open();
          return;
        } catch (error) {
          this.logger.warn({ msg: 'rabbitmq reconnect failed', attempt, err: error });
        }
      }
    } finally {
      this.reconnecting = false;
    }
  }
}

export class BrokerUnavailableError extends Error {
  constructor() {
    super('Broker de mensagens indisponível');
    this.name = 'BrokerUnavailableError';
  }
}
