import fs from "fs";
import path from "path";
import { EventRecord } from "./types.js";
import { canonicalizeJson, sha256Hex } from "./utils.js";

export class EventStore {
  constructor(private baseDir: string) {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
  }

  private filePath(invocationId: string): string {
    return path.join(this.baseDir, `${invocationId}.log`);
  }

  append(invocationId: string, eventType: string, details: Record<string, unknown>): EventRecord {
    const filePath = this.filePath(invocationId);
    const { seq, prevHash } = this.getLastSequence(filePath);
    const record: EventRecord = {
      seq: seq + 1,
      timestamp: new Date().toISOString(),
      event_type: eventType,
      details,
      prev_hash: prevHash,
      hash: ""
    };
    const canonical = canonicalizeJson({
      seq: record.seq,
      timestamp: record.timestamp,
      event_type: record.event_type,
      details: record.details,
      prev_hash: record.prev_hash
    });
    record.hash = sha256Hex(`${record.prev_hash || ""}|${canonical}`);
    const line = JSON.stringify(record);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, line + "\n", { flag: "wx" });
    } else {
      fs.appendFileSync(filePath, line + "\n");
    }
    return record;
  }

  list(invocationId: string): EventRecord[] {
    const filePath = this.filePath(invocationId);
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const content = fs.readFileSync(filePath, "utf8");
    return content
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as EventRecord);
  }

  private getLastSequence(filePath: string): { seq: number; prevHash: string | null } {
    if (!fs.existsSync(filePath)) {
      return { seq: 0, prevHash: null };
    }
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
      return { seq: 0, prevHash: null };
    }
    const last = JSON.parse(lines[lines.length - 1]) as EventRecord;
    return { seq: last.seq, prevHash: last.hash };
  }
}
