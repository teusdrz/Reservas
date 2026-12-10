import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { Clock } from '../../../shared/domain/clock';
import { MetricsRegistry } from '../../../shared/infrastructure/observability/metrics.registry';
import { MongoReservationRepository } from '../../reservations/infrastructure/mongo-reservation.repository';
import { ExpireReservationsUseCase } from '../application/expire-reservations.use-case';

/**
 * Loop de expiração (em cada worker). Sem eleição de líder: a correção vem da
 * liquidação condicional no banco; várias réplicas apenas dividem o trabalho.
 * Jitter no intervalo evita que todas as réplicas varram ao mesmo tempo.
 */
@Injectable()
export class ExpirationScheduler implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(ExpirationScheduler.name);
  private timer?: NodeJS.Timeout;
  private currentTick?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly expireReservations: ExpireReservationsUseCase,
    private readonly reservations: MongoReservationRepository,
    private readonly metrics: MetricsRegistry,
    private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.currentTick;
  }

  private schedule(): void {
    if (this.stopped) return;
    const { sweepIntervalMs } = this.config.expiration;
    const jitter = Math.floor(Math.random() * sweepIntervalMs * 0.2);
    this.timer = setTimeout(() => {
      this.currentTick = this.tick().finally(() => {
        this.currentTick = undefined;
        this.schedule();
      });
    }, sweepIntervalMs + jitter);
  }

  private async tick(): Promise<void> {
    try {
      const cancelled = await this.expireReservations.execute(this.config.expiration.batchSize);
      if (cancelled > 0)
        this.logger.log({ msg: 'expired pending reservations cancelled', cancelled });
      await this.refreshGauges();
    } catch (error) {
      this.logger.error({ msg: 'expiration sweep failed', err: error });
    }
  }

  private async refreshGauges(): Promise<void> {
    const [pending, oldest] = await Promise.all([
      this.reservations.countPending(),
      this.reservations.oldestPendingCreatedAt(),
    ]);
    this.metrics.reservationsPending.set(pending);
    this.metrics.pendingOldestAge.set(
      oldest ? Math.max(0, (this.clock.now().getTime() - oldest.getTime()) / 1_000) : 0,
    );
  }
}
