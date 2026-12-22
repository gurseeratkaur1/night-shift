// Starts a server and waits to be killed. Started by pglab.test.ts.
import { startServer } from "../src/index.ts";

const folder = process.argv[2];
if (folder === undefined) throw new Error("Usage: hold-server.ts <folder>");
const server = await startServer({ folder });
await server.createDatabase("gp_build_half");
await server.createDatabase("gp_tpl_done");
console.log("ready");
setInterval(() => undefined, 1000);
