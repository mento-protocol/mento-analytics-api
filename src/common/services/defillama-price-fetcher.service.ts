import { withRetry } from '@/utils';
import { Injectable, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

interface DefiLlamaResponse {
  coins: Record<
    string,
    {
      decimals?: number;
      price: number;
      symbol: string;
      timestamp: number;
      confidence?: number;
    }
  >;
}

/**
 * Fetches USD prices from DeFiLlama's free, keyless coins API.
 *
 * Price IDs are either `chain:address` (e.g. "ethereum:0xa3931d71877c0e7a3148cb7eb4463524fec27fbd")
 * or `coingecko:<id>` (e.g. "coingecko:ethereum"). Several IDs are fetched in one request.
 */
@Injectable()
export class DefiLlamaPriceFetcherService {
  private readonly logger = new Logger(DefiLlamaPriceFetcherService.name);
  private readonly baseUrl = 'https://coins.llama.fi';

  private readonly priceCache: Map<string, { price: number; timestamp: number }> = new Map();
  private readonly CACHE_DURATION = 60 * 60 * 1000; // 1 hour
  private readonly pendingRequests: Map<string, Promise<Map<string, number>>> = new Map();

  /**
   * Get the USD price for a single DeFiLlama price ID.
   * @throws if DeFiLlama returns no price for the ID.
   */
  async getPrice(defiLlamaId: string): Promise<number> {
    const normalizedId = defiLlamaId.toLowerCase();
    const prices = await this.getPrices([normalizedId]);
    const price = prices.get(normalizedId);
    if (price === undefined) {
      throw new Error(`Price not found for DeFiLlama ID: ${normalizedId}`);
    }
    return price;
  }

  /**
   * Get USD prices for several DeFiLlama price IDs. Cached IDs are served from memory; the rest
   * are fetched in a single request. IDs DeFiLlama does not know are absent from the result.
   * @returns Map of lowercased price ID to USD price.
   */
  async getPrices(defiLlamaIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(defiLlamaIds.map((id) => id.toLowerCase()))];
    const result = new Map<string, number>();
    const missing: string[] = [];

    for (const id of ids) {
      const cached = this.priceCache.get(id);
      if (cached && Date.now() - cached.timestamp < this.CACHE_DURATION) {
        result.set(id, cached.price);
      } else {
        missing.push(id);
      }
    }

    if (missing.length > 0) {
      const fetched = await this.fetchDeduplicated(missing.sort());
      for (const id of missing) {
        const price = fetched.get(id);
        if (price !== undefined) result.set(id, price);
      }
    }

    return result;
  }

  private async fetchDeduplicated(ids: string[]): Promise<Map<string, number>> {
    const key = ids.join(',');
    const pending = this.pendingRequests.get(key);
    if (pending) return pending;

    const request = withRetry(() => this.fetchPrices(ids), `Failed to fetch prices for ${key} from DeFiLlama`, {
      maxRetries: 5,
      baseDelay: 5000,
    }).finally(() => this.pendingRequests.delete(key));
    this.pendingRequests.set(key, request);
    return request;
  }

  private async fetchPrices(ids: string[]): Promise<Map<string, number>> {
    let response: Response;
    const requestUrl = `${this.baseUrl}/prices/current/${ids.join(',')}`;

    try {
      response = await fetch(requestUrl, {
        headers: {
          Accept: 'application/json',
        },
      });
    } catch (error) {
      const description = `Failed to fetch prices for ${ids.join(',')} from DeFiLlama API`;
      this.logger.error(error, description);
      Sentry.captureException(error, {
        level: 'error',
        extra: { description },
      });
      throw error;
    }

    if (!response.ok) {
      const errorMessage = `DeFiLlama API error: ${response.status} ${response.statusText}`;
      this.logger.error(errorMessage);
      throw new Error(errorMessage);
    }

    const data = (await response.json()) as DefiLlamaResponse;
    const prices = new Map<string, number>();
    const now = Date.now();

    for (const [id, coin] of Object.entries(data.coins ?? {})) {
      const price = coin?.price;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue;
      const normalizedId = id.toLowerCase();
      prices.set(normalizedId, price);
      this.priceCache.set(normalizedId, { price, timestamp: now });
      this.logger.debug(`Fetched price for ${normalizedId}: $${price}`);
    }

    return prices;
  }
}
