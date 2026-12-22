import type { TestProject } from "vitest/node";

// One MongoDB for the whole run. CI provides MONGODB_URI (a service
// container); locally a temporary MongoDB 8 is started and stopped.
let stop: (() => Promise<unknown>) | undefined;

export default async function setup(project: TestProject) {
  let uri = process.env.MONGODB_URI;
  if (!uri) {
    const { MongoMemoryServer } = await import("mongodb-memory-server");
    const server = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION ?? "8.0.4" } });
    uri = server.getUri();
    stop = () => server.stop();
  }
  project.provide("mongoUri", uri);
  return async () => {
    await stop?.();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
