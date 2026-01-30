import fs from "fs";
import path from "path";

export interface IdempotencyRecord {
  contract_name: string;
  contract_version: string;
  idempotency_key: string;
  timestamp: string;
  outcome: string;
  response_payload?: unknown;
}

export class IdempotencyStore {
  private records: Map<string, IdempotencyRecord> = new Map();

  constructor(private baseDir: string) {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    this.load();
  }

  private key(contractName: string, contractVersion: string, idempotencyKey: string): string {
    return `${contractName}@${contractVersion}:${idempotencyKey}`;
  }

  private load(): void {
    const files = fs.readdirSync(this.baseDir).filter((file) => file.endsWith(".log"));
    for (const file of files) {
      const content = fs.readFileSync(path.join(this.baseDir, file), "utf8");
      for (const line of content.split(/\r?\n/)) {
        if (!line.trim()) {
          continue;
        }
        const record = JSON.parse(line) as IdempotencyRecord;
        this.records.set(this.key(record.contract_name, record.contract_version, record.idempotency_key), record);
      }
    }
  }

  get(contractName: string, contractVersion: string, idempotencyKey: string): IdempotencyRecord | undefined {
    return this.records.get(this.key(contractName, contractVersion, idempotencyKey));
  }

  set(record: IdempotencyRecord): void {
    const key = this.key(record.contract_name, record.contract_version, record.idempotency_key);
    this.records.set(key, record);
    const filePath = path.join(this.baseDir, `${record.contract_name}.log`);
    fs.appendFileSync(filePath, JSON.stringify(record) + "\n");
  }
}
