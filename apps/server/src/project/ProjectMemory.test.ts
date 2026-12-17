import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@treyam/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProjectMemory from "./ProjectMemory.ts";

const layer = ProjectMemory.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "treyam-project-memory-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const reasonOf = <A, R>(
  effect: Effect.Effect<
    A,
    ProjectMemory.ProjectMemoryError | ProjectMemory.ProjectMemoryStorageError,
    R
  >,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => (error._tag === "ProjectMemoryError" ? error.reason : error._tag)),
  );

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

describe("ProjectMemory", () => {
  it.layer(layer)((it) => {
    it.effect("keeps documents per project and refuses stale writers", () =>
      Effect.gen(function* () {
        const memory = yield* ProjectMemory.ProjectMemory;
        const index = "- [Release](/release.md)\n";
        const created = yield* memory.write(projectA, "MEMORY.md", index, "new");
        expect(created.path).toBe("/MEMORY.md");
        yield* memory.write(
          projectA,
          "/topics/release.md",
          "---\nname: Release\ndescription: How we ship\n---\nTag from main.\n",
          "new",
        );

        expect(yield* memory.list(projectB, {})).toEqual([]);
        const listed = yield* memory.list(projectA, { includePreview: true });
        expect(listed.map(({ path, preview }) => [path, preview])).toEqual([
          ["/MEMORY.md", "- [Release](/release.md)"],
          ["/topics/release.md", "How we ship"],
        ]);
        const topics = yield* memory.list(projectA, { prefix: "/topics/" });
        expect(topics.map(({ path }) => path)).toEqual(["/topics/release.md"]);

        // Two writers read the same version; only the first one lands.
        const first = yield* memory.append(
          projectA,
          "/MEMORY.md",
          "- [CI](/ci.md)",
          created.version,
        );
        const stale = memory.replace(
          projectA,
          "/MEMORY.md",
          "Release",
          "Shipping",
          created.version,
        );
        expect(yield* reasonOf(stale)).toBe("version_conflict");

        const replaced = yield* memory.replace(
          projectA,
          "/MEMORY.md",
          "Release",
          "Shipping",
          first.version,
        );
        expect((yield* memory.read(projectA, "/MEMORY.md")).content).toBe(
          "- [Shipping](/release.md)\n- [CI](/ci.md)",
        );
        expect(yield* reasonOf(memory.write(projectA, "/MEMORY.md", "x", "new"))).toBe(
          "already_exists",
        );

        yield* memory.remove(projectA, "/MEMORY.md", replaced.version);
        const remaining = yield* memory.list(projectA, {});
        expect(remaining.map(({ path }) => path)).toEqual(["/topics/release.md"]);
      }),
    );

    it.effect("refuses paths that leave the memory folder", () =>
      Effect.gen(function* () {
        const memory = yield* ProjectMemory.ProjectMemory;
        for (const path of ["../secrets", "/a/../../b.md", "/.hidden", "", "/a//b"]) {
          expect(yield* reasonOf(memory.write(projectA, path, "x", "new"))).toBe("invalid_path");
        }
      }),
    );
  });
});
