import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
    redisUrl: string;
  }
}

/**
 * Starts one real single-node replica set for the whole run (the API uses transactions,
 * which need a replica set). Each test file uses its own database.
 *
 * - TEST_MONGODB_URI: use an existing replica set / Atlas cluster instead.
 * - MONGOMS_SYSTEM_BINARY: path to a locally installed mongod (skips the binary download).
 * - TEST_REDIS_URL: enables the queue tests that run BullMQ against a real Redis.
 */
export default async function setup(project: TestProject) {
  project.provide('redisUrl', process.env.TEST_REDIS_URL ?? '');
  if (process.env.TEST_MONGODB_URI) {
    project.provide('mongoUri', process.env.TEST_MONGODB_URI);
    return;
  }
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  project.provide('mongoUri', replSet.getUri());
  return async () => {
    await replSet.stop();
  };
}
