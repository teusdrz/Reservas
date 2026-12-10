import { Module } from '@nestjs/common';
import { PersistenceModule } from '../persistence.module';
import { ExpireReservationsUseCase } from './application/expire-reservations.use-case';
import { ExpirationScheduler } from './infrastructure/expiration.scheduler';

@Module({
  imports: [PersistenceModule],
  providers: [ExpireReservationsUseCase, ExpirationScheduler],
})
export class ExpirationModule {}
