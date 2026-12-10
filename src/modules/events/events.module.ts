import { Module } from '@nestjs/common';
import { PersistenceModule } from '../persistence.module';
import { CreateEventUseCase } from './application/create-event.use-case';
import { GetEventQuery, GetSeatMapQuery } from './application/event.queries';
import { UpdateEventUseCase } from './application/update-event.use-case';
import { EventsController } from './http/events.controller';

@Module({
  imports: [PersistenceModule],
  controllers: [EventsController],
  providers: [CreateEventUseCase, UpdateEventUseCase, GetEventQuery, GetSeatMapQuery],
})
export class EventsModule {}
