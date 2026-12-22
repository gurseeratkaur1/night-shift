// Started by a test, which kills it halfway: node build-world.ts <folder> <source>
import { setTimeout as sleep } from "node:timers/promises";
import { buildWorld, startServer } from "./setup.ts";

const [folder, source] = process.argv.slice(2) as [string, string];
const server = await startServer({ folder });
const { bytes } = (await server.databases()).find((database) => database.name === source)!;
void buildWorld(server, { source, world: "whale", size: 10, special: null, seed: 41, maxLimit: 100 });
for (;;) {
  // Some of the rows are in, and the world is not finished.
  const building = (await server.databases()).find((database) => database.name.startsWith("gp_build_"));
  if (building !== undefined && building.bytes > bytes + 2_000_000) process.stdout.write("halfway\n");
  await sleep(20);
}
