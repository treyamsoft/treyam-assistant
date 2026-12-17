import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { normalizeArtifactPath } from "./ArtifactStore.ts";
import * as HubDiskStore from "./HubDiskStore.ts";

it("normalizeArtifactPath refuses anything that could leave the project", () => {
  assert.strictEqual(normalizeArtifactPath("/notes/plan.md"), "/notes/plan.md");
  for (const path of [
    "notes/plan.md",
    "/../x",
    "/a/./b",
    "/a//b",
    "/a/",
    "/a\\..\\b",
    "/a\u0000b",
  ]) {
    assert.isUndefined(normalizeArtifactPath(path), path);
  }
});

it.layer(NodeServices.layer)("HubDiskStore", (it) => {
  it.effect("round-trips a file and keeps refs inside the project", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const store = yield* HubDiskStore.make({ root, projectId: "p1" });
      const bytes = new TextEncoder().encode("hello");

      const stored = yield* store.put({ path: "/notes/a.md", bytes, contentType: "text/markdown" });
      assert.deepStrictEqual(stored, {
        ref: "p1/notes/a.md",
        sizeBytes: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      });
      assert.strictEqual(new TextDecoder().decode(yield* store.get(stored.ref)), "hello");
      assert.deepStrictEqual(yield* fs.readDirectory(`${root}/p1/notes`), ["a.md"]);

      for (const ref of ["p2/notes/a.md", "p1/../p2/notes/a.md", "p1"]) {
        const error = yield* Effect.flip(store.get(ref));
        assert.strictEqual(error.reason, "invalid-path", ref);
      }

      yield* store.remove(stored.ref);
      yield* store.remove(stored.ref);
      assert.strictEqual((yield* Effect.flip(store.get(stored.ref))).reason, "not-found");
    }),
  );
});
