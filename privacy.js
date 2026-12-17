// Host-confirmed privacy screen state, shared by Web sessions.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CrossDeskPrivacyScreen = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const PrivacyState = Object.freeze({ unsupported: 0, off: 1, starting: 2, on: 3, stopping: 4, failed: 5 });
  const PrivacyCommandFlag = Object.freeze({ query: 0, enable: 1, disable: 2, lock: 3 });

  const withDetail = (status, detail) => detail ? `${status}：${detail}` : status;
  const uint32 = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

  function privacyCommandMessage(flag, blockLocalInput = true) {
    if (!Number.isInteger(flag) || flag < 0 || flag > 3) return null;
    return { type: 9, privacy_command: { flag, block_local_input: !!blockLocalInput } };
  }

  class RemotePrivacyScreen {
    constructor() {
      this.desktopAvailable = true;
      this.interactiveStage = "";
      this.received = false;
      this.supported = false;
      this.inputBlockSupported = false;
      this.overlay = false;
      this.inputBlocked = false;
      this.remotePaused = false;
      this.pending = false;
      this.unlockNotice = false;
      this.localUnlockRevision = 0;
      this.localUnlockAllowed = true;
      this.state = 0;
      this.revision = 0;
      this.requestRevision = 0;
      this.requestId = 0;
      this.receivedAt = 0;
      this.requestedAt = 0;
      this.reason = "";
      this.failure = "";
      this.lastHostFailure = null;
      this.sawFailureAtRevision = false;
    }

    setInteractiveStage(stage) {
      this.interactiveStage = typeof stage === "string" ? stage : "";
      this.desktopAvailable = !["lock-screen", "credential-ui", "secure-desktop"].includes(this.interactiveStage);
    }

    receive(message, now) {
      try {
        if (!message || message.type !== 10) return;
        const value = message.privacy_status;
        if (!value || typeof value !== "object" || Array.isArray(value)) return;
        const next = value.state;
        const rev = value.revision;
        if (!Number.isInteger(next) || next < 0 || next > 5 || !uint32(rev)) return;
        if (this.received && ((rev - this.revision) | 0) < 0) return;
        const support = value.supported, cover = value.overlay_active, paused = value.remote_paused;
        if (typeof support !== "boolean" || typeof cover !== "boolean" || typeof paused !== "boolean" ||
            typeof value.input_block_supported !== "boolean" || typeof value.input_blocked !== "boolean" ||
            typeof value.reason !== "string") return;
        if (next === 3 && (!support || !cover || paused)) return;
        let unlock = 0;
        if (value.local_unlock_revision !== undefined) {
          if (!uint32(value.local_unlock_revision)) return;
          unlock = value.local_unlock_revision;
        }
        if (value.local_unlock_allowed !== undefined && typeof value.local_unlock_allowed !== "boolean") return;
        const locallyUnlocked = this.received && ((unlock - this.localUnlockRevision) | 0) > 0;
        if (locallyUnlocked) this.unlockNotice = true;
        if (next === 3) this.unlockNotice = false;
        // The host can temporarily report unsupported without changing the revision.
        if (rev !== this.revision) this.sawFailureAtRevision = false;
        if (next === 5) {
          if (!this.sawFailureAtRevision) this.lastHostFailure = value.reason;
          this.sawFailureAtRevision = true;
        } else if (locallyUnlocked || next === 2 || next === 3) {
          this.lastHostFailure = null;
        }
        this.localUnlockRevision = unlock;
        if (value.local_unlock_allowed !== undefined) this.localUnlockAllowed = value.local_unlock_allowed;
        this.state = next;
        this.revision = rev;
        this.supported = support;
        this.overlay = cover;
        this.remotePaused = paused;
        this.inputBlockSupported = value.input_block_supported;
        this.inputBlocked = value.input_blocked;
        this.reason = value.reason;
        this.received = true;
        this.receivedAt = now;
        this.failure = "";
        if (this.pending && ((this.revision - this.requestRevision) | 0) > 0 &&
            this.state !== 2 && this.state !== 4) this.pending = false;
      } catch (_) { /* Ignore unrelated or malformed control messages. */ }
    }

    active() {
      return this.overlay || this.remotePaused || this.state === 2 ||
        this.state === 3 || this.state === 4;
    }

    fresh(now) { return this.received && now - this.receivedAt <= 5000; }
    enabled(now) { return this.fresh(now) && this.state === 3 && this.overlay && !this.remotePaused; }

    buttonTitle(now) {
      if (this.enabled(now)) return "隐私屏已开启";
      if (this.fresh(now) && this.supported && this.state === 1 && !this.active()) return "隐私屏已关闭";
      return "隐私屏";
    }

    sessionWarning(now) {
      if (this.lastHostFailure !== null && this.fresh(now) && this.state === 1 && !this.active()) {
        return "当前屏幕未受保护，被控电脑前的人可能看到你的操作。";
      }
      const awaitingConfirmation = (this.state === 2 || this.state === 3) &&
        (!this.fresh(now) || !this.desktopAvailable);
      if (this.lastHostFailure !== null || awaitingConfirmation) {
        return "暂时无法确认隐私保护，被控电脑前的人可能看到你的操作。";
      }
      return "";
    }

    feedback(now) {
      if (!this.desktopAvailable) return "";
      if (this.failure === "" &&
          (this.pending || (this.fresh(now) && (this.state === 2 || this.state === 4)))) return "";
      if (this.failure === "" && this.fresh(now) && this.supported) {
        if (this.enabled(now)) return "";
        if (this.state === 1 && !this.active()) {
          return this.lastHostFailure === null ? "" : withDetail("隐私屏异常", this.lastHostFailure);
        }
      }
      return withDetail(this.status(now), this.detail(now));
    }

    canToggle(now) {
      return this.desktopAvailable && !this.pending && this.fresh(now) &&
        this.state !== 4 && (this.active() || (this.supported && this.state === 1));
    }

    canLock(now) {
      return this.desktopAvailable && !this.pending && this.fresh(now) && this.supported;
    }

    begin(now, lock = false) {
      this.tick(now);
      if (!(lock ? this.canLock(now) : this.canToggle(now))) return -1;
      this.pending = true;
      this.requestedAt = now;
      this.requestRevision = this.revision;
      this.failure = "";
      this.lastHostFailure = null;
      return ++this.requestId;
    }

    failed(id) {
      if (this.pending && this.requestId === id) {
        this.pending = false;
        this.failure = "指令发送失败，请重试";
      }
    }

    tick(now) {
      if (this.pending && now - this.requestedAt >= 15000) {
        this.pending = false;
        this.failure = "请求超时，尚未确认电脑的隐私屏状态";
      }
    }

    status(now) {
      if (this.failure !== "") return this.failure;
      if (!this.received) return "等待电脑返回隐私屏状态；旧版电脑端可能不支持";
      if (!this.fresh(now)) return "隐私屏状态已过期，等待电脑确认";
      if (this.state === 2) return "正在开启隐私屏…";
      if (this.state === 4) return "正在关闭隐私屏…";
      if (this.pending) return "指令已发送，等待电脑确认…";
      if (this.state === 5) return "隐私屏异常";
      if (!this.supported || this.state === 0) return "隐私屏暂不可用";
      if (this.state === 3 && this.overlay && !this.remotePaused) return "隐私屏已开启";
      return this.state === 1 && !this.active() ? "隐私屏已关闭" : "隐私屏状态待确认";
    }

    detail(now) {
      return this.fresh(now) && (this.state === 0 || this.state === 5 || !this.supported)
        ? this.reason : "";
    }
  }

  return { RemotePrivacyScreen, PrivacyState, PrivacyCommandFlag, privacyCommandMessage };
});
