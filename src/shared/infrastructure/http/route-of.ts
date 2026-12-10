import type { Request } from 'express';

/**
 * Rota-template (ex.: /events/:id) para labels de métricas. Usar a URL crua
 * explodiria a cardinalidade (um id por série) e derrubaria o Prometheus.
 */
export function routeOf(request: Request): string {
  const route = (request.route as { path?: unknown } | undefined)?.path;
  return typeof route === 'string' ? route : 'unmatched';
}
