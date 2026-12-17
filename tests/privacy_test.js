"use strict";

const assert = require("assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { RemotePrivacyScreen, privacyCommandMessage } = require("../privacy.js");

function status(overrides = {}) {
  return {
    type: 10,
    privacy_status: {
      state: 1,
      supported: true,
      input_block_supported: true,
      overlay_active: false,
      input_blocked: false,
      remote_paused: false,
      revision: 1,
      reason: "",
      local_unlock_revision: 0,
      local_unlock_allowed: true,
      ...overrides,
    },
  };
}

test("privacy waits for host status before enabling controls", () => {
  const screen = new RemotePrivacyScreen();
  assert.equal(screen.status(1000), "等待电脑返回隐私屏状态；旧版电脑端可能不支持");
  assert.equal(screen.buttonTitle(1000), "隐私屏");
  assert.equal(screen.sessionWarning(1000), "");
  assert.equal(screen.feedback(1000), "等待电脑返回隐私屏状态；旧版电脑端可能不支持");
  assert.equal(screen.canToggle(1000), false);
  assert.equal(screen.canLock(1000), false);
  assert.equal(screen.begin(1000), -1);
});

test("privacy parses off, starting, on, and stopping states", () => {
  let now = 1000;
  const screen = new RemotePrivacyScreen();
  screen.receive(status({ state: 1, revision: 1 }), now);
  assert.equal(screen.fresh(now), true);
  assert.equal(screen.enabled(now), false);
  assert.equal(screen.active(), false);
  assert.equal(screen.status(now), "隐私屏已关闭");
  assert.equal(screen.buttonTitle(now), "隐私屏已关闭");
  assert.equal(screen.feedback(now), "");
  assert.equal(screen.canToggle(now), true);

  screen.receive(status({ state: 2, revision: 2 }), now);
  assert.equal(screen.status(now), "正在开启隐私屏…");
  assert.equal(screen.feedback(now), "");
  assert.equal(screen.active(), true);

  screen.receive(status({ state: 3, revision: 3, overlay_active: true }), now);
  assert.equal(screen.status(now), "隐私屏已开启");
  assert.equal(screen.buttonTitle(now), "隐私屏已开启");
  assert.equal(screen.enabled(now), true);
  assert.equal(screen.feedback(now), "");
  assert.equal(screen.canLock(now), true);

  screen.receive(status({ state: 4, revision: 4, overlay_active: true }), now);
  assert.equal(screen.status(now), "正在关闭隐私屏…");
  assert.equal(screen.feedback(now), "");
  assert.equal(screen.canToggle(now), false);

  now += 5001;
  assert.equal(screen.fresh(now), false);
  assert.equal(screen.status(now), "隐私屏状态已过期，等待电脑确认");
});

test("privacy ignores stale revisions and contradictory on state", () => {
  const screen = new RemotePrivacyScreen();
  screen.receive(status({ state: 3, revision: 5, overlay_active: true }), 1000);
  assert.equal(screen.state, 3);
  screen.receive(status({ state: 1, revision: 4 }), 1000);
  assert.equal(screen.revision, 5);
  assert.equal(screen.state, 3);
  screen.receive(status({ state: 3, revision: 6, overlay_active: false }), 1000);
  assert.equal(screen.revision, 5);
  assert.equal(screen.state, 3);
  screen.receive(status({ state: 3, revision: 6, overlay_active: true, remote_paused: true }), 1000);
  assert.equal(screen.revision, 5);
  screen.receive({ type: 10, privacy_status: { ...status().privacy_status, state: 9 } }, 1000);
  assert.equal(screen.revision, 5);
});

test("privacy pending command times out and send failures are shown", () => {
  let now = 1000;
  const screen = new RemotePrivacyScreen();
  screen.receive(status({ state: 1, revision: 1 }), now);
  const first = screen.begin(now);
  assert.equal(first, 1);
  assert.equal(screen.pending, true);
  assert.equal(screen.canToggle(now), false);
  assert.equal(screen.status(now), "指令已发送，等待电脑确认…");
  assert.equal(screen.feedback(now), "");
  screen.failed(first);
  assert.equal(screen.pending, false);
  assert.equal(screen.status(now), "指令发送失败，请重试");

  const second = screen.begin(now);
  assert.equal(second, 2);
  now += 15000;
  screen.tick(now);
  assert.equal(screen.pending, false);
  assert.equal(screen.status(now), "请求超时，尚未确认电脑的隐私屏状态");
  assert.equal(screen.feedback(now), "请求超时，尚未确认电脑的隐私屏状态");

  screen.receive(status({ state: 3, revision: 2, overlay_active: true }), now);
  assert.equal(screen.failure, "");
  assert.equal(screen.status(now), "隐私屏已开启");
});

test("privacy host failures and stale state warnings match Android", () => {
  const screen = new RemotePrivacyScreen();
  screen.receive(status({ state: 5, revision: 3, reason: "disk" }), 1000);
  assert.equal(screen.status(1000), "隐私屏异常");
  assert.equal(screen.feedback(1000), "隐私屏异常：disk");
  screen.receive(status({ state: 1, revision: 3, reason: "" }), 1000);
  assert.equal(screen.status(1000), "隐私屏已关闭");
  assert.equal(screen.sessionWarning(1000), "当前屏幕未受保护，被控电脑前的人可能看到你的操作。");
  assert.equal(screen.feedback(1000), "隐私屏异常：disk");
  screen.receive(status({ state: 3, revision: 4, overlay_active: true }), 1000);
  assert.equal(screen.lastHostFailure, null);
  assert.equal(screen.sessionWarning(1000), "");

  screen.setInteractiveStage("lock-screen");
  assert.equal(screen.desktopAvailable, false);
  assert.equal(screen.interactiveStage, "lock-screen");
  screen.setInteractiveStage("secure-desktop");
  assert.equal(screen.desktopAvailable, false);
  assert.equal(screen.canToggle(1000), false);
  assert.equal(screen.feedback(1000), "");
  assert.equal(screen.sessionWarning(1000), "暂时无法确认隐私保护，被控电脑前的人可能看到你的操作。");
  screen.setInteractiveStage("");
  assert.equal(screen.desktopAvailable, true);
  assert.equal(screen.interactiveStage, "");

  screen.receive(status({ state: 3, revision: 5, overlay_active: true }), 2000);
  assert.equal(screen.sessionWarning(2000), "");
  assert.equal(screen.sessionWarning(7001), "暂时无法确认隐私保护，被控电脑前的人可能看到你的操作。");
});

test("privacy reports unsupported reason and local unlock notice", () => {
  const screen = new RemotePrivacyScreen();
  screen.receive(status({
    state: 0,
    supported: false,
    input_block_supported: false,
    revision: 1,
    reason: "在被远程的这台电脑上打开，不开启隐私屏",
  }), 1000);
  assert.equal(screen.status(1000), "隐私屏暂不可用");
  assert.equal(screen.feedback(1000), "隐私屏暂不可用：在被远程的这台电脑上打开，不开启隐私屏");
  assert.equal(screen.canToggle(1000), false);

  const unlock = new RemotePrivacyScreen();
  unlock.receive(status({ state: 3, revision: 2, overlay_active: true, local_unlock_revision: 2 }), 1000);
  assert.equal(unlock.unlockNotice, false);
  unlock.receive(status({ state: 1, revision: 3, local_unlock_revision: 3, local_unlock_allowed: false }), 1000);
  assert.equal(unlock.unlockNotice, true);
  assert.equal(unlock.localUnlockAllowed, false);
  unlock.receive(status({ state: 3, revision: 4, overlay_active: true, local_unlock_revision: 3 }), 1000);
  assert.equal(unlock.unlockNotice, false);
  assert.equal(unlock.localUnlockAllowed, true);
});

test("web session declares the Mac locked hint above the remote view", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(html, /id="host-locked-hint"[^>]*>Mac 已锁屏，请输入开机密码解锁</);
  const client = fs.readFileSync(path.join(__dirname, "../web_client.js"), "utf8");
  assert.match(client, /message\.host_info\.platform/);
});

