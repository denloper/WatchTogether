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
