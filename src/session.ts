import type { Session } from "@supabase/supabase-js";
import { getSupabase } from "./client.js";
import { NEXUS_ORIGIN } from "./config.js";
import { assertCarryOrigins } from "./carry/protocol.js";
import { createCarryClient, type CarryClient } from "./carry/index.js";
import { validateHandle } from "./handle.js";
import { signInUrl } from "./returnPath.js";
import { payloadSchemas, resolveSaveGame } from "./saves-schema/games.js";
import { ALIAS_RE, SLOT_RE } from "./saves-schema/wire.js";
import { createSavesClient, type SavesClientDeps } from "./saves/client.js";
import { createDomPromptHost, type PromptHost } from "./saves/prompt.js";
import { createSaveStateStore } from "./saves/state.js";
import { createTransport } from "./saves/transport.js";
import type { SaveGameConfig, SavesClient } from "./saves/types.js";

function gameConfigMismatch(what: string): TypeError {
  return new TypeError(`[account-kit] game config does not match the saves registry: ${what}`);
}

/** Fail fast when a game config was hand-typed wrong (transposed fields, a typo'd slot) instead
 *  of letting it silently 404/mismatch at runtime — the saves registry is the source of truth. */
function assertGameConfig(game: SaveGameConfig): void {
  if (!ALIAS_RE.test(game.routeAlias)) throw gameConfigMismatch(`invalid routeAlias "${game.routeAlias}"`);
  for (const slot of game.slots) {
    if (!SLOT_RE.test(slot)) throw gameConfigMismatch(`invalid slot "${slot}"`);
  }
  const registered = resolveSaveGame(game.routeAlias);
  if (!registered) throw gameConfigMismatch(`unknown routeAlias "${game.routeAlias}"`);
  if (registered.slug !== game.gameSlug) throw gameConfigMismatch(`gameSlug "${game.gameSlug}" does not match registry "${registered.slug}" for "${game.routeAlias}"`);
  const sameSlots = registered.slots.length === game.slots.length && registered.slots.every((slot) => game.slots.includes(slot));
  if (!sameSlots) throw gameConfigMismatch(`slots [${game.slots.join(", ")}] do not match registry [${registered.slots.join(", ")}] for "${game.routeAlias}"`);
  if (registered.schemaVersion !== game.schemaVersion) throw gameConfigMismatch(`schemaVersion ${game.schemaVersion} does not match registry ${registered.schemaVersion} for "${game.routeAlias}"`);
  const slotSchemas = payloadSchemas[game.gameSlug]?.[game.schemaVersion];
  for (const slot of game.slots) {
    if (!slotSchemas || !Object.hasOwn(slotSchemas, slot)) throw gameConfigMismatch(`no schema registered for slot "${slot}"`);
  }
  if (game.carryFrom) assertCarryOrigins(game.carryFrom);
}

export type Provider = "google" | "github";
export interface SignInOptions { redirectTo?: string }
export interface Profile { handle: string | null }
export interface AccountKitConfig {
  /** Where this app lives on the Nexus origin, e.g. "/" for Nexus, "/play/match/" for Match. */
  returnPath: string;
  nexusOrigin?: string;
  /** Spec §3.2 constants; enables kit.saves. */
  game?: SaveGameConfig;
  /** Optional hook on the saves client, passed straight through (ignored without `game`): fires
   *  after a background re-flush stored a slot, for games that keep their own "unsynced" marker.
   *  Kept out of `game`, which is the registry-checked wire config, not a place for callbacks. */
  onBackgroundStored?: SavesClientDeps["onBackgroundStored"];
  /** Optional host for the kit's questions (saves and carry-over), for a game that must choose
   *  when a question may appear. It must resolve every `ask` or reject it after `dispose()`;
   *  default `createDomPromptHost()`. */
  prompt?: PromptHost;
}

/** True when `e` carries a string `code` field (e.g. a PostgrestError), narrowing its type. */
function hasCode(e: unknown): e is { code: string } {
  return typeof e === "object" && e !== null && "code" in e && typeof (e as { code: unknown }).code === "string";
}

