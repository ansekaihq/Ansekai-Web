import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";

import { openLink } from "../dist/link.js";

// The Self protocol against a server of the test: it seals its packets with any counter it wants

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Peer {
  id = randomBytes(16);
  key = randomBytes(32);

  seal(counter, kind, id, body) {
    const header = Buffer.concat([Buffer.from([1]), this.id, Buffer.alloc(8)]);

    header.writeBigUInt64BE(BigInt(counter), 17);

    const cipher = createCipheriv("aes-256-gcm", this.key, Buffer.concat([Buffer.from([1, 0, 0, 0]), header.subarray(17)]));
    const message = Buffer.alloc(5);

    message[0] = kind;
    message.writeUInt32BE(id, 1);
    cipher.setAAD(header);

    return Buffer.concat([header, cipher.update(message), cipher.update(body), cipher.final(), cipher.getAuthTag()]);
  }

  open(packet) {
    const cipher = createDecipheriv("aes-256-gcm", this.key, Buffer.concat([Buffer.alloc(4), packet.subarray(17, 25)]));

    cipher.setAAD(packet.subarray(0, 25));
    cipher.setAuthTag(packet.subarray(-16));

    const message = Buffer.concat([cipher.update(packet.subarray(25, -16)), cipher.final()]);

    return { id: message.readUInt32BE(1), body: message.subarray(5).toString() };
  }

  // The answer to what a new link asks before it takes a call, null for every other packet
  alive(packet) {
    const { id, body } = this.open(packet);

    return Array.isArray(JSON.parse(body)) ? this.seal(1, 2, id, '{"status":400,"body":{"error":"invalid_request"}}') : null;
  }

  // The options of a client whose server hands this session out
  http(ports) {
    const session = { sessionId: this.id.toString("hex"), key: this.key.toString("hex"), encryption: "aes_256_gcm", tcpPort: 0, udpPort: 0, ...ports };

    return { url: "http://127.0.0.1:1", origin: "http://127.0.0.1:1", gameKey: "key", timeoutMs: 1000, located: Promise.resolve(), fetch: async () => new Response(JSON.stringify(session)) };
  }
}

// A server of UDP that answers a new link, calls gets every other packet with its sender. What is bigger than most never comes through
async function overUdp(t, peer, most = 2000) {
  const server = createSocket("udp4");
  const calls = [];

  server.on("message", (packet, from) => {
    if (packet.length > most) {
      return;
    }

    const answer = peer.alive(packet);

    if (answer) {
      server.send(answer, from.port, from.address);
    } else {
      calls.push([packet, from]);
    }
  });
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  return { server, calls };
}

// The first packet of a TCP link, a new one is answered before the test goes on
const packetOf = async (socket) => (await once(socket, "data"))[0].subarray(4);

function sendTo(socket, packet) {
  const size = Buffer.alloc(4);

  size.writeUInt32BE(packet.length);
  socket.write(Buffer.concat([size, packet]));
}

test("a packet of the server counts once over udp, a late one still counts", async (t) => {
  const peer = new Peer();
  const { server, calls } = await overUdp(t, peer);

  const link = await openLink(peer.http({ udpPort: server.address().port }), "udp", "realtime");
  const heard = [];

  t.after(() => link.close());
  link.listen({ push: (text) => heard.push(text), lost: () => {} });

  const answer = link.send({ method: "realtime.ping" });

  while (calls.length === 0) {
    await later(5);
  }

  const [packet, from] = calls[0];
  const request = peer.open(packet);
  const send = (counter, text) => server.send(peer.seal(counter, 3, 0, text), from.port, from.address);

  server.send(peer.seal(4, 2, request.id, JSON.stringify({ status: 200, body: { revision: 1 } })), from.port, from.address);
  assert.deepEqual((await answer).body, { revision: 1 });

  for (const counter of [3, 2, 3, 2, 1, 0, 70, 7, 6, 7, 71]) {
    send(counter, String(counter));
    await later(5);
  }

  await later(50);
  assert.deepEqual(heard, ["3", "2", "70", "7", "71"]);
});

test("a message that can't be read ends neither the link nor the process, a length no packet has ends the link", async (t) => {
  const peer = new Peer();
  const server = createServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const connected = once(server, "connection");
  const opened = openLink(peer.http({ tcpPort: server.address().port }), "tcp", "realtime");
  const [socket] = await connected;

  sendTo(socket, peer.alive(await packetOf(socket)));

  const link = await opened;
  const heard = [];
  const gone = new Promise((resolve) => link.listen({ push: (text) => heard.push(JSON.parse(text)), lost: resolve }));
  const send = (packet) => sendTo(socket, packet);

  t.after(() => link.close());
  socket.on("error", () => {});

  const answer = link.send({ method: "realtime.ping" });
  const request = peer.open(await packetOf(socket));

  send(peer.seal(2, 3, 0, "{broken"));
  send(Buffer.from("noise"));
  send(peer.seal(3, 3, 0, '{"revision":2}'));
  send(peer.seal(4, 2, request.id, "null"));
  await assert.rejects(answer);
  assert.deepEqual(heard, [{ revision: 2 }]);

  socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 1]));
  await gone;
});

