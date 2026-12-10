import { PreconditionRequiredError } from '../../../shared/domain/errors';

/** ETag forte com a versão do evento: "3". */
export function formatETag(version: number): string {
  return `"${version}"`;
}

const ENTITY_TAG_PATTERN = /^(?:"(\d{1,15})"|(\d{1,15}))$/;

/**
 * Interpreta o cabeçalho If-Match.
 *
 * - ausente/vazio → 428 (edição sem pré-condição permitiria lost update);
 * - "*"           → 428: por RFC 9110 "*" casa com qualquer versão, o que anularia
 *                   a proteção contra sobrescrita silenciosa exigida pela regra 4;
 * - inválido ou fraco (W/"1") → `undefined`: nunca casa com a versão atual (→ 412),
 *   pois If-Match exige comparação forte.
 */
export function parseIfMatch(header: string | undefined): number | undefined {
  const value = header?.trim() ?? '';
  if (value === '') {
    throw new PreconditionRequiredError(
      'Cabeçalho If-Match é obrigatório (use o ETag lido no GET)',
    );
  }
  if (value === '*') {
    throw new PreconditionRequiredError(
      'If-Match deve conter a versão explícita do evento; "*" não é aceito',
    );
  }
  const match = ENTITY_TAG_PATTERN.exec(value);
  if (!match) return undefined;
  return Number(match[1] ?? match[2]);
}
