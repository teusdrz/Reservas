export interface OutgoingMessage {
  readonly body: Buffer;
  readonly messageId: string;
  readonly type: string;
  readonly headers: Record<string, string | number>;
}

/** Porta de publicação com confirmação do broker (publisher confirms). */
export abstract class MessagePublisher {
  abstract publish(exchange: string, routingKey: string, message: OutgoingMessage): Promise<void>;
  abstract sendToQueue(queue: string, message: OutgoingMessage): Promise<void>;
}
