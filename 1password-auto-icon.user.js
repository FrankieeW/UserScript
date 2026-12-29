// ==UserScript==
// @name         1Password Auto Icon
// @namespace    nono.frankie
// @version      1.1.0
// @description  在 1Password 网页版编辑项目时，一键抓取网站图标并设为项目图标
// @match        https://my.1password.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  // ---------- 日志面板 ----------
  const logLines = [];
  function log(...a) {
    const line = new Date().toLocaleTimeString() + ' ' + a.map(String).join(' ');
    logLines.push(line);
    if (logLines.length > 200) logLines.splice(0, logLines.length - 200);
    console.log('[AutoIcon]', ...a);
    const el = document.getElementById('auto-icon-log');
    if (el) { el.textContent = logLines.join('\n'); el.scrollTop = el.scrollHeight; }
  }
  function showLog() {
    let el = document.getElementById('auto-icon-log');
    if (!el) {
      el = document.createElement('pre');
      el.id = 'auto-icon-log';
      el.style.cssText =
        'position:fixed;right:24px;bottom:76px;z-index:99999;width:420px;max-height:300px;overflow:auto;' +
        'background:rgba(20,20,20,.92);color:#9fe870;font-size:12px;line-height:1.5;padding:10px 12px;' +
        'border-radius:8px;white-space:pre-wrap;word-break:break-all;margin:0';
      document.body.appendChild(el);
    }
    el.style.display = 'block';
    el.textContent = logLines.join('\n');
    el.scrollTop = el.scrollHeight;
  }
  log('脚本已加载 v1.1.0', location.href);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, timeout = 5000, step = 100) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  // 真实坐标的完整事件序列（PointerEvent + MouseEvent）
  function realClick(el) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const base = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  }

  // ---------- 抓图标 ----------
  function gmFetch(url, responseType) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType, timeout: 8000,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r) : reject(new Error(r.status + ' ' + url))),
        onerror: () => reject(new Error('network ' + url)),
        ontimeout: () => reject(new Error('timeout ' + url)),
      });
    });
  }

  async function iconCandidates(origin) {
    const urls = [];
    try {
      const r = await gmFetch(origin + '/', 'text');
      const base = r.finalUrl || origin + '/';
      const doc = new DOMParser().parseFromString(r.responseText, 'text/html');
      const links = [...doc.querySelectorAll('link[rel*="icon"]')]
        .filter((el) => !(el.rel || '').includes('mask-icon'));
      links.sort((a, b) => {
        const score = (el) => {
          let s = 0;
          const m = (el.sizes?.value || '').match(/(\d+)x/);
          if (m) s += parseInt(m[1], 10);
          if ((el.rel || '').includes('apple-touch')) s += 180;
          return s;
        };
        return score(b) - score(a);
      });
      for (const el of links) {
        const href = el.getAttribute('href');
        if (href) urls.push(new URL(href, base).href);
      }
    } catch (e) { log('首页解析失败', e.message); }
    urls.push(origin + '/apple-touch-icon.png');
    urls.push(origin + '/favicon.ico');
    return [...new Set(urls)];
  }

  async function toPng512(blob) {
    const bmp = await createImageBitmap(blob).catch(() => null);
    if (!bmp) return null;
    if (Math.max(bmp.width, bmp.height) < 32) { log('图标太小跳过', bmp.width + 'x' + bmp.height); bmp.close(); return null; }
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const scale = Math.min(size / bmp.width, size / bmp.height);
    const w = bmp.width * scale, h = bmp.height * scale;
    ctx.drawImage(bmp, (size - w) / 2, (size - h) / 2, w, h);
    bmp.close();
    return new Promise((res) => canvas.toBlob(res, 'image/png'));
  }

  async function fetchIconBlob(origin) {
    for (const url of await iconCandidates(origin)) {
      try {
        const r = await gmFetch(url, 'blob');
        if (!r.response || r.response.size < 50) continue;
        const png = await toPng512(r.response);
        if (png) { log('图标来源', url); return png; }
        log('候选不可用（解码失败或太小）', url);
      } catch (e) { log('候选失败', url, e.message); }
    }
    throw new Error('没抓到可用图标');
  }

  function siteOrigins() {
    const seen = new Set();
    const out = [];
    for (const inp of document.querySelectorAll('input')) {
      let v = (inp.value || '').trim();
      if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) v = 'https://' + v;
      if (/^https?:\/\//.test(v)) {
        try {
          const o = new URL(v).origin;
          if (!seen.has(o)) { seen.add(o); out.push(o); }
        } catch {}
      }
    }
    return out;
  }

  // ---------- 主流程 ----------
  async function run(btn) {
    btn.disabled = true;
    const old = btn.textContent;
    const deadline = Date.now() + 25000;
    try {
      // 不在编辑页就自动点「编辑」进去
      if (!document.querySelector('button[aria-label="更改此项目的自定义图标"]')) {
        const editBtn = findButtonByText('编辑');
        if (!editBtn) throw new Error('没找到编辑按钮，先打开一个项目');
        log('自动进入编辑页');
        realClick(editBtn);
        const ok = await waitFor(
          () => document.querySelector('button[aria-label="更改此项目的自定义图标"]'), 5000);
        if (!ok) throw new Error('编辑页没加载出来');
        await sleep(500);
      }
      const origins = siteOrigins();
      log('网站列表:', origins.join(', ') || '无');
      if (!origins.length) throw new Error('这个项目没有网站字段');
      btn.textContent = '抓图标中…';
      let blob = null;
      for (const origin of origins) {
        if (Date.now() > deadline) throw new Error('抓图标超时');
        try {
          log('尝试', origin);
          blob = await fetchIconBlob(origin);
          log('图标来自', origin);
          break;
        } catch (e) { log(origin, '失败:', e.message); }
      }
      if (!blob) throw new Error('所有网站都没抓到可用图标');
      log('图标就绪', blob.size, 'bytes');

      btn.textContent = '设置中…';
      const findMenuItem = () =>
        [...document.querySelectorAll('[role="menuitem"]')]
          .find((el) => (el.textContent || '').trim() === '选择新图标…') || null;
      let menuItem = findMenuItem();
      log('菜单项预查:', menuItem ? '已打开' : '未打开，点图标下拉箭头');
      if (!menuItem) {
        const iconBtn = document.querySelector('button[aria-label="更改此项目的自定义图标"]');
        log('下拉箭头按钮:', iconBtn ? '找到' : '没找到');
        if (!iconBtn) throw new Error('没找到图标下拉箭头，先进项目编辑页');
        realClick(iconBtn);
        menuItem = await waitFor(findMenuItem, 3000);
        log('点完箭头 aria-expanded:', iconBtn.getAttribute('aria-expanded'),
            'menuitem:', [...document.querySelectorAll('[role="menuitem"]')].map((e) => (e.textContent || '').trim()).join(' | ') || '无');
      }
      if (!menuItem) throw new Error('没找到「选择新图标…」菜单项');

      // 用页面 realm 构造文件，hook 页面原型的 click/showPicker 拦截 file input
      const buf = await blob.arrayBuffer();
      const pageFile = new unsafeWindow.File([buf], 'icon.png', { type: 'image/png' });
      const PageInput = unsafeWindow.HTMLInputElement;
      const origClick = PageInput.prototype.click;
      const origShowPicker = PageInput.prototype.showPicker;
      const existingInputs = new Set(document.querySelectorAll('input[type="file"]'));
      const fed = new Promise((resolve) => {
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          PageInput.prototype.click = origClick;
          if (origShowPicker) PageInput.prototype.showPicker = origShowPicker;
          obs.disconnect();
          resolve(ok);
        };
        const feed = (input, how) => {
          try {
            const dt = new unsafeWindow.DataTransfer();
            dt.items.add(pageFile);
            input.files = dt.files;
            input.dispatchEvent(new unsafeWindow.Event('input', { bubbles: true }));
            input.dispatchEvent(new unsafeWindow.Event('change', { bubbles: true }));
            log('已喂文件（' + how + '）');
            finish(true);
          } catch (e) { log('喂文件出错:', e.message); finish(false); }
        };
        PageInput.prototype.click = function () {
          if (this.type === 'file') { feed(this, 'hook click'); return; }
          return origClick.call(this);
        };
        if (origShowPicker) {
          PageInput.prototype.showPicker = function () {
            if (this.type === 'file') { feed(this, 'hook showPicker'); return; }
            return origShowPicker.call(this);
          };
        }
        const obs = new MutationObserver(() => {
          const input = [...document.querySelectorAll('input[type="file"]')].find((i) => !existingInputs.has(i));
          if (input) feed(input, '新增 input');
        });
        obs.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => finish(false), 5000);
      });
      log('点菜单项「选择新图标…」');
      realClick(menuItem);
      if (!(await fed)) throw new Error('文件上传控件没拦截到，看日志');
      log('等图标处理…');
      await sleep(1200);

      // 可能的裁剪/确认弹窗
      const confirmBtn = [...document.querySelectorAll('button')].find(
        (b) => /^(完成|确认|应用|Done|Confirm|Apply)$/.test((b.textContent || '').trim())
      );
      if (confirmBtn) { log('点确认弹窗按钮:', confirmBtn.textContent.trim()); realClick(confirmBtn); await sleep(800); }

      const findSave = () => [...document.querySelectorAll('button')].find(
        (b) => (b.textContent || '').trim() === '保存' && !b.disabled
      );
      const saveBtn = await waitFor(findSave, 5000);
      log('保存按钮:', saveBtn ? '找到，点击' : '没找到或不可用');
      if (!saveBtn) throw new Error('保存按钮不可用，手动点保存');
      realClick(saveBtn);
      const exited = await waitFor(() => !findSave(), 5000);
      if (exited) { log('已退出编辑页，保存成功'); btn.textContent = '已保存 ✓'; }
      else { log('点了保存但编辑页未退出，检查页面'); btn.textContent = '已点保存，请确认'; }
    } catch (e) {
      log('出错:', e.message);
      btn.textContent = '失败：' + e.message;
    } finally {
      setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 4000);
    }
  }


  // ---------- 批量模式 ----------
  const BATCH_KEY = 'autoIconBatch';
  const batchState = () => {
    try { return JSON.parse(sessionStorage.getItem(BATCH_KEY)) || null; } catch { return null; }
  };
  const setBatch = (v) => v
    ? sessionStorage.setItem(BATCH_KEY, JSON.stringify(v))
    : sessionStorage.removeItem(BATCH_KEY);

  function itemList() {
    // 左侧项目列表：带 aria-label 或可点击的行，取标题文本
    const rows = [...document.querySelectorAll('[role="option"], [role="listitem"], [role="row"]')];
    return rows.filter((r) => (r.textContent || '').trim().length > 0);
  }

  function hasCustomIcon() {
    // 编辑页图标区有 img 或背景图 = 已有图标；纯文字 monogram = 没有
    const btn = document.querySelector('button[aria-label="更改此项目的自定义图标"]');
    if (!btn) return null;
    if (btn.querySelector('img')) return true;
    const bg = [...btn.querySelectorAll('*')].some((el) => {
      const b = getComputedStyle(el).backgroundImage;
      return b && b !== 'none';
    });
    return bg;
  }

  function findButtonByText(text) {
    return [...document.querySelectorAll('button')].find(
      (b) => (b.textContent || '').trim() === text && !b.disabled
    ) || null;
  }

  async function processCurrentItem() {
    // 在详情页：点编辑 -> 检查图标 -> 需要则跑 run -> 回到详情
    const editBtn = findButtonByText('编辑');
    if (!editBtn) { log('没找到编辑按钮，跳过'); return 'skip'; }
    realClick(editBtn);
    const iconBtn = await waitFor(
      () => document.querySelector('button[aria-label="更改此项目的自定义图标"]'), 5000);
    if (!iconBtn) { log('编辑页没加载出来，跳过'); return 'skip'; }
    await sleep(500);
    const has = hasCustomIcon();
    log('已有自定义图标:', has);
    if (has) {
      const cancel = findButtonByText('取消');
      if (cancel) realClick(cancel);
      await sleep(600);
      return 'has-icon';
    }
    if (!siteOrigins().length) {
      log('无网站字段，跳过');
      const cancel = findButtonByText('取消');
      if (cancel) realClick(cancel);
      await sleep(600);
      return 'no-site';
    }
    const fakeBtn = { disabled: false, textContent: '' };
    await run(fakeBtn);
    await sleep(800);
    return fakeBtn.textContent.includes('已保存') ? 'done' : 'failed';
  }

  async function batchLoop() {
    let st = batchState();
    if (!st) return;
    showLog();
    log('批量继续，已处理', st.done.length, '个');
    while (st && st.running) {
      const rows = itemList();
      // 从当前选中的项目开始往下：先定位选中行，跳过它之前的
      const selIdx = rows.findIndex((r) =>
        r.getAttribute('aria-selected') === 'true' || r.classList.contains('selected'));
      const pool = selIdx > 0 ? rows.slice(selIdx) : rows;
      if (selIdx > 0) log('从选中项开始，跳过前面', selIdx, '个');
      const next = pool.find((r) => !st.done.includes((r.textContent || '').trim().slice(0, 60)));
      if (!next) {
        log('列表里没有未处理的了，批量结束。共处理', st.done.length, '个');
        setBatch(null);
        updateBatchBtn();
        return;
      }
      const title = (next.textContent || '').trim().slice(0, 60);
      log('处理:', title);
      realClick(next);
      await sleep(1200);
      let result = 'failed';
      try { result = await processCurrentItem(); } catch (e) { log('处理出错:', e.message); }
      log('结果:', title, result);
      st = batchState();
      if (!st) return;
      st.done.push(title);
      st.results[result] = (st.results[result] || 0) + 1;
      setBatch(st);
      log('进度', JSON.stringify(st.results));
      await sleep(800);
    }
  }

  let batchBtnEl = null;
  function updateBatchBtn() {
    if (!batchBtnEl) return;
    batchBtnEl.textContent = batchState()?.running ? '停止批量' : '批量设图标';
  }

  // ---------- 注入按钮 ----------
  function inject() {
    if (document.getElementById('auto-icon-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'auto-icon-btn';
    btn.textContent = '一键设图标';
    btn.style.cssText =
      'position:fixed;right:24px;bottom:24px;z-index:99999;padding:10px 16px;' +
      'background:#0572ec;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.4)';
    btn.onclick = () => { showLog(); run(btn); };
    document.body.appendChild(btn);
    batchBtnEl = document.createElement('button');
    batchBtnEl.id = 'auto-icon-batch-btn';
    batchBtnEl.style.cssText =
      'position:fixed;right:150px;bottom:24px;z-index:99999;padding:10px 16px;' +
      'background:#333;color:#fff;border:1px solid #666;border-radius:8px;font-size:14px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.4)';
    batchBtnEl.onclick = () => {
      showLog();
      if (batchState()?.running) {
        setBatch(null);
        log('批量已停止');
        updateBatchBtn();
      } else {
        setBatch({ running: true, done: [], results: {} });
        log('批量开始：从当前列表逐个处理，有图标自动跳过');
        updateBatchBtn();
        batchLoop();
      }
    };
    document.body.appendChild(batchBtnEl);
    updateBatchBtn();
  }
  new MutationObserver(inject).observe(document.body, { childList: true, subtree: true });
  inject();
  if (batchState()?.running) setTimeout(batchLoop, 2000);
})();
