import fs from "fs";
import path from "path";
import { CacpContract } from "./types.js";

export class ContractStore {
  private contracts: Map<string, CacpContract> = new Map();

  constructor(private baseDir: string) {
    this.load();
  }

  private key(name: string, version: string): string {
    return `${name}@${version}`;
  }

  private load(): void {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
      return;
    }
    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const nameDir = path.join(this.baseDir, entry.name);
      const files = fs.readdirSync(nameDir);
      for (const file of files) {
        if (!file.endsWith(".json")) {
          continue;
        }
        const raw = fs.readFileSync(path.join(nameDir, file), "utf8");
        const contract = JSON.parse(raw) as CacpContract;
        this.contracts.set(this.key(contract.name, contract.version), contract);
      }
    }
  }

  register(contract: CacpContract): void {
    const key = this.key(contract.name, contract.version);
    if (this.contracts.has(key)) {
      throw new Error(`contract ${key} already exists`);
    }
    const nameDir = path.join(this.baseDir, contract.name);
    fs.mkdirSync(nameDir, { recursive: true });
    const filePath = path.join(nameDir, `${contract.version}.json`);
    fs.writeFileSync(filePath, JSON.stringify(contract, null, 2), { flag: "wx" });
    this.contracts.set(key, contract);
  }

  get(name: string, version: string): CacpContract | undefined {
    return this.contracts.get(this.key(name, version));
  }

  list(): CacpContract[] {
    return Array.from(this.contracts.values());
  }
}
