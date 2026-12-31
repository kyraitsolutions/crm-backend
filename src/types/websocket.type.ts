import type { IncomingHttpHeaders } from "http";
import type { WebSocket } from "ws";

import type { TRequestFacts } from "../utils/lead-tracking.util.js";

export type TSocketType = "visitor" | "agent" | "user";

export interface AuthenticatedWebSocket extends WebSocket {
  organizationId?:string|null;
  accountId: string | null;
  visitorId: string | null;
  socketType?: TSocketType;
  /** The visitor's IP and browser, from the connection request: for chat leads' source details. */
  client?: { facts: TRequestFacts; headers: IncomingHttpHeaders };
}
