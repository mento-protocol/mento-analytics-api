import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { ReserveController } from '@api/reserve/reserve.controller';
import { ReserveService } from '@api/reserve/services/reserve.service';
import { ReserveBalanceService } from '@api/reserve/services/reserve-balance.service';
import { RESERVE_ADDRESS_CONFIGS } from '@api/reserve/config/addresses.config';
import { StablecoinsService } from '@api/stablecoins/stablecoins.service';
import { StablecoinsController } from '@api/stablecoins/stablecoins.controller';
import { CACHE_KEYS } from '@common/constants';
import { AssetBalance, Chain, ReserveAddressConfig } from '@types';
import { CacheService } from './cache.service';
import { CacheWarmerService } from './cache-warmer.service';
import { ChainClientService } from './chain-client.service';

vi.mock('@sentry/nestjs', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

/** In-memory stand-in for the Redis-backed CacheService. */
class InMemoryCacheService {
  readonly store = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }

  clear() {
    this.store.clear();
  }
}

/** One balance per reserve address config, tagged with that config's chain. */
const balanceFor = (config: ReserveAddressConfig, index: number): AssetBalance => ({
  symbol: config.assets[0],
  reserveAddress: config.address,
  assetAddress: null,
  chain: config.chain,
  balance: String(index + 1),
  usdValue: (index + 1) * 1000,
  type: config.category,
});

const STABLECOINS = { total_supply_usd: 4_000, stablecoins: [] };

describe('CacheWarmerService', () => {
  let cache: InMemoryCacheService;
  let reserveService: ReserveService;
  let stablecoinsService: { getStablecoins: ReturnType<typeof vi.fn> };
  let warmer: CacheWarmerService;
  let reserveController: ReserveController;
  let stablecoinsController: StablecoinsController;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));

    cache = new InMemoryCacheService();

    const balanceService = {
      fetchBalancesByConfig: vi.fn(async (config: ReserveAddressConfig) => [
        balanceFor(config, RESERVE_ADDRESS_CONFIGS.indexOf(config)),
      ]),
    } as unknown as ReserveBalanceService;
    reserveService = new ReserveService(balanceService);

    stablecoinsService = { getStablecoins: vi.fn().mockResolvedValue(STABLECOINS) };

    const chainClientService = { watchBlocks: vi.fn() } as unknown as ChainClientService;
    const configService = {
      get: vi.fn((key: string) => (key === 'CACHE_WARMING_ENABLED' ? 'true' : undefined)),
    } as unknown as ConfigService;

    warmer = new CacheWarmerService(
      cache as unknown as CacheService,
      reserveService,
      stablecoinsService as unknown as StablecoinsService,
      chainClientService,
      configService,
    );
    reserveController = new ReserveController(
      reserveService,
      stablecoinsService as unknown as StablecoinsService,
      cache as unknown as CacheService,
    );
    stablecoinsController = new StablecoinsController(
      stablecoinsService as unknown as StablecoinsService,
      cache as unknown as CacheService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Every v1 key the warmer owns, keyed by the endpoint that serves it. */
  const WARMED_KEYS = {
    holdings: CACHE_KEYS.RESERVE_HOLDINGS,
    composition: CACHE_KEYS.RESERVE_COMPOSITION,
    grouped: CACHE_KEYS.RESERVE_HOLDINGS_GROUPED,
    stats: CACHE_KEYS.RESERVE_STATS,
    stablecoins: CACHE_KEYS.STABLECOINS,
  } as const;

  /**
   * Warm the cache and return the raw entries the warmer wrote. Read from the store directly:
   * going through the controllers would hide a missing key, since they compute on a miss.
   */
  const warmAndReadEntries = async () => {
    await warmer.onModuleInit();
    return Object.fromEntries(
      Object.entries(WARMED_KEYS).map(([endpoint, key]) => [endpoint, cache.store.get(key)]),
    ) as Record<keyof typeof WARMED_KEYS, unknown>;
  };

  /** Compute each endpoint's response with an empty cache (the controller's own path). */
  const computeEndpointsWithoutCache = async () => {
    const read = async <T>(fn: () => Promise<T>) => {
      cache.clear();
      return fn();
    };
    return {
      holdings: await read(() => reserveController.getReserveHoldings()),
      composition: await read(() => reserveController.getReserveComposition()),
      grouped: await read(() => reserveController.getGroupedReserveHoldings()),
      stats: await read(() => reserveController.getReserveStats()),
      stablecoins: await read(() => stablecoinsController.getStablecoins()),
    };
  };

  it('writes a v1 holdings entry with the same shape as the controller response', async () => {
    await warmer.onModuleInit();

    const warmed = cache.store.get(CACHE_KEYS.RESERVE_HOLDINGS);

    expect(Array.isArray(warmed)).toBe(false);
    expect(warmed).toEqual({
      total_holdings_usd: expect.any(Number),
      assets: expect.any(Array),
    });
  });

  it('covers every chain the reserve service covers, including Monad and Polygon', async () => {
    await warmer.onModuleInit();

    // Read the assets regardless of shape so chain coverage is checked independently of the shape test.
    const warmed = cache.store.get(CACHE_KEYS.RESERVE_HOLDINGS) as AssetBalance[] | { assets: AssetBalance[] };
    const assets = Array.isArray(warmed) ? warmed : warmed.assets;

    const configuredChains = new Set(RESERVE_ADDRESS_CONFIGS.map((config) => config.chain));
    const warmedChains = new Set(assets.map((asset) => asset.chain));

    expect(configuredChains.has(Chain.MONAD)).toBe(true);
    expect(configuredChains.has(Chain.POLYGON)).toBe(true);
    expect(warmedChains).toEqual(configuredChains);
    expect(assets).toHaveLength(RESERVE_ADDRESS_CONFIGS.length);
  });

  it('serves exactly what the controllers compute for every key it warms', async () => {
    const warmed = await warmAndReadEntries();
    const computed = await computeEndpointsWithoutCache();

    for (const [endpoint, entry] of Object.entries(warmed)) {
      expect(entry, `warmer did not write the ${endpoint} key`).toBeDefined();
    }
    expect(warmed).toEqual(computed);
  });
});