test("privacy commands use the Android wire format", () => {
  assert.deepEqual(privacyCommandMessage(1, true), {
    type: 9, privacy_command: { flag: 1, block_local_input: true },
  });
  assert.deepEqual(privacyCommandMessage(2, true), {
    type: 9, privacy_command: { flag: 2, block_local_input: true },
  });
  assert.equal(privacyCommandMessage(-1, true), null);
});

test("control sends privacy commands with the shared protocol type", () => {
  const source = fs.readFileSync(path.join(__dirname, "../control.js"), "utf8");
  const messages = [];
  const rect = { left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500 };
  const surface = () => ({
    style: {},
    listeners: new Map(),
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(listener);
    },
    getBoundingClientRect: () => rect,
    closest: () => null,
    contains(target) { return this === target; },
    setPointerCapture() {},
    releasePointerCapture() {},
    requestPointerLock() {},
  });
  const video = surface();
  const panel = surface();
  const elements = {
    video,
    "video-container": surface(),
    "connected-panel": panel,
    "virtual-left-btn": surface(),
    "virtual-right-btn": surface(),
  };
  const document = Object.assign(surface(), {
    getElementById: (id) => elements[id] || null,
    querySelectorAll: () => [],
  });
  const window = {
    matchMedia: () => ({ matches: false }),
    PointerEvent: function PointerEvent() {},
  };
  vm.runInNewContext(source, { window, document, console, Date: { now: () => 1000 } });
  const control = window.CrossDeskControl;
  control.setDataChannel({
    readyState: "open",
    send: (payload) => messages.push(JSON.parse(payload)),
  });
  assert.equal(control.sendPrivacyCommand(1, true), true);
  assert.equal(control.sendPrivacyCommand(2, true), true);
  assert.equal(control.sendPrivacyCommand(9, true), false);
  assert.deepEqual(messages, [
    { type: 9, privacy_command: { flag: 1, block_local_input: true } },
    { type: 9, privacy_command: { flag: 2, block_local_input: true } },
  ]);
});
