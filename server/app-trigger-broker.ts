// Contract between AppTriggerManager and an app-event broker (such as the local IMAP IDLE email broker).
export class BrokerError extends Error {
  readonly status: number;
  readonly retryAfterS?: number;

  constructor(message: string, status: number, retryAfterS?: number) {
    super(message);
    this.status = status;
    this.retryAfterS = retryAfterS;
  }

  /** The service or the network failed; the same call can work later. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface BrokerTriggerType {
  slug: string;
  toolkit: string;
  name: string;
  description: string;
  instructions?: string;
  type?: string;
  config: Record<string, unknown>;
  payload: Record<string, unknown>;
}

export interface BrokerInventory {
  triggers: Array<{
    triggerId: string;
    slug: string;
    toolkit: string;
    connectedAccountId: string;
    enabled: boolean;
    remote: { state: "enabled" | "disabled" | "missing"; config?: Record<string, unknown> } | null;
    dropped: Record<string, { count: number; lastAt: number }>;
  }>;
  unbound: Array<{ triggerId: string; enabled: boolean }> | null;
  remoteError?: string;
  limits: { plan: "desktop" | "cloud"; eventsPerDay: number };
  usage: { eventsToday: number };
}

export interface BrokerEvent {
  seq: number;
  id: string;
  kind: "message" | "test" | "trigger_disabled" | "account_expired";
  triggerId: string | null;
  receivedAt: number;
  event: {
    id?: string;
    type?: string;
    metadata?: Record<string, unknown>;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface AppTriggerBroker {
  triggerTypes(apps: string[]): Promise<Record<string, { types?: BrokerTriggerType[]; error?: string }>>;
  triggerType(slug: string): Promise<BrokerTriggerType | null>;
  create(input: { slug: string; connectedAccountId: string; config: Record<string, unknown> }): Promise<{ triggerId: string }>;
  setEnabled(triggerId: string, enabled: boolean): Promise<void>;
  remove(triggerId: string): Promise<void>;
  inventory(): Promise<BrokerInventory>;
  poll(input: { after: number; waitS: number; poller: string; signal?: AbortSignal }): Promise<{ events: BrokerEvent[]; cursor: number }>;
  testEvent(triggerId: string, data: Record<string, unknown>): Promise<void>;
}
