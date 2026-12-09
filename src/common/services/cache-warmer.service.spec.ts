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
import * as Sentry from '@sentry/nestjs';

vi.mock('@sentry/nestjs', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

/** In-memory stand-in for CacheService (app.module.ts registers the default in-memory cache-manager store). */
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
  let balanceService: { fetchBalancesByConfig: ReturnType<typeof vi.fn> };
  let stablecoinsService: { getStablecoins: ReturnType<typeof vi.fn> };
  let warmer: CacheWarmerService;
  let reserveController: ReserveController;
  let stablecoinsController: StablecoinsController;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));

    cache = new InMemoryCacheService();

    vi.mocked(Sentry.captureException).mockClear();

    balanceService = {
      fetchBalancesByConfig: vi.fn(async (config: ReserveAddressConfig) => [
        balanceFor(config, RESERVE_ADDRESS_CONFIGS.indexOf(config)),
      ]),
    };
    reserveService = new ReserveService(balanceService as unknown as ReserveBalanceService);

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

  /** Run one warm, as one new block on a watched chain triggers it. */
  const warmOnce = (chain: Chain) =>
    (warmer as unknown as { warmChainSpecificCache(chain: Chain): Promise<void> }).warmChainSpecificCache(chain);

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

    expect(warmedChains).toEqual(configuredChains);
    expect(assets).toHaveLength(RESERVE_ADDRESS_CONFIGS.length);
  });

  it('writes totals that match the fixture balances', async () => {
    const warmed = await warmAndReadEntries();
    const n = RESERVE_ADDRESS_CONFIGS.length;
    // The fixture gives config i a USD value of (i + 1) * 1000, so the total is 1000 * n(n+1)/2.
    const expectedTotal = (1000 * n * (n + 1)) / 2;

    const holdings = warmed.holdings as { total_holdings_usd: number; assets: AssetBalance[] };
    expect(holdings.total_holdings_usd).toBe(expectedTotal);
    expect(holdings.assets.reduce((sum, asset) => sum + asset.usdValue, 0)).toBe(expectedTotal);

    const stats = warmed.stats as { total_reserve_value_usd: number; collateralization_ratio: number };
    expect(stats.total_reserve_value_usd).toBe(expectedTotal);
    expect(stats.collateralization_ratio).toBe(expectedTotal / STABLECOINS.total_supply_usd);
  });

  it('serves exactly what the controllers compute for every key it warms', async () => {
    const warmed = await warmAndReadEntries();
    const computed = await computeEndpointsWithoutCache();

    for (const [endpoint, entry] of Object.entries(warmed)) {
      expect(entry, `warmer did not write the ${endpoint} key`).toBeDefined();
    }
    expect(warmed).toEqual(computed);
  });

  it('keeps the previous reserve entries and reports once when the holdings fetch fails', async () => {
    const seeded = {
      [CACHE_KEYS.RESERVE_HOLDINGS]: { seeded: 'holdings' },
      [CACHE_KEYS.RESERVE_COMPOSITION]: { seeded: 'composition' },
      [CACHE_KEYS.RESERVE_HOLDINGS_GROUPED]: { seeded: 'grouped' },
      [CACHE_KEYS.RESERVE_STATS]: { seeded: 'stats' },
    };
    for (const [key, value] of Object.entries(seeded)) cache.store.set(key, value);
    cache.store.set(CACHE_KEYS.STABLECOINS, { seeded: 'stablecoins' });
    vi.spyOn(reserveService, 'getReserveHoldings').mockRejectedValue(new Error('Request reserve-holdings timed out'));

    await warmOnce(Chain.CELO);

    for (const [key, value] of Object.entries(seeded)) {
      expect(cache.store.get(key), `${key} was overwritten`).toEqual(value);
    }
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    // Only the stablecoins entry fetched stablecoins: the stats entry did not start its own fetch.
    expect(stablecoinsService.getStablecoins).toHaveBeenCalledTimes(1);
    expect(cache.store.get(CACHE_KEYS.STABLECOINS)).toEqual(STABLECOINS);
  });

  it('fetches the holdings of every reserve address once per warm', async () => {
    await warmOnce(Chain.ETHEREUM);

    expect(balanceService.fetchBalancesByConfig).toHaveBeenCalledTimes(RESERVE_ADDRESS_CONFIGS.length);
  });
});
