import { Module } from '@nestjs/common';
import { EventsModule } from '../../modules/events/events.module';
import { ReservationsModule } from '../../modules/reservations/reservations.module';
import { CoreModule } from '../../shared/infrastructure/core.module';
import { HealthController } from '../../shared/infrastructure/health/health.controller';

/** Composition root do processo HTTP. */
@Module({
  imports: [CoreModule, EventsModule, ReservationsModule],
  controllers: [HealthController],
})
export class ApiModule {}
