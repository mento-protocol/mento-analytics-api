import * as Sentry from '@sentry/nestjs';
import { API_KEY_HEADER } from '@common/constants/auth.constants';

/** Events carry the request headers; the API key must not leave the service */
function scrubApiKey<T extends Sentry.Event>(event: T): T {
  delete event.request?.headers?.[API_KEY_HEADER];
  return event;
}

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  release: process.env.RELEASE_VERSION || 'unknown',
  environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
  // Tracing
  tracesSampleRate: 1.0, //  Capture 100% of the transactions
  enabled: process.env.NODE_ENV !== 'development',
  beforeSend(event) {
    // Add release information to all events
    if (process.env.RELEASE_VERSION) {
      event.release = process.env.RELEASE_VERSION;
    }
    return scrubApiKey(event);
  },
  beforeSendTransaction: scrubApiKey,
});
