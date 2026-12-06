/* memapi.js —— 单独的「记忆总结」接口 + 总结不缩水
 *
 * ① 在「设置」里可以随时切换：记忆总结用【聊天接口】（默认，和原来一样）还是【单独的记忆总结接口】。
 *    单独接口的地址 / Key / 模型，留空的项 = 同聊天接口。聊天本身永远走主接口，只有「整理记忆」走这里。
 *    整理记忆 = 近期记忆册、长期记忆、记忆账本、剧场前情提要。
 * ② 「总结不缩水」（默认开）：
 *    · 整理时读得更完整（每句话不再截到 160 字，一段聊天的上限从 3600 字放宽到 16000 字）
 *    · 记忆条目的字数上限放宽（近期记忆 140→400 字、长期记忆 900→1800 字、账本每条 90→200 字）
 *    · 接口因为长度把输出截断了，自动接着写完，不会断在半句
 *    · 失败自动重试（最多 3 次；Key 不对这类重试没用的错误除外），不会因为偶尔抖一下就漏掉一轮整理
 *    · 给整理助手加一条「逐段读完、不漏项」的要求
 *    代价：每次整理会多花一些 token。关掉就回到原来的精简写法。
 * 对外：window.memCompletion(messages, temperature)、memReady()、memCfg()、mq(精简值, 完整值)。 */