export interface AccountKit {
  readonly config: Readonly<{ returnPath: string; nexusOrigin: string }>;
  readonly saves: SavesClient | undefined;
  readonly carry: CarryClient | undefined;
  getSession(): Promise<Session | null>;
  onChange(callback: (session: Session | null) => void): () => void;
  signInWithEmail(email: string, options?: SignInOptions): Promise<string | null>;
  signInWithProvider(provider: Provider, options?: SignInOptions): Promise<string | null>;
  signOut(): Promise<void>;
  getProfile(): Promise<Profile>;
  /** Upserts the signed-in user's handle. Pass `expectedUserId` (the user the form was rendered
   *  for) and the write is refused — with an error string, nothing written — when a different
   *  account is signed in by the time it is submitted. */
  saveHandle(raw: string, expectedUserId?: string): Promise<string | null>;
  signInUrl(): string;
}

export function createAccountKit(input: AccountKitConfig): AccountKit {
  const config = { returnPath: input.returnPath, nexusOrigin: input.nexusOrigin ?? NEXUS_ORIGIN };
  const defaultRedirect = () => signInUrl(config.returnPath, config.nexusOrigin);

  // Contract: getSession() never rejects. Any failure (auth error or thrown network error) is
  // logged and reported as "no session", so callers can always settle their loading state.
  // A returned error must never leak a session alongside it — treat error as authoritative.
  async function getSession() {
    try {
      const { data, error } = await getSupabase().auth.getSession();
      if (error) {
        console.warn("[account-kit] getSession failed:", error.message);
        return null;
      }
      return data.session;
    } catch (thrown) {
      console.warn("[account-kit] getSession threw:", thrown instanceof Error ? thrown.message : String(thrown));
      return null;
    }
  }

  async function currentUserId(): Promise<string | null> {
    return (await getSession())?.user.id ?? null;
  }

  // Contract, same as getSession(): never rejects. A refresh the saves client cannot use is
  // reported as "no session" (null), because that is precisely what the client does with it —
  // report the 401 it already has and tell us the session was rejected.
  async function refreshSession() {
    try {
      const { data, error } = await getSupabase().auth.refreshSession();
      if (error) {
        console.warn("[account-kit] refreshSession failed:", error.message);
        return null;
      }
      const s = data.session;
      return s ? { access_token: s.access_token, user: { id: s.user.id } } : null;
    } catch (thrown) {
      console.warn("[account-kit] refreshSession threw:", thrown instanceof Error ? thrown.message : String(thrown));
      return null;
    }
  }

  /** The saves API rejected `userId`'s token and no refresh could recover it — the session was
   *  revoked server-side (a sign-out elsewhere, an admin action). This device's cached JWT is
   *  usually still unexpired, so the header would go on showing the player's name while nothing
   *  syncs; ending the LOCAL session makes onAuthStateChange fire, and the header / useAccount
   *  fall back to "Sign in", which is the truth.
   *
   *  Local, never global: the rejection says nothing about this player's other devices, and
   *  ending their sessions is the very defect this release fixes (D1).
   *
   *  Only when the rejected user is still the signed-in one, re-checked here rather than trusted
   *  from the rejection: a saves operation can outlast a sign-out or an account switch, and a
   *  stale rejection for a previous account must not sign the current one out.
   *
   *  Contained end to end: this is a notification, and a failure to act on it must not surface as
   *  an unhandled rejection in the host page or change the result the saves call already has. */
  const endingLocalSession = new Map<string, Promise<void>>();
  let endingTail: Promise<void> = Promise.resolve();
  function endLocalSession(userId: string): Promise<void> {
    // Deduplicated PER USER, serialized ACROSS users. Both slots are usually rejected together, so
    // a second rejection for the same user joins the run already in flight instead of adding
    // another check-then-sign-out pair. A rejection for a DIFFERENT user must not join it: an
    // operation captured under a previous account can be rejected alongside one for the current
    // account, and if the stale one ran first and the current one merely joined it, the check would
    // find "not that user", do nothing, and leave the really rejected session on screen. So each
    // user gets their own check, one after another.
    //
    // supabase-js can only sign out "the current session", so a check and its sign-out cannot be
    // made atomic; running the pairs back to back, never interleaved, is what can be done.
    // (Sign-in through the kit is a full-page redirect, which discards this page and any sign-out
    // still pending on it.)
    const inFlight = endingLocalSession.get(userId);
    if (inFlight) return inFlight;
    const run = endingTail.then(async () => {
      try {
        if ((await currentUserId()) !== userId) return;
        const { error } = await getSupabase().auth.signOut({ scope: "local" });
        if (error) console.warn("[account-kit] local sign-out after a rejected session failed:", error.message);
      } catch (thrown) {
        console.warn("[account-kit] local sign-out after a rejected session threw:", thrown instanceof Error ? thrown.message : String(thrown));
      } finally {
        endingLocalSession.delete(userId);
      }
    });
    endingLocalSession.set(userId, run);
    endingTail = run;
    return run;
  }

  if (input.game) assertGameConfig(input.game);
  // One prompt host shared by saves (conflict/ownership) and carry (replace): both queue through
  // it, so only one dialog is ever on screen at a time.
  const promptHost = input.prompt ?? createDomPromptHost();
  const saves: SavesClient | undefined = input.game
    ? createSavesClient({
        game: input.game,
        getSession: async () => { const s = await getSession(); return s ? { access_token: s.access_token, user: { id: s.user.id } } : null; },
        state: createSaveStateStore(input.game.gameSlug),
        transport: createTransport(`${config.nexusOrigin.replace(/\/+$/, "")}/api/saves/${input.game.routeAlias}`),
        prompt: promptHost,
        onBackgroundStored: input.onBackgroundStored,
        refreshSession,
        onSessionRejected: (userId) => { void endLocalSession(userId); },
      })
    : undefined;
  const carry: CarryClient | undefined = input.game
    ? createCarryClient({ game: input.game, nexusOrigin: config.nexusOrigin, returnPath: config.returnPath, prompt: promptHost })
    : undefined;

  return {
    config,
    saves,
    carry,
    getSession,
    onChange(callback) {
      const { data } = getSupabase().auth.onAuthStateChange((_event, session) => callback(session));
      return () => data.subscription.unsubscribe();
    },
    async signInWithEmail(email, options) {
      const { error } = await getSupabase().auth.signInWithOtp({
        email,
        options: { emailRedirectTo: options?.redirectTo ?? defaultRedirect() },
      });
      return error ? error.message : null;
    },
    async signInWithProvider(provider, options) {
      const { error } = await getSupabase().auth.signInWithOAuth({
        provider,
        options: { redirectTo: options?.redirectTo ?? defaultRedirect() },
      });
      return error ? error.message : null;
    },
    async signOut() {
      // scope: "local" — never Supabase's default, which is GLOBAL and revokes every session the
      // player has anywhere. Signing out of this browser must not end their session on their phone:
      // the saves API validates tokens against Supabase, so a revoked-but-unexpired JWT leaves that
      // device still showing the player's name while every saves call answers 401.
      const { error } = await getSupabase().auth.signOut({ scope: "local" });
      if (error) throw new Error(error.message);
    },
    async getProfile() {
      const userId = await currentUserId();
      if (!userId) return { handle: null };
      const { data, error } = await getSupabase().from("profiles").select("handle").eq("user_id", userId).maybeSingle();
      if (error) {
        console.warn("[account-kit] profile load failed:", error.message);
        throw new Error(error.message);
      }
      return { handle: (data as { handle?: string } | null)?.handle ?? null };
    },
    async saveHandle(raw, expectedUserId) {
      const userId = await currentUserId();
      if (!userId) return "Not signed in.";
      const trimmed = raw.trim();
      const invalid = validateHandle(trimmed);
      if (invalid) return invalid;
      // Bound to the account the caller rendered the form for: no await between this read of the
      // signed-in user and the upsert, so the check holds at the moment of the write.
      if (expectedUserId !== undefined && expectedUserId !== userId) return "You're signed in as a different account now. Reload and try again.";
      const { error } = await getSupabase().from("profiles").upsert({ user_id: userId, handle: trimmed });
      if (error) return hasCode(error) && error.code === "23505" ? "That handle is taken." : error.message;
      return null;
    },
    signInUrl: defaultRedirect,
  };
}
