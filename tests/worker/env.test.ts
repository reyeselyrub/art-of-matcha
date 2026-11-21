import { loadConfig, parseOrigins } from '../../worker/env';
import { devEnv, TEST_TOKEN } from './helpers';

const keys = (c: ReturnType<typeof loadConfig>) => c.issues.map((i) => `${i.key}:${i.problem}`);

describe('environment validation', () => {
  it('accepts a complete Sandbox development config', () => {
    const c = loadConfig(devEnv());
    expect(c.appEnv).toBe('development');
    expect(c.square.environment).toBe('sandbox');
    expect(c.issues).toHaveLength(0);
  });

  it('lists every missing Square credential by name', () => {
    const c = loadConfig(devEnv({ SQUARE_APPLICATION_ID: undefined, SQUARE_ACCESS_TOKEN: '', SQUARE_LOCATION_ID: '   ' }));
    expect(keys(c)).toEqual(['SQUARE_APPLICATION_ID:missing', 'SQUARE_ACCESS_TOKEN:missing', 'SQUARE_LOCATION_ID:missing']);
  });

  it('treats an unknown or missing APP_ENV as production (fail safe)', () => {
    expect(loadConfig(devEnv({ APP_ENV: undefined })).appEnv).toBe('production');
    expect(loadConfig(devEnv({ APP_ENV: 'staging' })).appEnv).toBe('production');
  });

  it('refuses production Square in development and the Sandbox in production', () => {
    expect(keys(loadConfig(devEnv({ SQUARE_ENVIRONMENT: 'production' }))).includes('SQUARE_ENVIRONMENT:not_allowed')).toBe(true);
    expect(keys(loadConfig(devEnv({ APP_ENV: 'production' }))).includes('SQUARE_ENVIRONMENT:not_allowed')).toBe(true);
  });

  it('rejects a production application ID in the Sandbox', () => {
    const c = loadConfig(devEnv({ SQUARE_APPLICATION_ID: 'sq0idp-LIVEAPP' }));
    expect(keys(c)).toEqual(['SQUARE_APPLICATION_ID:invalid']);
  });

  it('rejects malformed values', () => {
    expect(keys(loadConfig(devEnv({ SQUARE_ACCESS_TOKEN: 'short' })))).toEqual(['SQUARE_ACCESS_TOKEN:invalid']);
    expect(keys(loadConfig(devEnv({ SQUARE_LOCATION_ID: '../v2/payments' })))).toEqual(['SQUARE_LOCATION_ID:invalid']);
    expect(keys(loadConfig(devEnv({ SQUARE_ENVIRONMENT: 'live' })))).toEqual(['SQUARE_ENVIRONMENT:invalid']);
  });

  it('never puts a credential value in an issue message', () => {
    const c = loadConfig(devEnv({ SQUARE_ACCESS_TOKEN: TEST_TOKEN + ' x', SQUARE_APPLICATION_ID: 'sq0idp-SECRETISH' }));
    const text = JSON.stringify(c.issues);
    expect(text.includes(TEST_TOKEN)).toBe(false);
    expect(text.includes('SECRETISH')).toBe(false);
  });

  it('parses allowed origins, dropping junk and paths', () => {
    expect(parseOrigins(' https://a.com/path , nonsense, http://localhost:5173 ,,ftp://x.com,https://a.com')).toEqual([
      'https://a.com',
      'http://localhost:5173',
    ]);
    expect(parseOrigins(undefined)).toEqual([]);
  });
});
