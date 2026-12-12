import { resolve } from "node:path";
import { packageReferenceProject } from "./reference-package";

const input = resolve(process.argv[2] ?? "examples/stormwreck-replica/private/reference-project.json");
const output = resolve(process.argv[3] ?? "build/reference-project/stormwreck-isle-tutorial.dndproj");
const result = await packageReferenceProject(input, output);
console.log(`packaged ${result.chapters} chapters and ${result.assets} assets to ${result.output} (${result.bytes} bytes)`);
