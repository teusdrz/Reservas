import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { MongoClient } from 'mongodb';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { fullJitterBackoff, sleep } from '../../application/backoff';
import { MongoCollections } from './mongo-collections';
import { ensureIndexes } from './mongo-indexes';
import { MONGO_CLIENT, MONGO_DB } from './mongo.tokens';
import { MongoTransactionRunner } from './transaction-runner';

const CONNECT_MAX_ATTEMPTS = 20;

async function connectWithRetry(config: AppConfig, logger: Logger): Promise<MongoClient> {
  const client = new MongoClient(config.mongo.url, {
    appName: `${config.serviceName}@${config.instanceId}`,
    maxPoolSize: config.mongo.maxPoolSize,
    serverSelectionTimeoutMS: config.mongo.serverSelectionTimeoutMs,
    retryWrites: true,
    retryReads: true,
    writeConcern: { w: 'majority' },
  });
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect();
      await client.db(config.mongo.dbName).command({ ping: 1 });
      return client;
    } catch (error) {
      if (attempt >= CONNECT_MAX_ATTEMPTS) throw error;
      const delay = 250 + fullJitterBackoff(attempt, { baseMs: 250, maxMs: 5_000 });
      logger.warn({
        msg: 'mongodb not reachable yet, retrying',
        attempt,
        delayMs: delay,
        err: error,
      });
      await sleep(delay);
    }
  }
}

@Injectable()
class MongoLifecycle implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('MongoDB');

  constructor(
    @Inject(MONGO_CLIENT) private readonly client: MongoClient,
    private readonly collections: MongoCollections,
  ) {}

  async onModuleInit(): Promise<void> {
    await ensureIndexes(this.collections);
    this.logger.log('mongodb indexes ensured');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: MONGO_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => connectWithRetry(config, new Logger('MongoDB')),
    },
    {
      provide: MONGO_DB,
      inject: [MONGO_CLIENT, APP_CONFIG],
      useFactory: (client: MongoClient, config: AppConfig) => client.db(config.mongo.dbName),
    },
    MongoCollections,
    MongoTransactionRunner,
    MongoLifecycle,
  ],
  exports: [MONGO_CLIENT, MONGO_DB, MongoCollections, MongoTransactionRunner],
})
export class MongoModule {}
