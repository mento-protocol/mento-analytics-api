import { Params } from 'nestjs-pino';
import { API_KEY_HEADER } from '@common/constants/auth.constants';

// Request-scoped log lines can include the request headers
const redact = [`req.headers["${API_KEY_HEADER}"]`];

export function getLocalPinoConfig(): Params {
  return {
    pinoHttp: {
      redact,
      transport: {
        target: 'pino-pretty',
        options: {
          singleLine: true,
        },
      },
    },
  };
}

export function getProductionPinoConfig(): Params {
  return {
    pinoHttp: {
      redact,
      autoLogging: false,
      timestamp: false,
      messageKey: 'message',
      formatters: {
        level(label) {
          const severityMap = {
            trace: 'DEBUG',
            debug: 'DEBUG',
            info: 'INFO',
            warn: 'WARNING',
            error: 'ERROR',
            fatal: 'CRITICAL',
          };
          return { severity: severityMap[label] || 'DEFAULT' };
        },
      },
    },
  };
}
