import { performance } from 'node:perf_hooks';
import type { NextFunction, Request, Response } from 'express';
import type { MetricsRegistry } from '../observability/metrics.registry';
import { routeOf } from './route-of';

const IGNORED = /^\/health(\/|$)/;

/** Middleware Express: mede toda resposta (inclusive erros e 404) no evento 'finish'. */
export function httpMetricsMiddleware(metrics: MetricsRegistry) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (IGNORED.test(request.path)) return next();
    const startedAt = performance.now();
    response.once('finish', () => {
      metrics.httpRequestDuration.observe(
        {
          method: request.method,
          route: routeOf(request),
          status_code: String(response.statusCode),
        },
        (performance.now() - startedAt) / 1_000,
      );
    });
    next();
  };
}
