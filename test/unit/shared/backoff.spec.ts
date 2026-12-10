import { fullJitterBackoff } from '../../../src/shared/application/backoff';

describe('fullJitterBackoff', () => {
  const policy = { baseMs: 100, maxMs: 1_000 };

  it('cresce exponencialmente até o teto', () => {
    const max = () => 0.999999;
    expect(fullJitterBackoff(1, policy, max)).toBe(99);
    expect(fullJitterBackoff(2, policy, max)).toBe(199);
    expect(fullJitterBackoff(3, policy, max)).toBe(399);
    expect(fullJitterBackoff(10, policy, max)).toBe(999);
  });

  it('aplica jitter completo (pode ser zero)', () => {
    expect(fullJitterBackoff(5, policy, () => 0)).toBe(0);
  });

  it('nunca ultrapassa o teto, para qualquer tentativa', () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const delay = fullJitterBackoff(attempt, policy);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThan(policy.maxMs);
    }
  });
});
