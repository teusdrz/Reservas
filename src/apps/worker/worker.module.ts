import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ExpirationModule } from '../../modules/expiration/expiration.module';
import { PaymentsModule } from '../../modules/payments/payments.module';
import { CoreModule } from '../../shared/infrastructure/core.module';
import { HealthService } from '../../shared/infrastructure/health/health.service';
import { MetricsServer } from '../../shared/infrastructure/observability/metrics-server';

/** Composition root do processo worker (sem servidor HTTP público). */
@Module({
  imports: [CoreModule, PaymentsModule, ExpirationModule],
})
export class WorkerModule implements OnApplicationBootstrap {
  constructor(
    private readonly metricsServer: MetricsServer,
    private readonly health: HealthService,
  ) {}

  onApplicationBootstrap(): void {
    // Health do worker exposto na porta interna (usada pelo healthcheck do compose).
    this.metricsServer.route('/health/live', () =>
      Promise.resolve({ status: 200, body: this.health.liveness() }),
    );
    this.metricsServer.route('/health/ready', async () => {
      const report = await this.health.readiness();
      return { status: report.status === 'ok' ? 200 : 503, body: report };
    });
  }
}
