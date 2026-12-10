import { Global, Module } from '@nestjs/common';
import { MessagePublisher } from './message-publisher';
import { RabbitMqConnection } from './rabbitmq.connection';
import { RabbitMqPublisher } from './rabbitmq.publisher';

@Global()
@Module({
  providers: [RabbitMqConnection, { provide: MessagePublisher, useClass: RabbitMqPublisher }],
  exports: [RabbitMqConnection, MessagePublisher],
})
export class MessagingModule {}
