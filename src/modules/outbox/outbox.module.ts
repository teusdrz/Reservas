import { Module } from '@nestjs/common';
import { OutboxDispatcher } from '../reservations/application/ports';
import { MongoOutboxStore } from './mongo-outbox.store';
import { OutboxRelay } from './outbox-relay.service';

@Module({
  providers: [
    MongoOutboxStore,
    OutboxRelay,
    { provide: OutboxDispatcher, useExisting: OutboxRelay },
  ],
  exports: [OutboxDispatcher],
})
export class OutboxModule {}
