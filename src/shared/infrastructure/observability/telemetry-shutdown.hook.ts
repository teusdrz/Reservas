import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { shutdownTelemetry } from './telemetry-handle';

/**
 * No SIGTERM o Nest fecha a aplicação e re-emite o sinal (o processo morre sem
 * 'beforeExit'). O flush de spans/logs precisa acontecer dentro do ciclo de shutdown.
 */
@Injectable()
export class TelemetryShutdownHook implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await shutdownTelemetry().catch(() => undefined);
  }
}
