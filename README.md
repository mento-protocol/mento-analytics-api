# Mento Analytics API

The Mento Analytics API is a service designed to provide real-time analytics for the Mento Protocol's stablecoins and reserve assets across multiple blockchains (Celo, Ethereum, and Bitcoin). It serves as the data backbone for the [Mento Reserve dashboard](https://reserve.mento.org), offering insights into reserve holdings and stablecoin metrics.

The API can be used by consumers to fetch information about Mento Stables, the Reserve and its composition.

- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
- [Key Features](#key-features)
- [Project Structure](#project-structure)
- [System Architecture](#system-architecture)
- [API Documentation](#api-documentation)
- [Data Sources \& Updates](#data-sources--updates)
  - [Data Sources](#data-sources)
  - [Data Update Frequency](#data-update-frequency)
  - [Cache Management](#cache-management)
- [Configuration Guide](#configuration-guide)
  - [Adding New Stablecoins](#adding-new-stablecoins)
  - [Managing Reserve Addresses](#managing-reserve-addresses)
  - [Adding Reserve Assets](#adding-reserve-assets)
- [Deployment](#deployment)
  - [Production Deployment](#production-deployment)
  - [Preview Deployments](#preview-deployments)
- [Monitoring \& Logs](#monitoring--logs)
  - [Application Logs](#application-logs)
  - [Monitoring Dashboards](#monitoring-dashboards)
  - [Sentry Releases](#sentry-releases)
- [Contributing](#contributing)
- [License](#license)

## Getting Started

### Prerequisites

- Node.js
- pnpm

### Installation

```bash
# 1. Install dependencies
pnpm install

# 2. Copy and populate .env
cp .env.example .env

# 3. Fill in all missing env vars in .env

# 4. Start development server
pnpm run start:dev

# 5. Build for production
pnpm run build

# 6. Start production server
pnpm run start:prod
```

## Key Features

- **Stablecoin Analytics:** Tracks the total supply of all Mento stables
- **Multi-Chain Reserve Tracking:** Monitors reserve assets across Celo, Ethereum and Bitcoin networks
- **Reserve Composition Analysis:** Detailed breakdown of reserve holdings and their USD values
- **Collateralization Metrics**: Real-time tracking of reserve-to-stablecoin ratios
- **Automated Cache Management**: Optimized data delivery with cache warming
- **Health Monitoring**: System health checks across all integrated services

## Project Structure

Below is the project structure:

```bash
src/
├── app.module.ts            # Root module
├── main.ts                  # Entry point
├── api/                     # API features
│   ├── stablecoins/         # Stablecoin-related endpoints
│   ├── reserve/             # Reserve-related endpoints
│   └── health/              # Health check endpoints
├── common/
│   └── services/            # Shared services
├── types/                   # Shared types/interfaces
└── utils/                   # Utility functions
```

## System Architecture

The Mento Analytics API is hosted on Google Cloud Platform (GCP) using Cloud Run with logging handled by Cloud Logging. The diagram below illustrates the high-level architecture and data flow:

![Mento Analytics API Overview](docs/architecture.png)

## API Documentation

Detailed documentation for the API endpoints is available at `/docs` when running the application.

## Data Sources & Updates

### Data Sources

- On-chain data from multiple networks:
  - Celo: Mento SDK beta + Infura
  - Ethereum: Mento SDK beta + Infura
  - Bitcoin: Blockchain.info & Blockstream
- Price feeds: DeFiLlama coins API (free, no key) for asset pricing, with an optional CoinMarketCap fallback when `COINMARKETCAP_API_KEY` is set
- Exchange rate data: API Layer exchange rates API

### Data Update Frequency

The v1 reserve and stablecoins responses are cached in memory on each instance. An entry lives for 1 hour. After it expires, the next request recomputes the response and caches it again. There is no scheduled refresh.

### Cache Management

When `CACHE_WARMING_ENABLED=true`, each instance warms the v1 caches:

1. At instance start, before the server listens.
2. Once per watched chain (Celo and Ethereum), on the first new block the instance sees. The block threshold for the next block-triggered refresh is about 135 days, so in practice an instance does not refresh again. Each refresh covers the reserve holdings of all chains; a Celo-triggered refresh also warms the stablecoins entry.

`DELETE /api/v1/cache/clear-all` and `DELETE /api/v1/cache/clear/:key` remove entries on the instance that serves the request. Both require the value of `CACHE_ADMIN_API_KEY` in the `x-api-key` header and answer `401` otherwise. When the variable is not set, they refuse every request. See the [Environment Variables Guide](docs/environment-variables.md#cache-admin-key).

## Configuration Guide

### Adding New Stablecoins

Stablecoins are fetched directly from the blockchain using the Mento SDK. Additional information is required for the price and image.

1. Add a fiat ticker for the stablecoin in the [SDK repo](https://github.com/mento-protocol/mento-sdk/blob/7656050794eef5609193cbafd53ea23f04df4d09/src/constants/stableTokenMetadata.ts#L13)
2. Publish the new sdk package version and update the version in the API repo
3. Add an svg image for the stablecoin to the [tokens directory](https://github.com/mento-protocol/mento-analytics-api/tree/main/public/tokens), ensuring the filename matches the symbol.
4. Deploy changes and verify in `/stablecoins` endpoint

### Managing Reserve Addresses

1. Update addresses in `api/reserve/config/addresses.config.ts`
2. Deploy changes and verify in `/reserve` endpoints

### Adding Reserve Assets

Reserve assets are fetched directly from the blockchain using the Mento SDK. However the metadata is needed to enrich the data. This is hardcoded to reduce the number of external calls.

1. Add asset configuration to `api/reserve/config/assets.config.ts`
2. Deploy changes and verify in `/reserve` endpoints

## Deployment

The Mento Analytics API is automatically deployed to [Google Cloud Run](https://console.cloud.google.com/run/detail/us-central1/mento-analytics-api/observability/metrics?project=mento-prod) when PRs are merged into the `main` branch.

### Production Deployment

1. When code is pushed or merged to the `main` branch, a CI/CD pipeline is triggered
2. Production deployment jobs are serialized and queued; each run rechecks the current `main` head before publishing so stale queued runs cannot route traffic or retag after newer commits
3. The pipeline compares the current commit with the commit label on the single Cloud Run revision currently receiving traffic. If Docker-relevant files changed (`Dockerfile`, package files, lockfile, `src/**`, or `tsconfig.json`), it builds a Docker container using the [Dockerfile](./Dockerfile) and pushes it to the [Google Artifact Registry](https://console.cloud.google.com/artifacts?referrer=search&project=mento-prod) with the commit SHA tag
4. If only deployment/runtime metadata changed, the pipeline redeploys the single serving Cloud Run revision's image instead of rebuilding; traffic splits fail fast because there is no single safe image to reuse
5. The selected container is deployed to [Cloud Run](https://console.cloud.google.com/run/detail/us-central1/mento-analytics-api/observability/metrics?project=mento-prod) without traffic, then the workflow rechecks `main` and routes production traffic to the latest ready revision only if the run is still current
6. After a newly built image deploys successfully and receives traffic, the pipeline advances the mutable `latest` tag to that commit SHA image
7. Deployment status can be monitored in [Google Cloud Build](https://console.cloud.google.com/cloud-build/builds?project=mento-prod)

### Preview Deployments

Opening or updating a pull request automatically creates a preview deployment:

- **Automatic**: Each PR gets its own isolated Cloud Run service
- **PR Integration**: Pull requests receive comments with preview URLs
- **Auto-cleanup**: Preview deployments are deleted when PRs are merged or closed

See [Preview Deployments Documentation](docs/preview-deployments.md) for setup and usage details.

## Monitoring & Logs

### Application Logs

- Get logs from the command line: `npm run logs` (which is just a shortcut for `./scripts/get-logs.sh`)
- [Cloud Console Service Logs](https://console.cloud.google.com/run/detail/us-central1/mento-analytics-api/observability/logs?invt=AbmVMA&project=mento-prod)

### Monitoring Dashboards

- [Google Cloud Run Service Monitoring](https://console.cloud.google.com/run/detail/us-central1/mento-analytics-api/observability/metrics?invt=AbmVMA&project=mento-prod)
- [Sentry error tracking](https://mento-labs.sentry.io/insights/projects/analytics-api/?project=4508518701268992)
- Health checks: `/health` endpoint

### Sentry Releases

The Analytics API integrates with Sentry for enhanced error tracking:

- Automatic source map uploads during deployment
- Release tracking for issue resolution
- Deployment tracking in Sentry

See [Sentry Releases Documentation](docs/sentry-releases.md) for setup and usage details.

## Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
