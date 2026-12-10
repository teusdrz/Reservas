import type { StartedMongoDBContainer } from '@testcontainers/mongodb';

const CONTAINER_KEY = Symbol.for('seat-reservation.test.mongo');

export default async function globalTeardown(): Promise<void> {
  const container = (globalThis as Record<symbol, unknown>)[CONTAINER_KEY] as
    StartedMongoDBContainer | undefined;
  await container?.stop();
}
