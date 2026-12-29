import { Controller, Delete, Inject } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Logger, LoggerModule, Params } from 'nestjs-pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { getLocalPinoConfig, getProductionPinoConfig } from './logger.config';

@Controller()
class LoggingController {
  constructor(@Inject(Logger) private readonly logger: Logger) {}

  @Delete('log')
  log() {
    this.logger.log('inside a request');
  }
}

describe('logger config', () => {
  it.each<[string, () => Params]>([
    ['production', getProductionPinoConfig],
    ['local', getLocalPinoConfig],
  ])('redacts the API key header in the %s logs', async (_name, getConfig) => {
    const lines: string[] = [];
    // Capture the output instead of sending it to the pretty-print transport
    const options = { ...(getConfig().pinoHttp as object), transport: undefined };
    const stream = { write: (line: string) => void lines.push(line) };
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [options, stream], forRoutes: [LoggingController] })],
      controllers: [LoggingController],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    await request(app.getHttpServer()).delete('/log').set('x-api-key', 'secret-value').expect(200);
    await app.close();

    const line = lines.find((entry) => entry.includes('inside a request'));
    expect(line).toContain('"x-api-key":"[Redacted]"');
    expect(lines.join('')).not.toContain('secret-value');
  });
});
