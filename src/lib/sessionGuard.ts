import type { TokenState } from "./api"

/**
 * Whether a rejected request really means the sign-in is gone.
 *
 * A 401 is evidence about one thing: the token the request carried at the moment it was sent.
 * It says nothing about a token the store holds by the time the answer arrives, and a single
 * rejection is not proof either - a server that has just been restarted, a request that went
 * astray, or an endpoint with a reason of its own can all answer 401 without the sign-in being
 * over. Signing the viewer out on that answer is what made a working session disappear while
 * they were browsing.
 *
 * So the decision is made here, once, and it is made about a named token:
 *
 *   - A request that carried no token proves nothing, and is ignored.
 *   - A token that is no longer the one in the store is not judged at all: the viewer has
 *     signed in again (or out), and that newer session is not this request's business.
 *   - The server is asked about that token. Anything but a rejection keeps the session -
 *     including an answer that never arrives.
 *   - A rejection is confirmed once more, after a short wait, and only then does the session
 *     end. A token the server genuinely does not know is still rejected the second time, so a
 *     real expiry or a real sign-out elsewhere still signs the viewer out.
 *
 * Everything it needs is passed in, so all of that can be driven by hand in a check: see
 * `tools/sessionCheck.ts`.
 */

/** How long to wait before asking the server the second time. */
export const SIGN_OUT_CONFIRM_MS = 400

export interface GuardWorld {
  /** The token the rejected request was sent with. */
  failedToken: string
  /** The token the app holds now. */
  currentToken: () => string
  /** What the server says about one token. */
  verify: (token: string) => Promise<TokenState>
  /** Wait before the second opinion. */
  after: (ms: number) => Promise<void>
  /** End the session, for the token named. */
  signOut: (token: string) => void
}

/** `kept` - the sign-in stands. `ignored` - the rejection was not about this session. */
export type GuardResult = "kept" | "ignored" | "signed-out"

export async function guardSession(world: GuardWorld): Promise<GuardResult> {
  const failed = world.failedToken
  if (!failed) return "ignored"
  if (world.currentToken() !== failed) return "ignored"
  if ((await world.verify(failed)) !== "rejected") return "kept"
  // One rejection can be a moment rather than a verdict, so it is confirmed before it costs
  // anything. A token the server really does not know is rejected again.
  await world.after(SIGN_OUT_CONFIRM_MS)
  const current = world.currentToken()
  // A sign-in that landed while the server was being asked has replaced the token: the
  // rejected one is history, and the new session must not be cleared for it.
  if (current !== failed) return "ignored"
  if ((await world.verify(current)) !== "rejected") return "kept"
  world.signOut(current)
  return "signed-out"
}
