import { AnsekaiError } from "./errors.js";
import { tell } from "./listeners.js";
import type { SessionStorage } from "./storage.js";
import type { Call, Connection } from "./transport.js";

export type Player = {
  id: string;
  email: string | null; // Null for a guest
  guest: boolean;
  verified?: boolean; // Proved the email with a code, a server before 1.21 doesn't say it
};

// What a change of the email needs next
export type EmailChange = {
  ticket: string;
  currentCode: boolean; // The mailbox the account has now got a code too, both are needed
};

type Session = {
  token: string;
  player: Player;
  expiresAt: string | null; // Null means that the session never ends
};

type SignedIn = Session;

const here = () => globalThis.navigator?.language ?? "";

type AuthListener = (player: Player | null) => void;

// The Auth module, one instance belongs to one game
export class Auth {
  private readonly connection: Connection;
  private readonly storage: SessionStorage;
  private readonly storageKey: string;
  private readonly listeners = new Set<AuthListener>();
  private session: Session | null = null;
  private turns = 0; // Sign ins and sign outs in the order the game asked for them
  private turn = 0; // The one the session comes from
  private restoring: Promise<void> | null = null;

  constructor(connection: Connection, gameKey: string, storage: SessionStorage) {
    this.connection = connection;
    this.storage = storage;
    this.storageKey = `ansekai.${gameKey}.session`;
  }

  // Create a player and sign them in
  register(email: string, password: string): Promise<Player> {
    return this.start("auth.register", { email, password });
  }

  // Sign a player in
  login(email: string, password: string): Promise<Player> {
    return this.start("auth.login", { email, password });
  }

  // Start without an account, the game must have guests on, the session stays on this device like any other
  guest(): Promise<Player> {
    return this.start("auth.guest", {});
  }

  // Sign in with the ID token that Google gave the game, like the credential of Google Identity Services
  // A new Google account becomes a player, a player who registered its email gets it
  google(idToken: string): Promise<Player> {
    return this.start("auth.google", { idToken });
  }

  // Give the guest of this device an email and a password, it keeps its id and everything it saved
  upgrade(email: string, password: string): Promise<Player> {
    return this.keep({ email, password });
  }

  // Give the guest of this device a Google account, it keeps its id and everything it saved
  upgradeGoogle(idToken: string): Promise<Player> {
    return this.keep({ idToken });
  }

  // Mail a code to a player who forgot the password. The ticket belongs to this device, it comes for an address without an account too: nobody learns who plays
  // The language is one like tr or en-US, the one of the browser by default. The mail is in English or Turkish
  async forgotPassword(email: string, language = here()): Promise<string> {
    const answer = (await this.connection.send({ method: "auth.forgot", params: { email, locale: language } })) as { ticket: string };

    return answer.ticket;
  }

  // Set a new password with the ticket and the code of the mail. Every session of the player ends, signing in with it starts a new one
  async resetPassword(ticket: string, code: string, password: string): Promise<void> {
    await this.connection.send({ method: "auth.reset", params: { ticket, code, password } });
  }

  // Mail a code to the player who is signed in, confirmEmail takes it with this ticket
  async verifyEmail(language = here()): Promise<string> {
    const answer = (await this.call("auth.verify", { locale: language })) as { ticket: string };

    return answer.ticket;
  }

  // Ask to move the account to another email. The password proves who asks, codes go to the new address and to the one the player proved before
  changeEmail(email: string, password: string, language = here()): Promise<EmailChange> {
    return this.call("auth.email", { email, password, locale: language }) as Promise<EmailChange>;
  }

  // Finish verifyEmail or changeEmail with the code of the mail, and the one the old address got when the change asked for it
  // This session goes on, after a change every other one of the player ends
  confirmEmail(ticket: string, code: string, currentCode?: string): Promise<Player> {
    return this.keep({ ticket, code, currentCode }, "auth.confirm");
  }

  // The player changed and the session goes on, unless the game signed someone else in meanwhile
  private async keep(params: Record<string, unknown>, method = "auth.upgrade"): Promise<Player> {
    const token = await this.token();
    const answer = (await this.call(method, params)) as { player: Player };

    if (this.session && this.session.token === token) {
      this.session = { ...this.session, player: answer.player };

      await this.storage.set(this.storageKey, JSON.stringify(this.session));
      this.announce();
    }

    return answer.player;
  }

