import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { InvalidRequest } from "./context.ts";
import { hash16, writeWhole, type BuiltWorld, type NightInputs, type RequestPack, type TargetConfig, type World } from "./workspace.ts";

export interface DatasetWorld {
  world: World;
  size: number;
  special: BuiltWorld["special"];
  template: string;
  notGrown: string[];
}

/** All that later calls need to know about one `prepare`. */
export interface Dataset {
  inputs: NightInputs;
  config: TargetConfig;
  pack: RequestPack;
  worlds: DatasetWorld[];
}

/** The version covers the requests too, because measurements are saved under it. */
export function datasetVersion(baseCommit: string, config: TargetConfig, pack: RequestPack, worlds: DatasetWorld[]): string {
  return `d_${hash16([baseCommit, config, pack, worlds])}`;
}

export async function saveDataset(folder: string, dataset: Dataset): Promise<void> {
  await mkdir(path.join(folder, "datasets"), { recursive: true });
  await writeWhole(path.join(folder, "datasets", `${dataset.inputs.datasetVersion}.json`), JSON.stringify(dataset, null, 1));
}

export async function loadDataset(folder: string, version: string, baseCommit: string): Promise<Dataset> {
  const unknown = new InvalidRequest(`There is no dataset ${JSON.stringify(version)}. Run gp-skeptic prepare first`);
  if (!/^d_[0-9a-f]{16}$/.test(version)) throw unknown;
  let dataset: Dataset;
  try {
    dataset = JSON.parse(await readFile(path.join(folder, "datasets", `${version}.json`), "utf8")) as Dataset;
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" ? unknown : error;
  }
  if (dataset.inputs.baseCommit !== baseCommit) {
    throw new InvalidRequest(`Dataset ${version} belongs to commit ${dataset.inputs.baseCommit}, not to ${baseCommit}`);
  }
  return dataset;
}
