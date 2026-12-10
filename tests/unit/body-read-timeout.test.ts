/**
 * The request timeout bounds the whole call, response body included.
 *
 * `fetch()` resolves as soon as the response HEADERS arrive; the body is read
 * afterwards. A timer cleared at that point leaves the body read unbounded, so
 * a server that sends headers and then stalls hangs the call forever instead
 * of failing with `LobTimeoutError`. For a billable create, a hang means the
 * caller never learns the outcome at all.
 *
 * These tests run the real client against a fake server on 127.0.0.1 with a
 * fake `test_` key. Nothing leaves the loopback interface.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { LobClient } from "../../src/lob/client.js";
import { LobApiError, LobTimeoutError } from "../../src/lob/errors.js";
import type { LobEnv } from "../../src/env.js";

const TIMEOUT_MS = 300;
/** A guard so a regression fails this file instead of hanging it. */
const TEST_GUARD_MS = TIMEOUT_MS * 10;

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface FakeServer {
  baseUrl: string;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];
const originalFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = originalFetch;
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** Start a loopback-only HTTP server; every socket is destroyed on close. */
async function startServer(handler: Handler): Promise<FakeServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(handler);
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const close = async (): Promise<void> => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { baseUrl: `http://127.0.0.1:${port}/v1`, close };
}

function clientFor(baseUrl: string): LobClient {
  const env: LobEnv = {
    testApiKey: "test_fake_key",
    liveApiKey: null,
    apiVersion: undefined,
    baseUrl,
    liveModeEnabled: false,
    effectiveCommitMode: "test",
    effectiveReadMode: "test",
    requireConfirmation: false,
    confirmationTtlSeconds: 600,
    maxPiecesPerRun: null,
    requireElicitationForChecksOverUsd: null,
    requireElicitationForBulkOverPieces: null,
    requestTimeoutMs: TIMEOUT_MS,
    proofWaitMs: 0,
  };
  return new LobClient(env);
}

/**
 * Pass fetch through unchanged, but keep the signal the client handed it, so a
 * test can see whether the client's own timer fired.
 */
function recordFetchSignals(): AbortSignal[] {
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal) signals.push(init.signal);
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
  return signals;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A billable create in test mode: the call whose outcome matters most. */
function createLetter(client: LobClient) {
  return client.request({
    method: "POST",
    path: "/letters",
    body: { description: "Welcome Letter" },
    idempotencyKey: "body-read-timeout-test",
  });
}

function assertTimeout(err: unknown): true {
  assert.ok(err instanceof LobTimeoutError, `expected LobTimeoutError, got ${String(err)}`);
  assert.equal(err.path, "/letters");
  assert.equal(err.timeoutMs, TIMEOUT_MS);
  assert.match(err.message, /\/letters/);
  assert.match(err.message, new RegExp(`${TIMEOUT_MS}ms`));
  return true;
}

test(
  "a response that stalls after its headers times out with LobTimeoutError",
  { timeout: TEST_GUARD_MS },
  async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"id":');
      // ...and never end the body.
    });
    const signals = recordFetchSignals();
    const started = Date.now();
    await assert.rejects(createLetter(clientFor(baseUrl)), assertTimeout);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= TIMEOUT_MS - 20, `rejected after ${elapsed}ms, before the timeout`);
    assert.ok(elapsed < TIMEOUT_MS * 3, `rejected after ${elapsed}ms, well past the timeout`);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]!.aborted, true, "the client's own timer aborted the request");
  },
);

test(
  "a response that stalls before its headers still times out with LobTimeoutError",
  { timeout: TEST_GUARD_MS },
  async () => {
    const { baseUrl } = await startServer(() => {
      // Accept the request and never answer it.
    });
    const signals = recordFetchSignals();
    const started = Date.now();
    await assert.rejects(createLetter(clientFor(baseUrl)), assertTimeout);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= TIMEOUT_MS - 20, `rejected after ${elapsed}ms, before the timeout`);
    assert.ok(elapsed < TIMEOUT_MS * 3, `rejected after ${elapsed}ms, well past the timeout`);
    assert.equal(signals[0]!.aborted, true);
  },
);

test(
  "a complete response succeeds and the timer never fires afterwards",
  { timeout: TEST_GUARD_MS },
  async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"id":');
      setTimeout(() => res.end('"ltr_xxxxxxxxxxxxxxx"}'), 20);
    });
    const signals = recordFetchSignals();
    const out = await createLetter(clientFor(baseUrl));
    assert.deepEqual(out, { id: "ltr_xxxxxxxxxxxxxxx" });
    await sleep(TIMEOUT_MS + 200);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]!.aborted, false, "the timer was cleared once the body was read");
  },
);

test(
  "an HTTP error is still a LobApiError, and the timer never fires afterwards",
  { timeout: TEST_GUARD_MS },
  async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(422, { "content-type": "application/json", "x-request-id": "req_example" });
      res.end(JSON.stringify({ error: { message: "address is required", code: "invalid" } }));
    });
    const signals = recordFetchSignals();
    await assert.rejects(createLetter(clientFor(baseUrl)), (err: unknown) => {
      assert.ok(err instanceof LobApiError, `expected LobApiError, got ${String(err)}`);
      assert.equal(err.status, 422);
      assert.equal(err.message, "address is required");
      assert.equal(err.code, "invalid");
      assert.equal(err.requestId, "req_example");
      return true;
    });
    await sleep(TIMEOUT_MS + 200);
    assert.equal(signals[0]!.aborted, false, "the timer was cleared on the error path");
  },
);

test(
  "a connection that drops mid-body is not reported as a timeout",
  { timeout: TEST_GUARD_MS },
  async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"id":', () => setTimeout(() => res.socket?.destroy(), 20));
    });
    const signals = recordFetchSignals();
    await assert.rejects(createLetter(clientFor(baseUrl)), (err: unknown) => {
      assert.ok(!(err instanceof LobTimeoutError), "a dropped connection is not a timeout");
      return true;
    });
    await sleep(TIMEOUT_MS + 200);
    assert.equal(signals[0]!.aborted, false, "the timer was cleared on the body-error path");
  },
);

test(
  "a refused connection is not reported as a timeout",
  { timeout: TEST_GUARD_MS },
  async () => {
    const server = await startServer(() => {});
    await server.close();
    const signals = recordFetchSignals();
    await assert.rejects(createLetter(clientFor(server.baseUrl)), (err: unknown) => {
      assert.ok(!(err instanceof LobTimeoutError), "a refused connection is not a timeout");
      return true;
    });
    await sleep(TIMEOUT_MS + 200);
    assert.equal(signals[0]!.aborted, false, "the timer was cleared on the fetch-error path");
  },
);
