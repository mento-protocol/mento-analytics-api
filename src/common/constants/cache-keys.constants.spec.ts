import { describe, it, expect } from 'vitest';
import { ALL_CACHE_KEYS } from './cache-keys.constants';
import { CACHE_CONFIG } from '../config/cache.config';

describe('ALL_CACHE_KEYS', () => {
  it('lists only prefixed string keys, so clearing the cache never receives a key factory', () => {
    for (const key of ALL_CACHE_KEYS) {
      expect(typeof key).toBe('string');
      expect(key.startsWith(CACHE_CONFIG.KEY_PREFIX)).toBe(true);
    }
  });
});