  // Sign out, the player is gone from this device even if the server can't be reached
  async logout(): Promise<void> {
    const turn = ++this.turns;

    await this.restore();

    const token = this.session?.token;

    // A sign in the game asked for later stands already
    if (turn < this.turn) {
      return;
    }

    this.turn = turn;

    if (token) {
      await this.finish(token);
      await this.connection.send({ method: "auth.logout", token });
    }
  }

  // Ask the server who is signed in, it throws token_expired once when the time of the session is over
  async me(): Promise<Player | null> {
    await this.restore();

    const token = this.session?.token;

    if (!token) {
      return null;
    }

    try {
      const answer = (await this.connection.send({ method: "auth.me", token })) as { player: Player };

      // The server knows the player better, like an email that was proven on another device. Nothing happened here, so the listeners hear nothing
      if (this.session && this.session.token === token && JSON.stringify(this.session.player) !== JSON.stringify(answer.player)) {
        this.session = { ...this.session, player: answer.player };

        await this.storage.set(this.storageKey, JSON.stringify(this.session));
      }

      return answer.player;
    } catch (error) {
      if (error instanceof AnsekaiError && (error.code === "not_signed_in" || error.code === "token_expired")) {
        await this.finish(token);

        if (error.code === "not_signed_in") {
          return null;
        }
      }

      throw error;
    }
  }

  // The player of this device without asking the server, it stays null until a saved session is read
  get currentPlayer(): Player | null {
    return this.session?.player ?? null;
  }

  // When the session ends, null if it never ends or nobody is signed in
  get expiresAt(): Date | null {
    return this.session?.expiresAt ? new Date(this.session.expiresAt) : null;
  }

  // The token that other modules send, null if nobody is signed in
  async token(): Promise<string | null> {
    await this.restore();

    return this.session?.token ?? null;
  }

  // Other modules call through here, a session that the server ended is gone everywhere
  async call(method: string, params: Record<string, unknown>, needsPlayer = true, road: Pick<Call, "lane" | "onLane"> = {}): Promise<unknown> {
    const token = await this.token();

    if (!token && needsPlayer) {
      throw new AnsekaiError("not_signed_in");
    }

    try {
      return await this.connection.send({ method, params, token: token ?? undefined, ...road });
    } catch (error) {
      if (error instanceof AnsekaiError && (error.code === "not_signed_in" || error.code === "token_expired")) {
        await this.finish(token);
      }

      throw error;
    }
  }

  // Call the function now and on every sign in and sign out, the result stops it
  onChange(listener: AuthListener): () => void {
    this.listeners.add(listener);

    void this.restore().then(() => {
      if (this.listeners.has(listener)) {
        tell([listener], this.currentPlayer);
      }
    });

    return () => {
      this.listeners.delete(listener);
    };
  }

  private async start(method: string, params: Record<string, unknown>): Promise<Player> {
    const turn = ++this.turns;
    const session = (await this.connection.send({ method, params })) as SignedIn;

    await this.restore();

    // The game signed someone else in or out since it asked, the answer comes too late to change who is here
    if (turn < this.turn) {
      throw new AnsekaiError("aborted");
    }

    this.turn = turn;
    this.session = { token: session.token, player: session.player, expiresAt: session.expiresAt };

    await this.storage.set(this.storageKey, JSON.stringify(this.session));
    this.announce();

    return session.player;
  }

  // The session with this token is over, an error that comes late says nothing about the one after it
  private async finish(token: string | null): Promise<void> {
    if (!this.session || this.session.token !== token) {
      return;
    }

    this.session = null;

    await this.storage.remove(this.storageKey);
    this.announce();
  }

  private announce() {
    tell(this.listeners, this.currentPlayer);
  }

  // Runs once, everything that needs the session waits for this
  private restore(): Promise<void> {
    this.restoring ??= (async () => {
      const saved = await this.storage.get(this.storageKey);

      if (!saved) {
        return;
      }

      try {
        this.session = JSON.parse(saved) as Session;
      } catch {
        await this.storage.remove(this.storageKey);
      }
    })();

    return this.restoring;
  }
}
