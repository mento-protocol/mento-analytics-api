import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CacheService } from '@common/services/cache.service';
import { CacheController } from './cache.controller';

const KEY = 'test-cache-admin-key';
const DELETE_ROUTES = ['/api/v1/cache/clear-all', '/api/v1/cache/clear/stablecoins'];

describe('CacheController', () => {
  let app: INestApplication;
  const cacheService = {
    clearAllCache: vi.fn().mockResolvedValue({ success: true, clearedKeys: ['stablecoins'] }),
    clearCacheKey: vi.fn().mockResolvedValue(true),
    isKnownCacheKey: vi.fn().mockReturnValue(true),
    getKnownCacheKeys: vi.fn().mockReturnValue(['stablecoins']),
  };

  async function startApp(configuredKey?: string) {
    const moduleRef = await Test.createTestingModule({
      controllers: [CacheController],
      providers: [
        { provide: CacheService, useValue: cacheService },
        { provide: ConfigService, useValue: { get: (name: string) => ({ CACHE_ADMIN_API_KEY: configuredKey })[name] } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return app.getHttpServer();
  }

  function expectNothingCleared() {
    expect(cacheService.clearAllCache).not.toHaveBeenCalled();
    expect(cacheService.clearCacheKey).not.toHaveBeenCalled();
  }

  afterEach(async () => {
    vi.clearAllMocks();
    await app?.close();
  });

  describe.each(DELETE_ROUTES)('DELETE %s', (route) => {
    it('returns 401 without a key', async () => {
      const server = await startApp(KEY);
      await request(server).delete(route).expect(401);
      expectNothingCleared();
    });

    it.each(['wrong', `${KEY}x`, KEY.slice(0, -1), ''])('returns 401 for the wrong key "%s"', async (key) => {
      const server = await startApp(KEY);
      await request(server).delete(route).set('x-api-key', key).expect(401);
      expectNothingCleared();
    });

    it('clears with the right key', async () => {
      const server = await startApp(KEY);
      const response = await request(server).delete(route).set('x-api-key', KEY).expect(200);
      expect(response.body).toEqual({ success: true, clearedKeys: ['stablecoins'] });
    });

    it('accepts the key when the configured value ends with a newline', async () => {
      const server = await startApp(`${KEY}\n`);
      await request(server).delete(route).set('x-api-key', KEY).expect(200);
    });

    it.each([undefined, '', ' \n'])('starts and refuses every request when the configured key is %j', async (key) => {
      const server = await startApp(key);
      await request(server).delete(route).expect(401);
      await request(server).delete(route).set('x-api-key', '').expect(401);
      await request(server).delete(route).set('x-api-key', 'undefined').expect(401);
      expectNothingCleared();
    });
  });

  it('lists the cache keys without a key', async () => {
    const server = await startApp(KEY);
    await request(server)
      .get('/api/v1/cache/keys')
      .expect(200, { keys: ['stablecoins'] });
  });
});
