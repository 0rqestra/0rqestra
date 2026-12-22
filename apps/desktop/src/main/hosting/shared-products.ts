import type { Product } from "../preview/products";
import type { SharedArtifacts } from "./artifacts";

// The tree's nodes for one of this computer's projects. A project that is not shared with anyone keeps exactly the products found in its
// folder; a shared one gets the project's shared list merged in, so every member sees the same nodes.
export function sharedProductsFor(artifacts: Pick<SharedArtifacts, "products">, linkFor: (localProjectId: string) => { sharedProjectId: string } | null): (localProjectId: string, local: Product[]) => Promise<Product[]> {
  return async (localProjectId, local) => {
    const link = linkFor(localProjectId);
    return link ? artifacts.products(link.sharedProjectId, local) : local;
  };
}
