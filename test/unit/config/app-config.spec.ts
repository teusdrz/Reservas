import { loadConfig } from '../../../src/config/app-config';
import { ConfigError } from '../../../src/config/env';

describe('loadConfig', () => {
  it('usa os padrões do desafio quando nada é informado', () => {
    const config = loadConfig({});
    expect(config.payment).toMatchObject({
      minLatencyMs: 200,
      maxLatencyMs: 1500,
      declineRate: 0.2,
      transientErrorRate: 0,
      retryDelaysMs: [1000, 4000, 16000],
      maxAttempts: 4,
    });
    expect(config.reservation.holdTtlSeconds).toBe(120);
    expect(config.http.port).toBe(3000);
    expect(config.warnings).toEqual([]);
  });

  it('lê as variáveis de pagamento do ambiente', () => {
    const config = loadConfig({
      PAYMENT_MIN_LATENCY_MS: '10',
      PAYMENT_MAX_LATENCY_MS: '20',
      PAYMENT_DECLINE_RATE: '1',
      PAYMENT_TRANSIENT_ERROR_RATE: '0.5',
      PAYMENT_RETRY_DELAYS_MS: '100, 200',
    });
    expect(config.payment).toMatchObject({
      minLatencyMs: 10,
      maxLatencyMs: 20,
      declineRate: 1,
      transientErrorRate: 0.5,
      retryDelaysMs: [100, 200],
      maxAttempts: 3,
    });
  });

  it.each([
    [{ PAYMENT_MIN_LATENCY_MS: '500', PAYMENT_MAX_LATENCY_MS: '100' }],
    [{ PAYMENT_DECLINE_RATE: '1.5' }],
    [{ PAYMENT_DECLINE_RATE: 'abc' }],
    [{ HOLD_TTL_SECONDS: '0' }],
    [{ PORT: '3.14' }],
    [{ PAYMENT_RETRY_DELAYS_MS: '100,x' }],
  ])('falha rápido com configuração inválida %j', (env) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it('avisa (sem falhar) quando o hold expira antes do pior caso de pagamento', () => {
    const config = loadConfig({ HOLD_TTL_SECONDS: '5' });
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain('HOLD_TTL_SECONDS');
  });

  it('ignora valores vazios e usa o padrão', () => {
    expect(loadConfig({ PAYMENT_DECLINE_RATE: '  ' }).payment.declineRate).toBe(0.2);
  });

  it('retorna configuração imutável', () => {
    const config = loadConfig({});
    expect(Object.isFrozen(config)).toBe(true);
  });
});
