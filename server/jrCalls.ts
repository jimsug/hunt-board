import { ServiceError } from "lib/compat/error";
import { JR_UNREACHABLE } from "lib/protocol";
import {
  JR_CALL_QUEUE,
  JR_CALL_TIMEOUT_MS,
  JR_CALLS_IN_FLIGHT,
} from "lib/whiteboard/limits";
import type { DdpClient } from "./feed/ddp";
import { DdpError } from "./feed/ddp";

// Calls to Jolly Roger's methods over the feed's connection, for the
// comments that live there. A call fails rather than waits when there's no
// connection, when it hasn't been answered in JR_CALL_TIMEOUT_MS, or when
// JR_CALLS_IN_FLIGHT are out and JR_CALL_QUEUE more are waiting: every such
// failure is a 503 "couldn't reach Jolly Roger", which a tab may retry a
// few times. What Jolly Roger itself refuses comes back with its code and
// reason, and isn't retried.

export const UNREACHABLE = JR_UNREACHABLE;

let client: DdpClient | undefined;
let inFlight = 0;
const waiting: (() => void)[] = [];

export function setJrClient(next: DdpClient | undefined) {
  client = next;
}

export const jrConnected = () => client?.isLoggedIn ?? false;

const unreachable = () => new ServiceError(503, UNREACHABLE);

async function slot(): Promise<() => void> {
  if (inFlight >= JR_CALLS_IN_FLIGHT) {
    if (waiting.length >= JR_CALL_QUEUE) throw unreachable();
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  inFlight += 1;
  return () => {
    inFlight -= 1;
    waiting.shift()?.();
  };
}

export async function callJr(
  method: string,
  params: unknown[],
  timeoutMs = JR_CALL_TIMEOUT_MS,
): Promise<unknown> {
  if (!client?.isLoggedIn) throw unreachable();
  const release = await slot();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = client.call(method, params);
    // A late answer is dropped; the caller has already been told it failed
    answer.catch(() => {});
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unreachable()), timeoutMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (error instanceof DdpError && typeof error.error === "number") {
      throw new ServiceError(error.error, error.reason ?? "Refused");
    }
    // Not connected, or the connection dropped with the call out
    throw unreachable();
  } finally {
    if (timer) clearTimeout(timer);
    release();
  }
}

// How many calls are out and waiting (tests)
export const jrCallLoad = () => ({ inFlight, waiting: waiting.length });

// Forgets calls that were never answered (tests)
export function resetJrCalls() {
  inFlight = 0;
  waiting.splice(0);
}
