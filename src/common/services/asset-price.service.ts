import { NonRetryableError } from '@/utils';
import { PRICE_SOURCES, PriceSource } from '@common/config/price-sources.config';
import { Injectable, Logger } from '@nestjs/common';
import { CoinMarketCapPriceFetcherService } from './coinmarketcap-price-fetcher.service';
import { DefiLlamaPriceFetcherService } from './defillama-price-fetcher.service';

const ALL_SOURCES = Object.entries(PRICE_SOURCES) as [string, PriceSource][];
const ALL_DEFILLAMA_IDS = ALL_SOURCES.map(([, source]) => source.defiLlamaId.toLowerCase());

/** After a failed DeFiLlama request, go straight to the fallback for this long instead of retrying again. */
const DEFILLAMA_FAILURE_BACKOFF_MS = 5 * 60 * 1000;

/**
 * Market USD prices for reserve assets, keyed by asset symbol (or an asset's `rateSymbol`).
 *
 * DeFiLlama is the primary source (free, no key): all configured price IDs are fetched in one
 * request and cached for an hour. CoinMarketCap is used only as a fallback for symbols DeFiLlama
 * cannot price, and only when COINMARKETCAP_API_KEY is set; missing symbols are batched into one
 * CMC request.
 */
@Injectable()
export class AssetPriceService {
  private readonly logger = new Logger(AssetPriceService.name);
  private defiLlamaFailedAt: number | null = null;

  constructor(
    private readonly defiLlamaPriceFetcher: DefiLlamaPriceFetcherService,
    private readonly coinMarketCapPriceFetcher: CoinMarketCapPriceFetcherService,
  ) {}

  /**
   * Get the USD price of one unit of `symbol`.
   * @throws if no source is configured for the symbol or no source returns a price.
   */
  async getUsdPrice(symbol: string): Promise<number> {
    const source = Object.prototype.hasOwnProperty.call(PRICE_SOURCES, symbol)
      ? PRICE_SOURCES[symbol as keyof typeof PRICE_SOURCES]
      : undefined;
    if (!source) {
      throw new NonRetryableError(`No price source configured for ${symbol}`);
    }

    const llamaPrices = await this.getDefiLlamaPrices();
    const llamaPrice = llamaPrices.get(source.defiLlamaId.toLowerCase());
    if (llamaPrice !== undefined) return llamaPrice;

    if (!this.coinMarketCapPriceFetcher.isConfigured()) {
      throw new Error(
        `No DeFiLlama price for ${symbol} (${source.defiLlamaId}) and the CoinMarketCap fallback is disabled`,
      );
    }

    // Serve a cached CMC price before refreshing other IDs, so a failed batch for unrelated IDs
    // cannot hide a price we already have.
    const cachedCmcPrice = this.coinMarketCapPriceFetcher
      .getCachedPricesByIds([source.coinMarketCapId])
      .get(source.coinMarketCapId);
    if (cachedCmcPrice !== undefined) return cachedCmcPrice;

    // Batch every symbol DeFiLlama could not price into one CMC request, so concurrent callers
    // share a single call (and a single credit) instead of one per symbol.
    const missingCmcIds = ALL_SOURCES.filter(([, s]) => !llamaPrices.has(s.defiLlamaId.toLowerCase())).map(
      ([, s]) => s.coinMarketCapId,
    );
    this.logger.warn(`DeFiLlama has no price for ${symbol}; falling back to CoinMarketCap`);

    const cmcPrices = await this.coinMarketCapPriceFetcher.getPricesByIds(missingCmcIds);
    const cmcPrice = cmcPrices.get(source.coinMarketCapId);
    if (cmcPrice === undefined) {
      throw new Error(`No price for ${symbol} from DeFiLlama or CoinMarketCap`);
    }
    return cmcPrice;
  }

  private async getDefiLlamaPrices(): Promise<Map<string, number>> {
    // A failed request already spent its retries (minutes of backoff). Skip new DeFiLlama requests for
    // a while so callers that price symbols one by one reach the fallback without repeating that wait.
    // Prices still cached from earlier requests stay usable throughout.
    if (this.defiLlamaFailedAt !== null && Date.now() - this.defiLlamaFailedAt < DEFILLAMA_FAILURE_BACKOFF_MS) {
      return this.defiLlamaPriceFetcher.getCachedPrices(ALL_DEFILLAMA_IDS);
    }
    try {
      const prices = await this.defiLlamaPriceFetcher.getPrices(ALL_DEFILLAMA_IDS);
      this.defiLlamaFailedAt = null;
      return prices;
    } catch (error) {
      this.defiLlamaFailedAt = Date.now();
      this.logger.warn(`DeFiLlama price request failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.defiLlamaPriceFetcher.getCachedPrices(ALL_DEFILLAMA_IDS);
    }
  }
}
