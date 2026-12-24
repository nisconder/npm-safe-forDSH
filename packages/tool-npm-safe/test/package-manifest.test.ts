import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { peerRangeIncludes } from "@npm-safe/core-dsh";

describe("published DSH bundle", () => {
  it("declares and ships the Cordis patch used by dsh plugin", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      dsh?: { manifestVersion?: number; bundle?: { patch?: string } };
      engines?: { dsh?: string };
      peerDependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      exports?: Record<string, unknown>;
      files?: string[];
    };

    expect(manifest.dsh?.bundle?.patch).toBe("./cordis.patch.yml");
    expect(manifest.dsh?.manifestVersion).toBe(1);
    const supported = ["0.2.2-rc.3", "0.3.0-rc.4", "0.3.0-rc.5", "0.4.0-alpha.1"];
    const unsupported = ["0.2.1", "0.3.0-rc.3", "0.3.0", "0.4.0-alpha.2", "0.4.0"];
    for (const version of supported) expect(peerRangeIncludes(manifest.engines?.dsh ?? "", version)).toBe(true);
    for (const version of unsupported) expect(peerRangeIncludes(manifest.engines?.dsh ?? "", version)).toBe(false);
    for (const name of ["@deepseek-ai/dsh-jobs", "@deepseek-ai/dsh-tools", "@deepseek-ai/dsh-working-directory"]) {
      expect(manifest.peerDependencies?.[name]).toBe(manifest.engines?.dsh);
      expect(manifest.devDependencies?.[name]).toBe("0.3.0-rc.4");
    }
    expect(manifest.devDependencies?.["@deepseek-ai/dsh-agent-loop-testkit"]).toBe("0.3.0-rc.4");
    expect(manifest.devDependencies?.["@deepseek-ai/dsh-jobs-local"]).toBe("0.3.0-rc.4");
    expect(manifest.devDependencies?.["@deepseek-ai/dsh-user-approval"]).toBe("0.3.0-rc.4");
    for (const version of ["4.1.0", "4.2.1", "4.2.2-alpha.3"]) {
      expect(peerRangeIncludes(manifest.peerDependencies?.["@deepseek-ai/cordis"] ?? "", version)).toBe(true);
    }
    expect(manifest.peerDependencies).not.toHaveProperty("@deepseek-ai/dsh-jobs-local");
    expect(manifest.peerDependencies).not.toHaveProperty("@deepseek-ai/dsh-user-approval");
    expect(manifest.files).toContain("cordis.patch.yml");
    expect(manifest.exports).not.toHaveProperty("./src/*");

    const patch = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");
    expect(patch).toContain("@npm-safe/dsh-tool-npm-safe");
  });
});
