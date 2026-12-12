// Exercise the real prepare/start/remove sequence without interpreting the supplied command.
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const config = args[args.indexOf("--config") + 1]!;
const staged = join(realpathSync.native(config), "workspace");
switch (args[4]) {
  case "info":
    console.log(JSON.stringify({ OSType: "linux", MemoryLimit: true, SwapLimit: true, CpuCfsQuota: true, PidsLimit: true, SecurityOptions: ["name=seccomp"] }));
    break;
  case "image":
    console.log(JSON.stringify([{ Os: "linux" }]));
    break;
  case "create":
    if (!args.includes("type=bind,source=" + staged + ",target=/workspace,bind-recursive=disabled")) throw new Error("Unexpected mount");
    if (existsSync(join(staged, ".env")) || !existsSync(join(staged, "source.txt"))) throw new Error("Unexpected copy");
    console.log("a".repeat(64));
    break;
  case "start":
    writeFileSync(join(staged, "source.txt"), "changed\n");
    console.log(staged);
    break;
  case "rm":
    if (existsSync(join(staged, "fail-cleanup"))) process.exit(1);
    break;
  default:
    process.exit(1);
}
