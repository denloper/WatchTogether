"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

global.BdApi = {
    Data: { load: () => ({}) },
    DOM: { addStyle() {}, removeStyle() {} },
    UI: { showToast() {}, showConfirmationModal() {} },
    Net: {},
    Webpack: {},
    Plugins: { folder: ".", reload() {} },
};

const Plugin = require("./WatchTogether.plugin.js");
const plugin = new Plugin();
const source = fs.readFileSync(path.join(__dirname, "WatchTogether.plugin.js"), "utf8");

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

test("parseLink understands yummyani catalog URLs", () => {
    const a = plugin.parseLink("https://old.yummyani.me/catalog/item/plamennaya-brigada-pozharnyh");
    assert.equal(a.kind, "anime");
    assert.equal(a.episode, "");
    assert.ok(a.key.includes(":ep1"));
    const b = plugin.parseLink("https://yummyani.me/catalog/item/provozhayushchaya-posledniy-put-friren?episode=3");
    assert.equal(b.kind, "anime");
    assert.equal(b.episode, "3");
    assert.ok(b.key.endsWith(":ep3"));
    const c = plugin.parseLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.equal(c.kind, "youtube");
    assert.equal(plugin.parseLink("https://example.com/catalog/item/foo"), null);
});

test("animePageId reads meta tag", () => {
    const html = '<meta id="page_id" name="page_id" content="1084"><meta id="page_type" name="page_type" content="anime">';
    assert.equal(plugin.animePageId(html), "1084");
    assert.equal(plugin.animePageId("<div></div>"), "");
});

test("pickAnimeVideo prefers Kodik and AniLibria for the requested episode", () => {
    const videos = [
        { number: "1", data: { player: "Плеер CVH", dubbing: "Озвучка AniLibria" }, iframe_url: "//ru.yummyani.me/iframeCVH.html?episode=1" },
        { number: "1", data: { player: "Плеер Kodik", dubbing: "Озвучка AniLibria" }, iframe_url: "//kodikplayer.com/season/1/hash/720p?episode=1" },
        { number: "2", data: { player: "Плеер Kodik", dubbing: "Озвучка AniLibria" }, iframe_url: "//kodikplayer.com/season/1/hash/720p?episode=2" },
    ];
    const picked = plugin.pickAnimeVideo(videos, "1");
    assert.ok(picked.iframe.includes("kodikplayer.com"));
    assert.equal(picked.number, "1");
    const ep2 = plugin.pickAnimeVideo(videos, "2");
    assert.ok(ep2.iframe.includes("episode=2"));
});