(function () {
    'use strict';
    var $ = function (i) { return document.getElementById(i); };
    function g(k, d) { try { var v = store.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
    function s(k, v) { try { store.setItem(k, v); } catch (e) { } }
    function toast(m, ms) { try { uiAlert(m, ms || 2600); } catch (e) { try { alert(m); } catch (e2) { } } }

    function cfg() {
        var sep = g('memApiMode', 'main') === 'sep', full = g('memFull', '1') !== '0';
        var url = API_URL, key = API_KEY, model = API_MODEL;
        if (sep) {
            var u = normalizeChatUrl(String(g('memApiUrl', '')).trim()); if (!u.error && u.url) url = u.url;
            var k = cleanApiKey(String(g('memApiKey', '')).trim()).key; if (k) key = k;
            var m = String(g('memApiModel', '')).trim(); if (m) model = m;
        }
        return { sep: sep, full: full, url: url, key: key, model: model };
    }
    window.memCfg = cfg;
    window.memReady = function () { try { return !!cfg().key; } catch (e) { return !!API_KEY; } };
    window.mq = function (lean, full) { try { return cfg().full ? full : lean; } catch (e) { return lean; } };

    var RULE = '\n\n【完整性要求】先把上面的全部内容从头读到尾再整理，不要只看开头或结尾；约定、承诺、日期、称呼变化、我透露的个人信息与喜好、情绪转折、双方说过的重要的话，一条都不要漏；不确定的地方照原话记，不要编造、不要凭印象补。';
    var AUTH = /401|403|unauthor|invalid.{0,12}key|incorrect api key|密钥|API Key|Key 里/i;
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

    async function once(c, messages, temperature, maxTok) {
        var body = { model: c.model, messages: messages, stream: false };
        if (temperature != null) body.temperature = temperature;
        if (maxTok) body.max_tokens = maxTok;
        var r = await apiFetch(c.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.key }, body: JSON.stringify(body) });
        if (!r.ok) throw await apiFail(r);
        var j = await apiJson(r), ch = j.choices[0];
        var t = String(ch.message.content == null ? '' : ch.message.content).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
        return { text: t, cut: ch.finish_reason === 'length' };
    }

    async function memCompletion(messages, temperature) {
        var c = cfg();
        if (!c.key) throw new Error(c.sep ? '请先填记忆总结接口的 Key（或留空 = 同聊天 Key，但聊天 Key 也是空的）' : '请先填入API Key');
        var msgs = messages.map(function (m) { return { role: m.role, content: m.content }; });
        if (c.full) { for (var i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { msgs[i].content = String(msgs[i].content) + RULE; break; } }
        var tries = c.full ? 3 : 1, last;
        for (var a = 0; a < tries; a++) {
            try {
                var r = await once(c, msgs, temperature, c.full ? 4000 : 0), text = r.text;
                for (var k = 0; c.full && r.cut && k < 2; k++) {    // 被长度截断：接着写，不让记忆断在半句
                    r = await once(c, msgs.concat([{ role: 'assistant', content: text }, { role: 'user', content: '你的上一段输出因为长度被截断了。请从断掉的地方原样接着写完，不要重复已经写过的内容，不要加任何解释。' }]), temperature, 4000);
                    text += r.text;
                }
                if (!String(text).trim()) throw new Error('接口返回了空内容');
                return text;
            } catch (e) {
                last = e;
                if (AUTH.test(String(e && e.message))) break;
                if (a < tries - 1) await sleep(1500 * (a + 1));
            }
        }
        throw last;
    }
    window.memCompletion = memCompletion;

    // ---------- 设置面板 ----------
    function stat() {
        var el = $('memApiStat'); if (!el) return; var c = cfg();
        el.textContent = '现在：' + (c.sep ? '单独接口 · ' + c.model : '和聊天用同一个接口 · ' + c.model) + ' ｜ 完整模式：' + (c.full ? '开' : '关');
    }
    function inject() {
        try {
            if ($('memApiBox')) return; var anchor = $('visionSep'); if (!anchor) return;
            var box = document.createElement('div'); box.id = 'memApiBox';
            box.innerHTML = '<div class="cell-item"><span>记忆总结用哪个接口</span><select id="memApiMode" class="input-text" style="width:auto;margin:0"><option value="main">和聊天用同一个</option><option value="sep">用单独的记忆总结接口</option></select></div>'
                + '<div id="memApiSep" style="display:none">'
                + '<div class="cell-item"><span>总结接口地址</span><input id="memApiUrl" class="input-text" style="width:58%;margin:0" placeholder="留空=同聊天接口"></div>'
                + '<div class="cell-item"><span>总结 Key</span><input id="memApiKey" type="password" class="input-text" style="width:58%;margin:0" placeholder="留空=同聊天 Key"></div>'
                + '<div class="cell-item"><span>总结模型</span><input id="memApiModel" class="input-text" style="width:58%;margin:0" placeholder="留空=同聊天模型"></div>'
                + '<p class="hint-line">只有「整理记忆」走这里（近期记忆册、长期记忆、记忆账本、剧场前情提要）；聊天本身还是用上面的聊天接口。适合拿一个便宜、上下文长、不容易漏事的模型专门做总结。</p></div>'
                + '<div class="cell-item"><span>总结不缩水（完整模式）</span><input type="checkbox" id="memFull" class="ios-switch"></div>'
                + '<p class="hint-line">开着：整理时读完整段聊天、不再把每句话截短，记忆条目的字数上限放宽，输出被截断会自动接着写，失败自动重试，并要求助手「逐段读完、不漏项」。代价是每次整理多花一点 token。关掉就回到原来的精简写法。</p>'
                + '<div class="cell-item"><span id="memApiStat" style="font-size:12px;color:var(--text-sub)"></span><button id="memApiTest" class="btn-small" type="button">测试</button></div>';
            anchor.parentNode.insertBefore(box, anchor.nextSibling);
            var mode = $('memApiMode'), sepBox = $('memApiSep');
            function paint() { sepBox.style.display = mode.value === 'sep' ? '' : 'none'; stat(); }
            mode.value = g('memApiMode', 'main'); mode.onchange = function () { s('memApiMode', mode.value); paint(); };
            ['memApiUrl', 'memApiKey', 'memApiModel'].forEach(function (k) {
                var el = $(k); el.value = g(k, ''); el.onchange = function () { s(k, el.value.trim()); stat(); };
            });
            var fl = $('memFull'); fl.checked = g('memFull', '1') !== '0'; fl.onchange = function () { s('memFull', fl.checked ? '1' : '0'); stat(); };
            $('memApiTest').onclick = async function () {
                var b = $('memApiTest'); if (b.disabled) return; b.disabled = true; var t0 = Date.now(), c = cfg();
                try {
                    var out = await memCompletion([{ role: 'system', content: '你是测试助手。' }, { role: 'user', content: '请只回复两个字：收到' }], 0);
                    toast('通了 ✓ ' + c.model + '（' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒）回复：' + String(out).slice(0, 20), 3200);
                } catch (e) { toast('没通：' + String((e && e.message) || e).slice(0, 160), 4200); }
                b.disabled = false;
            };
            paint();
        } catch (e) { }
    }
    if (document.readyState !== 'loading') inject(); document.addEventListener('DOMContentLoaded', inject);
    setTimeout(inject, 1500); setTimeout(inject, 4000);
})();
