import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { loadConfig } from '../../config/app-config';
import { shutdownTelemetry } from '../../shared/infrastructure/observability/telemetry-handle';
import { createApiApplication } from './bootstrap';

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // fail-fast antes de abrir qualquer conexão
  const app = await createApiApplication(config);
  const logger = new Logger('Bootstrap');
  config.warnings.forEach((warning) => logger.warn(warning));

  const server = app.getHttpServer();
  // Keep-alive maior que o do balanceador evita 502 por conexão reaproveitada fechada.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  await app.listen(config.http.port, '0.0.0.0');
  logger.log({ msg: 'api listening', port: config.http.port, instance: config.instanceId });
}

bootstrap().catch(async (error: unknown) => {
  new Logger('Bootstrap').error({ msg: 'api failed to start', err: error });
  await shutdownTelemetry().catch(() => undefined);
  process.exit(1);
});
