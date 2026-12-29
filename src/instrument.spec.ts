import { beforeEach, describe, expect, it, vi } from 'vitest';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock('@sentry/nestjs', () => ({ init }));

describe('Sentry options', () => {
  beforeEach(async () => {
    vi.resetModules();
    init.mockClear();
    await import('./instrument');
  });

  it.each(['beforeSend', 'beforeSendTransaction'])('%s removes the API key header', (hook) => {
    const event = { request: { headers: { 'x-api-key': 'secret', accept: '*/*' } } };
    expect(init.mock.calls[0][0][hook](event).request.headers).toEqual({ accept: '*/*' });
  });

  it.each(['beforeSend', 'beforeSendTransaction'])('%s keeps events without a request', (hook) => {
    expect(init.mock.calls[0][0][hook]({ message: 'boom' })).toMatchObject({ message: 'boom' });
  });
});
