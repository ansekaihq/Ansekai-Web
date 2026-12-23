import assert from "node:assert/strict";
import { test } from "node:test";

import { openWebTransport } from "../dist/webtransport.js";
import { WireWriter, packets } from "../dist/wire.js";

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A session of WebTransport in memory, the test writes what the server sends on its stream and in its datagrams
class Session {
  static last = null;
  ready = Promise.resolve();
  shut = false;

  constructor() {
    Session.last = this;
    this.closed = new Promise((resolve) => (this.end = resolve));
    this.stream = { readable: new ReadableStream({ start: (controller) => (this.fromStream = controller) }), writable: new WritableStream() };
    this.datagrams = { readable: new ReadableStream({ start: (controller) => (this.fromDatagrams = controller) }), writable: new WritableStream() };
  }

  async createBidirectionalStream() {
    return this.stream;
  }

  close() {
    this.shut = true;
    this.end();
  }
}

const event = (value) => new WireWriter().byte(packets.event).text("room.message").value(value).bytes();
const framed = (packet) => Uint8Array.of(packet.length, ...packet);

async function open(t, packet) {
  const real = globalThis.WebTransport;
  let lost = 0;

  globalThis.WebTransport = Session;
  t.after(() => (globalThis.WebTransport = real));

  await openWebTransport("https://room.test:4102/", { port: 4102, certificateHash: null }, { packet, lost: () => lost++ }, 1000);

  return { session: Session.last, lost: () => lost };
}

test("a packet that can't be read drops alone, on the stream and in datagrams", async (t) => {
  const heard = [];
  const { session, lost } = await open(t, (bytes) => {
    if (bytes[0] !== packets.event) {
      throw new Error("a packet of the room is broken");
    }

    heard.push(bytes.length);
  });

  session.fromStream.enqueue(framed(Uint8Array.of(0x93, 0x80)));
  session.fromStream.enqueue(framed(Uint8Array.of(packets.reply, 0x80)));
  session.fromStream.enqueue(framed(event(1)));
  session.fromDatagrams.enqueue(Uint8Array.of(0x93));
  session.fromDatagrams.enqueue(event("two"));
  await later(20);

  assert.deepEqual(heard.sort(), [event(1).length, event("two").length].sort());
  assert.equal(lost(), 0);
});

test("a length no packet has ends the session", async (t) => {
  const { session, lost } = await open(t, () => {});

  session.fromStream.enqueue(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 1));
  await later(20);

  assert.equal(lost(), 1);
  assert.equal(session.shut, true);
});
