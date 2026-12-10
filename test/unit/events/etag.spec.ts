import { formatETag, parseIfMatch } from '../../../src/modules/events/domain/etag';
import { PreconditionRequiredError } from '../../../src/shared/domain/errors';

describe('ETag / If-Match', () => {
  it('formata ETag forte', () => {
    expect(formatETag(3)).toBe('"3"');
  });

  it.each([
    ['"1"', 1],
    ['1', 1],
    [' "42" ', 42],
  ])('interpreta If-Match %p', (header, version) => {
    expect(parseIfMatch(header)).toBe(version);
  });

  it.each([undefined, '', '   ', '*'])('exige If-Match explícito (428) para %p', (header) => {
    expect(() => parseIfMatch(header)).toThrow(PreconditionRequiredError);
  });

  it.each(['W/"1"', '"abc"', '"1', '"1", "2"'])(
    'If-Match inválido/fraco nunca casa (412): %p',
    (header) => {
      expect(parseIfMatch(header)).toBeUndefined();
    },
  );
});
