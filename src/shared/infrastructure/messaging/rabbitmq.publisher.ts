import { Injectable } from '@nestjs/common';
import type { ConfirmChannel, Options } from 'amqplib';
import { MessagePublisher, type OutgoingMessage } from './message-publisher';
import { RabbitMqConnection } from './rabbitmq.connection';

const CONFIRM_TIMEOUT_MS = 5_000;

@Injectable()
export class RabbitMqPublisher extends MessagePublisher {
  constructor(private readonly connection: RabbitMqConnection) {
    super();
  }

  publish(exchange: string, routingKey: string, message: OutgoingMessage): Promise<void> {
    return this.withConfirm((channel, done) =>
      channel.publish(exchange, routingKey, message.body, toOptions(message), done),
    );
  }

  sendToQueue(queue: string, message: OutgoingMessage): Promise<void> {
    return this.withConfirm((channel, done) =>
      channel.sendToQueue(queue, message.body, toOptions(message), done),
    );
  }

  /** Só resolve após o ack do broker (mensagem persistida); timeout evita espera infinita. */
  private withConfirm(
    send: (channel: ConfirmChannel, done: (error: unknown) => void) => void,
  ): Promise<void> {
    const channel = this.connection.getPublishChannel();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Broker não confirmou a publicação em ${CONFIRM_TIMEOUT_MS}ms`)),
        CONFIRM_TIMEOUT_MS,
      );
      try {
        send(channel, (error) => {
          clearTimeout(timer);
          if (error)
            reject(
              error instanceof Error ? error : new Error('Publicação rejeitada pelo broker (nack)'),
            );
          else resolve();
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}

function toOptions(message: OutgoingMessage): Options.Publish {
  return {
    persistent: true,
    contentType: 'application/json',
    messageId: message.messageId,
    type: message.type,
    timestamp: Math.floor(Date.now() / 1_000),
    headers: message.headers,
  };
}
