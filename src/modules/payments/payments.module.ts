import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { RandomSource } from '../../shared/application/random';
import { PersistenceModule } from '../persistence.module';
import { ProcessPaymentUseCase } from './application/process-payment.use-case';
import { PaymentGateway } from './domain/payment-gateway';
import { ReservationCreatedConsumer } from './infrastructure/reservation-created.consumer';
import { SimulatedPaymentGateway } from './infrastructure/simulated-payment-gateway';

@Module({
  imports: [PersistenceModule],
  providers: [
    {
      provide: PaymentGateway,
      inject: [APP_CONFIG, RandomSource],
      useFactory: (config: AppConfig, random: RandomSource) =>
        new SimulatedPaymentGateway(config.payment, random),
    },
    ProcessPaymentUseCase,
    ReservationCreatedConsumer,
  ],
})
export class PaymentsModule {}
