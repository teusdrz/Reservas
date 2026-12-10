import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { MetricsRegistry } from './metrics.registry';

export type RouteHandler = () => Promise<{ status: number; body: unknown }>;

/**
 * Servidor HTTP interno (porta METRICS_PORT) para /metrics e health do worker.
 * Fica fora do balanceador: métricas internas não são expostas publicamente.
 */
@Injectable()
export class MetricsServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MetricsServer.name);
  private readonly routes = new Map<string, RouteHandler>();
  private server?: Server;

  constructor(
    private readonly metrics: MetricsRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  route(path: string, handler: RouteHandler): void {
    this.routes.set(path, handler);
  }

  async onApplicationBootstrap(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.keepAliveTimeout = 65_000;
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(this.config.metrics.port, '0.0.0.0', () => resolve());
    });
    this.logger.log({ msg: 'internal metrics server listening', port: this.config.metrics.port });
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (req.method !== 'GET')
        return send(res, 405, 'application/json', '{"code":"METHOD_NOT_ALLOWED"}');
      if (path === '/metrics') {
        return send(res, 200, this.metrics.contentType(), await this.metrics.render());
      }
      const handler = this.routes.get(path);
      if (!handler) return send(res, 404, 'application/json', '{"code":"NOT_FOUND"}');
      const { status, body } = await handler();
      return send(res, status, 'application/json', JSON.stringify(body));
    } catch (error) {
      this.logger.error({ msg: 'internal server handler failed', err: error });
      return send(res, 500, 'application/json', '{"code":"INTERNAL_ERROR"}');
    }
  }
}

function send(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(body);
}
