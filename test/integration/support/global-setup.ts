/**
 * Sobe um MongoDB REAL (replica set de 1 nó, necessário para transações) via
 * Testcontainers. Para reutilizar um Mongo já existente (ex.: o do compose):
 *   MONGO_URL="mongodb://localhost:27017/?replicaSet=rs0&directConnection=true" npm run test:integration
 */
import { MongoDBContainer } from '@testcontainers/mongodb';

const CONTAINER_KEY = Symbol.for('seat-reservation.test.mongo');

export default async function globalSetup(): Promise<void> {
  if (process.env.MONGO_URL) return;
  const container = await new MongoDBContainer('mongo:7.0').start();
  (globalThis as Record<symbol, unknown>)[CONTAINER_KEY] = container;
  process.env.MONGO_URL = `${container.getConnectionString()}?directConnection=true`;
}
