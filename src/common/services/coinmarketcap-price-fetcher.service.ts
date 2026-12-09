import { withRetry, NonRetryableError } from '@/utils';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Sentry from '@sentry/nestjs';
import { RateLimiter } from 'limiter';

interface CMCQuotesResponse {
  data?: Record<
    string,
    {
      id: number;
      symbol: string;
      quote: {
        USD: {
          price: number | null;
          last_updated: string;
        };
      };
    }
  >;
  status: {
    error_code: number;
    error_message: string;
  };
}

const DEFAULT_COINMARKETCAP_API_URL = 'https://pro-api.coinmarketcap.com/v1';

/**
 * Optional CoinMarketCap fallback price source.
 *
 * Enabled only when COINMARKETCAP_API_KEY is set; the service starts without it. Prices are
 * looked up by CMC ID in one batched request (1 credit per call for up to 100 IDs), which fits
 * the free Basic tier (15k credits/month, 50 requests/minute).
 */
@Injectable()
export class CoinMarketCapPriceFetcherService {
  private readonly logger = new Logger(CoinMarketCapPriceFetcherService.name);
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;

  private readonly priceCache: Map<number, { price: number; timestamp: number }> = new Map();
  /** When a successful response last omitted each ID, so it is not re-requested on every lookup. */
  private readonly missCache: Map<number, number> = new Map();
  private readonly CACHE_DURATION = 60 * 60 * 1000; // 1 hour
  private readonly MISS_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes, so a transient omission recovers soon
  private readonly pendingRequests: Map<string, Promise<Map<number, number>>> = new Map();

  // Stay well under the Basic tier's 50 requests per minute.
  private readonly rateLimiter = new RateLimiter({
    tokensPerInterval: 30,
    interval: 'minute',
  });

  constructor(private readonly configService: ConfigService) {
    this.apiKey = this.getOptionalConfig('COINMARKETCAP_API_KEY');
    this.baseUrl = this.getOptionalConfig('COINMARKETCAP_API_URL') ?? DEFAULT_COINMARKETCAP_API_URL;
    if (!this.apiKey) {
      this.logger.log('COINMARKETCAP_API_KEY is not set; CoinMarketCap price fallback is disabled');
    }
  }

  private getOptionalConfig(key: string): string | undefined {
    const value = this.configService.get<string>(key)?.trim();
    if (!value || value === 'null' || value === 'undefined') return undefined;
    return value;
  }

  /** Whether an API key is configured, i.e. whether this fallback can be used. */
  isConfigured(): boolean {
    return this.apiKey !== undefined;
  }

  /**
   * Get USD prices for CoinMarketCap IDs. Cached IDs are served from memory; the rest are
   * fetched in one request. IDs without a price are absent from the result and are not
   * requested again for a few minutes.
   */
  async getPricesByIds(ids: number[]): Promise<Map<number, number>> {
    if (!this.apiKey) {
      throw new NonRetryableError('CoinMarketCap fallback is disabled: COINMARKETCAP_API_KEY is not set');
    }

    const uniqueIds = [...new Set(ids)];
    const result = this.getCachedPricesByIds(uniqueIds);
    const missing = uniqueIds.filter(
      (id) => !result.has(id) && !this.isFresh(this.missCache.get(id), this.MISS_CACHE_DURATION),
    );

    if (missing.length > 0) {
      const fetched = await this.fetchDeduplicated(missing.sort((a, b) => a - b));
      for (const id of missing) {
        const price = fetched.get(id);
        if (price !== undefined) result.set(id, price);
      }
    }

    return result;
  }

  /** Fresh cached USD prices for the given CoinMarketCap IDs, without any request. */
  getCachedPricesByIds(ids: number[]): Map<number, number> {
    const result = new Map<number, number>();
    for (const id of ids) {
      const cached = this.priceCache.get(id);
      if (cached && this.isFresh(cached.timestamp)) result.set(id, cached.price);
    }
    return result;
  }

  private isFresh(timestamp: number | undefined, duration = this.CACHE_DURATION): boolean {
    return timestamp !== undefined && Date.now() - timestamp < duration;
  }

  private async fetchDeduplicated(ids: number[]): Promise<Map<number, number>> {
    const key = ids.join(',');
    const pending = this.pendingRequests.get(key);
    if (pending) return pending;

    const request = withRetry(() => this.fetchPrices(ids), `Failed to fetch CoinMarketCap prices for IDs ${key}`, {
      maxRetries: 3,
      baseDelay: 5000,
    }).finally(() => this.pendingRequests.delete(key));
    this.pendingRequests.set(key, request);
    return request;
  }

  private async fetchPrices(ids: number[]): Promise<Map<number, number>> {
    await this.rateLimiter.removeTokens(1);

    let response: Response;

    try {
      const requestUrl = new URL(`${this.baseUrl}/cryptocurrency/quotes/latest`);
      requestUrl.searchParams.set('id', ids.join(','));
      // One delisted ID must not fail the whole batch.
      requestUrl.searchParams.set('skip_invalid', 'true');

      response = await fetch(requestUrl.toString(), {
        headers: {
          'X-CMC_PRO_API_KEY': this.apiKey!,
          Accept: 'application/json',
        },
      });
    } catch (error) {
      const description = `Failed to fetch prices for CoinMarketCap IDs ${ids.join(',')}`;
      this.logger.error(error, description);
      Sentry.captureException(error, {
        level: 'error',
        extra: {
          description,
        },
      });
      throw error;
    }

    const data = (await response.json()) as CMCQuotesResponse;

    if (data.status.error_code !== 0) {
      const errorMessage = `CoinMarketCap API error: ${data.status.error_message}`;
      const errorContext = {
        error_code: data.status.error_code,
        error_message: data.status.error_message,
      };

      // CMC 4xx-class errors (400 invalid ID, 401/403 auth, 402 payment) are permanent — don't retry.
      // 429 (rate limit) and 500+ should retry via the normal path.
      const code = data.status.error_code;
      const permanent = code >= 400 && code < 500 && code !== 429;
      if (permanent) {
        throw new NonRetryableError(errorMessage);
      }

      this.logger.error({ ...errorContext }, errorMessage);
      Sentry.captureException(new Error(errorMessage), {
        level: 'error',
        extra: {
          ...errorContext,
          description: errorMessage,
        },
      });
      throw new Error(errorMessage);
    }

    const prices = new Map<number, number>();
    const now = Date.now();
    for (const id of ids) {
      const price = data.data?.[String(id)]?.quote?.USD?.price;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue;
      prices.set(id, price);
      this.priceCache.set(id, { price, timestamp: now });
    }
    for (const id of ids) {
      if (prices.has(id)) this.missCache.delete(id);
      else this.missCache.set(id, now);
    }

    return prices;
  }
}
