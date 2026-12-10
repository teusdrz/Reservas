import { Module } from '@nestjs/common';
import { EventRepository, SeatInventoryRepository } from './events/application/ports';
import { MongoEventRepository } from './events/infrastructure/mongo-event.repository';
import { MongoSeatInventoryRepository } from './events/infrastructure/mongo-seat-inventory.repository';
import { IdempotencyStore, ReservationRepository } from './reservations/application/ports';
import { MongoIdempotencyStore } from './reservations/infrastructure/mongo-idempotency.store';
import { MongoReservationRepository } from './reservations/infrastructure/mongo-reservation.repository';

/**
 * Liga as portas (classes abstratas da camada de aplicação) aos adaptadores MongoDB.
 * Trocar o banco = trocar este módulo; casos de uso não mudam.
 */
@Module({
  providers: [
    { provide: EventRepository, useClass: MongoEventRepository },
    { provide: SeatInventoryRepository, useClass: MongoSeatInventoryRepository },
    MongoReservationRepository,
    { provide: ReservationRepository, useExisting: MongoReservationRepository },
    { provide: IdempotencyStore, useClass: MongoIdempotencyStore },
  ],
  exports: [
    EventRepository,
    SeatInventoryRepository,
    ReservationRepository,
    MongoReservationRepository,
    IdempotencyStore,
  ],
})
export class PersistenceModule {}
