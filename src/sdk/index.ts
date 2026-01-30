import crypto from "crypto";

export interface ClientOptions {
  baseUrl: string;
  token: string;
  adminToken?: string;
}

export interface InvocationEnvelope<TInput = unknown> {
  invocation_id: string;
  contract_name?: string;
  contract_version?: string;
  caller_id: string;
  callee_id?: string;
  callee_url: string;
  idempotency_key?: string;
  request_payload: TInput;
  context: Record<string, unknown>;
}

export class CacpClient {
  private baseUrl: string;
  private token: string;
  private adminToken?: string;
  private contractCache = new Map<string, Record<string, unknown>>();

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.adminToken = options.adminToken;
  }

  async registerContract(contract: Record<string, unknown>): Promise<void> {
    if (!this.adminToken) {
      throw new Error("adminToken required to register contract");
    }
    await this.request(`/contracts/register`, contract, this.adminToken);
  }

  async getContract(
    name: string,
    version: string,
    options: { force?: boolean } = {}
  ): Promise<Record<string, unknown>> {
    const key = `${name}@${version}`;
    if (!options.force && this.contractCache.has(key)) {
      return this.contractCache.get(key) as Record<string, unknown>;
    }
    const contract = await this.request(`/contracts/${name}/${version}`, undefined, this.token, "GET");
    this.contractCache.set(key, contract);
    return contract;
  }

  clearContractCache(): void {
    this.contractCache.clear();
  }

  createInvocation<TInput>(params: Omit<InvocationEnvelope<TInput>, "invocation_id">): InvocationEnvelope<TInput> {
    return {
      ...params,
      invocation_id: crypto.randomUUID()
    };
  }

  generateIdempotencyKey(): string {
    return crypto.randomUUID();
  }

  async invoke<TInput, TOutput>(
    contractName: string,
    version: string,
    envelope: InvocationEnvelope<TInput>
  ): Promise<TOutput> {
    return this.request(`/invoke/${contractName}/${version}`, envelope, this.token);
  }

  async invokeRaw<TInput>(
    contractName: string,
    version: string,
    envelope: InvocationEnvelope<TInput>
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${this.baseUrl}/invoke/${contractName}/${version}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify(envelope)
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }

  async getEvents(invocationId: string): Promise<Record<string, unknown>> {
    return this.request(`/events/${invocationId}`, undefined, this.token, "GET");
  }

  private async request(path: string, body: unknown, token: string, method: string = "POST"): Promise<any> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`request failed (${response.status}): ${text}`);
    }
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  }
}
