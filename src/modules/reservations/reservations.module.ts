import { Module } from '@nestjs/common';
import { OutboxModule } from '../outbox/outbox.module';
import { PersistenceModule } from '../persistence.module';
import { CreateReservationUseCase } from './application/create-reservation.use-case';
import { GetReservationQuery } from './application/get-reservation.query';
import { ReservationsController } from './http/reservations.controller';

@Module({
  imports: [PersistenceModule, OutboxModule],
  controllers: [ReservationsController],
  providers: [CreateReservationUseCase, GetReservationQuery],
})
export class ReservationsModule {}
