/**
 * Leitura tipada e validada de variáveis de ambiente.
 *
 * Falhar rápido (fail-fast) na subida é preferível a descobrir uma configuração
 * inválida no meio de um pico de vendas.
 */
export type Env = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

interface NumberBounds {
  readonly min?: number;
  readonly max?: number;
}

function raw(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function assertBounds(name: string, value: number, bounds: NumberBounds): number {
  if (bounds.min !== undefined && value < bounds.min) {
    throw new ConfigError(`${name}=${value} deve ser >= ${bounds.min}`);
  }
  if (bounds.max !== undefined && value > bounds.max) {
    throw new ConfigError(`${name}=${value} deve ser <= ${bounds.max}`);
  }
  return value;
}

export function readString(env: Env, name: string, fallback: string): string {
  return raw(env, name) ?? fallback;
}

export function readInt(
  env: Env,
  name: string,
  fallback: number,
  bounds: NumberBounds = {},
): number {
  const value = raw(env, name);
  if (value === undefined) return assertBounds(name, fallback, bounds);
  if (!/^-?\d+$/.test(value))
    throw new ConfigError(`${name} deve ser um inteiro (recebido "${value}")`);
  return assertBounds(name, Number(value), bounds);
}

export function readFloat(
  env: Env,
  name: string,
  fallback: number,
  bounds: NumberBounds = {},
): number {
  const value = raw(env, name);
  if (value === undefined) return assertBounds(name, fallback, bounds);
  const parsed = Number(value);
  if (!Number.isFinite(parsed))
    throw new ConfigError(`${name} deve ser numérico (recebido "${value}")`);
  return assertBounds(name, parsed, bounds);
}

export function readIntList(
  env: Env,
  name: string,
  fallback: readonly number[],
  bounds: NumberBounds = {},
): readonly number[] {
  const value = raw(env, name);
  if (value === undefined) return fallback;
  return value.split(',').map((item, index) => {
    const trimmed = item.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ConfigError(
        `${name}[${index}] deve ser um inteiro positivo (recebido "${trimmed}")`,
      );
    }
    return assertBounds(`${name}[${index}]`, Number(trimmed), bounds);
  });
}
