/**
 * @name WatchTogether
 * @author DENLOPER
 * @description Карточки YouTube/YummyAnime и общая сессия: приглашение в чат, синхрон паузы и перемотки. Нужен плагин у обоих.
 * @version 1.9.9
 * @source https://github.com/denloper/WatchTogether
 * @updateUrl https://raw.githubusercontent.com/denloper/WatchTogether/main/WatchTogether.plugin.js
 */

module.exports = class WatchTogether {
    constructor() {
        this.styleId = "watch-together-style";
        this.theaterId = "watch-together-theater";
        this.cache = new Map();
        this.inflight = new Map();
        this.observer = null;
        this.scanTimer = null;
        this.syncTimer = null;
        this.settings = { youtube: true, anime: true };
        this.window = { x: null, y: null, width: 420 };
        this.drag = null;
        this.resize = null;
        this.current = null;
        this.session = null;
        this.pinBusy = false;
        this.lastPin = 0;
        this.leavingPip = false;
        this.applying = false;
        this.lastPublish = 0;
        this.sink = null;
        this.pinWin = null;
        this.pinPopup = null;
        this.pinPoll = null;
        this.savedMute = null;
        this.invited = false;
        this.proxy = null;
        this.proxyRemote = "";
        this.baseVolume = 0.2 / 2.5;
        this.yt = { time: 0, paused: false, ready: false };
        this.syncSeq = 0;
        this.lastApplySeq = -1;
        this.guestKick = null;
        this.queue = [];
        this.addTab = "yt";
        this.viewers = new Set();
        this.closing = false;
        this.keepTimers = [];
        this.lastAdvance = 0;
        this.media = [];
        this.stopLock = null;
        this.orphanTimer = null;
        this.tearingDown = false;
        this.joinBusy = false;
    }

    start() {
        this.settings = { ...this.settings, ...(BdApi.Data.load("WatchTogether", "settings") || {}) };
        this.window = { ...this.window, ...(BdApi.Data.load("WatchTogether", "window") || {}) };
        delete this.window.pinned;
        BdApi.DOM.addStyle(this.styleId, this.css());
        this.observer = new MutationObserver(() => this.scheduleScan());
        this.observer.observe(document.body, { childList: true, subtree: true });
        this.scanTimer = setInterval(() => this.scan(), 2000);
        this.scan();
        this.onLeavePip = () => {
            if (this.leavingPip || this.closing || !this.theaterRoot() || !this.current) {
                this.killOrphans();
                return;
            }
            this.keepPlaying();
            this.syncPinChrome();
        };
        document.addEventListener("leavepictureinpicture", this.onLeavePip);
        this.onYtMessage = (event) => this.ingestYt(event);
        window.addEventListener("message", this.onYtMessage);
        this.hookMessages();
        this.orphanTimer = setInterval(() => this.reapIfClosed(), 700);
        this.onDocAct = (event) => this.handleDocAct(event);
        document.addEventListener("click", this.onDocAct, true);
        document.addEventListener("mousedown", this.onDocAct, true);
        BdApi.UI.showToast("Watch Together готов", { type: "info" });
        this.checkGitHubUpdate(false);
    }

    stop() {
        this.observer?.disconnect();
        clearTimeout(this.scanDebounce);
        clearInterval(this.scanTimer);
        clearInterval(this.syncTimer);
        this.unhookMessages();
        document.querySelectorAll(".wt-card, .wt-invite").forEach((node) => node.remove());
        document.removeEventListener("leavepictureinpicture", this.onLeavePip);
        document.removeEventListener("click", this.onDocAct, true);
        document.removeEventListener("mousedown", this.onDocAct, true);
        window.removeEventListener("message", this.onYtMessage);
        this.unbindWindow();
        clearInterval(this.orphanTimer);
        clearInterval(this.guestKick);
        this.guestKick = null;
        this.closing = true;
        this.clearKeepTimers();
        this.ytCommand("setVolume", [0]);
        this.ytCommand("pauseVideo");
        this.ytCommand("stopVideo");
        if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
        this.closeOsPin(true);
        this.killOrphans();
        this.closeProxy();
        this.saveWindow();
        this.theaterRoot()?.remove();
        this.killOrphans();
        BdApi.DOM.removeStyle(this.styleId);
    }

    getSettingsPanel() {
        const box = document.createElement("div");
        box.style.color = "var(--text-default,#dbdee1)";
        box.style.lineHeight = "1.5";
        const text = document.createElement("div");
        text.textContent = "Смотреть вместе: у друга тоже должен быть этот плагин. Ведущий ставит на паузу и мотает — у всех то же самое.";
        const row = document.createElement("div");
        row.style.cssText = "margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "Проверить обновления";
        btn.style.cssText = "background:var(--brand-500,#5865f2);color:#fff;border:0;border-radius:8px;padding:8px 12px;cursor:pointer";
        btn.addEventListener("click", () => this.checkGitHubUpdate(true));
        const link = document.createElement("a");
        link.href = this.pluginMeta().source;
        link.target = "_blank";
        link.rel = "noreferrer";
        link.textContent = "GitHub";
        link.style.color = "var(--text-link,#00a8fc)";
        row.append(btn, link);
        box.append(text, row);
        return box;
    }

    pluginMeta() {
        return {
            name: "WatchTogether",
            version: "1.9.9",
            source: "https://github.com/denloper/WatchTogether",
            updateUrl: "https://raw.githubusercontent.com/denloper/WatchTogether/main/WatchTogether.plugin.js",
        };
    }

    parsePluginMeta(source) {
        const block = String(source || "").match(/\/\*\*([\s\S]*?)\*\//);
        const out = {};
        if (!block) return out;
        for (const line of block[1].split("\n")) {
            const hit = line.match(/@(\w+)\s+(.+)/);
            if (hit) out[hit[1]] = hit[2].trim();
        }
        return out;
    }

    versionParts(raw) {
        return String(raw || "0").split(/[^\d]+/).filter(Boolean).map((n) => Number(n) || 0);
    }

    versionNewer(remote, local) {
        const a = this.versionParts(remote);
        const b = this.versionParts(local);
        const len = Math.max(a.length, b.length);
        for (let i = 0; i < len; i++) {
            const x = a[i] || 0;
            const y = b[i] || 0;
            if (x > y) return true;
            if (x < y) return false;
        }
        return false;
    }

    async checkGitHubUpdate(manual = false) {
        try {
            const meta = this.pluginMeta();
            const remote = await this.getText(meta.updateUrl + "?t=" + Date.now());
            if (!remote || !remote.includes("@name WatchTogether")) {
                if (manual) BdApi.UI.showToast("Не удалось проверить обновление", { type: "error" });
                return;
            }
            const remoteMeta = this.parsePluginMeta(remote);
            if (!this.versionNewer(remoteMeta.version, meta.version)) {
                if (manual) BdApi.UI.showToast("Уже последняя версия " + meta.version, { type: "info" });
                return;
            }
            BdApi.UI.showConfirmationModal(
                "Watch Together: обновление",
                "На GitHub лежит версия " + remoteMeta.version + ". Установить?",
                {
                    confirmText: "Обновить",
                    cancelText: "Позже",
                    onConfirm: () => this.installGitHubUpdate(remote, remoteMeta.version),
                }
            );
        } catch (error) {
            if (manual) BdApi.UI.showToast("Ошибка проверки обновления", { type: "error" });
        }
    }

    installGitHubUpdate(content, version) {
        try {
            const fs = require("fs");
            const path = require("path");
            const file = path.join(BdApi.Plugins.folder, "WatchTogether.plugin.js");
            fs.writeFileSync(file, content, "utf8");
            BdApi.UI.showToast("Watch Together обновлён до " + version, { type: "success" });
            if (typeof BdApi.Plugins.reload === "function") BdApi.Plugins.reload("WatchTogether");
        } catch (error) {
            BdApi.UI.showToast("Не удалось записать обновление", { type: "error" });
        }
    }

    css() {
        return `
@keyframes wt-in {
    from { opacity: 0; transform: translateY(8px) scale(.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes wt-pop {
    0% { transform: scale(.96); }
    60% { transform: scale(1.03); }
    100% { transform: scale(1); }
}
@keyframes wt-pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(35,165,90,.35); }
    50% { box-shadow: 0 0 0 6px rgba(35,165,90,0); }
}
@keyframes wt-shimmer {
    0% { background-position: 0% 50%; }
    100% { background-position: 100% 50%; }
}
.wt-card, .wt-card *, .wt-invite, .wt-invite * { box-sizing: border-box; -webkit-app-region: no-drag; }
.wt-card {
    margin: 6px 0 8px; max-width: 432px; padding: 8px;
    border-radius: 0 0 10px 10px;
    background: var(--background-surface-high, #1e1f22);
    border: 1px solid var(--border-subtle, rgba(255,255,255,.08));
    border-top: 0;
    color: var(--text-default, #dbdee1);
    font-family: var(--font-primary, "gg sans", "Segoe UI", sans-serif);
    display: flex; justify-content: center; align-items: center;
    animation: wt-in .28s ease both;
    position: relative; z-index: 3;
}
.wt-art { width: 132px; height: 74px; border-radius: 6px; object-fit: cover; background: #111214; flex: 0 0 132px; }
.wt-art.poster { width: 74px; height: 104px; flex-basis: 74px; }
.wt-meta { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
.wt-kind { font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: #f23f43; }
.wt-kind.anime { color: #c084fc; }
.wt-title { font-size: 14px; font-weight: 650; line-height: 1.25; }
.wt-sub { font-size: 12px; color: var(--text-muted, #949ba4); }
.wt-actions { display: flex; gap: 6px; width: 100%; }
.wt-btn {
    height: 32px; padding: 0 14px; border: 0; border-radius: 8px; cursor: pointer;
    font: 700 12px var(--font-primary, "gg sans", "Segoe UI", sans-serif); color: #fff;
    transition: transform .16s ease, filter .16s ease, box-shadow .16s ease;
}
.wt-btn.open { background: #5865f2; }
.wt-btn.watch {
    background: linear-gradient(90deg, #1a7f37, #23a55a, #1a7f37);
    background-size: 180% 100%;
    width: 100%;
    position: relative; z-index: 3; pointer-events: auto;
    animation: wt-shimmer 2.8s linear infinite;
}
.wt-btn.join { background: #5865f2; height: 36px; padding: 0 16px; width: 100%; border-radius: 8px; position: relative; z-index: 2; pointer-events: auto; }
.wt-btn.join:disabled, .wt-btn.join.off { background: #3f4147; color: #b5bac1; cursor: default; transform: none; filter: none; pointer-events: none; }
.wt-btn:hover { filter: brightness(1.1); transform: translateY(-1px); }
.wt-btn:active { transform: scale(.97); }
.wt-pending { font-size: 12px; color: var(--text-muted, #949ba4); padding: 4px 0; }
.wt-invite {
    margin: 8px 0 6px; max-width: 460px; border-radius: 16px; overflow: hidden;
    border: 1px solid rgba(88,101,242,.5); background: #111214;
    color: #dbdee1; font-family: var(--font-primary, "gg sans", "Segoe UI", sans-serif);
    box-shadow: 0 10px 28px rgba(0,0,0,.35);
    animation: wt-in .32s ease both;
    position: relative;
}
.wt-invite.ended .wt-btn.join { display: none; }
.wt-invite-hero {
    height: 168px; background: #111214 center/cover no-repeat; position: relative;
}
.wt-invite-hero:after {
    content: ""; position: absolute; inset: 0;
    background: linear-gradient(180deg, rgba(17,18,20,.15) 0%, rgba(17,18,20,.92) 100%);
}
.wt-invite-top { position: absolute; z-index: 1; left: 12px; top: 12px; display: flex; gap: 8px; }
.wt-invite-live, .wt-invite-need {
    font-size: 10px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase;
    padding: 4px 8px; border-radius: 999px;
}
.wt-invite-live { background: rgba(35,165,90,.2); color: #23a55a; animation: wt-pulse 1.8s ease infinite; }
.wt-invite-live.pause { background: rgba(240,178,50,.18); color: #f0b232; }
.wt-invite-need { background: rgba(88,101,242,.2); color: #b4befe; }
.wt-invite-body { padding: 0 14px 14px; margin-top: -28px; position: relative; z-index: 1; }
.wt-invite-title { font-size: 18px; font-weight: 750; line-height: 1.25; }
.wt-invite-row { display: flex; align-items: center; gap: 8px; margin: 10px 0 12px; }
.wt-invite-ava {
    width: 28px; height: 28px; border-radius: 50%; object-fit: cover; background: #2b2d31; flex: 0 0 28px;
}
.wt-invite.ended { border-color: rgba(255,255,255,.12); }
.wt-invite.ended .wt-invite-hero { filter: grayscale(.35); }
.wt-invite.ended .wt-invite-live { background: rgba(148,155,164,.18); color: #949ba4; animation: none; }
.wt-invite-done {
    display: none; position: absolute; inset: 0; z-index: 3; place-items: center; align-content: center;
    background: rgba(11,12,14,.72); color: #fff; text-align: center; padding: 16px;
    font: 800 15px/1.35 var(--font-primary, "gg sans", "Segoe UI", sans-serif);
    letter-spacing: .04em; text-transform: uppercase;
}
.wt-invite.ended .wt-invite-done { display: grid; }
.wt-invite-watchers { margin: -4px 0 12px; }
.wt-invite-watch-label {
    font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
    color: #949ba4; margin-bottom: 6px;
}
.wt-invite-watch-list { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.wt-invite-watcher {
    display: flex; align-items: center; gap: 6px; max-width: 100%;
    padding: 3px 8px 3px 3px; border-radius: 999px; background: #1e1f22;
    font-size: 12px; color: #dbdee1;
}
.wt-invite-watcher span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-invite-watcher img, .wt-invite-watcher .wt-dot {
    width: 20px; height: 20px; border-radius: 50%; object-fit: cover; background: #2b2d31; flex: 0 0 20px;
}
.wt-invite-empty { font-size: 12px; color: #949ba4; }
#watch-together-theater, #watch-together-theater * { box-sizing: border-box; -webkit-app-region: no-drag; }
#watch-together-theater {
    position: fixed; right: 16px; bottom: 80px; z-index: 2147482000; width: 420px;
    background: #111214; border: 1px solid rgba(255,255,255,.08); border-radius: 12px;
    overflow: hidden; color: #dbdee1; font-family: var(--font-primary, "gg sans", "Segoe UI", sans-serif);
    animation: wt-in .28s ease both;
}
#watch-together-theater.is-host { border-color: #5865f2; }
#watch-together-theater.is-pinned { border-color: #23a55a; }
#watch-together-theater.is-pip { animation: none !important; }
#watch-together-theater.is-drag iframe, #watch-together-theater.is-resize iframe { pointer-events: none; }
.wt-th-queue { padding: 8px; border-top: 1px solid rgba(255,255,255,.06); }
.wt-th-tabs { display: flex; gap: 4px; margin-bottom: 6px; }
.wt-th-tab {
    height: 24px; padding: 0 8px; border: 0; border-radius: 6px; cursor: pointer;
    background: #2b2d31; color: #b5bac1; font: 700 11px var(--font-primary, "gg sans", "Segoe UI", sans-serif);
}
.wt-th-tab.on { background: #5865f2; color: #fff; }
.wt-th-add { display: flex; gap: 4px; }
.wt-th-add input {
    flex: 1; min-width: 0; height: 28px; border: 1px solid #3f4147; border-radius: 6px;
    background: #1e1f22; color: #dbdee1; padding: 0 8px; font-size: 12px;
}
.wt-th-add button {
    height: 28px; padding: 0 8px; border: 0; border-radius: 6px; cursor: pointer;
    background: #248046; color: #fff; font: 700 11px var(--font-primary, "gg sans", "Segoe UI", sans-serif);
}
.wt-th-add button.now { background: #5865f2; }
.wt-th-list { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; max-height: 120px; overflow: auto; }
.wt-th-item {
    display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 6px;
    background: #1e1f22; cursor: pointer; font-size: 12px; color: #dbdee1;
    transition: transform .14s ease, background .14s ease;
}
.wt-th-item:hover { background: #2b2d31; transform: translateX(2px); }
.wt-th-item.on { outline: 1px solid #5865f2; }
.wt-th-item img { width: 42px; height: 24px; object-fit: cover; border-radius: 4px; background: #111; flex: 0 0 42px; }
.wt-th-item span { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-th-drop {
    width: 22px; height: 22px; border: 0; border-radius: 6px; cursor: pointer; flex: 0 0 22px;
    background: transparent; color: #949ba4; font: 700 14px/1 var(--font-primary, "gg sans", "Segoe UI", sans-serif);
}
.wt-th-drop:hover { background: #da373c; color: #fff; }
.wt-th-queue-bar { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.wt-th-queue-bar .wt-th-btn.close { background: #2b2d31; color: #dbdee1; }
.wt-th-head {
    display: flex; align-items: center; gap: 4px; padding: 8px;
    border-bottom: 1px solid rgba(255,255,255,.06); cursor: move; user-select: none;
}
.wt-th-title { flex: 1; min-width: 0; font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wt-th-tools { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.wt-th-btn {
    min-width: 28px; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;
    color: #949ba4; cursor: pointer; font-size: 14px; line-height: 1; display: grid; place-items: center; font-weight: 700;
    transition: background .14s ease, color .14s ease;
}
.wt-th-btn:hover { background: rgba(255,255,255,.08); color: #fff; }
.wt-th-btn.on { background: #23a55a; color: #fff; }
.wt-th-btn.invite { font-size: 11px; padding: 0 8px; background: #5865f2; color: #fff; }
.wt-th-btn.invite:hover { color: #fff; filter: brightness(1.08); }
.wt-th-btn.invite[disabled] { opacity: .6; cursor: default; }
.wt-th-btn.pin {
    width: 32px; min-width: 32px; max-width: 32px; height: 28px; padding: 0; margin: 0;
    flex: 0 0 32px; position: relative; background: #2b2d31; color: #dbdee1;
    transform: none !important; animation: none !important;
}
.wt-th-btn.pin:hover { background: #3f4147; color: #fff; transform: none !important; }
.wt-th-btn.pin.on { background: #23a55a; color: #fff; }
.wt-th-btn.pin.on:hover { background: #2dc770; }
.wt-th-btn.pin svg {
    position: absolute; inset: 0; margin: auto; width: 15px; height: 15px;
    fill: currentColor; display: block; pointer-events: none; transform-origin: center;
}
.wt-th-btn.pin .wt-pin-on { opacity: 0; transform: rotate(45deg); }
.wt-th-btn.pin.on .wt-pin-off { opacity: 0; }
.wt-th-btn.pin.on .wt-pin-on { opacity: 1; transform: rotate(45deg); }
.wt-th-stage { position: relative; }
.wt-th-tap {
    position: absolute; inset: 0; z-index: 4; border: 0; border-radius: 0; cursor: pointer;
    background: rgba(0,0,0,.58); color: #fff;
    font: 700 14px var(--font-primary, "gg sans", "Segoe UI", sans-serif);
}
.wt-th-tap[hidden] { display: none !important; }
.wt-th-frame, .wt-th-poster { width: 100%; height: auto; aspect-ratio: 16 / 9; border: 0; background: #000; display: block; object-fit: cover; }
.wt-th-foot { padding: 8px 10px; font-size: 12px; color: #949ba4; display: flex; justify-content: space-between; gap: 8px; }
.wt-th-resize {
    position: absolute; right: 2px; bottom: 2px; width: 14px; height: 14px; cursor: nwse-resize;
    border-right: 2px solid rgba(255,255,255,.45); border-bottom: 2px solid rgba(255,255,255,.45);
}
.wt-role {
    font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
    padding: 3px 6px; border-radius: 6px; background: #2b2d31; color: #dbdee1;
}
.wt-role.host { background: #5865f2; color: #fff; }
[id^="chat-messages-"]:has(.wt-invite) [class*="embedWrapper"],
[id^="chat-messages-"]:has(.wt-invite) [class*="embedFull"],
[class*="messageListItem"]:has(.wt-invite) [class*="embedWrapper"],
[class*="messageListItem"]:has(.wt-invite) [class*="embedFull"] { display: none !important; }
`;
    }

    hookMessages() {
        const dispatcher = BdApi.Webpack?.getByKeys?.("subscribe", "unsubscribe", "dispatch");
        if (!dispatcher) return;
        this.dispatcher = dispatcher;
        this.onMsg = (event) => {
            const message = event?.message || event;
            if (!message) return;
            this.ingestMessage(message);
        };
        dispatcher.subscribe("MESSAGE_CREATE", this.onMsg);
        dispatcher.subscribe("MESSAGE_UPDATE", this.onMsg);
        this.onReact = (event) => this.ingestReaction(event, true);
        this.onUnreact = (event) => this.ingestReaction(event, false);
        dispatcher.subscribe("MESSAGE_REACTION_ADD", this.onReact);
        dispatcher.subscribe("MESSAGE_REACTION_REMOVE", this.onUnreact);
    }

    unhookMessages() {
        try {
            this.dispatcher?.unsubscribe("MESSAGE_CREATE", this.onMsg);
            this.dispatcher?.unsubscribe("MESSAGE_UPDATE", this.onMsg);
            this.dispatcher?.unsubscribe("MESSAGE_REACTION_ADD", this.onReact);
            this.dispatcher?.unsubscribe("MESSAGE_REACTION_REMOVE", this.onUnreact);
        } catch (error) {
            // ignore
        }
    }

    discord() {
        return {
            user: BdApi.Webpack?.getStore?.("UserStore")?.getCurrentUser?.(),
            channelId: BdApi.Webpack?.getStore?.("SelectedChannelStore")?.getChannelId?.(),
            messages: BdApi.Webpack?.getByKeys?.("jumpToMessage", "_sendMessage")
                || BdApi.Webpack?.getByKeys?.("sendMessage", "editMessage", "deleteMessage")
                || BdApi.Webpack?.getByKeys?.("sendMessage", "editMessage"),
            reactions: BdApi.Webpack?.getByKeys?.("addReaction", "removeReaction"),
        };
    }

    scheduleScan() {
        clearTimeout(this.scanDebounce);
        this.scanDebounce = setTimeout(() => this.scan(), 200);
    }

    scan() {
        const links = document.querySelectorAll("a[href]");
        for (const link of links) {
            if (link.closest(".wt-card, .wt-invite, #watch-together-theater")) continue;
            const info = this.parseLink(link.href);
            if (!info) continue;
            if (info.kind === "youtube" && !this.settings.youtube) continue;
            if (info.kind === "anime" && !this.settings.anime) continue;
            const host = this.hostFor(link);
            if (!host) continue;
            const scope = host.closest('[id^="chat-messages-"]') || host.closest('[class*="messageListItem"]') || host;
            if (this.sessionFromNode(scope) || scope.querySelector(".wt-invite")) continue;
            if ([...scope.querySelectorAll(".wt-card")].some((card) => card.dataset.wtKey === info.key)) continue;
            this.mountCard(scope, link, info);
        }
        this.placeCardsUnderEmbeds();
        this.scanInvites();
    }

    placeCardsUnderEmbeds() {
        for (const card of document.querySelectorAll(".wt-card")) {
            const message = card.closest('[id^="chat-messages-"]') || card.closest('[class*="messageListItem"]');
            if (!message) continue;
            const embed = [...message.querySelectorAll('[class*="embedWrapper"], [class*="embedFull"]')]
                .find((node) => !node.closest(".wt-card, .wt-invite"));
            if (embed && card.previousElementSibling !== embed) embed.after(card);
        }
    }

    cardTarget(scope, link) {
        const message = scope.closest('[id^="chat-messages-"]') || scope.closest('[class*="messageListItem"]') || scope;
        const embed = [...message.querySelectorAll('[class*="embedWrapper"], [class*="embedFull"]')]
            .find((node) => !node.closest(".wt-card, .wt-invite"));
        if (embed) return { node: embed, mode: "after" };
        const accessories = message.querySelector('[id^="message-accessories-"]');
        if (accessories) return { node: accessories, mode: "append" };
        return { node: this.hostFor(link) || scope, mode: "append" };
    }

    scanInvites() {
        const nodes = document.querySelectorAll('[id^="chat-messages-"], [class*="messageListItem"]');
        for (const node of nodes) {
            const session = this.sessionFromNode(node);
            if (!session) continue;
            this.captureHostMessage(node, session);
            const card = node.querySelector(`.wt-invite[data-wt-sid="${session.id}"]`);
            if (card) this.refreshInvite(card, session);
            else this.mountInvite(node, session);
            this.hideNativePreview(node);
            if (session.ended && this.session?.id === session.id && this.session.role === "guest") {
                if (!this.tearingDown) {
                    BdApi.UI.showToast("Ведущий закончил просмотр", { type: "info" });
                    this.forceCloseTheater();
                }
                continue;
            }
            if (this.session?.id === session.id && this.session.role === "guest") {
                if (session.seq && session.seq < this.lastApplySeq) continue;
                const changed = this.mediaKey(session) !== this.mediaKey(this.session);
                this.session = { ...this.session, ...session };
                if (changed) this.switchMedia(this.infoFromSession(session), false);
                else this.applySession(session);
            }
        }
    }

    sessionFromNode(node) {
        const fromText = this.parseSessionText(node.textContent || "");
        if (fromText) return fromText;
        for (const link of node.querySelectorAll("a[href]")) {
            const session = this.parseSessionHref(link.href);
            if (session) return session;
        }
        return null;
    }

    hideNativePreview(node) {
        for (const embed of node.querySelectorAll('[class*="embedWrapper"], [class*="embedFull"], [class*="embedMedia"]')) {
            if (embed.closest(".wt-invite, .wt-card, #watch-together-theater")) continue;
            embed.style.display = "none";
        }
        for (const code of node.querySelectorAll("code")) {
            if (/wt1\|/.test(code.textContent || "")) code.style.display = "none";
        }
    }

    captureHostMessage(node, session) {
        if (!this.session || this.session.role !== "host" || this.session.id !== session.id || this.session.messageId) return;
        const match = String(node.id || "").match(/^chat-messages-(\d+)-(\d+)$/);
        if (!match) return;
        this.session.channelId = match[1];
        this.session.messageId = match[2];
    }

    hostFor(link) {
        const message = link.closest('[id^="chat-messages-"]')
            || link.closest('[class*="messageListItem"]')
            || link.closest("li");
        if (!message) return link.parentElement;
        return message.querySelector('[id^="message-content-"]')
            || message.querySelector('[class*="markup"]')
            || link.parentElement;
    }

    parseLink(raw) {
        let href = String(raw || "").trim();
        if (!href) return null;
        try { href = decodeURI(href); } catch (error) { /* keep */ }
        let url;
        try { url = new URL(href); } catch (error) { return null; }
        const host = url.hostname.replace(/^www\./, "").toLowerCase();
        if (host === "youtu.be") {
            const id = url.pathname.split("/").filter(Boolean)[0];
            return id ? { kind: "youtube", id, key: `yt:${id}`, url: `https://www.youtube.com/watch?v=${id}` } : null;
        }
        if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
            const id = url.searchParams.get("v")
                || (url.pathname.match(/\/(?:embed|shorts|live)\/([^/?#]+)/) || [])[1];
            return id ? { kind: "youtube", id, key: `yt:${id}`, url: `https://www.youtube.com/watch?v=${id}` } : null;
        }
        if (/yummyani|yummy-anime/.test(host) && /\/catalog\/item\/[^/?#]+/i.test(url.pathname)) {
            const path = url.pathname.replace(/\/+$/, "");
            const episode = url.searchParams.get("episode") || "";
            return {
                kind: "anime",
                id: path,
                key: `ya:${url.origin}${path}:ep${episode || "1"}`,
                url: `${url.origin}${path}${url.search}`,
                episode,
            };
        }
        return null;
    }

    parseSessionHref(raw) {
        let url;
        try { url = new URL(raw); } catch (error) { return null; }
        const id = url.searchParams.get("wt");
        const videoId = url.searchParams.get("v");
        if (!id || !videoId || !/^[A-Za-z0-9]+$/.test(id)) return null;
        return {
            id,
            videoId,
            time: Number(url.searchParams.get("t") || 0),
            paused: url.searchParams.get("p") === "1",
            at: Number(url.searchParams.get("at") || Date.now()),
            hostId: url.searchParams.get("h") || "",
        };
    }

    parseSessionText(text) {
        const blob = String(text || "").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/\s+/g, " ");
        const next = blob.match(/wt1\|([A-Za-z0-9]+)\|(yt|ya)\|([^|]+)\|([\d.]+)\|([01])\|(\d+)\|(\d+)(?:\|(\d+))?(?:\|([01]))?(?:\|([0-9,]*))?/);
        if (next) {
            return {
                id: next[1],
                kind: next[2],
                videoId: next[3],
                time: Number(next[4]) || 0,
                paused: next[5] === "1",
                at: Number(next[6]) || Date.now(),
                hostId: next[7],
                seq: Number(next[8] || 0),
                ended: next[9] === "1",
                viewerIds: (next[10] || "").split(",").map((id) => id.trim()).filter(Boolean),
            };
        }
        const match = blob.match(/wt1\|([A-Za-z0-9]+)\|([A-Za-z0-9_-]{11})\|([\d.]+)\|([01])\|(\d+)\|(\d+)(?:\|(\d+))?/);
        if (match) {
            return {
                id: match[1],
                kind: "yt",
                videoId: match[2],
                time: Number(match[3]) || 0,
                paused: match[4] === "1",
                at: Number(match[5]) || Date.now(),
                hostId: match[6],
                seq: Number(match[7] || 0),
            };
        }
        const href = blob.match(/https?:\/\/(?:www\.)?youtube\.com\/watch\?[^\s<]+/i);
        if (!href) return null;
        return this.parseSessionHref(href[0].replace(/&amp;/g, "&"));
    }

    mediaKey(session) {
        return `${session?.kind || "yt"}:${session?.videoId || ""}`;
    }

    infoFromSession(session) {
        if ((session.kind || "yt") === "ya") {
            let url = session.videoId || "";
            try { url = decodeURIComponent(url); } catch (error) { /* keep */ }
            if (url && !/^https?:/i.test(url)) {
                url = url.startsWith("/") ? `https://old.yummyani.me${url}` : `https://${url}`;
            }
            return this.parseLink(url) || { kind: "anime", id: url, key: `ya:${url}`, url };
        }
        return {
            kind: "youtube",
            id: session.videoId,
            key: `yt:${session.videoId}`,
            url: `https://www.youtube.com/watch?v=${session.videoId}`,
        };
    }

    sessionUrl(session) {
        const url = new URL(`https://www.youtube.com/watch?v=${session.videoId}`);
        url.searchParams.set("wt", session.id);
        url.searchParams.set("t", String(Math.max(0, Math.floor(session.time || 0))));
        url.searchParams.set("p", session.paused ? "1" : "0");
        url.searchParams.set("at", String(session.at || Date.now()));
        url.searchParams.set("h", String(session.hostId || ""));
        return url.href;
    }

    inviteContent(session, title) {
        const kind = session.kind || "yt";
        const viewers = this.viewerIds(session).join(",");
        const token = `wt1|${session.id}|${kind}|${session.videoId}|${(session.time || 0).toFixed(2)}|${session.paused || session.ended ? "1" : "0"}|${session.at}|${session.hostId}|${session.seq || 0}|${session.ended ? "1" : "0"}|${viewers}`;
        const head = session.ended
            ? "Активность закончена"
            : (session.paused ? "Смотрим вместе · пауза" : "Смотрим вместе");
        const lines = [
            head,
            `**${title || session.title || (kind === "ya" ? "Аниме" : "YouTube")}**`,
        ];
        if (kind === "ya") {
            let url = session.videoId || "";
            try { url = decodeURIComponent(url); } catch (error) { /* keep */ }
            if (/^https?:/i.test(url)) lines.push(url);
        }
        lines.push(`\`${token}\``);
        return lines.join("\n");
    }

    hostProfile(id) {
        const user = BdApi.Webpack?.getStore?.("UserStore")?.getUser?.(id);
        return {
            id: String(id || ""),
            name: user?.globalName || user?.username || "друг",
            avatar: user?.getAvatarURL?.(undefined, 64, false) || "",
        };
    }

    viewerIds(session) {
        if (this.session?.id === session?.id && this.session.role === "host") return [...this.viewers];
        return [...(session?.viewerIds || [])].map(String).filter(Boolean);
    }

    watchersHtml(session) {
        const ids = this.viewerIds(session);
        if (!ids.length) return `<div class="wt-invite-empty">Пока никто не присоединился</div>`;
        return ids.map((id) => {
            const person = this.hostProfile(id);
            const ava = person.avatar
                ? `<img src="${this.escAttr(person.avatar)}" alt="">`
                : `<div class="wt-dot"></div>`;
            return `<div class="wt-invite-watcher">${ava}<span>${this.esc(person.name)}</span></div>`;
        }).join("");
    }

    rememberInvite(card, session) {
        if (!card || !session) return;
        card.dataset.wtSid = session.id || "";
        card.dataset.wtKind = session.kind || "yt";
        card.dataset.wtVideo = session.videoId || "";
        card.dataset.wtEnded = session.ended ? "1" : "0";
        card.dataset.wtHost = String(session.hostId || "");
        card.dataset.wtAt = String(session.at || Date.now());
        card.dataset.wtTime = String(session.time || 0);
        card.dataset.wtPaused = session.paused ? "1" : "0";
        card.dataset.wtSeq = String(session.seq || 0);
        card.dataset.wtViewers = this.viewerIds(session).join(",");
    }

    sessionFromCard(card) {
        if (!card?.dataset?.wtSid) return null;
        return {
            id: card.dataset.wtSid,
            kind: card.dataset.wtKind || "yt",
            videoId: card.dataset.wtVideo || "",
            ended: card.dataset.wtEnded === "1",
            hostId: card.dataset.wtHost || "",
            at: Number(card.dataset.wtAt || Date.now()),
            time: Number(card.dataset.wtTime || 0),
            paused: card.dataset.wtPaused === "1",
            seq: Number(card.dataset.wtSeq || 0),
            viewerIds: (card.dataset.wtViewers || "").split(",").map((id) => id.trim()).filter(Boolean),
        };
    }

    handleDocAct(event) {
        if (event.type === "pointerdown") return;
        if (event.target?.closest?.("#watch-together-theater")) return;
        const path = typeof event.composedPath === "function" ? event.composedPath() : [];
        const fromPath = path.find((node) => {
            const act = node?.getAttribute?.("data-wt-act");
            return act === "join" || act === "watch";
        });
        const el = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
        const actNode = fromPath || el?.closest?.("[data-wt-act='join'], [data-wt-act='watch']");
        if (actNode) {
            event.preventDefault();
            event.stopPropagation();
            if (event.type !== "mousedown") return;
            if (event.button != null && event.button !== 0) return;
            if (actNode.disabled || actNode.classList.contains("off")) return;
            if (!this.beginAct()) return;
            const act = actNode.getAttribute("data-wt-act");
            if (act === "watch") {
                const card = actNode.closest(".wt-card");
                const key = card?.dataset.wtKey;
                const scope = card?.closest('[id^="chat-messages-"]') || card?.closest('[class*="messageListItem"]') || card;
                let info = card?.dataset.wtUrl ? this.parseLink(card.dataset.wtUrl) : null;
                if (!info || (key && info.key !== key)) {
                    for (const link of scope?.querySelectorAll("a[href]") || []) {
                        const parsed = this.parseLink(link.href);
                        if (parsed && (!key || parsed.key === key)) {
                            info = parsed;
                            if (parsed.key === key) break;
                        }
                    }
                }
                if (info) this.startSession(info);
                return;
            }
            const card = actNode.closest(".wt-invite");
            if (!card || card.classList.contains("ended")) return;
            const scope = card.closest('[id^="chat-messages-"]') || card.closest('[class*="messageListItem"]');
            const session = (scope && this.sessionFromNode(scope)) || this.sessionFromCard(card);
            if (!session?.id || session.ended) return;
            this.unlockPlayback();
            this.joinSession(session);
            return;
        }
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (event.button != null && event.button !== 0) return;
        const link = el?.closest?.("a[href]")
            || path.find((node) => node?.tagName === "A" && node.getAttribute?.("href"));
        const href = link?.href || link?.getAttribute?.("href");
        let info = href ? this.parseLink(href) : null;
        if (!info && el?.closest?.('[class*="embedWrapper"], [class*="embedFull"], [class*="embedMedia"]')) {
            const message = el.closest('[id^="chat-messages-"]') || el.closest('[class*="messageListItem"]');
            for (const node of message?.querySelectorAll("a[href]") || []) {
                const parsed = this.parseLink(node.href);
                if (parsed?.kind === "anime") {
                    info = parsed;
                    break;
                }
            }
        }
        if (info?.kind !== "anime") return;
        if (link?.closest?.(".wt-card, .wt-invite") || el?.closest?.(".wt-card, .wt-invite")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.type !== "mousedown") return;
        if (!this.beginAct()) return;
        this.startSession(info);
    }

    beginAct() {
        const now = Date.now();
        if (now - (this.lastActAt || 0) < 350) return false;
        this.lastActAt = now;
        return true;
    }

    mountCard(scope, link, info) {
        const card = document.createElement("div");
        card.className = "wt-card";
        card.dataset.wtKey = info.key;
        card.dataset.wtUrl = info.url;
        card.innerHTML = `<button type="button" class="wt-btn watch" data-wt-act="watch">Смотреть вместе</button>`;
        const target = this.cardTarget(scope, link);
        if (target.mode === "after") target.node.after(card);
        else target.node.appendChild(card);
    }

    async mountInvite(scope, session) {
        if (scope.querySelector(`.wt-invite[data-wt-sid="${session.id}"]`)) return;
        const info = this.infoFromSession(session);
        const meta = await this.loadMeta(info);
        if (scope.querySelector(`.wt-invite[data-wt-sid="${session.id}"]`)) return;
        const host = scope.querySelector('[id^="message-content-"]') || scope.querySelector('[class*="markup"]') || scope;
        const card = document.createElement("div");
        card.className = "wt-invite";
        card.dataset.wtSid = session.id;
        card.dataset.wtMedia = this.mediaKey(session);
        this.rememberInvite(card, session);
        card.classList.toggle("ended", Boolean(session.ended));
        card.innerHTML = this.inviteHtml(session, meta);
        host.appendChild(card);
        this.hideNativePreview(scope);
    }

    async refreshInvite(card, session) {
        const key = this.mediaKey(session);
        const watching = this.session?.id === session.id && this.theaterRoot();
        const stamp = `${key}|${session.ended ? 1 : 0}|${session.paused ? 1 : 0}|${this.viewerIds(session).join(",")}|${watching ? 1 : 0}`;
        if (card.dataset.wtStamp === stamp) return;
        const meta = card._wtMeta && card.dataset.wtMedia === key
            ? card._wtMeta
            : await this.loadMeta(this.infoFromSession(session));
        if (!card.isConnected) return;
        card._wtMeta = meta;
        card.dataset.wtMedia = key;
        card.dataset.wtStamp = stamp;
        card.dataset.wtSid = session.id;
        this.rememberInvite(card, session);
        card.classList.toggle("ended", Boolean(session.ended));
        card.innerHTML = this.inviteHtml(session, meta);
    }

    inviteHtml(session, meta) {
        const me = this.discord().user?.id;
        const mine = String(session.hostId) === String(me);
        const ended = Boolean(session.ended);
        const watching = this.session?.id === session.id && this.theaterRoot();
        const host = this.hostProfile(session.hostId);
        const ava = host.avatar
            ? `<img class="wt-invite-ava" src="${this.escAttr(host.avatar)}" alt="">`
            : `<div class="wt-invite-ava"></div>`;
        const live = ended ? "Закончена" : (session.paused ? "На паузе" : "Смотрим вместе");
        let action = "";
        if (!mine && !ended) {
            action = watching
                ? `<button type="button" class="wt-btn join" data-wt-act="join">Открыть плеер</button>`
                : `<button type="button" class="wt-btn join" data-wt-act="join">Присоединиться</button>`;
        }
        return `
            <div class="wt-invite-hero" style="background-image:url('${this.escAttr(meta.poster || "")}')">
                <div class="wt-invite-top">
                    <span class="wt-invite-live${ended ? "" : (session.paused ? " pause" : "")}">${live}</span>
                    <span class="wt-invite-need">нужен плагин</span>
                </div>
            </div>
            <div class="wt-invite-body">
                <div class="wt-invite-title">${this.esc(meta.title || ((session.kind || "yt") === "ya" ? "Аниме" : "YouTube"))}</div>
                <div class="wt-invite-row">
                    ${ava}
                    <div class="wt-invite-host">${mine
                        ? `Ты ведущий. Пауза и перемотка идут всем, у кого есть плагин.`
                        : `<b>${this.esc(host.name)}</b> приглашает смотреть вместе. Паузу и перемотку делает ведущий.`}</div>
                </div>
                <div class="wt-invite-watchers">
                    <div class="wt-invite-watch-label">Наблюдают</div>
                    <div class="wt-invite-watch-list">${this.watchersHtml(session)}</div>
                </div>
                ${action}
            </div>
            <div class="wt-invite-done">Активность закончена</div>
        `;
    }

    async loadMeta(info) {
        if (this.cache.has(info.key)) return this.cache.get(info.key);
        if (this.inflight.has(info.key)) return this.inflight.get(info.key);
        const job = (info.kind === "youtube" ? this.fetchYouTube(info) : this.fetchAnime(info))
            .catch(() => ({
                title: info.url,
                author: "",
                duration: "",
                poster: info.kind === "youtube" ? `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg` : "",
            }))
            .then((meta) => {
                this.cache.set(info.key, meta);
                this.inflight.delete(info.key);
                return meta;
            });
        this.inflight.set(info.key, job);
        return job;
    }

    async fetchYouTube(info) {
        const oembed = await this.getJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(info.url)}&format=json`);
        return {
            title: oembed?.title || "",
            author: oembed?.author_name || "",
            duration: "",
            poster: oembed?.thumbnail_url || `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg`,
        };
    }

    async fetchAnime(info) {
        const html = await this.getText(info.url);
        const title = this.cleanAnimeTitle(this.og(html, "og:title") || this.tag(html, "title"));
        const poster = this.absUrl(this.og(html, "og:image"), info.url);
        const episode = (info.url.match(/[?&]episode=(\d+)/i) || html.match(/episode["']?\s*[:=]\s*["']?(\d+)/i) || [])[1];
        return { title, author: episode ? `${episode} серия` : "", duration: "", poster };
    }

    cleanAnimeTitle(text) {
        return String(text || "")
            .replace(/&mdash;/g, "—")
            .replace(/&ndash;/g, "–")
            .replace(/&amp;/g, "&")
            .replace(/\s*[—–-]\s*смотреть.*$/i, "")
            .replace(/\s*\|.*$/, "")
            .trim();
    }

    og(html, name) {
        const match = String(html || "").match(new RegExp(`<meta[^>]+property=["']${name}["'][^>]+content=["']([^"']+)["']`, "i"))
            || String(html || "").match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${name}["']`, "i"));
        return match ? match[1] : "";
    }

    tag(html, name) {
        const match = String(html || "").match(new RegExp(`<${name}[^>]*>([^<]+)</${name}>`, "i"));
        return match ? match[1].trim() : "";
    }

    absUrl(url, base) {
        if (!url) return "";
        if (url.startsWith("//")) return `https:${url}`;
        try { return new URL(url, base).href; } catch (error) { return url; }
    }

    animePageId(html) {
        const raw = String(html || "");
        const match = raw.match(/<meta[^>]+(?:id|name)=["']page_id["'][^>]*content=["'](\d+)["']/i)
            || raw.match(/<meta[^>]+content=["'](\d+)["'][^>]*(?:id|name)=["']page_id["']/i);
        return match ? match[1] : "";
    }

    animeEpisode(url, html) {
        try {
            const fromUrl = new URL(url).searchParams.get("episode");
            if (fromUrl && /^\d+$/.test(fromUrl)) return fromUrl;
        } catch (error) { /* keep */ }
        const fromHtml = String(html || "").match(/[?&]episode=(\d+)/i);
        return fromHtml ? fromHtml[1] : "1";
    }

    animeVideosUrl(pageUrl, pageId) {
        let origin = "https://old.yummyani.me";
        try { origin = new URL(pageUrl).origin || origin; } catch (error) { /* keep */ }
        return `${origin}/api/anime/${pageId}/videos`;
    }

    normalizeIframe(url) {
        const raw = String(url || "").trim();
        if (!raw) return "";
        if (raw.startsWith("//")) return "https:" + raw;
        return raw;
    }

    pickAnimeVideo(videos, episode) {
        const want = String(episode || "1");
        const list = (videos || []).map((item) => {
            const data = item?.data || {};
            return {
                number: String(item?.number || ""),
                player: String(data.player || ""),
                dubbing: String(data.dubbing || ""),
                iframe: this.normalizeIframe(item?.iframe_url || ""),
            };
        }).filter((item) => item.iframe);
        const ep = list.filter((item) => item.number === want);
        const pool = ep.length ? ep : list;
        const score = (item) => {
            const player = item.player.toLowerCase();
            const iframe = item.iframe.toLowerCase();
            const dub = item.dubbing.toLowerCase();
            let n = 0;
            if (/kodik/.test(player) || /kodikplayer\.com|kodik\.info/.test(iframe)) n += 100;
            else if (/aksor/.test(player) || /aksor\.tv/.test(iframe)) n += 50;
            else if (/alloha/.test(player) || /alloha/.test(iframe)) n += 30;
            else if (/cvh/.test(player) || /iframecvh/.test(iframe)) n += 5;
            if (/anilibria/.test(dub)) n += 8;
            return n;
        };
        return pool.slice().sort((a, b) => score(b) - score(a))[0] || null;
    }

    async resolveAnimePlayer(info) {
        const html = await this.getText(info.url);
        const pageId = this.animePageId(html);
        const episode = this.animeEpisode(info.url, html);
        let videos = [];
        if (pageId) {
            const data = await this.getJson(this.animeVideosUrl(info.url, pageId));
            videos = Array.isArray(data?.response) ? data.response : [];
            if (!videos.length && !/old\.yummyani\.me/i.test(String(info.url || ""))) {
                const fallback = await this.getJson(`https://old.yummyani.me/api/anime/${pageId}/videos`);
                videos = Array.isArray(fallback?.response) ? fallback.response : [];
            }
        }
        const picked = this.pickAnimeVideo(videos, episode);
        return {
            pageId,
            episode,
            playerUrl: picked?.iframe || "",
            playerName: picked?.player || "",
            dubbing: picked?.dubbing || "",
        };
    }

    sessionMedia(info) {
        return info.kind === "anime" ? encodeURIComponent(info.url) : info.id;
    }

    async startSession(info) {
        if (this.session?.role === "host" && this.theaterRoot()) {
            const meta = await this.loadMeta(info);
            if (this.queue.some((item) => item.info.key === info.key)) {
                BdApi.UI.showToast("Уже в очереди", { type: "info" });
                return;
            }
            this.queue.push({ info, meta });
            this.paintQueue();
            BdApi.UI.showToast("Добавлено в очередь", { type: "success" });
            return;
        }
        if (this.session?.role === "guest") {
            BdApi.UI.showToast("Очередь меняет только ведущий", { type: "info" });
            return;
        }
        const meta = await this.loadMeta(info);
        const me = this.discord().user;
        this.session = {
            id: Math.random().toString(36).slice(2, 10),
            kind: info.kind === "anime" ? "ya" : "yt",
            videoId: this.sessionMedia(info),
            time: 0,
            paused: false,
            at: Date.now(),
            hostId: String(me?.id || "0"),
            channelId: this.discord().channelId || "",
            messageId: "",
            role: "host",
            title: meta.title || (info.kind === "anime" ? "Аниме" : "YouTube"),
            seq: 0,
            ended: false,
        };
        this.invited = false;
        this.queue = [{ info, meta }];
        await this.openTheater(info, meta, "host");
        this.armHostSync();
    }

    async joinSession(session, meta) {
        if (this.joinBusy) return;
        this.joinBusy = true;
        try {
            this.unlockPlayback();
            this.lastApplySeq = -1;
            if (!session?.id || session.ended) {
                BdApi.UI.showToast("Эта активность уже закончена", { type: "info" });
                return;
            }
            if (!session.videoId) {
                BdApi.UI.showToast("Не удалось прочитать приглашение", { type: "error" });
                return;
            }
            if (this.session?.id === session.id && this.session.role === "guest" && this.theaterRoot()) {
                this.kickGuestPlay(true);
                return;
            }
            if (this.tearingDown) await this.tearingDown;
            if (this.theaterRoot() || this.session) await this.forceCloseTheater();
            const info = this.infoFromSession(session);
            this.session = { ...session, role: "guest", title: meta?.title || session.title || "YouTube" };
            this.queue = [];
            this.lastApplySeq = -1;
            await this.openTheater(info, meta || await this.loadMeta(info), "guest");
            this.armHostSync();
            this.kickGuestPlay(true);
            this.signalJoin();
            BdApi.UI.showToast("Ты в сессии. Паузу и перемотку делает ведущий", { type: "info" });
        } finally {
            this.joinBusy = false;
        }
    }

    isEyesEmoji(event) {
        const emoji = event?.emoji || event?.reaction?.emoji || {};
        const name = String(emoji.name || event?.emojiName || event?.emoji_name || "");
        return name === "👀" || name === "eyes" || name.includes("👀");
    }

    ingestReaction(event, added) {
        if (!this.isEyesEmoji(event)) return;
        const messageId = event?.messageId || event?.message_id || event?.message?.id;
        if (!this.session || String(messageId) !== String(this.session.messageId)) return;
        const userId = String(event?.userId || event?.user_id || event?.user?.id || "");
        const me = String(this.discord().user?.id || "");
        if (!userId || userId === me) return;
        const had = this.viewers.has(userId);
        if (added) this.viewers.add(userId);
        else this.viewers.delete(userId);
        if ((added && had) || (!added && !had)) return;
        if (this.session.role === "host") this.publish(true);
    }

    inviteMessageRef(session) {
        const card = document.querySelector(`.wt-invite[data-wt-sid="${session?.id || ""}"]`);
        const scope = card?.closest('[id^="chat-messages-"]');
        const match = String(scope?.id || "").match(/^chat-messages-(\d+)-(\d+)$/);
        return {
            channelId: match?.[1] || session?.channelId || this.discord().channelId,
            messageId: match?.[2] || session?.messageId,
        };
    }

    reactOnInvite(add) {
        const session = this.session;
        if (!session || session.role !== "guest") return;
        const { channelId, messageId } = this.inviteMessageRef(session);
        const reactions = this.discord().reactions;
        if (!channelId || !messageId || !reactions) return;
        const fn = add ? reactions.addReaction : reactions.removeReaction;
        if (typeof fn !== "function") return;
        Promise.resolve(fn.call(reactions, channelId, messageId, "👀")).catch(() => {
            Promise.resolve(fn.call(reactions, channelId, messageId, { name: "👀" })).catch(() => {});
        });
    }

    signalJoin() {
        this.reactOnInvite(true);
    }

    signalLeave() {
        this.reactOnInvite(false);
    }

    hasFriendWatching() {
        return this.viewers.size > 0;
    }

    async sendInvite() {
        if (!this.session || this.session.role !== "host") return;
        const ok = await this.postInvite(this.current?.meta || {});
        if (ok && ok !== "draft") {
            this.invited = true;
            this.syncInviteChrome();
            BdApi.UI.showToast("Приглашение в чат. У друга должен быть WatchTogether", { type: "success" });
        }
    }

    async postInvite(meta) {
        const session = this.session;
        if (!session) return false;
        const content = this.inviteContent(session, meta.title || session.title);
        const api = this.discord();
        if (!api.channelId) {
            BdApi.UI.showToast("Открой канал, куда пригласить", { type: "error" });
            return false;
        }
        if (api.messages?.sendMessage) {
            try {
                const sent = await api.messages.sendMessage(
                    api.channelId,
                    { content, validNonShortcutEmojis: [], flags: 4 },
                    undefined,
                    {}
                );
                session.messageId = sent?.body?.id || sent?.id || session.messageId || "";
                session.channelId = api.channelId;
                this.suppressEmbeds(api.channelId, session.messageId);
                setTimeout(() => this.scan(), 400);
                return true;
            } catch (error) {
                console.error("[WatchTogether] invite", error);
            }
        }
        if (this.insertChat(content)) {
            BdApi.UI.showToast("Текст в поле ввода — нажми Enter", { type: "info" });
            return "draft";
        }
        this.copy(content);
        BdApi.UI.showToast("Не отправилось. Текст скопирован", { type: "error" });
        return false;
    }

    suppressEmbeds(channelId, messageId) {
        if (!channelId || !messageId) return;
        const actions = this.discord().messages;
        if (typeof actions?.suppressEmbeds === "function") {
            Promise.resolve(actions.suppressEmbeds(channelId, messageId)).catch(() => {});
        }
    }

    insertChat(content) {
        const dispatch = BdApi.Webpack?.getModule?.(
            (mod) => mod?.dispatchToLastSubscribed && mod?.emitter?.listeners?.("INSERT_TEXT")?.length,
            { searchExports: true }
        ) || BdApi.Webpack?.getByKeys?.("dispatchToLastSubscribed");
        if (!dispatch?.dispatchToLastSubscribed) return false;
        dispatch.dispatchToLastSubscribed("INSERT_TEXT", { plainText: content, rawText: content });
        return true;
    }

    ingestMessage(message) {
        const next = this.parseSessionText(message?.content || "");
        if (!next) return;
        if (this.session?.id === next.id && this.session.role === "host" && !this.session.messageId && message?.id) {
            this.session.messageId = message.id;
            this.session.channelId = message.channel_id || this.session.channelId;
        }
        if (this.session?.id === next.id && this.session.role === "guest") {
            if (next.ended) {
                if (!this.tearingDown) {
                    BdApi.UI.showToast("Ведущий закончил просмотр", { type: "info" });
                    this.forceCloseTheater();
                }
                this.scheduleScan();
                return;
            }
            this.session = { ...this.session, ...next };
            this.applySession(next);
        }
        this.scheduleScan();
    }

    armHostSync() {
        clearInterval(this.syncTimer);
        this.syncTimer = setInterval(() => {
            if (this.session?.role === "host") {
                this.kodikPoll();
                this.publish(false);
                this.checkEnded();
            }
            if (this.session?.role === "guest" && this.session.at) {
                this.nudgeGuest();
                this.kickGuestPlay();
            }
        }, 1500);
    }

    bindPlayer(video) {
        if (!video || video.dataset.wtBound) return;
        video.dataset.wtBound = "1";
        this.applyVolume(video);
        const publish = () => {
            if (this.applying || this.session?.role !== "host") return;
            this.publish(true);
        };
        video.addEventListener("pause", publish);
        video.addEventListener("play", publish);
        video.addEventListener("seeked", publish);
        video.addEventListener("pause", () => {
            if (this.applying || this.session?.role !== "guest" || this.session.paused) return;
            video.play().catch(() => {});
        });
        video.addEventListener("ended", () => this.playNext());
    }

    applyVolume(video) {
        if (!video) return;
        video.volume = this.baseVolume;
    }

    playback() {
        const video = this.playerVideo();
        if (video && video.readyState >= 1) {
            return { time: video.currentTime || 0, paused: Boolean(video.paused) };
        }
        return { time: this.yt.time || 0, paused: Boolean(this.yt.paused) };
    }

    publish(force) {
        const session = this.session;
        const api = this.discord();
        if (!session || session.role !== "host") return;
        const now = Date.now();
        if (!force && now - this.lastPublish < 1000) return;
        const play = this.playback();
        if (!force && Math.abs(play.time - (session.time || 0)) < 0.35 && play.paused === session.paused) return;
        this.lastPublish = now;
        if (force) this.syncSeq += 1;
        session.time = play.time;
        session.paused = session.ended ? true : play.paused;
        session.at = now;
        session.seq = this.syncSeq;
        session.viewerIds = this.viewerIds(session);
        if (!session.messageId) this.scan();
        if (!session.channelId || !session.messageId || !api.messages?.editMessage) return;
        const pending = api.messages.editMessage(session.channelId, session.messageId, {
            content: this.inviteContent(session, session.title),
            flags: 4,
        });
        return Promise.resolve(pending).catch(() => {});
    }

    applySession(state) {
        if (this.session?.role !== "guest" || !state) return;
        if (state.seq && this.lastApplySeq >= 0 && state.seq < this.lastApplySeq) return;
        this.lastApplySeq = state.seq || this.lastApplySeq;
        const expected = state.time + (state.paused ? 0 : Math.max(0, (Date.now() - state.at) / 1000));
        this.applying = true;
        const video = this.playerVideo();
        if (video && video.readyState >= 1) {
            if (Math.abs((video.currentTime || 0) - expected) > 0.75) {
                try { video.currentTime = expected; } catch (error) { /* ignore */ }
            }
            if (state.paused && !video.paused) video.pause();
            if (!state.paused && video.paused) video.play().catch(() => {});
            if (!state.paused && !video.paused) this.hideGuestTap();
        } else {
            this.ytListen();
            if (!state.paused) {
                this.ytCommand("playVideo");
                this.ytCommand("unMute");
                this.ytCommand("setVolume", [Math.round(this.baseVolume * 100)]);
            }
            const drift = Math.abs((this.yt.time || 0) - expected);
            if (expected > 0.5 && (drift > 0.85 || !this.yt.ready)) this.ytCommand("seekTo", [expected, true]);
            if (state.paused) this.ytCommand("pauseVideo");
            else this.ytCommand("playVideo");
        }
        setTimeout(() => { this.applying = false; }, 250);
    }

    nudgeGuest() {
        if (this.applying || this.session?.role !== "guest") return;
        const state = this.session;
        if (!state || state.paused) return;
        const expected = state.time + Math.max(0, (Date.now() - state.at) / 1000);
        const video = this.playerVideo();
        if (video && video.readyState >= 1) {
            if (video.paused) video.play().catch(() => {});
            if (Math.abs((video.currentTime || 0) - expected) > 1.25) {
                try { video.currentTime = expected; } catch (error) { /* ignore */ }
            }
            if (!video.paused) this.hideGuestTap();
            return;
        }
        this.ytCommand("playVideo");
        if (Math.abs((this.yt.time || 0) - expected) > 1.4) this.ytCommand("seekTo", [expected, true]);
    }

    unlockPlayback() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
                if (!this.clickCtx || this.clickCtx.state === "closed") this.clickCtx = new Ctx();
                this.clickCtx.resume().catch(() => {});
            }
        } catch (error) {
            // ignore
        }
        try {
            const probe = document.createElement("video");
            probe.muted = true;
            probe.playsInline = true;
            probe.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
            probe.play().catch(() => {});
        } catch (error) {
            // ignore
        }
    }

    kickGuestPlay(force) {
        if (this.session?.role !== "guest" || this.closing) return;
        const state = this.session;
        if (state?.paused && !force) return;
        this.ytListen();
        this.ytCommand("playVideo");
        if (!state?.paused) {
            this.ytCommand("unMute");
            this.ytCommand("setVolume", [Math.round(this.baseVolume * 100)]);
        }
        const video = this.playerVideo();
        if (video && !state?.paused) video.play().catch(() => {});
        if (force && state) this.applySession(state);
    }

    armGuestKick() {
        clearInterval(this.guestKick);
        let ticks = 0;
        this.guestKick = setInterval(() => {
            ticks += 1;
            if (this.closing || this.session?.role !== "guest" || ticks > 16) {
                clearInterval(this.guestKick);
                this.guestKick = null;
                if (this.session?.role === "guest" && !this.session.paused && this.yt.time < 0.2) this.showGuestTap();
                return;
            }
            this.kickGuestPlay();
        }, 800);
        this.keepTimers.push(setTimeout(() => {
            if (this.session?.role === "guest" && !this.session.paused && this.yt.time < 0.2 && !this.playerVideo()) {
                this.showGuestTap();
            }
        }, 1800));
    }

    showGuestTap() {
        const tap = this.theaterRoot()?.querySelector("[data-wt-act='guestplay']");
        if (tap) tap.hidden = false;
    }

    hideGuestTap() {
        const tap = this.theaterRoot()?.querySelector("[data-wt-act='guestplay']");
        if (tap) tap.hidden = true;
    }

    async openTheater(info, meta, role) {
        await this.stopPlayback();
        this.unbindWindow();
        this.theaterRoot()?.remove();
        this.killOrphans();
        const root = document.createElement("div");
        root.id = this.theaterId;
        const title = this.esc(meta?.title || "YouTube");
        const host = role === "host";
        root.innerHTML = `
            <div class="wt-th-head" data-wt-drag>
                <span class="wt-role ${host ? "host" : ""}">${host ? "ведущий" : "зритель"}</span>
                <div class="wt-th-title">${title}</div>
                <div class="wt-th-tools">
                    ${host ? `<button type="button" class="wt-th-btn invite" data-wt-act="invite" title="Отправить приглашение в чат">Пригласить</button>` : ""}
                    <button type="button" class="wt-th-btn" data-wt-act="smaller" title="Меньше">−</button>
                    <button type="button" class="wt-th-btn" data-wt-act="bigger" title="Больше">+</button>
                    <button type="button" class="wt-th-btn pin" data-wt-act="pin" title="Поверх всех окон" aria-label="Закрепить поверх окон">
                        <svg class="wt-pin-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 9V4h1V2H7v2h1v5c0 1.7-1.3 3-3 3v2h5.2V22h1.6v-8H19v-2c-1.7 0-3-1.3-3-3z"/></svg>
                        <svg class="wt-pin-on" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 9V4h1V2H7v2h1v5c0 1.7-1.3 3-3 3v2h5.2V22h1.6v-8H19v-2c-1.7 0-3-1.3-3-3z"/></svg>
                    </button>
                    <button type="button" class="wt-th-btn" data-wt-act="close" title="Закрыть">×</button>
                </div>
            </div>
            <div class="wt-th-stage">
                <div class="wt-th-poster"></div>
                ${host ? "" : `<button type="button" class="wt-th-tap" data-wt-act="guestplay" hidden>Нажми, чтобы включить видео</button>`}
            </div>
            ${host ? `
            <div class="wt-th-queue">
                <div class="wt-th-queue-bar">
                    <button type="button" class="wt-th-btn close" data-wt-act="close" title="Закрыть">×</button>
                    <div class="wt-th-tabs">
                        <button type="button" class="wt-th-tab on" data-wt-tab="yt">YouTube</button>
                        <button type="button" class="wt-th-tab" data-wt-tab="ya">Аниме</button>
                    </div>
                </div>
                <div class="wt-th-add">
                    <input data-wt-add type="text" placeholder="Ссылка YouTube или YummyAnime">
                    <button type="button" data-wt-act="add">Добавить</button>
                    <button type="button" class="now" data-wt-act="playnow">Смотреть</button>
                </div>
                <div class="wt-th-list"></div>
            </div>` : ""}
            <div class="wt-th-foot"><span>${host ? "Пауза и перемотка общие" : "Синхрон с ведущим"}</span><span>тяни шапку · угол — размер</span></div>
            <div class="wt-th-resize" data-wt-resize></div>
        `;
        document.body.appendChild(root);
        this.current = { info, meta };
        this.closing = false;
        this.leavingPip = false;
        this.applyWindow(root);
        this.bindWindow(root);
        root.classList.toggle("is-host", host);
        this.syncPinChrome();
        this.syncInviteChrome();
        this.paintQueue();
        if (info.kind === "anime") await this.mountAnime(info, meta);
        else {
            this.mountIframe(info.id);
            if (host) this.upgradeToFilePlayer(info.id, true);
        }
        if (!host) this.armGuestKick();
    }

    async mountAnime(info, meta) {
        const root = this.theaterRoot();
        const old = root?.querySelector(".wt-th-frame, .wt-th-poster");
        if (!old) return;
        const loading = document.createElement("div");
        loading.className = "wt-th-frame";
        loading.style.display = "grid";
        loading.style.placeItems = "center";
        loading.style.color = "#dbdee1";
        loading.style.background = meta?.poster ? `center/cover url("${meta.poster}")` : "#000";
        loading.textContent = "Загружаю плеер…";
        old.replaceWith(loading);
        const resolved = await this.resolveAnimePlayer(info);
        if (this.closing || this.current?.info?.key !== info.key) return;
        const next = { ...info, ...resolved };
        if (resolved.episode && !/[?&]episode=\d+/i.test(next.url)) {
            next.url += (next.url.includes("?") ? "&" : "?") + "episode=" + resolved.episode;
            next.key = `ya:${next.url.split("?")[0]}:ep${resolved.episode}`;
        }
        this.current.info = next;
        if (this.session && this.session.role === "host") {
            this.session.videoId = this.sessionMedia(next);
        }
        if (resolved.playerUrl) {
            this.mountAnimeIframe(resolved.playerUrl);
            return;
        }
        loading.textContent = "Не удалось встроить плеер";
        BdApi.UI.showToast("Плеер аниме не найден", { type: "error" });
    }

    mountAnimeIframe(src) {
        const root = this.theaterRoot();
        const old = root?.querySelector(".wt-th-frame, .wt-th-poster");
        if (!old) return;
        const iframe = document.createElement("iframe");
        iframe.className = "wt-th-frame";
        iframe.id = "wt-ya-frame";
        iframe.dataset.wtKind = "anime";
        iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        iframe.setAttribute("allow", "autoplay *; encrypted-media *; picture-in-picture *; fullscreen *");
        iframe.allowFullscreen = true;
        iframe.referrerPolicy = "no-referrer-when-downgrade";
        iframe.src = src;
        iframe.addEventListener("load", () => {
            setTimeout(() => this.kodikCommand("play"), 400);
            setTimeout(() => this.kodikCommand("volume", { volume: this.baseVolume }), 700);
            if (this.session?.role === "guest") {
                this.kodikCommand("mute");
                this.kickGuestPlay();
            }
        });
        old.replaceWith(iframe);
        this.yt = { time: 0, paused: false, ready: false, duration: 0 };
    }

    mountIframe(id) {
        const root = this.theaterRoot();
        const old = root?.querySelector(".wt-th-frame, .wt-th-poster");
        if (!old) return;
        const iframe = document.createElement("iframe");
        iframe.className = "wt-th-frame";
        iframe.id = "wt-yt-frame";
        iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        iframe.setAttribute("allow", "autoplay *; encrypted-media *; picture-in-picture *; fullscreen *");
        iframe.allowFullscreen = true;
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.style.pointerEvents = this.session?.role === "guest" ? "none" : "auto";
        const origin = encodeURIComponent(location.origin || "https://discord.com");
        const mute = this.session?.role === "guest" ? "&mute=1" : "";
        iframe.src = `https://www.youtube.com/embed/${id}?autoplay=1${mute}&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=${origin}`;
        iframe.addEventListener("load", () => {
            this.ytListen();
            setTimeout(() => this.ytListen(), 400);
            setTimeout(() => {
                this.ytCommand("setVolume", [Math.round(this.baseVolume * 100)]);
                this.ytCommand("addEventListener", ["onStateChange"]);
                if (this.session?.role === "guest") this.kickGuestPlay();
            }, 500);
        });
        old.replaceWith(iframe);
    }

    playerIframe() {
        return this.theaterRoot()?.querySelector("iframe.wt-th-frame");
    }

    ytListen() {
        const iframe = this.playerIframe();
        if (!iframe?.contentWindow) return;
        iframe.contentWindow.postMessage(JSON.stringify({ event: "listening", id: "wt" }), "*");
    }

    ytCommand(func, args = []) {
        const iframe = this.playerIframe();
        if (!iframe?.contentWindow) return;
        if (iframe.dataset.wtKind === "anime") {
            if (func === "seekTo") this.kodikCommand("seek", { seconds: Number(args[0]) || 0 });
            else if (func === "setVolume") this.kodikCommand("volume", { volume: Math.min(1, Math.max(0, (Number(args[0]) || 0) / 100)) });
            else if (func === "playVideo") this.kodikCommand("play");
            else if (func === "pauseVideo" || func === "stopVideo") this.kodikCommand("pause");
            else if (func === "mute") this.kodikCommand("mute");
            else if (func === "unMute") this.kodikCommand("unmute");
            return;
        }
        iframe.contentWindow.postMessage(JSON.stringify({ event: "command", func, args }), "*");
    }

    kodikCommand(method, extra = {}) {
        const iframe = this.playerIframe();
        if (!iframe?.contentWindow || iframe.dataset.wtKind !== "anime") return;
        iframe.contentWindow.postMessage({ key: "kodik_player_api", value: { method, ...extra } }, "*");
    }

    kodikPoll() {
        this.kodikCommand("get_time");
    }

    ingestKodik(event) {
        const iframe = this.playerIframe();
        if (!iframe || iframe.dataset.wtKind !== "anime") return false;
        if (event.source && event.source !== iframe.contentWindow) return false;
        let data = event.data;
        if (typeof data === "string") {
            try { data = JSON.parse(data); } catch (error) { return false; }
        }
        if (!data || typeof data !== "object") return false;
        const key = String(data.key || "");
        if (!key.startsWith("kodik_player")) return false;
        const value = data.value;
        if (key === "kodik_player_time_update" || key === "kodik_player_time") {
            this.yt.time = Number(value) || 0;
            this.yt.ready = true;
            return true;
        }
        if (key === "kodik_player_duration_update") {
            this.yt.duration = Number(value) || 0;
            return true;
        }
        if (key === "kodik_player_play" || key === "kodik_player_video_started") {
            const changed = this.yt.paused;
            this.yt.paused = false;
            this.yt.ready = true;
            this.hideGuestTap();
            if (changed && this.session?.role === "host" && !this.applying) this.publish(true);
            return true;
        }
        if (key === "kodik_player_pause") {
            const changed = !this.yt.paused;
            this.yt.paused = true;
            if (changed && this.session?.role === "host" && !this.applying) this.publish(true);
            return true;
        }
        if (key === "kodik_player_video_ended") {
            this.yt.paused = true;
            this.playNext();
            return true;
        }
        return true;
    }

    ingestYt(event) {
        if (this.ingestKodik(event)) return;
        const iframe = this.playerIframe();
        if (!iframe || event.source !== iframe.contentWindow) return;
        let data = event.data;
        if (typeof data === "string") {
            try { data = JSON.parse(data); } catch (error) { return; }
        }
        if (!data || typeof data !== "object") return;
        if (data.event === "onReady" || data.event === "initialDelivery") {
            this.yt.ready = true;
            this.ytCommand("setVolume", [Math.round(this.baseVolume * 100)]);
            if (this.session?.role === "guest") this.kickGuestPlay();
        }
        const info = data.info || {};
        if (typeof info.currentTime === "number") this.yt.time = info.currentTime;
        if (typeof info.duration === "number") this.yt.duration = info.duration;
        if (typeof info.playerState === "number") {
            if (info.playerState === 1) this.hideGuestTap();
            if (info.playerState === 0) {
                this.yt.paused = true;
                this.playNext();
                return;
            }
            const paused = info.playerState === 2;
            const changed = paused !== this.yt.paused;
            this.yt.paused = paused;
            if (changed && this.session?.role === "host" && !this.applying) this.publish(true);
        }
    }

    async upgradeToFilePlayer(id, host) {
        try {
            const video = await this.ensureFilePlayer(id);
            if (this.closing || this.current?.info?.id !== id) {
                this.killMedia(video);
                return;
            }
            video.controls = host;
            video.style.pointerEvents = host ? "auto" : "none";
            this.applyVolume(video);
            this.bindPlayer(video);
            if (this.session?.role === "guest") this.applySession(this.session);
        } catch (error) {
            // iframe already playing
        }
    }

    bindWindow(root) {
        this.onWinDown = (event) => {
            if (this.session?.role === "guest" && !this.session.paused) {
                this.ytCommand("unMute");
                this.ytCommand("setVolume", [Math.round(this.baseVolume * 100)]);
                this.ytCommand("playVideo");
            }
            const act = event.target.closest("[data-wt-act]")?.getAttribute("data-wt-act");
            if (act === "close") {
                event.preventDefault();
                event.stopPropagation();
                this.closeTheater();
                return;
            }
            if (act === "bigger") { event.preventDefault(); this.nudgeSize(80); return; }
            if (act === "smaller") { event.preventDefault(); this.nudgeSize(-80); return; }
            if (act === "invite") { event.preventDefault(); event.stopPropagation(); this.sendInvite(); return; }
            if (act === "pin") { event.preventDefault(); event.stopPropagation(); this.togglePin(); return; }
            if (act === "guestplay") {
                event.preventDefault();
                event.stopPropagation();
                this.unlockPlayback();
                this.kickGuestPlay(true);
                this.hideGuestTap();
                return;
            }
            if (act === "add") { event.preventDefault(); this.addFromInput(false); return; }
            if (act === "playnow") { event.preventDefault(); this.addFromInput(true); return; }
            if (act === "drop") {
                event.preventDefault();
                event.stopPropagation();
                this.dropFromQueue(Number(event.target.closest("[data-wt-drop]")?.getAttribute("data-wt-drop")));
                return;
            }
            const tab = event.target.closest("[data-wt-tab]");
            if (tab) {
                event.preventDefault();
                this.addTab = tab.getAttribute("data-wt-tab");
                root.querySelectorAll("[data-wt-tab]").forEach((node) => node.classList.toggle("on", node === tab));
                const input = root.querySelector("[data-wt-add]");
                if (input) input.placeholder = this.addTab === "ya" ? "Ссылка YummyAnime" : "Ссылка YouTube";
                return;
            }
            const item = event.target.closest("[data-wt-play]");
            if (item) {
                event.preventDefault();
                const entry = this.queue[Number(item.getAttribute("data-wt-play"))];
                if (entry) this.switchMedia(entry.info, true);
                return;
            }
            if (event.target.closest("[data-wt-resize]")) {
                event.preventDefault();
                this.resize = { x: event.clientX, w: root.getBoundingClientRect().width };
                root.classList.add("is-resize");
                return;
            }
            if (event.target.closest("[data-wt-drag]") && !event.target.closest("[data-wt-act]")) {
                event.preventDefault();
                const box = root.getBoundingClientRect();
                this.drag = { x: event.clientX - box.left, y: event.clientY - box.top };
                root.classList.add("is-drag");
            }
        };
        this.onWinMove = (event) => {
            if (this.drag) {
                const left = Math.max(0, Math.min(window.innerWidth - 160, event.clientX - this.drag.x));
                const top = Math.max(0, Math.min(window.innerHeight - 80, event.clientY - this.drag.y));
                root.style.left = `${left}px`;
                root.style.top = `${top}px`;
                root.style.right = "auto";
                root.style.bottom = "auto";
                this.window.x = left;
                this.window.y = top;
            }
            if (this.resize) {
                const width = Math.max(280, Math.min(window.innerWidth - 24, this.resize.w + (event.clientX - this.resize.x)));
                this.window.width = width;
                root.style.width = `${width}px`;
            }
        };
        this.onWinUp = () => {
            if (this.drag || this.resize) this.saveWindow();
            this.drag = null;
            this.resize = null;
            root.classList.remove("is-drag", "is-resize");
        };
        this.attachMove(window);
        root.addEventListener("mousedown", this.onWinDown, true);
    }

    attachMove(target) {
        if (!target || !this.onWinMove) return;
        target.addEventListener("mousemove", this.onWinMove, true);
        target.addEventListener("mouseup", this.onWinUp, true);
    }

    detachMove(target) {
        if (!target || !this.onWinMove) return;
        target.removeEventListener("mousemove", this.onWinMove, true);
        target.removeEventListener("mouseup", this.onWinUp, true);
    }

    theaterRoot() {
        return document.getElementById(this.theaterId);
    }

    unbindWindow() {
        const root = this.theaterRoot();
        if (root && this.onWinDown) root.removeEventListener("mousedown", this.onWinDown, true);
        this.detachMove(window);
        this.drag = null;
        this.resize = null;
    }

    applyWindow(root) {
        const saved = BdApi.Data.load("WatchTogether", "window") || {};
        this.window = { ...this.window, ...saved };
        const width = Math.max(280, Number(this.window.width) || 420);
        root.style.width = `${width}px`;
        const x = Number(this.window.x);
        const y = Number(this.window.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const left = Math.max(0, Math.min(window.innerWidth - 80, x));
            const top = Math.max(0, Math.min(window.innerHeight - 80, y));
            root.style.left = `${left}px`;
            root.style.top = `${top}px`;
            root.style.right = "auto";
            root.style.bottom = "auto";
            this.window.x = left;
            this.window.y = top;
        }
        this.syncPinChrome();
    }

    isPinned() {
        const pip = document.pictureInPictureElement;
        if (pip && (pip === this.sink || pip === this.playerVideo() || pip.classList?.contains("wt-th-frame") || pip.dataset?.wtSink)) {
            return true;
        }
        if (this.pinWin && !this.pinWin.isDestroyed?.()) return true;
        if (this.pinPopup && !this.pinPopup.closed) return true;
        return false;
    }

    syncPinChrome() {
        const root = this.theaterRoot();
        if (!root) return;
        const on = this.isPinned();
        root.classList.toggle("is-pinned", on);
        root.classList.toggle("is-pip", false);
        const pin = root.querySelector('[data-wt-act="pin"]');
        if (pin) {
            pin.classList.toggle("on", on);
            pin.setAttribute("aria-pressed", on ? "true" : "false");
            pin.title = on ? "Вернуть в Discord" : "Поверх всех окон";
        }
    }

    syncInviteChrome() {
        const btn = this.theaterRoot()?.querySelector('[data-wt-act="invite"]');
        if (!btn) return;
        btn.textContent = this.invited ? "Отправлено" : "Пригласить";
        btn.title = this.invited ? "Отправить ещё раз" : "Отправить приглашение в чат";
    }

    nudgeSize(delta) {
        const root = this.theaterRoot();
        if (!root) return;
        this.window.width = Math.max(280, (Number(this.window.width) || 420) + delta);
        root.style.width = `${this.window.width}px`;
        this.saveWindow();
    }

    saveWindow() {
        const root = this.theaterRoot();
        if (root && !root.classList.contains("is-pip")) {
            const box = root.getBoundingClientRect();
            if (box.width > 80 && box.height > 80) {
                this.window.x = box.left;
                this.window.y = box.top;
                this.window.width = box.width;
            }
        }
        BdApi.Data.save("WatchTogether", "window", {
            x: this.window.x,
            y: this.window.y,
            width: this.window.width,
        });
    }

    playerVideo() {
        return this.theaterRoot()?.querySelector("video.wt-th-frame");
    }

    async togglePin() {
        const now = Date.now();
        if (this.pinBusy || now - this.lastPin < 800) return;
        this.lastPin = now;
        if (this.isPinned()) {
            await this.exitPip();
            BdApi.UI.showToast("Пин снят", { type: "info" });
            return;
        }
        this.pinBusy = true;
        try {
            const ok = await this.enterPip();
            if (ok) BdApi.UI.showToast("Видео закреплено поверх окон", { type: "success" });
        } finally {
            this.pinBusy = false;
        }
    }

    makeSink() {
        if (this.sink?.isConnected) return this.sink;
        const sink = document.createElement("video");
        sink.dataset.wtSink = "1";
        sink.autoplay = true;
        sink.playsInline = true;
        sink.muted = false;
        sink.controls = false;
        sink.disablePictureInPicture = false;
        sink.setAttribute("playsinline", "");
        sink.style.cssText = "position:fixed;left:0;top:0;width:16px;height:16px;opacity:0;pointer-events:none;z-index:-1;";
        document.body.appendChild(sink);
        this.applyVolume(sink);
        this.sink = this.trackMedia(sink);
        return sink;
    }

    destroySink() {
        this.killMedia(this.sink);
        this.sink = null;
    }

    async enterPip() {
        const id = this.current?.info?.id;
        if (this.current?.info?.kind !== "youtube" || !id) {
            BdApi.UI.showToast("Pin только для YouTube", { type: "error" });
            return false;
        }
        try {
            const video = await this.ensureFilePlayer(id);
            video.disablePictureInPicture = false;
            if (video.paused) await video.play();
            if (document.pictureInPictureElement !== video) {
                await video.requestPictureInPicture();
            }
            this.syncPinChrome();
            if (this.isPinned()) {
                this.keepPlaying();
                return true;
            }
        } catch (error) {
            console.error("[WatchTogether] Pin video", error);
        }
        try {
            const video = this.playerVideo();
            if (video && video.readyState >= 2) {
                const sink = this.makeSink();
                if (this.savedMute === null) this.savedMute = video.muted;
                video.muted = true;
                sink.muted = false;
                sink.disablePictureInPicture = false;
                if (typeof video.captureStream === "function") sink.srcObject = video.captureStream();
                else if (typeof video.mozCaptureStream === "function") sink.srcObject = video.mozCaptureStream();
                if (sink.paused) await sink.play().catch(() => {});
                if (document.pictureInPictureElement !== sink) await sink.requestPictureInPicture();
                this.syncPinChrome();
                if (this.isPinned()) return true;
            }
        } catch (error) {
            console.error("[WatchTogether] Pin sink", error);
        }
        if (this.enterOsPin(id)) {
            this.syncPinChrome();
            return true;
        }
        BdApi.UI.showToast("Не удалось закрепить поверх окон", { type: "error" });
        this.syncPinChrome();
        return false;
    }

    enterOsPin(id) {
        const embed = `https://www.youtube.com/embed/${id}?autoplay=1&rel=0&modestbranding=1`;
        const BrowserWindow = this.browserWindow();
        if (BrowserWindow) {
            const win = new BrowserWindow({
                width: 480,
                height: 292,
                alwaysOnTop: true,
                frame: true,
                backgroundColor: "#111214",
                title: "Watch Together",
                webPreferences: { nodeIntegration: false, contextIsolation: true },
            });
            win.setAlwaysOnTop(true, "screen-saver");
            win.setMenuBarVisibility?.(false);
            win.setMenu?.(null);
            win.loadURL(embed);
            win.on("closed", () => {
                this.pinWin = null;
                if (this.closing || !this.theaterRoot()) {
                    this.killOrphans();
                    return;
                }
                this.unmuteTheater();
                this.keepPlaying();
                this.syncPinChrome();
            });
            this.pinWin = win;
            this.muteTheater();
            return true;
        }
        return false;
    }

    browserWindow() {
        try {
            const remote = require("@electron/remote");
            if (remote?.BrowserWindow) return remote.BrowserWindow;
        } catch (error) {
            // next
        }
        try {
            const electron = require("electron");
            if (electron.remote?.BrowserWindow) return electron.remote.BrowserWindow;
        } catch (error) {
            // next
        }
        return null;
    }

    muteTheater() {
        const iframe = this.theaterRoot()?.querySelector("iframe.wt-th-frame");
        if (iframe && !/[&?]mute=1/.test(iframe.src)) {
            iframe.dataset.wtSrc = iframe.src;
            iframe.src += (iframe.src.includes("?") ? "&" : "?") + "mute=1";
        }
        const video = this.playerVideo();
        if (video) {
            if (this.savedMute === null) this.savedMute = video.muted;
            video.muted = true;
        }
    }

    unmuteTheater() {
        if (this.closing || !this.theaterRoot() || !this.current) return;
        const iframe = this.theaterRoot()?.querySelector("iframe.wt-th-frame");
        if (iframe?.dataset.wtSrc) {
            iframe.src = iframe.dataset.wtSrc;
            delete iframe.dataset.wtSrc;
        }
        const video = this.playerVideo();
        if (video && this.savedMute !== null) video.muted = this.savedMute;
        this.savedMute = null;
    }

    closeOsPin(silent) {
        clearInterval(this.pinPoll);
        this.pinPoll = null;
        try { this.pinWin?.close?.(); } catch (error) { /* ignore */ }
        this.pinWin = null;
        try { this.pinPopup?.close?.(); } catch (error) { /* ignore */ }
        this.pinPopup = null;
        if (!silent && !this.closing) this.unmuteTheater();
    }

    isOurMedia(el) {
        if (!el) return false;
        if (el === this.sink || el === this.playerVideo()) return true;
        if (el.classList?.contains("wt-th-frame") || el.dataset?.wtSink) return true;
        return (this.media || []).includes(el);
    }

    async exitDocumentPip() {
        this.leavingPip = true;
        try {
            const pip = document.pictureInPictureElement;
            if (pip && this.isOurMedia(pip)) {
                await document.exitPictureInPicture();
            }
        } catch (error) {
            // already closed
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
    }

    async exitPip() {
        this.closeOsPin(this.closing);
        await this.exitDocumentPip();
        this.leavingPip = false;
        const video = this.playerVideo();
        if (video && this.savedMute !== null) video.muted = this.savedMute;
        this.savedMute = null;
        if (!this.closing && this.theaterRoot() && this.current) this.keepPlaying();
        this.syncPinChrome();
    }

    async ensureFilePlayer(id) {
        let video = this.playerVideo();
        if (video?.dataset.wtId === id && video.readyState >= 2 && !video.error) return video;
        const url = await this.resolveYoutubeFile(id);
        if (!url) throw new Error("no stream");
        try {
            return await this.mountVideo(id, url);
        } catch (error) {
            try {
                const proxied = await this.proxyUrl(url);
                return await this.mountVideo(id, proxied);
            } catch (proxyError) {
                this.mountIframe(id);
                throw proxyError;
            }
        }
    }

    async mountVideo(id, url) {
        const root = this.theaterRoot();
        const old = root?.querySelector(".wt-th-frame, .wt-th-poster");
        const video = document.createElement("video");
        video.className = "wt-th-frame";
        video.controls = this.session?.role !== "guest";
        video.autoplay = true;
        video.playsInline = true;
        video.disablePictureInPicture = false;
        video.referrerPolicy = "no-referrer";
        video.setAttribute("referrerpolicy", "no-referrer");
        video.dataset.wtId = id;
        video.volume = this.baseVolume;
        video.src = url;
        if (old?.tagName === "VIDEO") {
            try { old.pause(); old.muted = true; old.volume = 0; } catch (error) { /* ignore */ }
        }
        if (old?.tagName === "IFRAME") old.src = "about:blank";
        old?.replaceWith(video);
        this.trackMedia(video);
        try {
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("timeout")), 15000);
                video.onloadeddata = () => { clearTimeout(timer); resolve(); };
                video.onerror = () => { clearTimeout(timer); reject(new Error("video error")); };
            });
            if (this.closing || this.current?.info?.id !== id) {
                this.killMedia(video);
                throw new Error("stale player");
            }
            await video.play().catch(() => {});
            this.bindPlayer(video);
            return video;
        } catch (error) {
            if (this.closing || this.current?.info?.id !== id) this.killMedia(video);
            throw error;
        }
    }

    async proxyUrl(remoteUrl) {
        this.closeProxy();
        const http = require("http");
        this.proxyRemote = remoteUrl;
        await new Promise((resolve, reject) => {
            this.proxy = http.createServer((req, res) => this.pipeYoutube(req, res));
            this.proxy.on("error", reject);
            this.proxy.listen(0, "127.0.0.1", resolve);
        });
        return `http://127.0.0.1:${this.proxy.address().port}/watch.mp4`;
    }

    pipeYoutube(req, res) {
        try {
            const https = require("https");
            const parsed = new URL(this.proxyRemote);
            const headers = {
                "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
                Accept: "*/*",
            };
            if (req.headers.range) headers.Range = req.headers.range;
            const up = https.request(
                {
                    hostname: parsed.hostname,
                    path: parsed.pathname + parsed.search,
                    method: "GET",
                    headers,
                },
                (incoming) => {
                    res.writeHead(incoming.statusCode || 200, {
                        "Content-Type": incoming.headers["content-type"] || "video/mp4",
                        "Content-Length": incoming.headers["content-length"] || "",
                        "Accept-Ranges": incoming.headers["accept-ranges"] || "bytes",
                        "Content-Range": incoming.headers["content-range"] || "",
                    });
                    incoming.pipe(res);
                }
            );
            up.on("error", () => {
                try { res.end(); } catch (error) { /* ignore */ }
            });
            up.end();
        } catch (error) {
            res.statusCode = 502;
            res.end();
        }
    }

    closeProxy() {
        try { this.proxy?.close(); } catch (error) { /* ignore */ }
        this.proxy = null;
        this.proxyRemote = "";
    }

    async resolveYoutubeFile(id) {
        const fromPlayer = await this.playerFromInnertube(id);
        if (fromPlayer) return fromPlayer;
        const hosts = [
            `https://pipedapi.kavin.rocks/streams/${id}`,
            `https://pipedapi.reallyaweso.me/streams/${id}`,
            `https://inv.nadeko.net/api/v1/videos/${id}`,
            `https://invidious.nerdvpn.de/api/v1/videos/${id}`,
            `https://yt.artemislena.eu/api/v1/videos/${id}`,
        ];
        for (const url of hosts) {
            const data = await this.getJson(url);
            const file = (data?.formatStreams || []).find((item) => item.url)
                || (data?.videoStreams || []).find((item) => item.url && item.videoOnly === false)
                || (data?.videoStreams || []).find((item) => item.url);
            if (file?.url) return file.url;
        }
        return "";
    }

    async playerFromInnertube(id) {
        const clients = [
            {
                clientName: "ANDROID",
                clientVersion: "20.10.38",
                androidSdkVersion: 34,
                userAgent: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
                clientHeader: "3",
            },
            {
                clientName: "IOS",
                clientVersion: "20.10.4",
                userAgent: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X)",
                clientHeader: "5",
            },
            {
                clientName: "ANDROID",
                clientVersion: "19.17.34",
                androidSdkVersion: 30,
                userAgent: "com.google.android.youtube/19.17.34 (Linux; U; Android 13) gzip",
                clientHeader: "3",
            },
        ];
        for (const client of clients) {
            const payload = JSON.stringify({
                context: {
                    client: {
                        clientName: client.clientName,
                        clientVersion: client.clientVersion,
                        androidSdkVersion: client.androidSdkVersion,
                        hl: "en",
                        gl: "US",
                    },
                },
                videoId: id,
                contentCheckOk: true,
                racyCheckOk: true,
            });
            const data = await this.postJson(
                "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                payload,
                {
                    "User-Agent": client.userAgent,
                    "X-YouTube-Client-Name": client.clientHeader,
                    "X-YouTube-Client-Version": client.clientVersion,
                    Origin: "https://www.youtube.com",
                }
            );
            const formats = [
                ...(data?.streamingData?.formats || []),
                ...(data?.streamingData?.adaptiveFormats || []),
            ];
            const muxed = formats.find((item) => item.url && /video\/mp4/.test(item.mimeType || "") && item.audioQuality)
                || formats.find((item) => item.url && item.audioQuality)
                || formats.find((item) => item.url);
            if (muxed?.url) return muxed.url;
        }
        return "";
    }

    keepPlaying() {
        if (this.closing || this.leavingPip || !this.theaterRoot() || !this.current) return;
        this.clearKeepTimers();
        const video = this.playerVideo();
        if (video) {
            if (this.savedMute !== null) {
                video.muted = this.savedMute;
                this.savedMute = null;
            }
            const play = () => {
                if (this.closing || this.leavingPip || !video.isConnected || !this.theaterRoot()) return;
                video.play().catch(() => {});
            };
            play();
            this.keepTimers.push(setTimeout(play, 40), setTimeout(play, 200));
        }
        this.ytCommand("playVideo");
        if (this.sink && this.sink !== document.pictureInPictureElement) {
            this.sink.play().catch(() => {});
        }
    }

    clearKeepTimers() {
        for (const timer of this.keepTimers || []) clearTimeout(timer);
        this.keepTimers = [];
    }

    trackMedia(el) {
        if (!el) return el;
        if (!this.media) this.media = [];
        if (!this.media.includes(el)) this.media.push(el);
        return el;
    }

    allMedia() {
        const set = new Set(this.media || []);
        const video = this.playerVideo();
        if (video) set.add(video);
        if (this.sink) set.add(this.sink);
        document.querySelectorAll("video.wt-th-frame, video[data-wt-sink]").forEach((el) => set.add(el));
        const pip = document.pictureInPictureElement;
        if (pip && pip.tagName === "VIDEO" && this.isOurMedia(pip)) set.add(pip);
        return [...set];
    }

    killMedia(el) {
        if (!el) return;
        try { el.pause(); } catch (error) { /* ignore */ }
        try { el.autoplay = false; } catch (error) { /* ignore */ }
        try { el.muted = true; } catch (error) { /* ignore */ }
        try { el.volume = 0; } catch (error) { /* ignore */ }
        try { el.srcObject = null; } catch (error) { /* ignore */ }
        try {
            el.removeAttribute("src");
            el.src = "";
        } catch (error) { /* ignore */ }
        try { el.load(); } catch (error) { /* ignore */ }
        try { el.remove(); } catch (error) { /* ignore */ }
        if (this.media) this.media = this.media.filter((item) => item !== el);
    }

    killOrphans() {
        for (const el of this.allMedia()) this.killMedia(el);
        this.media = [];
        this.sink = null;
        document.querySelectorAll("iframe.wt-th-frame, iframe#wt-yt-frame").forEach((iframe) => {
            try { iframe.src = "about:blank"; } catch (error) { /* ignore */ }
            iframe.remove();
        });
    }

    reapIfClosed() {
        if (this.closing) return;
        if (this.theaterRoot() && this.current) return;
        const leftover = this.sink
            || (this.media || []).some((el) => el && (el.isConnected || !el.paused))
            || document.querySelector("video.wt-th-frame, video[data-wt-sink], iframe.wt-th-frame")
            || this.isOurMedia(document.pictureInPictureElement)
            || (this.pinWin && !this.pinWin.isDestroyed?.());
        if (!leftover) return;
        this.stopPlayback();
    }

    async stopPlayback() {
        if (this.stopLock) return this.stopLock;
        this.closing = true;
        this.stopLock = this.haltPlayback();
        try {
            await this.stopLock;
        } finally {
            this.stopLock = null;
        }
    }

    async haltPlayback() {
        this.closing = true;
        this.clearKeepTimers();
        this.ytCommand("setVolume", [0]);
        this.ytCommand("mute");
        this.ytCommand("pauseVideo");
        this.ytCommand("stopVideo");
        for (const el of this.allMedia()) {
            try {
                el.pause();
                el.autoplay = false;
                el.muted = true;
                el.volume = 0;
            } catch (error) { /* ignore */ }
        }
        await this.exitDocumentPip();
        this.closeOsPin(true);
        const iframe = this.playerIframe();
        if (iframe) {
            try { iframe.src = "about:blank"; } catch (error) { /* ignore */ }
        }
        this.killOrphans();
        this.destroySink();
        this.closeProxy();
        this.savedMute = null;
        this.yt = { time: 0, paused: true, ready: false, duration: 0 };
    }

    async addFromInput(playNow) {
        const input = this.theaterRoot()?.querySelector("[data-wt-add]");
        const raw = String(input?.value || "").trim();
        if (!raw) {
            BdApi.UI.showToast("Вставь ссылку YouTube или YummyAnime", { type: "info" });
            return;
        }
        const info = this.parseLink(raw);
        if (!info) {
            BdApi.UI.showToast("Нужна ссылка YouTube или YummyAnime", { type: "error" });
            return;
        }
        const meta = await this.loadMeta(info);
        this.queue.push({ info, meta });
        if (input) input.value = "";
        this.paintQueue();
        if (playNow) await this.switchMedia(info, true);
        else BdApi.UI.showToast("Добавлено в очередь", { type: "success" });
    }

    paintQueue() {
        const list = this.theaterRoot()?.querySelector(".wt-th-list");
        if (!list) return;
        const current = this.current?.info?.key;
        list.innerHTML = this.queue.map((item, index) => `
            <div class="wt-th-item${item.info.key === current ? " on" : ""}" data-wt-play="${index}">
                ${item.meta?.poster ? `<img src="${this.escAttr(item.meta.poster)}" alt="">` : "<img alt=''>"}
                <span>${this.esc(item.meta?.title || item.info.url)}</span>
                <button type="button" class="wt-th-drop" data-wt-act="drop" data-wt-drop="${index}" title="Убрать">×</button>
            </div>
        `).join("");
    }

    dropFromQueue(index) {
        if (!Number.isInteger(index) || !this.queue[index]) return;
        const item = this.queue[index];
        const current = item.info.key === this.current?.info?.key;
        const finish = () => {
            this.queue.splice(index, 1);
            if (current) {
                const next = this.queue[index] || this.queue[index - 1] || this.queue[0];
                if (next) this.switchMedia(next.info, true);
                else this.forceCloseTheater();
            }
            this.paintQueue();
        };
        if (current && this.hasFriendWatching()) {
            this.confirmClose("Убрать этот трек? Друг сейчас смотрит вместе.", finish);
            return;
        }
        finish();
    }

    confirmClose(text, onYes) {
        if (BdApi.UI?.showConfirmationModal) {
            BdApi.UI.showConfirmationModal("Закрыть просмотр?", text, {
                confirmText: "Закрыть",
                cancelText: "Отмена",
                danger: true,
                onConfirm: onYes,
            });
            return;
        }
        if (window.confirm(text)) onYes();
    }

    checkEnded() {
        if (this.closing || this.session?.role !== "host") return;
        const video = this.playerVideo();
        if (video && (video.ended || (video.duration > 1 && video.currentTime >= video.duration - 0.35))) {
            this.playNext();
            return;
        }
        if (this.yt.duration > 1 && this.yt.time >= this.yt.duration - 0.4 && !this.yt.paused) {
            this.playNext();
        }
    }

    playNext() {
        if (this.closing || this.session?.role === "guest") return;
        if (Date.now() - this.lastAdvance < 2000) return;
        const key = this.current?.info?.key;
        const index = this.queue.findIndex((item) => item.info.key === key);
        const next = index >= 0 ? this.queue[index + 1] : null;
        if (!next) {
            BdApi.UI.showToast("Очередь закончилась", { type: "info" });
            return;
        }
        this.lastAdvance = Date.now();
        this.yt = { time: 0, paused: false, ready: false, duration: 0 };
        this.switchMedia(next.info, true);
        BdApi.UI.showToast("Дальше по очереди", { type: "info" });
    }

    enqueueNextAnime(info) {
        if (info?.kind !== "anime") return;
        let url = String(info.url || "");
        let match = url.match(/([?&]episode=)(\d+)/i);
        if (!match) {
            const episode = String(info.episode || "1");
            url += (url.includes("?") ? "&" : "?") + "episode=" + episode;
            match = url.match(/([?&]episode=)(\d+)/i);
        }
        if (!match) return;
        const nextUrl = url.replace(match[0], `${match[1]}${Number(match[2]) + 1}`);
        const next = this.parseLink(nextUrl);
        if (!next || this.queue.some((item) => item.info.key === next.key)) return;
        this.loadMeta(next).then((meta) => {
            if (this.queue.some((item) => item.info.key === next.key)) return;
            this.queue.push({ info: next, meta });
            this.paintQueue();
        }).catch(() => {});
    }

    async switchMedia(info, asHost) {
        this.ytCommand("setVolume", [0]);
        this.ytCommand("stopVideo");
        const oldVideo = this.playerVideo();
        if (oldVideo) {
            try { oldVideo.pause(); oldVideo.muted = true; oldVideo.volume = 0; } catch (error) { /* ignore */ }
        }
        const oldIframe = this.playerIframe();
        if (oldIframe) oldIframe.src = "about:blank";
        const meta = await this.loadMeta(info);
        if (!this.queue.some((item) => item.info.key === info.key)) this.queue.push({ info, meta });
        this.current = { info, meta };
        if (this.session) {
            this.session.kind = info.kind === "anime" ? "ya" : "yt";
            this.session.videoId = this.sessionMedia(info);
            this.session.title = meta.title || (info.kind === "anime" ? "Аниме" : "YouTube");
            this.session.time = 0;
            this.session.paused = false;
            this.session.at = Date.now();
            if (asHost) {
                this.syncSeq += 1;
                this.session.seq = this.syncSeq;
            }
        }
        const title = this.theaterRoot()?.querySelector(".wt-th-title");
        if (title) title.textContent = meta.title || "Watch Together";
        if (info.kind === "anime") {
            await this.mountAnime(info, meta);
            this.enqueueNextAnime(this.current?.info || info);
        } else {
            this.mountIframe(info.id);
            if (this.session?.role !== "guest") this.upgradeToFilePlayer(info.id, true);
        }
        this.paintQueue();
        if (asHost && this.invited) this.publish(true);
        this.scheduleScan();
    }

    closeTheater() {
        this.saveWindow();
        if (this.hasFriendWatching()) {
            this.confirmClose("Друг сейчас смотрит вместе. Закрыть сессию?", () => { this.forceCloseTheater(); });
            return;
        }
        this.forceCloseTheater();
    }

    async forceCloseTheater() {
        if (this.tearingDown) return this.tearingDown;
        this.tearingDown = this.runForceClose();
        try {
            await this.tearingDown;
        } finally {
            this.tearingDown = null;
        }
    }

    async runForceClose() {
        this.saveWindow();
        try {
            const session = this.session;
            if (session?.role === "guest") this.signalLeave();
            if (session?.role === "host") {
                session.ended = true;
                session.paused = true;
                session.at = Date.now();
                if (!session.messageId) this.scan();
                for (const card of document.querySelectorAll(`.wt-invite[data-wt-sid="${session.id}"]`)) {
                    this.rememberInvite(card, session);
                    card.classList.add("ended");
                    this.refreshInvite(card, session);
                }
                if (session.messageId) {
                    try { await this.publish(true); } catch (error) { /* ignore */ }
                }
            }
            this.session = null;
            clearInterval(this.syncTimer);
            clearInterval(this.guestKick);
            this.guestKick = null;
            this.lastApplySeq = -1;
            this.unbindWindow();
            this.current = null;
            this.invited = false;
            this.queue = [];
            this.viewers = new Set();
            try {
                await this.stopPlayback();
            } catch (error) {
                this.closeOsPin(true);
                this.killOrphans();
            }
            this.theaterRoot()?.remove();
            this.killOrphans();
            this.leavingPip = false;
        } finally {
            this.closing = false;
        }
    }

    openUrl(url) {
        try {
            const electron = require("electron");
            const shell = electron.shell || electron.remote?.shell;
            if (shell?.openExternal) {
                shell.openExternal(url);
                return;
            }
        } catch (error) {
            // browser fallback
        }
        window.open(url, "_blank", "noopener");
    }

    copy(text) {
        try {
            DiscordNative?.clipboard?.copy(text);
            return;
        } catch (error) {
            // next
        }
        navigator.clipboard?.writeText(text).catch(() => {});
    }

    async getJson(url) {
        const raw = await this.getText(url);
        try { return JSON.parse(raw); } catch (error) { return null; }
    }

    async getText(url) {
        const fromNode = await this.httpsText(url);
        if (typeof fromNode === "string") return fromNode;
        if (!BdApi.Net?.fetch) return "";
        const response = await BdApi.Net.fetch(url, { headers: { Accept: "text/html,application/json" } });
        return await response.text();
    }

    async postJson(url, body, extraHeaders = {}) {
        const fromNode = await this.httpsText(url, "POST", body, extraHeaders);
        if (typeof fromNode === "string") {
            try { return JSON.parse(fromNode); } catch (error) { return null; }
        }
        if (!BdApi.Net?.fetch) return null;
        const response = await BdApi.Net.fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...extraHeaders },
            body,
        });
        try { return await response.json(); } catch (error) { return null; }
    }

    httpsText(url, method = "GET", body = null, extraHeaders = {}) {
        return new Promise((resolve) => {
            try {
                const https = require("https");
                const parsed = new URL(url);
                const headers = {
                    "User-Agent": extraHeaders["User-Agent"] || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                    Accept: "application/json,text/html",
                    ...extraHeaders,
                };
                if (body) {
                    headers["Content-Type"] = headers["Content-Type"] || "application/json";
                    headers["Content-Length"] = Buffer.byteLength(body);
                }
                const req = https.request(
                    {
                        hostname: parsed.hostname,
                        port: 443,
                        path: parsed.pathname + parsed.search,
                        method,
                        headers,
                        timeout: 15000,
                    },
                    (res) => {
                        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                            this.httpsText(new URL(res.headers.location, url).href, method, body, extraHeaders).then(resolve);
                            return;
                        }
                        let raw = "";
                        res.setEncoding("utf8");
                        res.on("data", (chunk) => (raw += chunk));
                        res.on("end", () => resolve(raw));
                    }
                );
                req.on("error", () => resolve(undefined));
                req.on("timeout", () => {
                    req.destroy();
                    resolve(undefined);
                });
                if (body) req.write(body);
                req.end();
            } catch (error) {
                resolve(undefined);
            }
        });
    }

    esc(text) {
        return String(text || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    escAttr(text) {
        return this.esc(text).replace(/"/g, "&quot;");
    }
};
