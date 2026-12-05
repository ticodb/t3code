import * as Schema from "effect/Schema";
import * as NodeNet from "node:net";

export class BrwsrrrWireError extends Schema.TaggedError<BrwsrrrWireError>()("BrwsrrrWireError", {
  code: Schema.String,
}) {}

export const isWireError = Schema.is(BrwsrrrWireError);

type Fields = Record<string, unknown>;
type Event = Fields & { event: string };
type Pending = {
  readonly resolve: (fields: Fields) => void;
  readonly reject: (error: BrwsrrrWireError) => void;
  readonly cleanup: () => void;
};

const MAX_LINE_BYTES = 16 * 1024 * 1024;

export function connect(
  path: string,
  onEvent: (event: Event, client: BrwsrrrSocket) => void,
  signal: AbortSignal,
) {
  return new Promise<BrwsrrrSocket>((resolve, reject) => {
    const socket = NodeNet.createConnection({ path });
    const client = new BrwsrrrSocket(socket, (event) => onEvent(event, client));
    const abort = () => client.close();
    signal.addEventListener("abort", abort, { once: true });
    socket.once("connect", () => resolve(client));
    socket.once("close", () => {
      signal.removeEventListener("abort", abort);
      reject(new BrwsrrrWireError({ code: "disconnected" }));
    });
    if (signal.aborted) abort();
  });
}

export class BrwsrrrSocket {
  readonly #pending = new Map<string, Pending>();
  #sequence = 0;
  #buffer = "";
  #bytes = 0;
  readonly closed: Promise<void>;
  readonly #socket: NodeNet.Socket;

  constructor(socket: NodeNet.Socket, onEvent: (event: Event) => void) {
    this.#socket = socket;
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    this.closed = new Promise((resolve) => {
      socket.once("close", () => {
        for (const pending of this.#pending.values()) {
          pending.cleanup();
          pending.reject(new BrwsrrrWireError({ code: "disconnected" }));
        }
        this.#pending.clear();
        resolve();
      });
    });
    socket.on("data", (chunk: string) => {
      const lines = chunk.split("\n");
      for (const line of lines.slice(0, -1)) {
        if (this.#bytes + Buffer.byteLength(line) > MAX_LINE_BYTES) return this.close();
        const frame = this.#buffer + line;
        this.#buffer = "";
        this.#bytes = 0;
        let raw: unknown;
        try {
          raw = JSON.parse(frame);
        } catch {
          return this.close();
        }
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return this.close();
        const fields = raw as Fields;
        if (typeof fields.event === "string") {
          onEvent({ ...fields, event: fields.event });
          continue;
        }
        if (typeof fields.id !== "string") continue;
        const pending = this.#pending.get(fields.id);
        if (!pending) continue;
        this.#pending.delete(fields.id);
        pending.cleanup();
        if (fields.ok === true) {
          pending.resolve(fields);
        } else {
          const problem = fields.error;
          const code =
            problem !== null && typeof problem === "object" && "code" in problem
              ? problem.code
              : undefined;
          pending.reject(
            new BrwsrrrWireError({ code: typeof code === "string" ? code : "invalid_response" }),
          );
        }
      }
      const remainder = lines.at(-1)!;
      this.#bytes += Buffer.byteLength(remainder);
      if (this.#bytes > MAX_LINE_BYTES) return this.close();
      this.#buffer += remainder;
    });
  }

  request(verb: string, fields: Fields, timeoutMs: number, signal?: AbortSignal) {
    return new Promise<Fields>((resolve, reject) => {
      if (signal?.aborted) return reject(new BrwsrrrWireError({ code: "stopped" }));
      if (this.#socket.destroyed) return reject(new BrwsrrrWireError({ code: "disconnected" }));
      const id = String(++this.#sequence);
      const line = JSON.stringify({ ...fields, id, verb }) + "\n";
      if (Buffer.byteLength(line) > 1024 * 1024)
        return reject(new BrwsrrrWireError({ code: "too_large" }));
      const deadline = AbortSignal.timeout(timeoutMs);
      const cleanup = () => {
        deadline.removeEventListener("abort", expire);
        signal?.removeEventListener("abort", abort);
      };
      const fail = (code: string) => {
        this.#pending.delete(id);
        cleanup();
        reject(new BrwsrrrWireError({ code }));
      };
      const expire = () => fail("timeout");
      const abort = () => fail("stopped");
      deadline.addEventListener("abort", expire, { once: true });
      signal?.addEventListener("abort", abort, { once: true });
      this.#pending.set(id, { resolve, reject, cleanup });
      this.#socket.write(line);
    });
  }

  close() {
    this.#socket.destroy();
  }
}
