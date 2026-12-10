import { MongoError, MongoServerError } from 'mongodb';

export const DUPLICATE_KEY_ERROR_CODE = 11000;

export function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === DUPLICATE_KEY_ERROR_CODE;
}

export function hasErrorLabel(error: unknown, label: string): boolean {
  return error instanceof MongoError && error.hasErrorLabel(label);
}

/** Erros de conectividade/seleção de servidor: dependência indisponível (→ 503). */
export function isMongoUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return [
    'MongoServerSelectionError',
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoNotConnectedError',
  ].includes(error.name);
}
