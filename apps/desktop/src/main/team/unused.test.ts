import { describe, expect, it } from "vitest";
import { unusedFiles } from "./unused.js";

const check = (project: Record<string, string>, created: string[]) => unusedFiles({ files: Object.keys(project), read: (p) => project[p] ?? null, created: new Set(created) });
const unused = (project: Record<string, string>, created: string[] = Object.keys(project)) => check(project, created).unused.map((u) => u.path).sort();

const VITE = { "index.html": '<script type="module" src="/src/main.jsx"></script>', "src/main.jsx": 'import App from "./App";' };
const CART = "export function cart() {}";

describe("new files that nothing in the product uses", () => {
  it("finds a feature that no page or main file reaches", () => {
    expect(unused({ ...VITE, "src/App.jsx": "export default () => null;", "src/Cart.jsx": CART })).toEqual(["src/Cart.jsx"]);
    expect(unused({ "index.html": '<script src="app.js"></script>', "app.js": "start();", "cart.js": "function cart() {}", "cart.css": ".cart {}" })).toEqual(["cart.css", "cart.js"]);
    expect(unused({ "package.json": '{"main": "src/start.js"}', "src/start.js": "run();", "src/orders.js": CART })).toEqual(["src/orders.js"]);
    // A commented-out import, and an element with the same name, are not uses.
    expect(unused({ ...VITE, "src/App.jsx": '// import { cart } from "./Cart";\nconst el = byId("cart");', "src/Cart.jsx": CART })).toEqual(["src/Cart.jsx"]);
  });

  it("does not count a test as a use, and says when only a test uses it", () => {
    const r = check({ ...VITE, "src/App.jsx": "", "src/cart.js": CART, "src/cart.test.js": 'import { cart } from "./cart";' }, ["src/cart.js", "src/cart.test.js"]);
    expect(r.unused).toEqual([{ path: "src/cart.js", onlyTests: true }]);
  });

  it("names only the outermost file, also when files use each other in a circle", () => {
    expect(unused({ ...VITE, "src/App.jsx": "", "src/Cart.jsx": 'import { sum } from "./sum";', "src/sum.js": CART })).toEqual(["src/Cart.jsx"]);
    expect(unused({ ...VITE, "src/App.jsx": "", "src/a.js": 'import "./b";', "src/b.js": 'import "./a";' })).toHaveLength(1);
  });

  it("says where the feature can be connected, nearest the start first", () => {
    expect(check({ ...VITE, "src/App.jsx": "", "src/Cart.jsx": CART }, ["src/Cart.jsx"]).entries).toEqual(["index.html", "src/main.jsx", "src/App.jsx"]);
  });

  it.each<[string, Record<string, string>]>([
    ["a lazy import", { "src/App.jsx": 'const Cart = lazy(() => import("./Cart"));', "src/Cart.jsx": CART }],
    ["a type import", { "src/App.tsx": 'import type { Cart } from "./model";', "src/model.ts": "export interface Cart {}" }],
    ["an alias", { "src/App.jsx": 'import { Cart } from "@/features/Cart";', "src/features/Cart.jsx": CART }],
    ["a base folder", { "src/App.jsx": 'import { Cart } from "features/Cart";', "src/features/Cart.jsx": CART }],
    ["a folder's index file", { "src/App.jsx": 'import { Cart } from "./features";', "src/features/index.js": 'export * from "./Cart";', "src/features/Cart.jsx": CART }],
    ["the compiled name", { "src/App.jsx": 'import { Cart } from "./Cart.js";', "src/Cart.tsx": CART }],
    ["a worker", { "src/App.jsx": 'new Worker(new URL("./prices.js", import.meta.url));', "src/prices.js": "onmessage = () => {};" }],
    ["a style sheet", { "src/App.jsx": 'import "./cart.css";', "src/cart.css": '@import "./theme.css";', "src/theme.css": ".a {}" }],
    ["text with apostrophes before the import", { "src/App.jsx": "const a = <p>Don't</p>;\nexport { Cart } from './Cart';", "src/Cart.jsx": CART }],
    ["text that looks like a comment", { "src/App.jsx": 'const a = <input accept="image/*"/>;\nconst Cart = lazy(() => import("./Cart"));\n{/* end */}', "src/Cart.jsx": CART }],
    ["loading by pattern", { "src/App.jsx": 'import.meta.glob("./features/*.js");', "src/features/cart.js": CART }],
    ["loading by a name made at run time", { "src/App.jsx": "import(`./features/${name}.js`);", "src/features/cart.js": CART }],
  ])("leaves alone a file used through %s", (_what, files) => expect(unused({ ...VITE, ...files })).toEqual([]));

  it.each<[string, Record<string, string>]>([
    ["a library without a start", { "math.js": CART, "text.js": CART }],
    ["pages of a framework with file routing", { "package.json": '{"dependencies": {"next": "16"}}', "app/cart/page.tsx": CART, "pages/api/pay.ts": CART }],
    ["scripts, migrations, config, tests and types", { ...VITE, "src/App.jsx": "", "scripts/seed.js": CART, "db/migrations/1.js": CART, "vite.config.js": CART, "tests/a.js": CART, "src/types.ts": CART, "src/env.d.ts": "" }],
    ["a script run by hand", { ...VITE, "src/App.jsx": "", "make-data.js": 'import fs from "node:fs";\nfs.writeFileSync("a", "b");', "tool.js": "export const x = process.argv[2];" }],
    ["a file named in package.json", { ...VITE, "src/App.jsx": "", "package.json": '{"scripts": {"jobs": "node src/nightly.js"}}', "src/nightly.js": CART }],
    ["a file whose path the build config puts together", { ...VITE, "src/App.jsx": "", "vite.config.ts": "const shim = (n) => url(`./src/shims/${n}.ts`);\nalias({ os: shim('os-web') });", "src/shims/os-web.ts": CART }],
    ["test helpers, and a second program", { ...VITE, "src/App.jsx": "", "src/fake-db.js": CART, "src/db.fixture.js": CART, "src/jobs-main.js": CART }],
    ["a script a server page includes", { "app.py": "url_for('static', filename='cart.js')", "templates/base.html": "", "web/cart.js": CART }],
    ["a page that names the built file", { "index.html": '<script src="dist/cart.js"></script>', "src/cart.ts": CART }],
  ])("reports nothing for %s", (_what, files) => expect(unused(files)).toEqual([]));

  it("judges only what this run made", () => {
    expect(unused({ ...VITE, "src/App.jsx": "", "src/old.js": 'import "./new";', "src/new.js": CART }, ["src/new.js"])).toEqual([]);
  });

  it("reads a large project quickly", () => {
    const files: Record<string, string> = { "index.html": '<script src="src/f0.js"></script>', "src/lost.js": CART };
    for (let i = 0; i < 1500; i += 1) files[`src/f${i}.js`] = `import "./f${i + 1}";\n${"const a = b / c; // don't\n".repeat(200)}`;
    const start = performance.now();
    expect(unused(files)).toEqual(["src/lost.js"]);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
