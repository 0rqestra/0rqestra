import fs from "node:fs";
import path from "node:path";

export type Item = { id: number; text: string; done: boolean };

// The list, kept in one JSON file so that it survives a restart. Ids are never reused.
export class Store {
  readonly file: string;
  private data: { nextId: number; items: Item[] } = { nextId: 1, items: [] };

  constructor(file: string) {
    this.file = file;
    if (fs.existsSync(file)) this.data = JSON.parse(fs.readFileSync(file, "utf8"));
  }

  list(): Item[] {
    return this.data.items;
  }

  add(text: string): Item {
    const item = { id: this.data.nextId++, text, done: false };
    this.data.items.push(item);
    this.save();
    return item;
  }

  setDone(id: number, done: boolean): Item | null {
    const item = this.data.items.find((i) => i.id === id);
    if (!item) return null;
    item.done = done;
    this.save();
    return item;
  }

  remove(id: number): boolean {
    const before = this.data.items.length;
    this.data.items = this.data.items.filter((i) => i.id !== id);
    if (this.data.items.length === before) return false;
    this.save();
    return true;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}
