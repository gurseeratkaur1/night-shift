// Prepares and ranks the bench app at every size, and compares the labels with bench/expected.json.
// It takes about an hour on a laptop the first time, so it is not one of the tests:
//   node bench/test/labels.ts [folder for datasets and measurements]
import path from "node:path";
import { NightInputs, RankResult } from "../../packages/contracts/src/index.ts";
import { main } from "../../packages/skeptic/src/index.ts";
import { BENCH, readExpected } from "./orders-app.ts";
import { createRepo } from "./repo.ts";

const folder = path.resolve(process.argv[2] ?? path.join(BENCH, "../runs"));
const repoPath = path.join(folder, "bench-repo");
const baseCommit = await createRepo(repoPath);
const header = { schema: 2, producer: { name: "bench", version: "0.1.0", simulation: false } };
process.env["GP_REQUEST_PACK"] ??= path.join(BENCH, "packs/orders.json");

async function call(command: string, message: object): Promise<unknown> {
  let answer = "";
  const code = await main([command], {
    folder, read: () => Promise.resolve(JSON.stringify({ ...header, ...message })), print: (line) => { answer = line; },
  });
  if (code !== 0) throw new Error(`gp-skeptic ${command} ended with ${code}`);
  return JSON.parse(answer);
}

const inputs = NightInputs.parse(await call("prepare", {
  op: "prepare", repoPath, baseCommit, scales: [1, 10, 100, 200], worlds: ["popular_few", "whale", "wide", "awkward", "even"],
}));
const { endpoints } = await readExpected();
const { findings } = RankResult.parse(await call("rank", {
  op: "rank", repoPath, baseCommit, datasetVersion: inputs.datasetVersion, budgetMs: 500,
  requests: endpoints.map((endpoint) => endpoint.request),
}));

let wrong = 0;
for (const finding of findings) {
  const expected = endpoints.find((endpoint) => endpoint.request === finding.request)!;
  const unseen = expected.shownBy.filter((world) => !finding.worldsAffected.includes(world));
  const right = finding.label === expected.label && unseen.length === 0;
  if (!right) wrong += 1;
  console.log(`${right ? "ok   " : "WRONG"} ${finding.request}: ${finding.label} in [${finding.worldsAffected.join()}]. ${finding.why}`);
  if (!right) console.log(`      expected ${expected.label}, shown by [${expected.shownBy.join()}]`);
}
if (findings.length !== endpoints.length) wrong += 1;
console.log(`${findings.length - wrong} of ${endpoints.length} labels are as expected`);
process.exitCode = wrong === 0 ? 0 : 1;
