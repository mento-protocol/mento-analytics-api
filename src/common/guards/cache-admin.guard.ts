import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { API_KEY_HEADER, CACHE_ADMIN_API_KEY } from '@common/constants/auth.constants';

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * Requires the cache admin key in the `x-api-key` header.
 * Without a configured key every request is refused.
 */
@Injectable()
export class CacheAdminGuard implements CanActivate {
  private readonly logger = new Logger(CacheAdminGuard.name);
  private readonly expectedHash: Buffer | null;

  constructor(configService: ConfigService) {
    // Secrets added with a trailing newline would otherwise never match a header value
    const expectedKey = configService.get<string>(CACHE_ADMIN_API_KEY)?.trim();
    this.expectedHash = expectedKey ? sha256(expectedKey) : null;

    if (!this.expectedHash) {
      this.logger.warn(`${CACHE_ADMIN_API_KEY} is not set; cache clearing is disabled`);
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const providedKey = context.switchToHttp().getRequest<Request>().headers[API_KEY_HEADER];

    // Comparing fixed-length hashes keeps the comparison constant-time for any input length
    if (
      !this.expectedHash ||
      typeof providedKey !== 'string' ||
      !timingSafeEqual(sha256(providedKey), this.expectedHash)
    ) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