test("plugin no longer opens the anime site in a browser", () => {
    assert.equal(source.includes('data-wt-act="open-anime"'), false);
    assert.equal(/async mountAnime\([\s\S]*?this\.openUrl\(/.test(source), false);
    assert.equal(source.includes("mountAnimeIframe"), true);
    assert.equal(source.includes("kodik_player_api"), true);
});

test("watch button click is not cancelled by pointerdown", () => {
    assert.equal(source.includes('addEventListener("pointerdown"'), false);
    let prevented = false;
    const btn = {
        getAttribute: (name) => (name === "data-wt-act" ? "watch" : ""),
        closest: () => ({ dataset: { wtKey: "ya:x:ep1", wtUrl: "https://old.yummyani.me/catalog/item/x" }, querySelectorAll: () => [] }),
        disabled: false,
        classList: { contains: () => false },
        nodeType: 1,
    };
    plugin.startSession = () => {
        throw new Error("should not start on pointerdown");
    };
    plugin.handleDocAct({
        type: "pointerdown",
        button: 0,
        target: btn,
        preventDefault: () => { prevented = true; },
        stopPropagation() {},
        stopImmediatePropagation() {},
        composedPath: () => [btn],
    });
    assert.equal(prevented, false);
});

test("guest YouTube overlay click starts playback", () => {
    assert.equal(source.includes("Нажми, чтобы начать просмотр"), true);
    assert.equal(source.includes("guestStartPlayback"), true);
    assert.equal(source.includes("enablejsapi=1"), true);
    const commands = [];
    let mounted = "";
    const prev = {
        unlock: plugin.unlockPlayback,
        mount: plugin.mountIframe,
        video: plugin.playerVideo,
        yt: plugin.ytCommand,
        listen: plugin.ytListen,
        show: plugin.showGuestTap,
        hide: plugin.hideGuestTap,
        expected: plugin.expectedTime,
    };
    plugin.session = { role: "guest", kind: "yt", videoId: "dQw4w9WgXcQ", paused: false, time: 12, at: Date.now() };
    plugin.current = { info: { kind: "youtube", id: "dQw4w9WgXcQ" } };
    plugin.unlockPlayback = () => {};
    plugin.mountIframe = (id, options) => { mounted = `${id}:${options?.gesture ? 1 : 0}`; };
    plugin.playerVideo = () => null;
    plugin.ytCommand = (func) => { commands.push(func); };
    plugin.ytListen = () => {};
    plugin.showGuestTap = () => {};
    plugin.hideGuestTap = () => {};
    const ok = plugin.guestStartPlayback();
    plugin.unlockPlayback = prev.unlock;
    plugin.mountIframe = prev.mount;
    plugin.playerVideo = prev.video;
    plugin.ytCommand = prev.yt;
    plugin.ytListen = prev.listen;
    plugin.showGuestTap = prev.show;
    plugin.hideGuestTap = prev.hide;
    plugin.expectedTime = prev.expected;
    assert.equal(ok, true);
    assert.equal(plugin.ytUnlocked, true);
    assert.equal(mounted, "dQw4w9WgXcQ:1");
    assert.ok(commands.includes("playVideo"));
    assert.ok(commands.includes("mute"));
    assert.ok(commands.indexOf("mute") < commands.indexOf("playVideo"));
});

test("guest follows host play even if YouTube API is not ready", () => {
    const commands = [];
    const prev = {
        video: plugin.playerVideo,
        listen: plugin.ytListen,
        show: plugin.showGuestTap,
        hide: plugin.hideGuestTap,
        yt: plugin.ytCommand,
    };
    plugin.session = { role: "guest", kind: "yt", videoId: "dQw4w9WgXcQ", paused: true, time: 10, at: Date.now(), seq: 1 };
    plugin.lastApplySeq = -1;
    plugin.yt = { time: 10, paused: true, ready: false };
    plugin.ytUnlocked = false;
    plugin.applying = false;
    plugin.playerVideo = () => null;
    plugin.ytListen = () => {};
    plugin.showGuestTap = () => {};
    plugin.hideGuestTap = () => {};
    plugin.ytCommand = (func) => { commands.push(func); };
    plugin.applySession({ paused: false, time: 22, at: Date.now(), seq: 4 });
    plugin.playerVideo = prev.video;
    plugin.ytListen = prev.listen;
    plugin.showGuestTap = prev.show;
    plugin.hideGuestTap = prev.hide;
    plugin.ytCommand = prev.yt;
    assert.ok(commands.includes("playVideo"));
    assert.ok(commands.includes("seekTo"));
    assert.ok(commands.includes("mute"));
    assert.ok(commands.indexOf("mute") < commands.indexOf("playVideo"));
    assert.equal(commands.includes("unMute"), false);
});

test("join ping does not post youtube urls into chat", () => {
    assert.equal(source.includes("wtj|${this.session.id}|${uid}|${encodeURIComponent"), false);
    const prev = {
        discord: plugin.discord,
        react: plugin.reactOnInvite,
        refresh: plugin.refreshLocalInvites,
    };
    plugin.session = { role: "guest", id: "abc" };
    let sent = false;
    plugin.discord = () => ({ user: { id: "1" }, messages: { sendMessage: async () => { sent = true; } } });
    plugin.reactOnInvite = () => {};
    plugin.refreshLocalInvites = () => {};
    plugin.pingJoin();
    plugin.discord = prev.discord;
    plugin.reactOnInvite = prev.react;
    plugin.refreshLocalInvites = prev.refresh;
    assert.equal(sent, false);
});

test("host and guest both mount anime iframe from resolved player URL", async () => {
    const playerUrl = "https://kodikplayer.com/season/1/hash/720p?episode=1";
    const info = {
        kind: "anime",
        key: "ya:https://old.yummyani.me/catalog/item/x:ep1",
        url: "https://old.yummyani.me/catalog/item/x",
    };
    const old = { replaceWith() {}, classList: { contains: () => false } };
    const prev = {
        theater: plugin.theaterRoot,
        mount: plugin.mountAnimeIframe,
        resolve: plugin.resolveAnimePlayer,
        publish: plugin.publish,
        document: global.document,
    };
    global.document = {
        createElement: () => ({ style: {}, className: "", textContent: "", replaceWith() {} }),
        querySelectorAll: () => [],
        querySelector: () => null,
        getElementById: () => null,
    };
    plugin.theaterRoot = () => ({ querySelector: () => old });
    plugin.publish = () => {};
    let mounted = "";
    plugin.mountAnimeIframe = (src) => { mounted = src; };
    plugin.closing = false;
    plugin.current = { info: { ...info } };
    plugin.session = { role: "host", kind: "ya", playerUrl: "" };
    plugin.resolveAnimePlayer = async () => ({ playerUrl, episode: "1", pageId: "1" });
    const hostOk = await plugin.mountAnime(info, {});
    assert.equal(hostOk, true);
    assert.equal(mounted, playerUrl);
    assert.equal(plugin.session.playerUrl, playerUrl);

    mounted = "";
    plugin.session = { role: "guest", kind: "ya", playerUrl };
    plugin.current = { info: { ...info, playerUrl } };
    plugin.resolveAnimePlayer = async () => { throw new Error("guest should use published player URL"); };
    const guestOk = await plugin.mountAnime({ ...info, playerUrl }, {});
    plugin.theaterRoot = prev.theater;
    plugin.mountAnimeIframe = prev.mount;
    plugin.resolveAnimePlayer = prev.resolve;
    plugin.publish = prev.publish;
    global.document = prev.document;
    assert.equal(guestOk, true);
    assert.equal(mounted, playerUrl);
});

test("guest card shows the current user in observers", () => {
    const prev = plugin.discord;
    plugin.viewers = new Set();
    plugin.viewerMeta = new Map();
    plugin.session = { id: "abc", role: "guest", hostId: "1", viewerIds: [] };
    plugin.discord = () => ({ user: { id: "42" } });
    const html = plugin.watchersHtml({ id: "abc", viewerIds: [] });
    plugin.discord = prev;
    assert.ok(html.includes("wt-invite-watcher"));
    assert.equal(html.includes("Пока никто не присоединился"), false);
});

test("observers list fills when a guest joins", () => {
    plugin.viewers = new Set();
    plugin.viewerMeta = new Map();
    plugin.session = { id: "abc", role: "host", hostId: "1", messageId: "m1", viewerIds: [] };
    plugin.publish = () => {};
    plugin.refreshLocalInvites = () => {};
    plugin.addViewer("42");
    assert.deepEqual(plugin.viewerIds(plugin.session), ["42"]);
    const html = plugin.watchersHtml(plugin.session);
    assert.ok(html.includes("wt-invite-watcher"));
    assert.equal(html.includes("Пока никто не присоединился"), false);

    plugin.ingestReaction({ messageId: "m1", userId: "99", emoji: { name: "👀" } }, true);
    assert.ok(plugin.viewers.has("99"));

    const parsed = plugin.parseSessionText("Смотрим вместе\n`wt1|abc|yt|dQw4w9WgXcQ|1.00|0|1|1|2|0|42,99|`");
    assert.deepEqual(parsed.viewerIds, ["42", "99"]);
    const ping = plugin.parseJoinPing("wtj|abc|42|https%3A%2F%2Fkodikplayer.com%2Fx");
    assert.equal(ping.userId, "42");
    assert.equal(ping.playerUrl, "https://kodikplayer.com/x");
});

test("youtube stays on iframe and pin does not use localhost pip", () => {
    assert.equal(/openTheater[\s\S]{0,2500}upgradeToFilePlayer/.test(source), false);
    assert.equal(/switchMedia[\s\S]{0,1800}upgradeToFilePlayer/.test(source), false);
    assert.equal(source.includes("requestPictureInPicture"), false);
    assert.ok(source.includes("youtube.com/embed/"));
    assert.ok(source.includes("enterOsPin"));
});

test("theater does not restore over the server list", () => {
    const root = { style: {}, querySelector: () => null, classList: { toggle() {} } };
    const prevLoad = BdApi.Data.load;
    const prevWindow = global.window;
    const prevDoc = global.document;
    global.window = { innerWidth: 1920, innerHeight: 1080 };
    global.document = { getElementById: () => null };
    BdApi.Data.load = () => ({ x: 0, y: 0, width: 420 });
    plugin.applyWindow(root);
    BdApi.Data.load = prevLoad;
    global.window = prevWindow;
    global.document = prevDoc;
    assert.equal(root.style.right, "16px");
    assert.equal(root.style.left, "auto");
});

test("live: resolve Kodik iframe for fire brigade anime", async () => {
    const info = plugin.parseLink("https://old.yummyani.me/catalog/item/plamennaya-brigada-pozharnyh");
    const resolved = await plugin.resolveAnimePlayer(info);
    assert.ok(resolved.pageId, "page_id");
    assert.equal(resolved.episode, "1");
    assert.ok(resolved.playerUrl, "player url");
    assert.match(resolved.playerUrl, /^https:\/\//);
    assert.match(resolved.playerUrl, /kodikplayer\.com|kodik\.info|aksor\.tv|alloha/i);
});

async function run() {
    let failed = 0;
    for (const item of tests) {
        try {
            await item.fn();
            console.log("ok  ", item.name);
        } catch (error) {
            failed += 1;
            console.error("fail", item.name);
            console.error("    ", error && error.stack ? error.stack.split("\n").slice(0, 4).join("\n     ") : error);
        }
    }
    console.log(failed ? `\n${failed} failed` : `\n${tests.length} passed`);
    process.exit(failed ? 1 : 0);
}

run();