async function overTcp(t, timeoutMs = 1000) {
  const peer = new Peer();
  const server = createServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const connected = once(server, "connection");
  const opened = openLink({ ...peer.http({ tcpPort: server.address().port }), timeoutMs }, "tcp", "data");
  const [socket] = await connected;

  socket.on("error", () => {});
  sendTo(socket, peer.alive(await packetOf(socket)));

  const link = await opened;

  t.after(() => link.close());

  return { link, socket };
}

test("a link over tcp that ends lets its calls go at once, a write says that it may have run", async (t) => {
  const { link, socket } = await overTcp(t);
  let lost = 0;

  link.listen({ push: () => {}, lost: () => lost++ });

  const write = assert.rejects(link.send({ method: "data.increment" }), { code: "connection_lost", unsure: true });
  const read = assert.rejects(link.send({ method: "data.get" }), { code: "network_error", unsure: false });

  await once(socket, "data");
  socket.destroy();
  await Promise.all([write, read]);
  assert.equal(lost, 1);
  assert.equal(link.stale(), true);

  // Nothing leaves on it anymore
  await assert.rejects(link.send({ method: "data.increment" }), { code: "network_error", unsure: false });
});

test("a link the server forgot is left: after five quiet minutes, and after a call that heard nothing at all", async (t) => {
  const peer = new Peer();
  const { server } = await overUdp(t, peer);
  const http = { ...peer.http({ udpPort: server.address().port }), timeoutMs: 1500 };
  const quiet = await openLink(http, "udp", "data");
  const real = Date.now;

  t.after(() => {
    Date.now = real;
    quiet.close();
  });
  assert.equal(quiet.stale(), false);
  Date.now = () => real() + 5 * 60 * 1000;
  assert.equal(quiet.stale(), true);
  Date.now = real;

  const silent = await openLink(http, "udp", "data");
  let lost = 0;

  silent.listen({ push: () => {}, lost: () => lost++ });
  await assert.rejects(silent.send({ method: "data.set" }), { code: "timeout", unsure: true });
  await later(10);
  assert.equal(lost, 1);
  assert.equal(silent.stale(), true);
});

test("a link takes no call before the server answered on it: not where every packet is swallowed, and not where only the big ones are", async (t) => {
  const peer = new Peer();
  const deaf = createServer((socket) => socket.on("error", () => {}));

  deaf.listen(0, "127.0.0.1");
  await once(deaf, "listening");
  t.after(() => deaf.close());

  for (const most of [0, 700]) {
    const { server, calls } = await overUdp(t, peer, most);
    const began = performance.now();

    await assert.rejects(openLink({ ...peer.http({ udpPort: server.address().port }), timeoutMs: 10000 }, "udp", "data"), { code: "no_answer" });
    assert.ok(performance.now() - began < 3500, "the wait for the first answer is short");
    assert.equal(calls.length, 0);
  }

  await assert.rejects(openLink(peer.http({ tcpPort: deaf.address().port }), "tcp", "data"), { code: "no_answer" });
});

test("a slow way to the server gets longer for the first answer", async (t) => {
  const peer = new Peer();
  const server = createSocket("udp4");

  let answers = true;

  server.on("message", (packet, from) => setTimeout(() => answers && server.send(peer.alive(packet), from.port, from.address), 2300));
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const http = { ...peer.http({ udpPort: server.address().port }), timeoutMs: 10000 };
  const link = await openLink({ ...http, fetch: async () => (await later(1000), http.fetch()) }, "udp", "data");

  answers = false;
  link.close();
});

test("a write that never left over tcp says so", async (t) => {
  const { link, socket } = await overTcp(t, 20000);

  // The server reads nothing more: the first write fills the network, the one behind it stays here
  socket.pause();

  const big = assert.rejects(link.send({ method: "data.set", params: { value: "x".repeat(30_000_000) } }), { code: "network_error", unsure: false });
  const small = assert.rejects(link.send({ method: "data.increment" }), { code: "network_error", unsure: false });

  await later(100);
  socket.destroy();
  await Promise.all([big, small]);
});
