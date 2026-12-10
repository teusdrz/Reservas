import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ErrorCode } from '../../domain/error-codes';
import { DomainError } from '../../domain/errors';
import { BrokerUnavailableError } from '../messaging/rabbitmq.connection';
import { isMongoUnavailableError } from '../mongo/mongo-errors';
import { MetricsRegistry } from '../observability/metrics.registry';
import { ERROR_CODE_BY_HTTP_STATUS, HTTP_STATUS_BY_ERROR_CODE } from './error-http-mapping';
import { routeOf } from './route-of';

export interface ErrorBody {
  readonly code: ErrorCode;
  readonly message: string;
}

interface Problem {
  readonly status: number;
  readonly body: ErrorBody;
  readonly headers?: Record<string, string>;
}

/**
 * Todo erro vira `{ code, message }`. Erros inesperados nunca vazam stack/detalhes
 * internos ao cliente (apenas ao log, correlacionado por trace_id).
 */
@Catch()
@Injectable()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  constructor(private readonly metrics: MetricsRegistry) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const problem = this.toProblem(exception);

    this.metrics.httpErrors.inc({
      route: routeOf(request),
      status_code: String(problem.status),
      code: problem.body.code,
    });
    if (problem.status >= 500) {
      this.logger.error({ msg: 'request failed', route: routeOf(request), err: exception });
    }
    if (response.headersSent) return;
    for (const [name, value] of Object.entries(problem.headers ?? {}))
      response.setHeader(name, value);
    response.status(problem.status).json(problem.body);
  }

  private toProblem(exception: unknown): Problem {
    if (exception instanceof DomainError) {
      return {
        status: HTTP_STATUS_BY_ERROR_CODE[exception.code],
        body: { code: exception.code, message: exception.message },
      };
    }
    if (exception instanceof HttpException) return fromHttpException(exception);
    const clientError = asClientError(exception);
    if (clientError) return clientError;
    if (exception instanceof BrokerUnavailableError || isMongoUnavailableError(exception)) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        body: {
          code: ErrorCode.SERVICE_UNAVAILABLE,
          message: 'Serviço temporariamente indisponível',
        },
        headers: { 'Retry-After': '1' },
      };
    }
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { code: ErrorCode.INTERNAL_ERROR, message: 'Erro interno inesperado' },
    };
  }
}

/**
 * Erros do body-parser (http-errors: `expose`, `status`) chegam crus ao filtro,
 * ex.: corpo acima do limite (413) ou charset/encoding não suportado (415).
 */
function asClientError(exception: unknown): Problem | null {
  if (typeof exception !== 'object' || exception === null) return null;
  const { status, expose } = exception as { status?: unknown; expose?: unknown };
  if (expose !== true || typeof status !== 'number' || status < 400 || status >= 500) return null;
  const code = ERROR_CODE_BY_HTTP_STATUS[status] ?? ErrorCode.VALIDATION_ERROR;
  const message =
    status === 413 ? 'Corpo da requisição excede o tamanho máximo' : 'Requisição inválida';
  return { status, body: { code, message } };
}

function fromHttpException(exception: HttpException): Problem {
  const status = exception.getStatus();
  const code =
    ERROR_CODE_BY_HTTP_STATUS[status] ??
    (status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.VALIDATION_ERROR);
  return { status, body: { code, message: messageFor(exception, status) } };
}

function messageFor(exception: HttpException, status: number): string {
  if (status === 404) return 'Recurso não encontrado';
  if (status === 413) return 'Corpo da requisição excede o tamanho máximo';
  if (status === 400 && exception.cause instanceof SyntaxError) {
    return 'Corpo da requisição não é um JSON válido';
  }
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  if (Array.isArray(message)) return message.join('; ');
  return typeof message === 'string' ? message : exception.message;
}
