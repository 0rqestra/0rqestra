import { describe, expect, it } from "vitest";
import type { Product } from "../preview/products";
import { sharedProductsFor } from "./shared-products";

const S = "30000000-0000-4000-8000-000000000002";
const local: Product[] = [{ id: "p1", folder: "a", entry: "a/index.html", name: "A", kind: "web", files: ["a/index.html"], updatedAt: 1 }];

describe("the tree's products for a local project", () => {
  it("keeps exactly the products of the folder for a project that is not shared, and never asks the shared list", async () => {
    let asked = 0;
    const f = sharedProductsFor({ products: () => (asked++, Promise.resolve([])) }, () => null);
    expect(await f("local-1", local)).toBe(local);
    expect(asked).toBe(0);
  });

  it("asks the shared list, for the shared project this one is linked to, when it is shared", async () => {
    const seen: [string, Product[]][] = [];
    const merged = [...local, { ...local[0]!, id: "artifact:x" }];
    const f = sharedProductsFor({ products: (id, l) => (seen.push([id as string, l]), Promise.resolve(merged)) }, (id) => (id === "local-1" ? { sharedProjectId: S } : null));
    expect(await f("local-1", local)).toBe(merged);
    expect(seen).toEqual([[S, local]]);
    expect(await f("local-2", local)).toBe(local);
  });
});
