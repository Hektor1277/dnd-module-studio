import { spawnSync } from "node:child_process";

const reference = process.env.DND_REFERENCE_PDF;
if (!reference) {
  console.error("DND_REFERENCE_PDF is not set. Set it to the local official reference PDF before running verification.");
  process.exit(64);
}

const args = ["scripts/verify-reference-layout.py", reference, "build/reference-project/main.pdf", ...process.argv.slice(2)];
const result = spawnSync("python", args, { stdio: "inherit", shell: false });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
