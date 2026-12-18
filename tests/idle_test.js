"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../web_client.js"), "utf8");
const settle = () => new Promise(setImmediate);

function createClient({ idleMinutes = 5, connect = true } = {}) {
  const messages = [];
  const fetches = [];
  const peers = [];
  const sockets = [];
  const timers = new Map();
  let now = 0;
  let nextTimer = 0;
  const element = (value = "") => ({
    value, style: {}, dataset: {}, textContent: "",
    addEventListener() {}, setAttribute() {},
  });
  const elements = {
    "transmission-id": element("host-123"),
    "transmission-pwd": element("123456"),
    "connection-feedback": element(),
    connect: element(), disconnect: element(), media: element(),
  };
  const control = { setDataChannel() {}, onInputDispatched: null };

  class MockSocket extends EventTarget {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = MockSocket.OPEN;
    constructor() { super(); sockets.push(this); }
    send(payload) { messages.push(JSON.parse(payload)); }
    receive(message) {
      const event = new Event("message");
      event.data = JSON.stringify(message);
      this.dispatchEvent(event);
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }

  class MockPeer extends EventTarget {
    iceGatheringState = "new";
    iceConnectionState = "connected";
    localDescription = null;
    constructor() { super(); peers.push(this); }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async createAnswer() { return { type: "answer", sdp: "answer" }; }
    async setLocalDescription(description) { this.localDescription = description; this.iceGatheringState = "gathering"; }
    getSenders() { return []; }
    close() { this.iceConnectionState = "closed"; }
  }

  const window = { CrossDeskControl: control, BI_DESK_IDLE: idleMinutes };
  vm.runInNewContext(source, {
    window,
    document: { getElementById: (id) => elements[id] || null, addEventListener() {} },
    WebSocket: MockSocket,
    RTCPeerConnection: MockPeer,
    fetch: (url, init) => { fetches.push({ url, init }); return Promise.resolve({ ok: true }); },
    console: { warn() {}, error() {} },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, deadline: now + delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => ++nextTimer,
    clearInterval() {},
  });
  const socket = sockets[0];
  socket.dispatchEvent(new Event("open"));
  socket.receive({ type: "login", user_id: "web-123" });
  async function start() {
    window.connect();
    socket.receive({ type: "offer", sdp: "remote-offer" });
    const peer = peers.at(-1);
    peer.iceConnectionState = "connected";
    peer.dispatchEvent(new Event("iceconnectionstatechange"));
    await settle();
  }
  if (connect) void start();

  return {
    window, socket, peers, messages, fetches, elements, control,
    start,
    left: () => messages.some(({ type }) => type === "user_leave_transmission"),
    dispatchInput() { control.onInputDispatched?.(); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.deadline <= now && timers.delete(id)) timer.callback();
      }
    },
  };
}

test("ends an idle remote session after the portal timeout and shows the native notice", async () => {
  const c = createClient({ idleMinutes: 5 });
  await settle();
  assert.equal(c.fetches.length, 0);
  assert.equal(c.left(), false);

  c.advance(5 * 60000 - 1);
  assert.equal(c.fetches.length, 0);
  assert.equal(c.left(), false);

  c.advance(1);
  assert.equal(c.fetches.length, 1);
  assert.equal(c.fetches[0].url, "/desk/idle");
  assert.equal(c.fetches[0].init.method, "POST");
  assert.equal(c.fetches[0].init.keepalive, true);
  assert.equal(c.left(), true);
  assert.equal(c.elements["connection-feedback"].textContent, "长时间没有操作，远程已自动断开");
  assert.equal(c.elements.disconnect.style.display, "none");
  assert.equal(c.elements.connect.style.display, "inline-block");
});

test("dispatched remote input resets the idle timer; view-only watching stays idle", async () => {
  const c = createClient({ idleMinutes: 5 });
  await settle();
  c.advance(4 * 60000);
  c.dispatchInput();
  c.advance(4 * 60000);
  assert.equal(c.fetches.length, 0);
  assert.equal(c.left(), false);
  c.advance(60000);
  assert.equal(c.fetches.length, 1);
  assert.equal(c.left(), true);

  const viewOnly = createClient({ idleMinutes: 5 });
  await settle();
  viewOnly.control.viewOnly = true;
  viewOnly.advance(5 * 60000);
  assert.equal(viewOnly.fetches.length, 1);
  assert.equal(viewOnly.left(), true);
});

test("zero idle minutes never ends the session", async () => {
  const c = createClient({ idleMinutes: 0 });
  await settle();
  c.advance(24 * 60 * 60000);
  assert.equal(c.fetches.length, 0);
  assert.equal(c.left(), false);
  assert.equal(c.elements["connection-feedback"].textContent, "");
});

test("idle time is counted from connect, not from page load", async () => {
  const c = createClient({ idleMinutes: 5, connect: false });
  c.advance(10 * 60000);
  await c.start();
  c.advance(4 * 60000);
  assert.equal(c.fetches.length, 0);
  assert.equal(c.left(), false);
  c.advance(60000);
  assert.equal(c.fetches.length, 1);
  assert.equal(c.left(), true);
});
