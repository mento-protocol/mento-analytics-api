# Environment Variables Guide

## Overview

This guide explains how environment variables are managed across different environments in the Mento Analytics API.

## Environment Strategy

We use a **per-environment secrets** approach:

| Environment | Secret Names | Purpose                                    |
| ----------- | ------------ | ------------------------------------------ |
| Production  | `*-prod`     | Production secrets with full quotas        |
| Preview     | `*-preview`  | Shared secrets for all preview deployments |
| Local Dev   | `.env` file  | Developer's personal keys                  |

## Required Environment Variables

### API URLs (Public, stored as env vars)

Default values are defined in `.env.example`

### API Keys (Sensitive, stored in Secret Manager)

- `EXCHANGE_RATES_API_KEY`: Exchange rates API authentication
- `COINMARKETCAP_API_KEY` (optional): CoinMarketCap API key. Prices come from DeFiLlama (free, no key); when this key is set, CoinMarketCap is used as a fallback for assets DeFiLlama cannot price (one batched request, fits the free Basic tier). Without it the service starts normally and the fallback is disabled.
- `CACHE_ADMIN_API_KEY` (optional): Key for the cache-clearing endpoints. Without it the service starts normally and those endpoints refuse every request. See [Cache Admin Key](#cache-admin-key).

### RPC URLs (Sensitive, stored in Secret Manager)

- `CELO_RPC_URL`: Celo network RPC endpoint with API key
- `ETH_RPC_URL`: Ethereum network RPC endpoint with API key

### Runtime Configuration

- `NODE_ENV`: `production` | `development`
- `PORT`: Server port (default: 8080)
- `RELEASE_VERSION`: Version identifier for Sentry
- `SENTRY_DSN`: Sentry error tracking DSN (optional)

## Secret Management Best Practices

### 1. Use Environment-Specific Secrets

```bash
# Production secrets
coinmarketcap-api-key-prod
exchange-rates-api-key-prod
celo-rpc-url-prod
eth-rpc-url-prod
cache-admin-api-key-prod

# Preview secrets (shared by all preview deployments)
coinmarketcap-api-key-preview
exchange-rates-api-key-preview
celo-rpc-url-preview
eth-rpc-url-preview
```

### 2. Grant Minimal Access

```bash
# Only grant access to the service accounts that need it
gcloud secrets add-iam-policy-binding SECRET_NAME \
  --member="serviceAccount:SA_EMAIL" \
  --role="roles/secretmanager.secretAccessor"
```

### 3. Version Management

```bash
# Always use 'latest' in deployments for easy rotation
--set-secrets="API_KEY=secret-name:latest"

# Rotate secrets by adding new versions
echo -n 'NEW_KEY' | gcloud secrets versions add secret-name --data-file=-
```

## Setting Up Environments

### Production

Production secrets should be set up by your infrastructure team with appropriate access controls.

#### Cache Admin Key

`cloudbuild.yaml` references the secret `cache-admin-api-key-prod`. A production deployment fails if the secret has no version or the Cloud Run service account cannot read it, so create it before the first deployment that references it:

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create cache-admin-api-key-prod \
  --project=mento-prod --replication-policy=automatic --data-file=-

gcloud secrets add-iam-policy-binding cache-admin-api-key-prod \
  --project=mento-prod \
  --member="serviceAccount:SA_EMAIL" \
  --role="roles/secretmanager.secretAccessor"
```

Instances read the key at startup. After adding a new secret version, redeploy: until then, instances started before and after the change accept different keys.

Preview deployments do not set this key, so cache clearing is disabled there.

### Preview Deployments

Run the unified setup script to configure all secrets:

```bash
./scripts/setup-secrets.sh
```

This script will guide you through setting up both API keys and RPC URLs for your chosen environments.

For manual setup of individual secrets, use the gcloud commands shown in the script output.

### Local Development

Copy the example file and add your API keys:

```bash
cp .env.example .env
# Edit .env and add your API keys
```

The `.env.example` file includes all available options with documentation.

## Troubleshooting

### Missing Environment Variables

If the app fails with "X is not defined in environment variables":

1. Check if the secret exists:

   ```bash
   gcloud secrets list --filter="name:secret-name"
   ```

2. Verify the service account has access:

   ```bash
   gcloud secrets get-iam-policy secret-name
   ```

3. Check the Cloud Run service configuration:

   ```bash
   gcloud run services describe SERVICE_NAME --region=REGION
   ```

### Secret Access Denied

If you see permission errors:

1. Get the service account being used:

   ```bash
   gcloud run services describe SERVICE_NAME --format='value(spec.template.spec.serviceAccountName)'
   ```

2. Grant access:

   ```bash
   gcloud secrets add-iam-policy-binding SECRET_NAME \
     --member="serviceAccount:SA_EMAIL" \
     --role="roles/secretmanager.secretAccessor"
   ```
