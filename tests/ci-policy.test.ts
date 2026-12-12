import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file: string) => readFileSync(join(import.meta.dir, "..", ".github", file), "utf8");
interface Step { uses?: string; with?: Record<string, unknown>; run?: string }
interface Workflow { jobs: Record<string, { "runs-on": string; steps: Step[] }> }
const ci = Bun.YAML.parse(read("workflows/ci.yml")) as Workflow;
const pages = Bun.YAML.parse(read("workflows/pages.yml")) as Workflow;

test("CI and Pages pin all actions and leave no checkout credentials", () => {
  for (const workflow of [ci, pages]) for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps) {
      if (!step.uses) continue;
      expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
      if (step.uses.startsWith("actions/checkout@")) expect(step.with?.["persist-credentials"]).toBe(false);
    }
  }
});

test("native Windows consent and startup tests run in CI", () => {
  const windows = ci.jobs["windows-native"]!;
  expect(windows["runs-on"]).toMatch(/^windows-/);
  const commands = windows.steps.map(step => step.run).join("\n");
  for (const suite of ["process-security", "startup-package", "sandbox-copy", "shell-contract"]) {
    expect(commands).toContain("tests/" + suite + ".test.ts");
  }
});

test("Docker CI consumes a digest pin tracked by Dependabot alongside Actions", () => {
  const steps = ci.jobs["docker-sandbox"]!.steps.map(step => step.run).join("\n");
  expect(read("docker/Dockerfile").trim()).toMatch(/\nFROM node:22-bookworm-slim@sha256:[a-f0-9]{64}$/);
  expect(steps).toContain(".github/docker/Dockerfile");
  expect(steps).toContain('docker pull "$image"');
  expect(steps).not.toContain("docker pull node:");
  expect(steps).toContain("FREECODE_SANDBOX_IMAGE=$image");
  const policy = Bun.YAML.parse(read("dependabot.yml")) as { updates: unknown[] };
  for (const [ecosystem, directory] of [["docker", "/.github/docker"], ["github-actions", "/"]]) {
    expect(policy.updates).toContainEqual({ "package-ecosystem": ecosystem, directory, schedule: { interval: "weekly" } });
  }
});
