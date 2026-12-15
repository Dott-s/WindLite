/* WindLite - lightweight terminal (WindTerm alternative)
   Requires globals: Terminal, FitAddon, SearchAddon, WebLinksAddon, WebglAddon, Zmodem */
"use strict";

/* ============================ helpers ============================ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const enc = new TextEncoder();
function utf8ByteLen(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
function isAsciiStr(s) { return !/[^\x00-\x7F]/.test(s); }
function charDisplayWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0 || cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) return 0;
  if ((cp >= 0x0300 && cp <= 0x036F) || (cp >= 0x1AB0 && cp <= 0x1AFF) ||
      (cp >= 0x1DC0 && cp <= 0x1DFF) || (cp >= 0x20D0 && cp <= 0x20FF) ||
      (cp >= 0xFE20 && cp <= 0xFE2F)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115F) || cp === 0x2329 || cp === 0x232A ||
      (cp >= 0x2E80 && cp <= 0xA4CF && cp !== 0x303F) ||
      (cp >= 0xAC00 && cp <= 0xD7A3) || (cp >= 0xF900 && cp <= 0xFAFF) ||
      (cp >= 0xFE10 && cp <= 0xFE19) || (cp >= 0xFE30 && cp <= 0xFE6F) ||
      (cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) ||
      (cp >= 0x1F300 && cp <= 0x1FAFF) || (cp >= 0x20000 && cp <= 0x3FFFD)) return 2;
  return 1;
}

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* no body */ }
  if (!res.ok) throw new Error((data && data.error) || (res.status + " " + res.statusText));
  return data;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/* escape user-controlled text that goes into innerHTML (file names etc.) */
function escHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function fmtSize(n) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
}
function fmtRate(bps) {
  if (bps == null) return "-";
  return fmtSize(bps) + "/s";
}
function fmtUptime(s) {
  if (!s) return "-";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return d + " 天 " + h + " 小时";
  if (h > 0) return h + " 小时 " + m + " 分";
  return m + " 分钟";
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function debounce(fn, ms) {
  let t = null;
  return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); };
}

/* ---------- hover tips: any [data-tip] element shows a floating card ---------- */
(function initTips() {
  const tip = el("div", "wl-tip hidden");
  document.body.append(tip);
  let cur = null;
  const show = (target) => {
    tip.textContent = target.dataset.tip || "";
    tip.classList.remove("hidden");
    const r = target.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const left = Math.max(8, Math.min(
      window.innerWidth - tr.width - 8, r.left + r.width / 2 - tr.width / 2));
    let top = r.bottom + 6;
    if (top + tr.height > window.innerHeight - 8) top = r.top - tr.height - 6;
    tip.style.left = left + "px";
    tip.style.top = Math.max(8, top) + "px";
  };
  document.addEventListener("mouseover", (e) => {
    const t = e.target.closest ? e.target.closest("[data-tip]") : null;
    if (!t || t === cur) return;
    cur = t;
    show(t);
  });
  document.addEventListener("mouseout", (e) => {
    if (!cur || (e.relatedTarget && cur.contains(e.relatedTarget))) return;
    cur = null;
    tip.classList.add("hidden");
  });
  document.addEventListener("scroll", () => {
    cur = null;
    tip.classList.add("hidden");
  }, true);
})();

/* ---------- toast ---------- */
function toast(msg, type = "info", ms = 3500) {
  const t = el("div", "toast " + type, msg);
  $("#toast-root").append(t);
  setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .3s"; }, ms - 300);
  setTimeout(() => t.remove(), ms);
}

/* ---------- clipboard ---------- */
/* navigator.clipboard rejects when the document is not focused (clicking the
   app back into the foreground, some webviews) and the old execCommand path
   still works there: try both and report whether the text really landed, so
   we never claim "已复制" for a write that silently failed. */
function copyToClipboard(text) {
  const fallback = () => {
    const prev = document.activeElement;
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (prev && prev !== document.body && prev.focus) prev.focus();
      return ok;
    } catch (_) {
      return false;
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => fallback());
  }
  return Promise.resolve(fallback());
}

/* paramiko reports a rejected / dead sftp channel as the bare text
   "Channel closed." - say what actually happened instead */
function channelError(e) {
  const m = (e && e.message) || String(e == null ? "" : e);
  return /channel closed|socket is closed|eof|timed out|timeout|refused|unreachable|failed to fetch|network/i.test(m);
}

function sftpErrorText(e) {
  const m = (e && e.message) || String(e == null ? "" : e);
  if (channelError(e)) {
    return "远端没有可用的 SFTP（服务器拒绝 sftp 请求或通道已关闭）";
  }
  return m;
}

/* dedupe key: "am I already dialling this target?" (null for local tabs) */
function sshConnKey(p) {
  if (!p) return null;
  if (p.kind === "serial") return "serial|" + p.serial_port + "|" + (p.baud || 115200);
  if (p.kind !== "ssh") return null;
  return "ssh|" + (p.username || "root") + "@" + p.host + ":" + (p.port || 22);
}

/* turn the backend/paramiko wording into something actionable */
function connErrorText(err) {
  const m = String(err == null ? "" : err).replace(/^connect failed:\s*/i, "").trim();
  if (/timed out|timeout/i.test(m)) return "连接超时（主机未开机或网络不通）";
  if (/refused/i.test(m)) return "连接被拒绝（端口未开放或服务未启动）";
  if (/unable to connect/i.test(m)) return "无法建立连接（端口未开放或主机不可达）";
  if (/no route|unreachable/i.test(m)) return "网络不可达";
  if (/auth|password|publickey/i.test(m)) return "认证失败（用户名 / 密码 / 密钥不正确）";
  if (/name or service not known|nodename|getaddrinfo/i.test(m)) return "主机名解析失败";
  if (/reset by peer/i.test(m)) return "连接被重置";
  return m || "连接失败";
}

/* ---------- modal ---------- */
function openModal(html) {
  const backdrop = el("div", "modal-backdrop");
  const m = el("div", "modal");
  m.innerHTML = html;
  backdrop.append(m);
  $("#modal-root").append(backdrop);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) closeModal(); });
  const closeBtn = $(".m-close", m);
  if (closeBtn) closeBtn.addEventListener("click", closeModal);
  return { backdrop, modal: m, close: closeModal };
}
function closeModal() {
  const b = $("#modal-root .modal-backdrop");
  if (b) b.remove();
}

function promptModal(title, label, value = "") {
  return new Promise((resolve) => {
    const { backdrop, modal } = openModal(`
      <div class="modal-head"><span>${title}</span><button class="m-close">×</button></div>
      <div class="modal-body">
        <div class="form-row"><label>${label}</label><input class="pm-input" spellcheck="false"></div>
      </div>
      <div class="modal-foot">
        <button class="btn pm-cancel">取消</button>
        <button class="btn primary pm-ok">确定</button>
      </div>`);
    const input = $(".pm-input", modal);
    input.value = value;
    setTimeout(() => { input.focus(); input.select(); }, 50);
    const done = (v) => { backdrop.remove(); resolve(v); };
    $(".pm-ok", modal).addEventListener("click", () => done(input.value.trim() || null));
    $(".pm-cancel", modal).addEventListener("click", () => done(null));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") done(input.value.trim() || null);
      if (e.key === "Escape") done(null);
    });
  });
}

function confirmModal(text) {
  return new Promise((resolve) => {
    const { backdrop, modal } = openModal(`
      <div class="modal-head"><span>确认</span><button class="m-close">×</button></div>
      <div class="modal-body">${text}</div>
      <div class="modal-foot">
        <button class="btn cf-no">取消</button>
        <button class="btn danger cf-yes">确认</button>
      </div>`);
    $(".cf-yes", modal).addEventListener("click", () => { backdrop.remove(); resolve(true); });
    $(".cf-no", modal).addEventListener("click", () => { backdrop.remove(); resolve(false); });
  });
}

/* Text editor for a remote file (double-click in the SFTP list).

   Read-only when the file was truncated (too big to load) or when no onSave
   callback is given: then it behaves like the old preview. */
function showFileEditor(info) {
  const editable = typeof info.onSave === "function" && !info.truncated;
  const backdrop = el("div", "modal-backdrop");
  const modal = el("div", "modal file-editor");
  modal.innerHTML = `
    <div class="modal-head">
      <span class="fp-title">
        <span class="fp-ico">📄</span>
        <span class="fp-name"></span>
        <span class="fp-dirty" title="有未保存的修改" style="display:none">●</span>
      </span>
      <button class="m-close">×</button>
    </div>
    <div class="modal-body fp-body">
      <div class="fp-meta"></div>
      <div class="fp-findbar" style="display:none">
        <div class="fp-find-row">
          <input class="fp-find-q" placeholder="查找" spellcheck="false">
          <button class="btn fp-prev" title="上一个（Shift+Enter / Shift+F3）">↑</button>
          <button class="btn fp-next" title="下一个（Enter / F3）">↓</button>
          <label class="fp-casebox"><input type="checkbox" class="fp-case"><span>区分大小写</span></label>
          <span class="fp-count"></span>
          <button class="btn fp-find-x" title="关闭查找（Esc）">×</button>
        </div>
        <div class="fp-find-row fp-repl-row" style="display:none">
          <input class="fp-repl-q" placeholder="替换为" spellcheck="false">
          <button class="btn fp-replace-one">替换</button>
          <button class="btn fp-replace-all">全部替换</button>
        </div>
      </div>
      ${editable
        ? '<textarea class="fp-edit" spellcheck="false" wrap="off"></textarea>'
        : '<pre class="fp-text"></pre>'}
    </div>
    <div class="modal-foot">
      ${editable ? '<button class="btn fp-toggle">查找 / 替换</button>' : ""}
      <button class="btn fp-local">保存到本地</button>
      ${editable ? '<button class="btn primary fp-save">保存</button>' : ""}
      <button class="btn fp-close">关闭</button>
    </div>`;
  backdrop.append(modal);
  $("#modal-root").append(backdrop);

  const pick = (sel) => $(sel, modal);
  const ta = pick(".fp-edit");
  const textEl = pick(".fp-text");
  const meta = pick(".fp-meta");
  const findBar = pick(".fp-findbar");
  const replRow = pick(".fp-repl-row");
  const q = pick(".fp-find-q");
  const rep = pick(".fp-repl-q");
  const caseBox = pick(".fp-case");
  const countEl = pick(".fp-count");
  const dirtyEl = pick(".fp-dirty");

  const filename = info.name || "";
  pick(".fp-name").textContent = filename;
  const sizeEl = el("span", "", fmtSize(info.size || 0));
  const linesEl = el("span", "", "");
  const posEl = el("span", "", "");
  meta.append(sizeEl);
  meta.append(linesEl);
  if (info.encoding) meta.append(el("span", "", info.encoding));
  if (editable) meta.append(posEl);
  if (info.truncated) meta.append(el("span", "fp-warn", "文件较大，仅预览开头部分（不可编辑）"));

  let dirty = false;
  const setDirty = (v) => {
    dirty = v;
    dirtyEl.style.display = v ? "" : "none";
  };

  const currentText = () => (ta ? ta.value : (info.text || ""));
  const countLines = (s) => (s === "" ? 0 : s.split("\n").length);
  const refreshLines = () => { linesEl.textContent = countLines(currentText()) + " 行"; };
  const updatePos = () => {
    if (!ta) return;
    const upto = ta.value.slice(0, ta.selectionStart);
    const line = upto.split("\n").length;
    const col = upto.length - upto.lastIndexOf("\n");
    posEl.textContent = "行 " + line + "，列 " + col;
  };

  if (ta) ta.value = info.text || "";
  else textEl.textContent = info.text || "";
  refreshLines();
  if (ta) updatePos();

  /* ---------------- find / replace ---------------- */
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const needle = () => (caseBox.checked ? q.value : q.value.toLowerCase());
  const haystack = () => (caseBox.checked ? ta.value : ta.value.toLowerCase());
  const allMatches = () => {
    const n = needle();
    if (!n) return [];
    const h = haystack();
    const out = [];
    let i = 0;
    for (;;) {
      const k = h.indexOf(n, i);
      if (k < 0) break;
      out.push(k);
      i = k + n.length;
    }
    return out;
  };
  const showCount = (idx, total) => {
    if (!q.value) countEl.textContent = "";
    else if (!total) countEl.textContent = "无结果";
    else countEl.textContent = (idx + 1) + "/" + total;
  };
  const scrollToPos = (pos) => {
    const cs = getComputedStyle(ta);
    const lh = parseFloat(cs.lineHeight) || 19;
    const before = ta.value.slice(0, pos);
    const line = before.split("\n").length - 1;
    const top = line * lh;
    if (top < ta.scrollTop || top + lh > ta.scrollTop + ta.clientHeight) {
      ta.scrollTop = Math.max(0, top - Math.floor(ta.clientHeight / 2));
    }
  };
  /* select the next (dir > 0) or previous (dir < 0) match from `from`.
     `focusEditor` is false for live typing in the find box so the caret stays there */
  const findFrom = (from, dir, focusEditor = true) => {
    if (!q.value) { countEl.textContent = ""; return false; }
    const ms = allMatches();
    if (!ms.length) { showCount(0, 0); return false; }
    let idx;
    if (dir > 0) {
      idx = ms.findIndex((p) => p >= from);
      if (idx < 0) idx = 0;
    } else {
      idx = -1;
      for (let i = 0; i < ms.length; i++) if (ms[i] < from) idx = i;
      if (idx < 0) idx = ms.length - 1;
    }
    const pos = ms[idx];
    if (focusEditor) ta.focus();
    ta.setSelectionRange(pos, pos + q.value.length);
    scrollToPos(pos);
    showCount(idx, ms.length);
    updatePos();
    return true;
  };
  const findNext = (dir) => {
    if (findBar.style.display === "none") openFind(false);
    if (!q.value) { q.focus(); return; }
    findFrom(dir > 0 ? ta.selectionEnd : ta.selectionStart, dir);
  };
  const replaceRange = (start, end, text) => {
    ta.focus();
    ta.setSelectionRange(start, end);
    let done = false;
    try { done = document.execCommand("insertText", false, text); } catch (_) { done = false; }
    if (!done) {
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      ta.setSelectionRange(start + text.length, start + text.length);
    }
    setDirty(true);
  };
  const replaceOne = () => {
    const n = q.value;
    if (!n) return;
    const cur = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const same = caseBox.checked ? cur === n : cur.toLowerCase() === n.toLowerCase();
    if (!same) { findNext(1); return; }
    const start = ta.selectionStart;
    replaceRange(start, ta.selectionEnd, rep.value);
    findFrom(start + rep.value.length, 1);
    refreshLines();
  };
  const replaceAll = () => {
    const n = q.value;
    if (!n) return;
    const ms = allMatches();
    if (!ms.length) { showCount(0, 0); return; }
    ta.focus();
    /* replacement via function so "$&"-style patterns stay literal */
    const re = new RegExp(escapeRe(n), caseBox.checked ? "g" : "gi");
    ta.value = ta.value.replace(re, () => rep.value);
    ta.setSelectionRange(0, 0);
    setDirty(true);
    refreshLines();
    countEl.textContent = "已替换 " + ms.length + " 处";
    updatePos();
  };

  const openFind = (withReplace) => {
    findBar.style.display = "";
    replRow.style.display = withReplace ? "" : "none";
    if (ta) {
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (!q.value && sel && sel.indexOf("\n") < 0 && sel.length < 200) q.value = sel;
    }
    if (withReplace) { rep.focus(); rep.select(); }
    else { q.focus(); q.select(); }
    if (q.value) {
      const ms = allMatches();
      if (ms.length) showCount(0, ms.length);
      else countEl.textContent = "无结果";
    }
  };
  const closeFind = () => {
    findBar.style.display = "none";
    countEl.textContent = "";
    if (ta) ta.focus();
  };

  /* ---------------- save ---------------- */
  const saveBtn = pick(".fp-save");
  let saving = false;
  const doSave = async () => {
    if (!editable || saving) return;
    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    try {
      const r = await info.onSave(ta.value);
      setDirty(false);
      if (r && r.size != null) sizeEl.textContent = fmtSize(r.size);
      toast("已保存 " + filename, "info", 2000);
      if (typeof info.onSaved === "function") info.onSaved();
    } catch (e) {
      toast("保存失败: " + e.message, "error");
    } finally {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = "保存";
    }
  };

  /* ---------------- close ---------------- */
  const tryClose = async () => {
    if (dirty) {
      const ok = await confirmModal("<b>" + escHtml(filename) + "</b> 有未保存的修改，确定关闭并丢弃？");
      if (!ok) return;
    }
    backdrop.remove();
  };
  pick(".m-close").addEventListener("click", tryClose);
  pick(".fp-close").addEventListener("click", tryClose);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) tryClose(); });
  pick(".fp-local").addEventListener("click", () => {
    if (typeof info.onDownload === "function") info.onDownload();
  });

  if (editable) {
    ta.addEventListener("input", () => {
      setDirty(true);
      refreshLines();
      if (findBar.style.display !== "none" && q.value && !allMatches().length) {
        countEl.textContent = "无结果";
      }
    });
    ta.addEventListener("keyup", updatePos);
    ta.addEventListener("click", updatePos);
    pick(".fp-toggle").addEventListener("click", () => {
      if (findBar.style.display === "none") openFind(false);
      else closeFind();
    });
    pick(".fp-save").addEventListener("click", doSave);
    pick(".fp-prev").addEventListener("click", () => findNext(-1));
    pick(".fp-next").addEventListener("click", () => findNext(1));
    pick(".fp-find-x").addEventListener("click", closeFind);
    pick(".fp-replace-one").addEventListener("click", replaceOne);
    pick(".fp-replace-all").addEventListener("click", replaceAll);
    q.addEventListener("input", () => {
      const ms = allMatches();
      if (!q.value) countEl.textContent = "";
      else if (!ms.length) countEl.textContent = "无结果";
      else findFrom(ms[0], 1, false);
    });
    q.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        findFrom(e.shiftKey ? ta.selectionStart : ta.selectionEnd, e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
    });
    rep.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); replaceOne(); }
      else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
    });
    modal.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = (e.key || "").toLowerCase();
      if (mod && k === "s") { e.preventDefault(); e.stopPropagation(); doSave(); }
      else if (mod && k === "f") { e.preventDefault(); e.stopPropagation(); openFind(false); }
      else if (mod && k === "h") { e.preventDefault(); e.stopPropagation(); openFind(true); }
      else if (e.key === "F3") { e.preventDefault(); e.stopPropagation(); findNext(e.shiftKey ? -1 : 1); }
      else if (e.key === "Escape" && findBar.style.display !== "none") {
        e.preventDefault(); e.stopPropagation(); closeFind();
      }
    }, true);
    ta.focus();
    ta.setSelectionRange(0, 0);
  }

  return { backdrop, modal };
}

/* ---------- context menu ---------- */
function showCtx(x, y, items) {
  hideCtx();
  const menu = el("div", "ctxmenu");
  /* keep keyboard focus where it was: mousedown on a non-focusable <div>
     otherwise blurs the active element, so right-click -> 粘贴 left the
     terminal's hidden textarea unfocused and typing went nowhere */
  menu.addEventListener("mousedown", (e) => e.preventDefault());
  for (const it of items) {
    if (it === "-") { menu.append(el("div", "ctx-sep")); continue; }
    const item = el("div", "ctx-item" + (it.danger ? " danger" : ""), it.label);
    item.addEventListener("click", () => { hideCtx(); it.action(); });
    menu.append(item);
  }
  $("#ctx-root").append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 6) + "px";
  menu.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
}
function hideCtx() { $("#ctx-root").innerHTML = ""; }
document.addEventListener("mousedown", (e) => { if (!e.target.closest(".ctxmenu")) hideCtx(); });
window.addEventListener("blur", hideCtx);

/* ============================ settings ============================ */
const DEFAULT_SETTINGS = {
  fontSize: 14,
  fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
  /* BIOS / SOL consoles print hundreds of lines per second; the old 2000
     line buffer only held a few seconds of a POST log, so the beginning of
     the log scrolled away. */
  scrollback: 20000,
  theme: "dark",
  colorShell: true,
  /* some serial/BIOS consoles emit a bare LF: without this the next line
     starts in the middle of the screen ("staircase" output).  Full-screen
     TUIs get it turned off automatically (see tabConvertEol()) -- they use
     the opposite convention. */
  convertEol: true,
  /* TUI apps (opencode, tmux, nvim with clipboard=osc52) hand us their text
     as an OSC 52 escape sequence; the terminal is the only side that can put
     it in the local clipboard.  Off = ignore those requests. */
  osc52: true,
  /* "保存并连接" only writes the session into the history once the dial
     actually succeeded, so a typo / wrong password / down host does not
     leave a junk entry behind (toggle in settings) */
  saveSessionOnSuccess: true,
  /* check GitHub / Gitee Releases for a newer build when the window opens */
  autoUpdateCheck: true,
};
const SETTINGS_VERSION = 2;
const XTERM_THEMES = {
  dark: {
    background: "#16181d", foreground: "#cfd3da", cursor: "#e8e9ec", cursorAccent: "#16181d",
    selectionBackground: "#334d6d",
    black: "#1c1e22", red: "#e06c75", green: "#98c379", yellow: "#e5c07b",
    blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#d7dae0",
    brightBlack: "#5c6370", brightRed: "#e06c75", brightGreen: "#98c379", brightYellow: "#e5c07b",
    brightBlue: "#61afef", brightMagenta: "#c678dd", brightCyan: "#56b6c2", brightWhite: "#ffffff",
  },
  light: {
    background: "#ffffff", foreground: "#33363d", cursor: "#33363d", cursorAccent: "#ffffff",
    selectionBackground: "#b4d5fe",
    black: "#1c1e22", red: "#c4554d", green: "#3f8b42", yellow: "#a37717",
    blue: "#2f6fd8", magenta: "#9a4fd8", cyan: "#2b8ba8", white: "#494c53",
    brightBlack: "#5c6370", brightRed: "#c4554d", brightGreen: "#3f8b42", brightYellow: "#a37717",
    brightBlue: "#2f6fd8", brightMagenta: "#9a4fd8", brightCyan: "#2b8ba8", brightWhite: "#1c1e22",
  },
};
/* One-shot line typed into a fresh SSH bash so a plain "user@host:~$"
   prompt looks like an Ubuntu one (colour + ls/grep aliases).  It is
   runtime-only (no remote file is touched), only rewrites PS1 when it has
   no colour escape at all, and removes itself from the shell history. */
const SSH_COLOR_INIT =
  " HISTCONTROL=${HISTCONTROL:+$HISTCONTROL:}ignorespace; " +
  "export CLICOLOR=1 COLORTERM=truecolor; " +
  "if [ -n \"$BASH_VERSION\" ]; then " +
  "case \"$PS1\" in *'\\e['*|*'\\033['*|*tput*) ;; *'\\u@\\h'*|'') " +
  "PS1='\\[\\e]0;\\u@\\h: \\w\\a\\]\\[\\e[01;32m\\]\\u@\\h\\[\\e[00m\\]:\\[\\e[01;34m\\]\\w\\[\\e[00m\\]\\$ ' ;; esac; " +
  "alias ls='ls --color=auto'; alias ll='ls -alF'; alias la='ls -A'; " +
  "alias l='ls -CF'; alias grep='grep --color=auto'; " +
  "alias egrep='egrep --color=auto'; alias fgrep='fgrep --color=auto'; " +
  "alias dir='dir --color=auto'; alias vdir='vdir --color=auto'; " +
  "history -d $(history 1 | awk '{print $1}') 2>/dev/null; " +
  "printf '\\033[2J\\033[3J\\033[H'; printf '\\033]777;WLINIT-DONE\\a'; fi\r";
/* marker emitted right after the init clears the screen: the frontend waits
   for it before replaying the previous session's output, so the replay is not
   wiped by that clear. */
const SSH_INIT_MARK = "\x1b]777;WLINIT-DONE\x07";
function loadSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem("windlite.settings") || "{}"); } catch (_) { }
  const merged = Object.assign({}, DEFAULT_SETTINGS, s);
  /* one-shot upgrade: everybody who never touched the setting is still on the
     old 2000-line default, which is what made long logs scroll away */
  if (!(s.v >= SETTINGS_VERSION)) {
    if (!(merged.scrollback > 2000)) merged.scrollback = DEFAULT_SETTINGS.scrollback;
    merged.v = SETTINGS_VERSION;
  }
  return merged;
}
const settings = loadSettings();
function saveSettings() {
  settings.v = SETTINGS_VERSION;
  localStorage.setItem("windlite.settings", JSON.stringify(settings));
}

/* 裸 LF 自动换行（convertEol）只对“打印式”日志流有意义：串口 / BIOS / SOL
   控制台发的是裸 LF，不补回车就会整屏“阶梯”错行。
   全屏 TUI（vim / htop / less / opencode …，Windows 上还有 ConPTY 的逐行擦除）
   走的是标准语义「LF 只下移、不改列」：定位到第 N 列后连发若干 "\n" 逐行擦，
   一旦 LF 被当成回车，从第二行起就落到第 1 列 —— 内容整块左移、右边擦不干净
   （opencode 的 /model 面板错行就是这么来的）。所以只要标签页进入备用屏幕，
   就自动按标准语义关掉它；串口 / BIOS 日志留在普通屏幕，行为不变。 */
function tabConvertEol(tab) {
  if (settings.convertEol === false) return false;
  return !(tab && tab._altScreen);
}

/* ============================ app state ============================ */
const app = {
  tabs: new Map(),      // id -> TermTab
  activeId: null,
  sessions: [],
  shells: [{ id: "powershell", label: "PowerShell" }, { id: "cmd", label: "CMD" }],
  connPending: new Map(),   // key -> TermTab still dialling (see sshConnKey)
  connClaim: new Set(),     // keys with an in-flight /api/connect request
};
function activeTab() { return app.tabs.get(app.activeId); }

/* ---- drag a tab chip left/right to reorder the tabs ---- */
function initTabDrag(tab) {
  const chip = tab.chip;
  const bar = $("#tabs");
  chip.draggable = true;
  chip.addEventListener("dragstart", (e) => {
    /* never start a drag from the close button */
    if (e.target.classList && e.target.classList.contains("t-close")) { e.preventDefault(); return; }
    chip.classList.add("dragging");
    try {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "wl-tab-reorder");
    } catch (_) { }
  });
  chip.addEventListener("dragend", () => {
    chip.classList.remove("dragging");
    syncTabOrder();
  });
  bar.addEventListener("dragover", (e) => {
    if (!chip.classList.contains("dragging")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const others = $$(".tab-chip").filter((c) => c !== chip);
    let ref = null;
    for (const c of others) {
      const r = c.getBoundingClientRect();
      if (e.clientX < r.left + r.width / 2) { ref = c; break; }
    }
    /* the chip itself slides to the drop position while dragging */
    if (chip.nextElementSibling !== ref) bar.insertBefore(chip, ref);
  });
  bar.addEventListener("drop", (e) => {
    if (chip.classList.contains("dragging")) e.preventDefault();
  });
}

/* the chip order in the DOM is the source of truth: rebuild app.tabs */
function syncTabOrder() {
  const byChip = new Map([...app.tabs.values()].map((t) => [t.chip, t]));
  const ordered = [...$("#tabs").querySelectorAll(".tab-chip")]
    .map((c) => byChip.get(c)).filter(Boolean);
  for (const t of ordered) { app.tabs.delete(t.id); app.tabs.set(t.id, t); }
}

/* ============================ transfer manager ============================ */
const transfers = new (class TransferManager {
  constructor() {
    this.items = [];
    this.maxConcurrent = 3;
    this.el = $("#transfers");
    this.list = $(".tr-list", this.el);
    this._empty();
    $("#tr-clear").addEventListener("click", () => this.clearDone());
    $("#tr-hide").addEventListener("click", () => this.hide());
  }
  _empty() {
    this.list.innerHTML = "";
    this.list.append(el("div", "tr-empty",
      "暂无传输任务 — 在 SFTP 面板上传/下载，或把文件直接拖到终端窗口"));
  }
  show() { this.el.classList.remove("hidden"); }
  hide() { this.el.classList.add("hidden"); }
  isVisible() { return !this.el.classList.contains("hidden"); }
  activeCount() { return this.items.filter((i) => i.status === "active" || i.status === "queued").length; }

  refreshHead() {
    const n = this.activeCount();
    $(".tr-count", this.el).innerHTML = n ? `<em>${n}</em> 个任务进行中` : "";
    const badge = $("#btn-transfers .tr-badge");
    badge.textContent = n;
    badge.classList.toggle("hidden", !n);
  }

  _row(item) {
    const row = el("div", "tr-item");
    item.row = row;
    const dir = el("span", "tr-dir " + (item.direction === "up" ? "up" : "down"),
      item.direction === "up" ? "↑" : "↓");
    const nm = el("span", "tr-name");
    nm.title = item.path || item.name;
    nm.append(el("span", "tr-host", item.tab.title), item.name);
    const bar = el("div", "tr-bar");
    item.fill = el("div", "tr-fill");
    bar.append(item.fill);
    item.meta = el("span", "tr-meta", "");
    item.statusEl = el("span", "tr-status", "排队中");
    const btn = el("button", "", "×");
    btn.addEventListener("click", () => {
      if (item.status === "active" || item.status === "queued") {
        item.cancel();
      } else {
        row.remove();
        this.items = this.items.filter((x) => x !== item);
        if (!this.items.length) this._empty();
      }
    });
    row.append(dir, nm, bar, item.meta, item.statusEl, btn);
    return row;
  }

  add(item) {
    if (!this.items.length) this.list.innerHTML = "";
    item.status = "queued";
    item.transferred = 0; item.speed = 0;
    item._t0 = 0; item._lastTick = 0; item._lastBytes = 0;
    this.items.push(item);
    this.list.append(this._row(item));
    this.refreshHead();
    this.show();
    this._pump();
  }

  _pump() {
    let active = this.items.filter((i) => i.status === "active").length;
    for (const it of this.items) {
      if (active >= this.maxConcurrent) break;
      if (it.status !== "queued") continue;
      active++;
      this._start(it);
    }
    this.refreshHead();
  }

  async _start(item) {
    item.status = "active";
    item._t0 = performance.now();
    item._lastTick = item._t0;
    item._lastBytes = 0;
    item.statusEl.textContent = "传输中";
    try {
      await item.start(this);
      this._finish(item, "done");
    } catch (e) {
      this._finish(item, item.status === "canceled" ? "canceled" : "error",
        item.status === "canceled" ? null : (e && e.message));
    }
    this._pump();
  }

  _finish(item, status, err) {
    item.status = status;
    item.row.classList.add(status);
    item.statusEl.textContent =
      status === "done" ? "完成" : status === "canceled" ? "已取消" : "失败";
    if (err) {
      item.meta.textContent = err;
      item.row.title = err;
    }
    if (status === "done") {
      item.fill.style.width = "100%";
      const secs = item._t0 ? (performance.now() - item._t0) / 1000 : 0;
      item.meta.textContent = fmtSize(item.size) + " · " + secs.toFixed(1) + "s";
      if (item.direction === "up" && item.tab.sftp) {
        item.tab.sftp.refreshSoon();
      }
    }
    this.refreshHead();
    if (status === "done") toast(`${item.direction === "up" ? "上传" : "下载"}完成: ${item.name}`, "ok");
  }

  updateProgress(item, loaded, total) {
    item.transferred = loaded;
    if (total) item.size = total;
    const now = performance.now();
    const dt = (now - item._lastTick) / 1000;
    if (dt > 0.2) {
      item.speed = (loaded - item._lastBytes) / dt;
      item._lastTick = now;
      item._lastBytes = loaded;
    }
    const pct = item.size ? Math.min(100, Math.round((loaded / item.size) * 100)) : 0;
    item.fill.style.width = pct + "%";
    item.statusEl.textContent = pct + "%";
    item.meta.textContent =
      fmtSize(loaded) + (item.size ? " / " + fmtSize(item.size) : "") +
      (item.speed > 1 ? " · " + fmtSize(item.speed) + "/s" : "");
  }

  clearDone() {
    this.items = this.items.filter((i) => {
      if (i.status === "done" || i.status === "error" || i.status === "canceled") {
        i.row.remove();
        return false;
      }
      return true;
    });
    if (!this.items.length) this._empty();
  }

  /* ---- upload ---- */
  upload(tab, file, dirPromise) {
    const item = {
      tab, name: file.name, size: file.size, direction: "up",
      _dirPromise: dirPromise,
      cancel() {
        this.status = "canceled";
        if (this._xhr) { try { this._xhr.abort(); } catch (_) { } }
      },
      async start(mgr) {
        const dir = await this._dirPromise;
        this.path = dir.replace(/\/$/, "") + "/" + this.name;
        this.row.children[1].title = this.path;
        const url = `/api/tabs/${this.tab.id}/sftp/upload` +
          `?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(this.name)}`;
        await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          this._xhr = xhr;
          xhr.open("POST", url);
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) mgr.updateProgress(this, e.loaded, e.total);
          };
          xhr.onload = () => {
            if (xhr.status === 200) return resolve();
            let msg = "HTTP " + xhr.status;
            try { msg = JSON.parse(xhr.responseText).error || msg; } catch (_) { }
            reject(new Error(msg));
          };
          xhr.onerror = () => reject(new Error("网络错误"));
          xhr.onabort = () => reject(new Error("已取消"));
          xhr.send(file);
        });
      },
    };
    this.add(item);
  }

  /* ---- download ---- */
  download(tab, name, remotePath, handle) {
    const item = {
      tab, name, size: 0, direction: "down", path: remotePath,
      cancel() {
        this.status = "canceled";
        if (this._ctrl) { try { this._ctrl.abort(); } catch (_) { } }
        if (this._writable) { try { this._writable.abort(); } catch (_) { } }
      },
      async start(mgr) {
        const ctrl = new AbortController();
        this._ctrl = ctrl;
        const url = `/api/tabs/${this.tab.id}/sftp/download?path=${encodeURIComponent(this.path)}`;
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) {
          let msg = "HTTP " + res.status;
          try { msg = (await res.json()).error || msg; } catch (_) { }
          throw new Error(msg);
        }
        const total = +(res.headers.get("Content-Length") || 0);
        const reader = res.body.getReader();
        let recv = 0;
        if (handle) {
          /* stream straight to disk */
          const writable = await handle.createWritable();
          this._writable = writable;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            await writable.write(value);
            recv += value.length;
            mgr.updateProgress(this, recv, total);
          }
          await writable.close();
        } else {
          /* fallback: buffer in memory, then trigger save */
          const chunks = [];
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            recv += value.length;
            mgr.updateProgress(this, recv, total);
          }
          const blob = new Blob(chunks);
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = this.name;
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        }
      },
    };
    this.add(item);
  }
})();

/* ============================ TermTab ============================ */
class TermTab {
  constructor(params, info) {
    this.params = params;
    this.id = info.id;
    this.kind = info.kind;
    this.title = info.title;
    this.status = info.status || "connecting";
    this.connKey = sshConnKey(Object.assign({ kind: info.kind || "ssh" }, params));
    this._everConnected = this.status === "connected";
    this._authAsked = false;
    this.deadByServer = false;
    this.userClosed = false;
    this.zmodemActive = false;
    this.cols = 80; this.rows = 24;
    this._altScreen = false;   /* true while a full-screen TUI owns the pane */
    this._lastResize = "";
    this.colorInit = null;   /* one-shot SSH colour init, sent when the ws opens */
    this._replay = null;         /* ANSI snapshot replayed after a reconnect */
    this._replayPending = false; /* waiting for SSH_INIT_MARK in the stream */
    this._replayBuf = null;
    this._replayTimer = null;
    /* Raw bytes seen by the terminal.  xterm only keeps `scrollback` lines,
       so a noisy serial/BIOS console eventually pushes the start of the log
       out of the buffer.  This copy is what "save log" writes, and it is
       capped so a boot loop cannot eat unlimited memory. */
    this._transcript = [];
    this._transcriptLen = 0;
    this.TRANSCRIPT_MAX = 16 * 1024 * 1024;
    /* SSH shells whose locale is C/POSIX run readline in byte mode: they
       count UTF-8 bytes as one cell and can redraw from the middle of a
       multibyte character.  Output then goes through a small repair queue. */
    this.byteBackspace = !!(info && info.byte_backspace);
    this._outOps = [];
    this._outBusy = false;
    this._bsOldBytes = null;
    this._contRepair = null;
    this._le = {
      active: false, synced: true, remoteCur: 0, chars: [], cur: 0,
      promptCol: 0, historySync: false, restorePending: false, rewrite: null,
    };
    this._leOutSeq = 0;
    this._leIdleTimer = null;
  }

  mount() {
    /* ---- DOM ---- */
    this.pane = el("div", "pane");
    const wrap = el("div", "term-wrap");
    const termHost = el("div", "term");
    wrap.append(termHost);
    this.overlay = el("div", "pane-overlay");
    this.overlay.style.display = "none";
    wrap.append(this.overlay);

    if (this.kind === "ssh") {
      this.sftp = new SftpPanel(this);
      $("#side-files-host").append(this.sftp.el); /* sidebar 目录 tab */
    }
    this.pane.append(wrap);
    $("#panes").append(this.pane);
    this.wrap = wrap;

    /* ---- xterm ---- */
    this.term = new Terminal({
      fontSize: settings.fontSize,
      fontFamily: settings.fontFamily,
      scrollback: settings.scrollback,
      theme: XTERM_THEMES[settings.theme] || XTERM_THEMES.dark,
      cursorBlink: true,
      convertEol: tabConvertEol(this),
      allowProposedApi: true, /* search addon decorations need the proposed API */
    });
    this.term.open(termHost);
    this.fitAddon = new FitAddon.FitAddon();
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(new WebLinksAddon.WebLinksAddon());
    this.searchAddon = new SearchAddon.SearchAddon();
    this.term.loadAddon(this.searchAddon);
    this._searchSub = this.searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (activeTab() !== this) return;
      updateSearchCount(resultIndex, resultCount, $("#search-input").value);
    });
    try {
      this.term.loadAddon(new WebglAddon.WebglAddon());
    } catch (_) { /* canvas fallback */ }

    /* full-screen TUI enters the alternate buffer -> bare-LF auto-wrap off for
       this pane (see tabConvertEol); leaving it restores the user setting.  The
       switch fires synchronously while the chunk is parsed, so the very first
       frame of the TUI is already drawn with the standard LF semantics. */
    try {
      this.term.buffer.onBufferChange((buf) => {
        const alt = !!buf && buf.type === "alternate";
        if (alt === this._altScreen) return;
        this._altScreen = alt;
        const want = tabConvertEol(this);
        try {
          if (this.term.options.convertEol !== want) this.term.options.convertEol = want;
        } catch (_) { }
      });
    } catch (_) { /* older xterm without onBufferChange: keep the setting as-is */ }

    this.term.onData((s) => {
      if (this.zmodemActive || !this._wsOpen()) return;
      if (this.byteBackspace && !this._altScreen && this._handleByteModeInput(s)) return;
      if (this.byteBackspace && this._altScreen) this._leReset();
      this.ws.send(enc.encode(s));
    });
    this.term.onResize(({ cols, rows }) => {
      this.cols = cols; this.rows = rows;
      const key = cols + "x" + rows;
      if (key !== this._lastResize && this._wsOpen()) {
        this._lastResize = key;
        this.ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
      updateStatusbar();
    });
    this.term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const ctrl = ev.ctrlKey && !ev.metaKey;
      if (ctrl && ev.shiftKey && (ev.key === "C" || ev.key === "c")) {
        // block the browser's own Ctrl+Shift+C (DevTools inspect) where possible
        ev.preventDefault();
        ev.stopPropagation();
        this.copySelection();
        return false;
      }
      /* PuTTY-style copy/paste keys - never claimed by the browser */
      if (ev.ctrlKey && ev.key === "Insert") { ev.preventDefault(); this.copySelection(); return false; }
      if (ev.shiftKey && !ev.ctrlKey && ev.key === "Insert") { ev.preventDefault(); this.paste(); return false; }
      if (ctrl && ev.shiftKey && (ev.key === "V" || ev.key === "v")) {
        // block the browser's native paste-as-plain-text: xterm's hidden
        // textarea also fires a paste event and would send it twice
        ev.preventDefault();
        this.paste();
        return false;
      }
      if (ctrl && ev.shiftKey && (ev.key === "F" || ev.key === "f")) { toggleSearch(true); return false; }
      if (ctrl && ev.shiftKey && (ev.key === "S" || ev.key === "s")) {
        ev.preventDefault(); ev.stopPropagation(); saveTerminalLog(); return false;
      }
      if (ctrl && ev.shiftKey && (ev.key === "R" || ev.key === "r")) {
        ev.preventDefault(); ev.stopPropagation(); this.resetDisplay(); return false;
      }
      if (ctrl && !ev.shiftKey && (ev.key === "w" || ev.key === "W")) { this.close(); return false; }
      if (ctrl && (ev.key === "=" || ev.key === "+")) { bumpFont(1); return false; }
      if (ctrl && ev.key === "-") { bumpFont(-1); return false; }
      if (ctrl && ev.key === "0") { resetFont(); return false; }
      return true;
    });

    /* ---- zmodem sentry (scans all output) ---- */
    this.sentry = new Zmodem.Sentry({
      to_terminal: (octets) => {
        try { this._captureOutput(new Uint8Array(octets)); } catch (_) { }
        if (this.byteBackspace) this._enqueueOutput(octets);
        else this.term.write(new Uint8Array(octets));
        if (this.kind === "ssh") this.sftpFollowSoon();
      },
      sender: (octets) => {
        if (this._wsOpen()) this.ws.send(new Uint8Array(octets));
      },
      on_detect: (detection) => this.onZmodem(detection),
      on_retract: () => { this.zmodemActive = false; },
    });

    /* ---- OSC 7 (shell reports cwd): file://host/path ---- */
    try {
      this.term.parser.registerOscHandler(7, (data) => {
        try {
          let p = "";
          const d = String(data || "").trim();
          if (d.startsWith("file:")) p = decodeURIComponent(new URL(d).pathname);
          else if (d.startsWith("/")) p = d;
          if (p && this.sftp) this.sftp.checkFollow(p);
        } catch (_) { }
        return false;
      });
    } catch (_) { }

    /* ---- OSC 52: the remote program writes the local clipboard ---- */
    /* TUI apps (opencode, lazygit, nvim with clipboard=osc52) cannot reach the
       clipboard themselves, so they ask the terminal with
       ESC ] 52 ; <target> ; <base64> BEL.  xterm.js leaves that unimplemented,
       which is why their "copied to clipboard" toast did nothing here. */
    try {
      this.term.parser.registerOscHandler(52, (data) => {
        if (settings.osc52 === false) return true;    /* user opted out */
        const m = /^[^;]*;([A-Za-z0-9+/=]*)$/.exec(String(data || ""));
        if (!m || !m[1] || m[1] === "?") return true; /* "?" = read request */
        if (m[1].length > 140000) return true;        /* > ~100 KB: refuse */
        let text = "";
        try {
          const bin = atob(m[1]);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          text = new TextDecoder("utf-8").decode(bytes);
        } catch (_) { return true; }
        if (!text) return true;
        copyToClipboard(text).then((ok) => {
          /* the app usually shows its own "copied" message: only speak up
             when the browser actually refused the write */
          if (!ok) toast("终端程序请求写入剪贴板失败（浏览器拒绝）", "error", 3000);
        });
        return true;
      });
    } catch (_) { }

    /* ---- events ---- */
    /* A mouse-reporting TUI (opencode, vim with 'mouse', tmux, htop ...) gets
       every pointer move forwarded as input, and xterm drops the selection as
       soon as it sends something -- so merely moving the mouse killed the
       highlight before the user could reach 复制 (the menu then said 未选中文字).
       While a selection exists, swallow hover moves and the right button so the
       highlight stays put; a left click or typing still clears it as usual. */
    const keepSelection = (e) => {
      const tracking = (this.term.modes && this.term.modes.mouseTrackingMode) || "none";
      if (tracking === "none" || !this.term.hasSelection()) return;
      if (e.type === "mousemove" ? !e.buttons : e.button === 2) e.stopPropagation();
    };
    for (const ev of ["mousemove", "mousedown", "mouseup"]) {
      wrap.addEventListener(ev, keepSelection, true);
    }

    wrap.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const sel = this.term.getSelection();   /* snapshot: see copySelection */
      showCtx(e.clientX, e.clientY, [
        { label: "复制", action: () => this.copySelection(sel), },
        { label: "粘贴", action: () => this.paste() },
        "-",
        ...(sel ? [{ label: "保存选中为宏命令", action: () => macroPanel.addFrom(sel) }] : []),
        { label: "全选", action: () => this.term.selectAll() },
        { label: "清屏", action: () => this.term.clear() },
        { label: "重置终端显示（修复乱码/错位）", action: () => this.resetDisplay() },
        "-",
        { label: "保存终端输出到文件…", action: () => saveTerminalLog() },
        { label: "搜索…", action: () => toggleSearch(true) },
      ]);
    });

    /* ---- drag & drop upload onto the terminal ---- */
    wrap.addEventListener("dragover", (e) => {
      if (this.kind === "ssh" && Array.from(e.dataTransfer.types || []).includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        wrap.style.outline = "2px dashed var(--accent)";
        wrap.style.outlineOffset = "-2px";
      }
    });
    wrap.addEventListener("dragleave", () => {
      wrap.style.outline = ""; wrap.style.outlineOffset = "";
    });
    wrap.addEventListener("drop", async (e) => {
      wrap.style.outline = ""; wrap.style.outlineOffset = "";
      if (this.kind !== "ssh") return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files || []);
      if (!files.length || !this.sftp) return;
      try {
        let pre = this.sftp.cwd || "";
        if (!pre) {
          pre = await this.sftp.fetchHome() || "";
          if (!pre) { try { await this.sftp.load(".", false); pre = this.sftp.cwd; } catch (_) { } }
        }
        const dir = await promptModal(
          `上传 ${files.length} 个文件`, "上传到远端目录", pre || "");
        if (!dir || !dir.trim()) return;
        const target = dir.trim();
        /* user chose a different dir than the panel is showing: keep the
           panel there instead of letting follow jump away right after */
        if (target !== (pre || "").replace(/\/+$/, "")) {
          this.sftp.setFollow(false, true);
        }
        for (const f of files) transfers.upload(this, f, target);
        this.sftp.show();
        setSideTab("files");
        this.sftp.load(target, false);
        this.fit();
      } catch (err) {
        toast("上传失败: " + err.message, "error");
      }
    });

    this._ro = new ResizeObserver(debounce(() => {
      if (this.pane.classList.contains("active")) this.fit();
    }, 80));
    this._ro.observe(wrap);

    /* ---- tab chip ---- */
    this.chip = el("div", "tab-chip");
    this.chip.title = this.title;
    this.chip.append(el("span", "t-ico", this.kindIcon()));
    this.chip.append(el("span", "t-ai", "🤖"));
    this.chip.append(el("span", "t-title", this.title));
    const x = el("span", "t-close", "×");
    x.addEventListener("click", (e) => { e.stopPropagation(); this.close(); });
    this.chip.append(x);
    this.chip.addEventListener("click", () => this.activate());
    this.chip.addEventListener("mousedown", (e) => { if (e.button === 1) { e.preventDefault(); this.close(); } });
    initTabDrag(this);
    $("#tabs").append(this.chip);
    try { aiPanel._refreshTabSelect(); } catch (_) { /* aiPanel not ready yet */ }

    this.connectWs();
    this.fit();
    if (this.kind === "ssh" && this.status !== "connected") this._showConnecting();
  }

  /* the ssh dial now happens in the background, so the tab exists first */
  _showConnecting() {
    const p = this.params || {};
    const target = p.host ? `${p.username || "root"}@${p.host}:${p.port || 22}` : "";
    this.chip.classList.add("connecting");
    this.showOverlay(target ? "正在连接 " + target + " …" : "正在连接…", "",
      [{ label: "取消", action: () => this.close() }]);
  }

  kindIcon() {
    return this.kind === "ssh" ? "🖥" : this.kind === "serial" ? "🔌" : "▤";
  }
  _wsOpen() { return this.ws && this.ws.readyState === 1; }

  /* debounce: check the terminal prompt for a cwd change (follow mode) */
  sftpFollowSoon() {
    if (this._ffTimer) return;
    this._ffTimer = setTimeout(() => {
      this._ffTimer = null;
      if (this.sftp) this.sftp.checkFollow();
    }, 500);
  }

  connectWs() {
    this.ws = new WebSocket(`ws://${location.host}/ws/tab/${this.id}`);
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = () => {
      this._lastResize = "";
      this.term.write(""); // noop refresh
      this.ws.send(JSON.stringify({ type: "resize", cols: this.cols, rows: this.rows }));
      if (this.colorInit) {
        /* typed into the shell only for freshly created sessions (never on
           re-attach), so a half-typed command is never clobbered */
        try { this.ws.send(enc.encode(this.colorInit)); } catch (_) { }
        this.colorInit = null;
      }
      if (this._replayPending) {
        /* the init clears the screen remotely; replay after its marker, or
           after a short timeout if the shell never emits it (zsh/sh/…) */
        if (this._replayTimer) clearTimeout(this._replayTimer);
        this._replayTimer = setTimeout(() => {
          this._replayTimer = null;
          if (!this._replayPending) return;
          this._replayPending = false;
          if (this._replayBuf) { try { this.sentry.consume(this._replayBuf); } catch (_) { } }
          this._replayBuf = null;
          this._writeReplay();
        }, 3000);
      }
      this.fit();
      if (this.kind === "ssh" && this.status === "connected") {
        monitor.refresh();
        if (this.sftp) this.sftp.pollCwd();   /* start cwd tracking right away */
      }
      updateStatusbar();
    };
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        let ctl = null;
        try { ctl = JSON.parse(ev.data); } catch (_) { return; }
        if (!ctl) return;
        if (ctl.type === "ready") { this._onReady(ctl.tab); return; }
        if (ctl.type === "status") {
          if (ctl.status) { this.status = ctl.status; updateStatusbar(); }
          return;
        }
        if (ctl.type === "closed") this.onClosed(ctl.error);
        return;
      }
      let bytes = new Uint8Array(ev.data);
      if (this._replayPending) {
        try { bytes = this._feedReplay(bytes); } catch (_) { this._replayPending = false; }
        if (!bytes || !bytes.length) return;
      }
      try { this.sentry.consume(bytes); } catch (_) { }
    };
    this.ws.onclose = () => {
      if (this.userClosed) return;
      if (this.deadByServer) return; // onClosed already handled
      const dialling = this.status === "connecting";
      this.status = "detached";
      /* non-blocking: keep the buffer scrollable, R re-attaches */
      this._enterDead("attach", dialling
        ? "与后台服务的连接中断，连接状态未知"
        : "窗口与服务的连接中断（会话可能仍在运行）");
      updateStatusbar();
    };
  }

  /* the backend finished dialling: unblock the tab and start the extras */
  _onReady(info) {
    this.status = "connected";
    this._everConnected = true;
    this._authAsked = false;
    /* save-and-connect: the dial really succeeded, record the history entry */
    if (this._historyToSave) {
      const sess = this._historyToSave;
      this._historyToSave = null;
      saveHistorySession(sess);
    }
    if (info) {
      if (info.id) this._setId(info.id);
      if (info.byte_backspace !== undefined) this.byteBackspace = !!info.byte_backspace;
      this._leReset();
      if (info.title) {
        this.title = info.title;
        $(".t-title", this.chip).textContent = info.title;
        this.chip.title = info.title;
      }
    }
    this.chip.classList.remove("connecting");
    this.hideOverlay();
    if (this.connKey && app.connPending.get(this.connKey) === this) app.connPending.delete(this.connKey);
    updateStatusbar();
    if (this.kind === "ssh") {
      monitor.refresh();
      if (this.sftp) { this.sftp.reset(); this.sftp.pollCwd(); }
    }
  }

  onClosed(error) {
    this.deadByServer = true;
    this.status = "closed";
    this.chip.classList.remove("connecting");
    if (this.connKey && app.connPending.get(this.connKey) === this) app.connPending.delete(this.connKey);
    const failed = !this._everConnected;
    this._enterDead("reconnect", error || "", failed ? "连接失败" : null);
    updateStatusbar();
    /* no stored/valid password: offer one instead of a dead end */
    if (failed && error && /auth|password|publickey/i.test(error) && !this._authAsked) {
      this._authAsked = true;
      this._askPassword();
    }
  }

  /* ask for a password and re-dial the same tab (auth failures only) */
  _askPassword() {
    const p = this.params || {};
    const host = (p.host || "") + (p.port && p.port !== 22 ? ":" + p.port : "");
    const { backdrop, modal } = openModal(`
      <div class="modal-head"><span>认证失败 · ${escHtml(host)}</span><button class="m-close">×</button></div>
      <div class="modal-body">
        <div class="form-row"><label>密码</label><div class="pw-field">
          <input type="password" class="pw-input" placeholder="${escHtml(p.username || "root")} 的登录密码">
          <button type="button" class="pw-eye" title="显示密码">👁</button></div></div>
        <div class="form-hint sa-err" style="color:var(--danger)"></div>
      </div>
      <div class="modal-foot">
        <button class="btn sa-cancel">取消</button>
        <button class="btn primary sa-ok">重新连接</button>
      </div>`);
    const pwInput = $(".pw-input", modal);
    wirePwEyes(modal);
    setTimeout(() => pwInput.focus(), 50);
    const done = (pw) => {
      backdrop.remove();
      this._authAsked = false;
      if (pw == null) return;
      this.params.password = pw;
      this._everConnected = false;
      this._retryDead();
    };
    $(".sa-cancel", modal).addEventListener("click", () => done(null));
    $(".m-close", modal).addEventListener("click", () => done(null));
    $(".sa-ok", modal).addEventListener("click", () => done(pwInput.value));
    pwInput.addEventListener("keydown", (e) => { if (e.key === "Enter") done(pwInput.value); });
  }

  /* ---- disconnected session, MobaXterm style ----
     No blocking overlay, so the scrollback can still be scrolled/selected.
     Only "R" does something (re-attach / reconnect); every other key is
     swallowed here, which also stops Ctrl+W from closing the tab. */
  _enterDead(mode, detail, labelOverride) {
    if (this._dead) return;
    this._dead = true;
    this._deadMode = mode;
    this.hideOverlay();
    /* a guest program (ipmitool SOL, BIOS setup, vim…) may have left the
       terminal in an alternate screen or with hidden cursor: restore before
       printing the disconnect banner so the last output stays readable. */
    this._restoreTerminalState();
    const label = labelOverride || (mode === "attach"
      ? "连接已断开"
      : (this.kind === "local" ? "进程已退出" : "会话已结束"));
    const why = detail ? connErrorText(detail) : "";
    const act = mode === "attach" ? "重新附加" : "重新连接";
    const banner = "\r\n\x1b[2m── " + label + (why ? "：" + why : "") +
      " · 按 R " + act + " ──\x1b[0m\r\n";
    /* a SOL/BIOS/SBMC guest can leave the cursor parked somewhere in the
       middle or at the top of the screen (absolute cursor addressing, hidden
       cursor, scroll region).  Wait for queued output to finish, reset the
       scroll margins, then print the banner right below the last real line
       instead of wherever the guest left the cursor. */
    const printBanner = () => {
      try {
        this.term.write(this._deadBannerCursorSeq() + banner);
      } catch (_) { }
    };
    try {
      this.term.write("\x1b[r", printBanner);
    } catch (_) {
      printBanner();
    }

    const bar = el("div", "dead-bar");
    bar.append(el("span", "dead-msg", label + (why ? "：" + why : "")));
    const k = el("kbd", "", "R");
    bar.append(el("span", "", "按"));
    bar.append(k);
    bar.append(el("span", "", act));
    const go = el("span", "dead-act", "立即" + act);
    go.addEventListener("click", () => this._retryDead());
    bar.append(go);
    const x = el("span", "dead-close", "关闭标签");
    x.addEventListener("click", () => this.close());
    bar.append(x);
    if (detail) bar.title = detail;
    this.deadBar = bar;
    this.wrap.append(bar);

    /* capture phase: nothing reaches xterm or the global shortcuts */
    this._deadKey = (ev) => {
      if (!this._dead || app.activeId !== this.id) return;
      const t = ev.target;
      const tag = (t && t.tagName || "").toUpperCase();
      const inPane = !!(t && this.pane && this.pane.contains(t));
      if (!inPane && (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t && t.isContentEditable))) return;
      const plain = !ev.ctrlKey && !ev.metaKey && !ev.altKey;
      ev.preventDefault();
      ev.stopPropagation();
      if (plain && (ev.key === "r" || ev.key === "R")) this._retryDead();
    };
    document.addEventListener("keydown", this._deadKey, true);
  }

  _retryDead() {
    if (!this._dead) return;
    const mode = this._deadMode;
    this._exitDead();
    this.deadByServer = false;
    this.status = "connecting";
    if (this.kind === "ssh" && mode !== "attach") this._showConnecting();
    updateStatusbar();
    if (mode === "attach") this.connectWs();
    else this.reconnect();
  }

  _exitDead() {
    if (!this._dead && !this.deadBar && !this._deadKey) return;
    this._dead = false;
    if (this._deadKey) {
      document.removeEventListener("keydown", this._deadKey, true);
      this._deadKey = null;
    }
    if (this.deadBar) { this.deadBar.remove(); this.deadBar = null; }
  }

  /* ---- C/POSIX-locale line-editor output repair ----
     readline in a single-byte locale treats every UTF-8 byte as one column:
     a backspace run is a byte count (not display columns), and a redraw can
     start in the middle of a multibyte character (the common leading bytes
     are assumed to still be on screen).  Convert those runs to real column
     moves and re-attach the dropped leading bytes before xterm sees them. */
  /* ---- local line-editing shim for byte-mode shells ----
     readline in a single-byte locale tracks the edit buffer by byte, so a
     cursor move / delete inside UTF-8 text lands in the middle of a character.
     Keep the current command line locally for such shells: cursor moves are
     done on screen, edits are replayed at end-of-line via Ctrl-U/Ctrl-K. */
  _leReset() {
    const le = this._le;
    le.active = false;
    le.synced = true;
    le.remoteCur = 0;
    le.chars = [];
    le.cur = 0;
    le.historySync = false;
    le.restorePending = false;
    le.rewrite = null;
    this._leOutSeq++;
    if (this._leIdleTimer) { clearTimeout(this._leIdleTimer); this._leIdleTimer = null; }
  }

  _leStart() {
    const le = this._le;
    if (le.active) return;
    let cx = 0;
    try {
      const b = this.term.buffer.active;
      if (b && b.type !== "alternate") cx = b.cursorX;
    } catch (_) { }
    le.active = true;
    le.synced = true;
    le.remoteCur = 0;
    le.chars = [];
    le.cur = 0;
    le.promptCol = cx;
    le.historySync = false;
    le.restorePending = false;
    le.rewrite = null;
  }

  _leOutputTick() {
    this._leOutSeq++;
    const le = this._le;
    if (le.active && le.historySync) this._leArmIdle();
  }

  _leArmIdle() {
    const seq = this._leOutSeq;
    if (this._leIdleTimer) clearTimeout(this._leIdleTimer);
    this._leIdleTimer = setTimeout(() => {
      this._leIdleTimer = null;
      if (seq !== this._leOutSeq) return;
      if (this._outBusy || this._outOps.length) { this._leArmIdle(); return; }
      this._leRunIdle();
    }, 60);
  }

  _leRunIdle() {
    const le = this._le;
    if (!le.active) return;
    if (le.historySync) {
      le.historySync = false;
      le.restorePending = false;
      le.rewrite = null;
      this._leSyncFromScreen();
    }
  }

  _leSyncFromScreen() {
    const le = this._le;
    let b;
    try { b = this.term.buffer.active; } catch (_) { return; }
    if (!b || b.type === "alternate") return;
    const line = b.getLine(b.baseY + b.cursorY);
    if (!line) return;
    const start = le.promptCol;
    const end = Math.max(start, b.cursorX);
    const chars = [];
    for (let col = start; col < end;) {
      const cell = line.getCell(col);
      if (!cell) { col++; continue; }
      const w = cell.getWidth();
      if (w === 0) { col++; continue; }
      let ch = cell.getChars();
      if (!ch) ch = " ";
      chars.push(ch);
      col += w > 0 ? w : 1;
    }
    while (chars.length && chars[chars.length - 1] === " ") chars.pop();
    le.chars = chars;
    le.cur = chars.length;
    le.remoteCur = chars.length;
    le.synced = true;
    le.restorePending = false;
    le.rewrite = null;
  }

  _leRewrite() {
    const le = this._le;
    const text = le.chars.join("");
    le.historySync = false;
    le.remoteCur = le.chars.length;
    le.synced = (le.cur === le.chars.length);
    le.restorePending = (le.cur < le.chars.length);
    this._leOutSeq++;
    if (this._leIdleTimer) { clearTimeout(this._leIdleTimer); this._leIdleTimer = null; }
    if (!this._wsOpen()) return;
    const raw = enc.encode(text);
    const out = new Uint8Array(raw.length * 2 + 2);
    let n = 0;
    out[n++] = 0x15;
    out[n++] = 0x0b;
    /* quote every non-ASCII byte with Ctrl-V: readline in a C locale turns
       high-bit bytes into meta prefixes when they start a fresh line, while
       quoted-insert stores the UTF-8 bytes literally */
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] >= 0x80) out[n++] = 0x16;
      out[n++] = raw[i];
    }
    this.ws.send(out.subarray(0, n));
    /* wait for the full line echo before moving the cursor back to the
       edit position: Ctrl-U/redraw output can arrive in separate chunks */
    le.rewrite = text ? { expect: raw, tail: [] } : null;
  }

  _leQueueDisplay(str) {
    if (!str) return;
    this._outOps.push({ type: "raw", bytes: enc.encode(str) });
    this._pumpOutput();
  }

  _leMoveDisplayToRemote() {
    const le = this._le;
    const pending = !!le.rewrite || le.restorePending;
    if (!pending) {
      const a = Math.min(le.cur, le.remoteCur), b = Math.max(le.cur, le.remoteCur);
      let cols = 0;
      for (let i = a; i < b; i++) cols += charDisplayWidth(le.chars[i]);
      if (cols) this._leQueueDisplay(le.remoteCur > le.cur
        ? (cols === 1 ? "\x1b[C" : "\x1b[" + cols + "C")
        : "\b".repeat(cols));
    }
    return pending;
  }

  _leMoveTo(cur) {
    const le = this._le;
    cur = Math.max(0, Math.min(le.chars.length, cur));
    if (cur === le.cur) return;
    const old = le.cur;
    const a = Math.min(old, cur), b = Math.max(old, cur);
    let cols = 0;
    for (let i = a; i < b; i++) cols += charDisplayWidth(le.chars[i]);
    le.cur = cur;
    le.synced = (le.remoteCur === le.cur);
    if (le.rewrite || le.restorePending) {
      /* a rewritten line is still on its way: apply the final cursor
         position after its echo arrives */
      le.restorePending = true;
      return;
    }
    if (!cols) return;
    if (cur < old) this._leQueueDisplay("\b".repeat(cols));
    else this._leQueueDisplay(cols === 1 ? "\x1b[C" : "\x1b[" + cols + "C");
  }

  _leInsertText(text) {
    const le = this._le;
    this._leStart();
    const oldCur = le.cur;
    const oldLine = le.chars.join("");
    const ins = Array.from(text);
    /* non-ASCII input is always replayed as one complete line: readline in a
       C locale corrupts UTF-8 when its bytes arrive as a separate pty write.
       Once a line contains non-ASCII text, keep it on the rewrite path too so
       the remote byte cursor never diverges from what is on screen. */
    const canPass = le.synced && isAsciiStr(oldLine) && isAsciiStr(text);
    if (canPass) {
      le.chars.splice(oldCur, 0, ...ins);
      le.cur = oldCur + ins.length;
      le.remoteCur = le.cur;
      le.synced = true;
      if (this._wsOpen()) this.ws.send(enc.encode(text));
      return;
    }
    this._leMoveDisplayToRemote();
    le.chars.splice(oldCur, 0, ...ins);
    le.cur = oldCur + ins.length;
    this._leRewrite();
  }

  _leArrow(dir) {
    const le = this._le;
    this._leStart();
    if (dir < 0) {
      if (le.cur <= 0) return;
      const oldLine = le.chars.join("");
      if (le.synced && isAsciiStr(oldLine)) {
        le.cur--; le.remoteCur--;
        if (this._wsOpen()) this.ws.send(enc.encode("\x1b[D"));
      } else this._leMoveTo(le.cur - 1);
    } else {
      if (le.cur >= le.chars.length) return;
      const oldLine = le.chars.join("");
      if (le.synced && isAsciiStr(oldLine)) {
        le.cur++; le.remoteCur = le.cur;
        if (this._wsOpen()) this.ws.send(enc.encode("\x1b[C"));
      } else this._leMoveTo(le.cur + 1);
    }
  }

  _leBackspace() {
    const le = this._le;
    this._leStart();
    if (le.cur <= 0) return;
    const oldLine = le.chars.join("");
    const canPass = le.synced && isAsciiStr(oldLine);
    if (canPass) {
      le.chars.splice(le.cur - 1, 1);
      le.cur--;
      le.remoteCur = le.cur;
      if (this._wsOpen()) this.ws.send(enc.encode("\x7f"));
      return;
    }
    this._leMoveDisplayToRemote();
    le.chars.splice(le.cur - 1, 1);
    le.cur--;
    this._leRewrite();
  }

  _leDelete() {
    const le = this._le;
    this._leStart();
    if (le.cur >= le.chars.length) return;
    const oldLine = le.chars.join("");
    const canPass = le.synced && isAsciiStr(oldLine);
    if (canPass) {
      le.chars.splice(le.cur, 1);
      if (this._wsOpen()) this.ws.send(enc.encode("\x1b[3~"));
      return;
    }
    this._leMoveDisplayToRemote();
    le.chars.splice(le.cur, 1);
    this._leRewrite();
  }

  _leKill(kind) {
    const le = this._le;
    this._leStart();
    const oldLine = le.chars.join("");
    const canPass = le.synced && isAsciiStr(oldLine);
    if (kind === "u") {
      if (le.cur <= 0) return;
      if (!canPass) this._leMoveDisplayToRemote();
      le.chars.splice(0, le.cur);
      le.cur = 0;
      if (canPass) {
        le.remoteCur = 0;
        if (this._wsOpen()) this.ws.send(enc.encode("\x15"));
      } else this._leRewrite();
    } else if (kind === "k") {
      if (le.cur >= le.chars.length) return;
      if (!canPass) this._leMoveDisplayToRemote();
      le.chars.splice(le.cur);
      if (canPass) {
        if (this._wsOpen()) this.ws.send(enc.encode("\x0b"));
      } else this._leRewrite();
    } else if (kind === "w") {
      if (le.cur <= 0) return;
      let i = le.cur;
      while (i > 0 && /\s/.test(le.chars[i - 1])) i--;
      while (i > 0 && !/\s/.test(le.chars[i - 1])) i--;
      if (i === le.cur) return;
      if (!canPass) this._leMoveDisplayToRemote();
      le.chars.splice(i, le.cur - i);
      le.cur = i;
      if (canPass) {
        le.remoteCur = le.cur;
        if (this._wsOpen()) this.ws.send(enc.encode("\x17"));
      } else this._leRewrite();
    }
  }

  _leMoveEdge(toEnd) {
    const le = this._le;
    this._leStart();
    const target = toEnd ? le.chars.length : 0;
    if (target === le.cur) return;
    const oldLine = le.chars.join("");
    if (le.synced && isAsciiStr(oldLine)) {
      le.cur = target; le.remoteCur = target;
      if (this._wsOpen()) this.ws.send(enc.encode(toEnd ? "\x05" : "\x01"));
    } else this._leMoveTo(target);
  }

  _lePrepareRemoteOp() {
    const le = this._le;
    this._leMoveDisplayToRemote();
    le.rewrite = null;
    le.restorePending = false;
  }

  _leHistoryNav() {
    const le = this._le;
    this._leStart();
    this._lePrepareRemoteOp();
    le.historySync = true;
    this._leOutSeq++;
    this._leArmIdle();
  }

  _handleByteModeInput(s) {
    if (!s) return false;
    const le = this._le;
    if (s === "\r" || s === "\n") { this._leReset(); return false; }
    if (s === "\x03") { this._leReset(); return false; }
    if (s === "\x7f" || s === "\x08") { this._leBackspace(); return true; }
    if (s === "\x1b[D" || s === "\x1bOD") { this._leArrow(-1); return true; }
    if (s === "\x1b[C" || s === "\x1bOC") { this._leArrow(1); return true; }
    if (s === "\x1b[A" || s === "\x1bOA" || s === "\x1b[B" || s === "\x1bOB") {
      this._leHistoryNav();
      return false;
    }
    if (s === "\x1b[3~") { this._leDelete(); return true; }
    if (s === "\x1b[H" || s === "\x1bOH" || s === "\x1b[1~") { this._leMoveEdge(false); return true; }
    if (s === "\x1b[F" || s === "\x1bOF" || s === "\x1b[4~") { this._leMoveEdge(true); return true; }
    if (s === "\x01") { this._leMoveEdge(false); return true; }
    if (s === "\x05") { this._leMoveEdge(true); return true; }
    if (s === "\x15") { this._leKill("u"); return true; }
    if (s === "\x0b") { this._leKill("k"); return true; }
    if (s === "\x17") { this._leKill("w"); return true; }
    if (s === "\t") {
      if (le.active) {
        this._lePrepareRemoteOp();
        le.historySync = true;
        this._leArmIdle();
      }
      return false;
    }
    if (!/[\x00-\x1F\x7F]/.test(s)) {
      this._leInsertText(s);
      return true;
    }
    this._leReset();
    return false;
  }

  _enqueueOutput(octets) {
    const bytes = octets instanceof Uint8Array ? octets : new Uint8Array(octets);
    const le = this._le;
    this._leOutputTick();
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== 8) continue;
      if (i > start) this._outOps.push({ type: "text", bytes: bytes.slice(start, i) });
      let j = i;
      while (j < bytes.length && bytes[j] === 8) j++;
      this._outOps.push({ type: "bs", count: j - i });
      i = j - 1;
      start = j;
    }
    if (start < bytes.length) this._outOps.push({ type: "text", bytes: bytes.slice(start) });
    if (le.active && le.rewrite) {
      const rw = le.rewrite;
      for (const b of bytes) rw.tail.push(b);
      const need = rw.expect.length;
      const cap = need + 64;
      if (rw.tail.length > cap) rw.tail.splice(0, rw.tail.length - cap);
      if (need && rw.tail.length >= need) {
        const off = rw.tail.length - need;
        let match = true;
        for (let i = 0; i < need; i++) {
          if (rw.tail[off + i] !== rw.expect[i]) { match = false; break; }
        }
        if (match) {
          le.rewrite = null;
          if (le.restorePending) {
            le.restorePending = false;
            let cols = 0;
            for (let i = le.cur; i < le.chars.length; i++) cols += charDisplayWidth(le.chars[i]);
            le.synced = (le.remoteCur === le.cur);
            if (cols > 0) this._outOps.push({ type: "raw", bytes: enc.encode("\b".repeat(cols)) });
          }
        }
      }
    }
    this._pumpOutput();
  }

  _pumpOutput() {
    if (this._outBusy) return;
    while (this._outOps.length) {
      let op = this._outOps.shift();
      if (op.type === "bs" && this._contRepair) {
        /* a backspace arrived while a split-character repair was waiting:
           emit the held bytes untouched and handle the backspace normally */
        const held = this._contRepair.pending;
        this._contRepair = null;
        this._bsOldBytes = null;
        this._outOps.unshift(op);
        op = { type: "text", bytes: held, raw: true };
      }
      let data;
      if (op.type === "bs") data = this._byteBackspaces(op.count);
      else if (op.type === "raw") data = op.bytes;
      else data = op.raw ? op.bytes : this._repairTextBytes(op.bytes);
      if (!data || !data.length) continue;
      this._outBusy = true;
      try {
        this.term.write(data, () => {
          this._outBusy = false;
          this._pumpOutput();
        });
      } catch (_) {
        this._outBusy = false;
      }
      return;
    }
    if (this.byteBackspace && this._le.active && this._le.historySync) this._leArmIdle();
  }

  _byteBackspaces(count) {
    try {
      const b = this.term.buffer.active;
      if (!b || b.type === "alternate") {
        this._bsOldBytes = null;
        return "\b".repeat(count);
      }
      const line = b.getLine(b.baseY + b.cursorY);
      const cx = b.cursorX;
      if (!line || cx <= 0) { this._bsOldBytes = null; return ""; }
      const chars = [];
      let col = 0;
      while (col < cx) {
        const cell = line.getCell(col);
        if (!cell) { col++; continue; }
        const w = cell.getWidth();
        if (w === 0) { col++; continue; }
        const ch = cell.getChars();
        chars.push({ col, bytes: utf8ByteLen(ch) || (w > 0 ? w : 1) });
        col += w > 0 ? w : 1;
      }
      if (!chars.length) { this._bsOldBytes = null; return "\b".repeat(Math.min(count, cx)); }
      let budget = count, idx = chars.length - 1, target = cx;
      while (budget > 0 && idx >= 0) {
        const c = chars[idx--];
        if (budget >= c.bytes) { budget -= c.bytes; target = c.col; }
        else { target = c.col; budget = 0; }
      }
      if (target < cx) {
        const cell = line.getCell(target);
        const ch = cell && cell.getWidth() > 0 ? cell.getChars() : "";
        this._bsOldBytes = ch ? enc.encode(ch) : null;
      } else {
        this._bsOldBytes = null;
      }
      const moved = cx - target;
      if (moved <= 0) return "";
      return "\b".repeat(moved);
    } catch (_) {
      this._bsOldBytes = null;
      return "\b".repeat(count);
    }
  }

  _repairTextBytes(bytes) {
    if (!bytes || !bytes.length) return null;
    let oldBytes = this._bsOldBytes;
    let buf = bytes;
    if (this._contRepair) {
      oldBytes = this._contRepair.oldBytes;
      buf = this._concatBytes(this._contRepair.pending, bytes);
      this._contRepair = null;
    }
    this._bsOldBytes = null;
    if (!oldBytes || oldBytes.length <= 1) return buf;
    const isCont = (x) => x >= 0x80 && x <= 0xBF;
    if (!isCont(buf[0])) return buf;
    let m = 0;
    while (m < buf.length && isCont(buf[m])) m++;
    if (m === buf.length && m < oldBytes.length - 1) {
      this._contRepair = { oldBytes, pending: buf };
      return null;
    }
    if (m > oldBytes.length - 1) m = oldBytes.length - 1;
    const k = oldBytes.length - m;
    const out = new Uint8Array(k + buf.length);
    out.set(oldBytes.subarray(0, k), 0);
    out.set(buf, k);
    return out;
  }

  /* ---- full-session transcript (independent of xterm scrollback) ---- */
  _captureOutput(bytes) {
    if (!bytes || !bytes.length) return;
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    this._transcript.push(copy);
    this._transcriptLen += copy.length;
    while (this._transcriptLen > this.TRANSCRIPT_MAX && this._transcript.length > 1) {
      this._transcriptLen -= this._transcript.shift().length;
    }
  }

  getTranscriptText() {
    if (!this._transcriptLen) return "";
    const all = new Uint8Array(this._transcriptLen);
    let off = 0;
    for (const c of this._transcript) { all.set(c, off); off += c.length; }
    let raw = "";
    try { raw = new TextDecoder("utf-8", { fatal: false }).decode(all); } catch (_) { raw = ""; }
    return terminalLogText(raw);
  }

  /* Leave whichever alternate screen / scroll region / keypad mode the guest
     program used, otherwise a BIOS/SOL tool that exits without restoring the
     terminal leaves the shell prompt garbled ("display abnormal"). */
  _restoreTerminalState() {
    try {
      /* \x1b[r resets DECSTBM scroll margins: without it a guest that set a
         scroll region leaves the next writes trapped in that region. */
      this.term.write("\x1b[?1049l\x1b[?47l\x1b[?1047l\x1b[r\x1b[?6l\x1b[?7h\x1b[?25h\x1b[4l\x1b[0m\x1b[?1l\x1b>");
    } catch (_) { }
  }

  /* move the cursor to the line just below the last non-empty buffer line */
  _deadBannerCursorSeq() {
    try {
      const b = this.term.buffer.active;
      if (!b) return "";
      let last = b.length - 1;
      while (last >= 0) {
        const ln = b.getLine(last);
        const t = ln ? ln.translateToString(true) : "";
        if (t && t.trim()) break;
        last--;
      }
      if (last >= 0 && last >= b.baseY) {
        const rows = this.term.rows || 24;
        const row = Math.max(1, Math.min(rows, last - b.baseY + 1));
        return "\x1b[" + row + ";1H";
      }
    } catch (_) { }
    return "";
  }

  resetDisplay() {
    this._restoreTerminalState();
    try { this.term.write("\r\n"); } catch (_) { }
    toast("已重置终端显示", "ok", 1500);
    try { this.term.focus(); } catch (_) { }
  }

  /* ---- reconnect history: keep what the previous session printed ---- */
  /* Serialise the buffer (scrollback + screen) back to ANSI text so it can be
     re-printed after the new session clears the screen.  Trailing blank lines
     are dropped and the length is capped so a huge buffer stays cheap. */
  snapshotAnsi(maxLines = 600) {
    let b = null;
    try { b = this.term.buffer.active; } catch (_) { return ""; }
    if (!b) return "";
    let end = b.length;
    while (end > 0) {
      const ln = b.getLine(end - 1);
      const t = ln ? ln.translateToString(true) : "";
      if (t && t.trim()) break;
      end--;
    }
    const start = Math.max(0, end - maxLines);
    const out = [];
    for (let y = start; y < end; y++) {
      const ln = b.getLine(y);
      if (!ln) continue;
      out.push(this._lineAnsi(ln));
    }
    return out.join("\r\n").replace(/[ \t]+$/gm, "");
  }

  /* one buffer line -> ANSI string (colours kept, trailing spaces dropped) */
  _lineAnsi(line) {
    const cells = [];
    let lastNonSpace = -1;
    const cols = line.length;
    for (let x = 0; x < cols; x++) {
      let cell = null;
      try { cell = line.getCell(x); } catch (_) { break; }
      if (!cell) break;
      let w = 1;
      try { w = cell.getWidth(); } catch (_) { }
      if (w === 0) continue;               /* second half of a wide char */
      const ch = cell.getChars() || " ";
      let sgr = "";
      try { sgr = this._cellSgr(cell); } catch (_) { sgr = ""; }
      cells.push({ ch: w > 1 ? ch + " " : ch, sgr: sgr });
      if (ch.trim()) lastNonSpace = cells.length - 1;
    }
    let s = "";
    let cur = "";
    for (let i = 0; i <= lastNonSpace; i++) {
      const c = cells[i];
      if (c.sgr !== cur) { s += c.sgr || "\x1b[0m"; cur = c.sgr; }
      s += c.ch;
    }
    if (cur) s += "\x1b[0m";
    return s;
  }

  /* minimal SGR for one cell: just what coloured command output needs */
  _cellSgr(cell) {
    const p = [];
    try {
      if (cell.isBold() ) p.push("1");
      if (cell.isDim()) p.push("2");
      if (cell.isItalic()) p.push("3");
      if (cell.isUnderline()) p.push("4");
      if (cell.isInverse()) p.push("7");
      if (cell.isFgPalette()) p.push("38;5;" + cell.getFgColor());
      else if (cell.isFgRGB()) {
        const v = cell.getFgColor();
        p.push("38;2;" + ((v >> 16) & 255) + ";" + ((v >> 8) & 255) + ";" + (v & 255));
      }
      if (cell.isBgPalette()) p.push("48;5;" + cell.getBgColor());
      else if (cell.isBgRGB()) {
        const v = cell.getBgColor();
        p.push("48;2;" + ((v >> 16) & 255) + ";" + ((v >> 8) & 255) + ";" + (v & 255));
      }
    } catch (_) { return ""; }
    return p.length ? "\x1b[" + p.join(";") + "m" : "";
  }

  /* Bytes arriving while we wait for SSH_INIT_MARK: pass through everything
     before the marker, then replay the snapshot, then the rest. */
  _feedReplay(chunk) {
    const mark = this._markBytes || (this._markBytes = new TextEncoder().encode(SSH_INIT_MARK));
    const buf = this._replayBuf ? this._concatBytes(this._replayBuf, chunk) : chunk;
    const idx = this._indexOfBytes(buf, mark);
    if (idx < 0) {
      const keep = Math.min(buf.length, mark.length - 1);
      this._replayBuf = buf.slice(buf.length - keep);
      return buf.slice(0, buf.length - keep);
    }
    this._replayPending = false;
    this._replayBuf = null;
    if (this._replayTimer) { clearTimeout(this._replayTimer); this._replayTimer = null; }
    const before = buf.slice(0, idx);
    if (before.length) { try { this.sentry.consume(before); } catch (_) { } }
    this._writeReplay();
    return buf.slice(idx + mark.length);
  }

  _concatBytes(a, b) {
    const r = new Uint8Array(a.length + b.length);
    r.set(a, 0);
    r.set(b, a.length);
    return r;
  }

  _indexOfBytes(buf, mark) {
    outer:
    for (let i = 0; i + mark.length <= buf.length; i++) {
      for (let j = 0; j < mark.length; j++) if (buf[i + j] !== mark[j]) continue outer;
      return i;
    }
    return -1;
  }

  /* print the saved output, fenced by dim separator lines */
  _writeReplay() {
    const snap = this._replay;
    this._replay = null;
    if (!snap) return;
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    const bar = "\x1b[2m" + "-".repeat(16);
    try {
      this.term.write("\r\n" + bar + " 上次输出 · 已重新连接（" + hh + "） " + "-".repeat(16) + "\x1b[0m\r\n");
      this.term.write(snap + "\r\n");
      this.term.write(bar + " 新会话 " + "-".repeat(16) + "\x1b[0m\r\n");
    } catch (_) { }
  }


  /* keep app.tabs / app.activeId in sync when the backend hands out a new id */
  _setId(nid) {
    if (!nid || nid === this.id) return;
    const old = this.id;
    app.tabs.delete(old);
    this.id = nid;
    app.tabs.set(nid, this);
    if (app.activeId === old) app.activeId = nid;
  }

  async reconnect() {
    this._exitDead();
    /* keep what the old session printed: snapshot it before tearing down */
    let snap = "";
    try { snap = this.snapshotAnsi(); } catch (_) { snap = ""; }
    /* wipe the viewport but keep the scrollback: a freshly reconnected guest
       (BMC/SOL login banner, BIOS console…) redraws itself with absolute
       cursor positioning and assumes an empty screen - leftovers from the
       dead session would interleave with its banner.  (\x1b[2J only clears
       the viewport; term.clear() would wipe the scrollback too.) */
    try { this.term.write("\x1b[H\x1b[2J"); } catch (_) { }
    try { await api("DELETE", `/api/tabs/${this.id}`); } catch (_) { }
    try {
      this.colorInit = (this.kind === "ssh" && settings.colorShell !== false) ? SSH_COLOR_INIT : null;
      this._replay = snap || null;
      this._replayBuf = null;
      this._replayPending = !!(snap && this.colorInit);
      const info = await api("POST", "/api/connect", Object.assign({ cols: this.cols, rows: this.rows }, this.params));
      const oldId = this.id;
      this._setId(info.id);
      this.title = info.title;
      this.status = info.status;
      this.deadByServer = false;
      this._everConnected = this.status === "connected";
      this._authAsked = false;
      if (this.connKey) app.connPending.set(this.connKey, this);
      $(".t-title", this.chip).textContent = this.title;
      this.chip.title = this.title;
      if (this.sftp) { this.sftp.cwd = ""; this.sftp.reset(); }
      try {
        if (aiPanel.targetId === oldId) aiPanel.targetId = this.id;
        aiPanel._refreshTabSelect();
      } catch (_) { }
      this.connectWs();
      if (this.kind === "ssh" && this.status !== "connected") this._showConnecting();
      if (this._replay && !this._replayPending) this._writeReplay();  /* no clear happens */
    } catch (e) {
      this._replay = null; this._replayPending = false;
      toast("重连失败: " + e.message, "error");
      this.onClosed(e.message);
    }
  }

  showOverlay(title, err, buttons) {
    this.overlay.innerHTML = "";
    this.overlay.append(el("div", "ov-title", title));
    if (err) this.overlay.append(el("div", "ov-err", err));
    const row = el("div", "ov-btns");
    row.style.display = "flex"; row.style.gap = "10px";
    for (const b of buttons) {
      const btn = el("button", "btn" + (b.primary ? " primary" : ""), b.label);
      btn.addEventListener("click", b.action);
      row.append(btn);
    }
    this.overlay.append(row);
    this.overlay.style.display = "flex";
  }
  hideOverlay() { this.overlay.style.display = "none"; }

  fit() {
    try { this.fitAddon.fit(); } catch (_) { }
  }
  activate() {
    $$(".pane").forEach((p) => p.classList.remove("active"));
    $$(".tab-chip").forEach((c) => c.classList.remove("active"));
    this.pane.classList.add("active");
    this.chip.classList.add("active");
    app.activeId = this.id;
    requestAnimationFrame(() => { this.fit(); this.term.focus(); });
    $("#btn-sftp").style.display = this.kind === "ssh" ? "" : "none";
    refreshSideFiles();
    monitor.refresh();
    updateStatusbar();
    /* search bar is open: move the search to this tab (clear old highlights) */
    if (!$("#searchbar").classList.contains("hidden")) {
      for (const o of app.tabs.values()) {
        if (o !== this && o.searchAddon) { try { o.searchAddon.clearDecorations(); } catch (_) { } }
      }
      if ($("#search-input").value) {
        setTimeout(() => { if (app.activeId === this.id) doSearch(false); }, 60);
      }
    }
  }
  /* `text` lets the context menu pass the selection it was opened on: xterm
     drops the highlight the moment it forwards anything to a mouse-reporting
     TUI, and the menu must still copy what the user saw selected */
  copySelection(text) {
    const sel = text != null ? text : this.term.getSelection();
    if (!sel) { toast("未选中文字", "info", 1400); return; }
    copyToClipboard(sel).then((ok) => {
      if (ok) toast("已复制", "ok", 1600);
      else toast("复制失败：浏览器拒绝了剪贴板写入，可改用 Ctrl+Shift+C", "error", 4000);
    });
  }
  paste() {
    navigator.clipboard.readText().then((t) => {
      if (t && this._wsOpen()) {
        this.ws.send(enc.encode(t));
        toast("已粘贴", "ok", 1600);
      }
      /* the clipboard-permission prompt can drop focus to <body>; take it
         back only if nothing else (AI box, find bar) claimed it meanwhile */
      const ae = document.activeElement;
      if (!ae || ae === document.body) this.term.focus();
    }).catch(() => toast("无法读取剪贴板（需授权）", "error"));
  }
  /* send a saved macro to this terminal; newlines become Enter presses */
  sendMacro(text, autoEnter = true) {
    if (this.zmodemActive || !this._wsOpen()) return false;
    const body = String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/\n/g, "\r");
    const payload = autoEnter ? body.replace(/\r$/, "") + "\r" : body;
    if (payload) this.ws.send(enc.encode(payload));
    this.term.focus();
    return true;
  }
  close() {
    if (this.userClosed) return;
    this.userClosed = true;
    this._exitDead();
    api("DELETE", `/api/tabs/${this.id}`).catch(() => { });
    try { this.ws && this.ws.close(); } catch (_) { }
    try { this._ro.disconnect(); } catch (_) { }
    try { this.term.dispose(); } catch (_) { }
    this.pane.remove();
    if (this.sftp) { this.sftp.dispose(); this.sftp.el.remove(); }
    if (this.connKey && app.connPending.get(this.connKey) === this) app.connPending.delete(this.connKey);
    if (this.connKey) app.connClaim.delete(this.connKey);
    this.chip.remove();
    app.tabs.delete(this.id);
    try {
      if (aiPanel.targetId === this.id) aiPanel.targetId = null;
      aiPanel._refreshTabSelect();
    } catch (_) { /* aiPanel not ready */ }
    if (app.activeId === this.id) {
      const rest = Array.from(app.tabs.values());
      if (rest.length) rest[rest.length - 1].activate();
      else { app.activeId = null; updateStatusbar(); }
    }
    refreshSideFiles();
    monitor.refresh();
  }

  onZmodem(detection) {
    let zsession = null;
    try { zsession = detection.confirm(); } catch (e) { toast("zmodem: " + e, "error"); return; }
    this.zmodemActive = true;
    if (zsession.type === "send") {
      /* remote is sending (sz on server) — receive & save */
      zsession.on("offer", (xfer) => {
        const name = xfer.get_details().name;
        xfer.accept().then(() => {
          try {
            Zmodem.Browser.save_to_disk(xfer.get_payloads(), name);
            toast("已接收: " + name, "ok");
          } catch (e) { toast("保存失败: " + e, "error"); }
        }).catch((e) => {
          toast("接收失败: " + e, "error");
          try { xfer.skip(); } catch (_) { }
        });
      });
      zsession.on("session_end", () => { this.zmodemActive = false; });
      zsession.start();
      toast("检测到 sz 传输，接收中…");
    } else {
      /* remote ran rz — pick files to send */
      const input = document.createElement("input");
      input.type = "file"; input.multiple = true;
      input.onchange = () => {
        const files = Array.from(input.files || []);
        if (!files.length) { try { zsession.abort(); } catch (_) { } this.zmodemActive = false; return; }
        Zmodem.Browser.send_files(zsession, files)
          .then(() => toast("已发送 " + files.length + " 个文件", "ok"))
          .catch((e) => toast("发送失败: " + e, "error"));
      };
      input.click();
    }
  }
}

/* ============================ server monitor bar ============================ */
/* absolute warn/crit thresholds per metric; the network bar is handled
   separately because it is scaled against the link speed, not 100% */
const MON_TH = {
  cpu: { warn: 80, crit: 95 },
  mem: { warn: 85, crit: 95 },
  swap: { warn: 70, crit: 90 },
  disk: { warn: 80, crit: 90 },
};
const NET_MIN_PEAK = 1048576;  /* 1 MB/s floor for the auto-scale */

const monitor = new (class Monitor {
  constructor() {
    this.el = $("#monitor");
    this.enabled = localStorage.getItem("windlite.monitor") !== "0";
    this.netPeak = NET_MIN_PEAK;   /* auto scale when link speed is unknown */
    this.levels = {};              /* metric -> current warn/crit class */
    this.timer = null;
    if (this.enabled) this.el.classList.remove("hidden");
    $("#btn-monitor").addEventListener("click", () => this.setEnabled(!this.enabled));
    $("#mon-close").addEventListener("click", () => this.setEnabled(false));
  }
  setEnabled(v) {
    this.enabled = v;
    localStorage.setItem("windlite.monitor", v ? "1" : "0");
    this.el.classList.toggle("hidden", !v);
    if (v) this.start();
    else this.stop();
  }
  start() {
    this.stop();
    this.tick();
    this.timer = setInterval(() => this.tick(), 3000);
  }
  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  /* called on tab switch / connect / close */
  refresh() {
    const t = activeTab();
    if (this.tabId !== (t && t.id)) {
      /* different host: drop the previous host's peak and colour state */
      this.tabId = t && t.id;
      this.levels = {};
      this.netPeak = NET_MIN_PEAK;
    }
    const ok = this.enabled && t && t.kind === "ssh" && t.status === "connected";
    if (ok) { this.el.classList.remove("hidden"); this.start(); }
    else { this.el.classList.add("hidden"); this.stop(); }
  }
  async tick() {
    const t = activeTab();
    if (!t || t.kind !== "ssh") return;
    let d;
    try { d = await api("GET", `/api/tabs/${t.id}/monitor`); }
    catch (_) { return; }
    this.render(d);
  }
  render(d) {
    $("#mon-sub").textContent =
      (d.host ? d.host + " · " : "") + (d.os || "") + " · " + (d.cores || "?") + " 核";
    const cells = [];
    /* CPU: fixed 0-100 bar */
    const cpu = (d.cpu_pct === null || d.cpu_pct === undefined) ? null : d.cpu_pct;
    cells.push(this.cell("CPU", cpu, cpu === null ? "采样中…" : cpu + "%", null, { key: "cpu" }));
    /* network: scale against the reported link speed when available; without
       one fall back to a slowly decaying peak with a 1 MB/s floor so ordinary
       traffic does not peg the bar (and turn it red) on every spike */
    const rx = d.net.rx, tx = d.net.tx, top = Math.max(rx, tx);
    const link = d.net.link || 0;
    let netPct, netTh;
    if (link > 0) {
      netPct = Math.round(100 * top / link);
      netTh = { warn: 70, crit: 90 };
    } else {
      this.netPeak = Math.max(top, this.netPeak * 0.85, NET_MIN_PEAK);
      netPct = Math.round(100 * top / this.netPeak);
      netTh = { warn: null };        /* relative scale: colour would be noise */
    }
    cells.push(this.cell("网络", netPct,
      "↓" + fmtRate(rx) + "  ↑" + fmtRate(tx), "accent2",
      { key: "net", warn: netTh.warn, crit: netTh.crit,
        tip: link > 0 ? `链路 ${fmtRate(link)}` : "按近期峰值缩放" }));
    cells.push(this.cell("内存", d.mem_pct,
      `${d.mem_pct}% · ${fmtSize(d.mem_used)} / ${fmtSize(d.mem_total)}`, null, { key: "mem" }));
    if (d.swap_total > 0) {
      const sp = Math.round(100 * d.swap_used / d.swap_total);
      cells.push(this.cell("Swap", sp,
        `${sp}% · ${fmtSize(d.swap_used)} / ${fmtSize(d.swap_total)}`, null, { key: "swap" }));
    }
    if (d.disk) cells.push(this.cell("磁盘 /", d.disk.pct,
      `${d.disk.pct}% · ${fmtSize(d.disk.used)} / ${fmtSize(d.disk.total)}`, null, { key: "disk" }));
    if (d.load) cells.push(this.cell("负载 (1/5/15)", null,
      d.load.map((x) => x.toFixed(2)).join("  ")));
    cells.push(this.cell("运行时间", null, fmtUptime(d.uptime)));
    const st = $("#mon-cells");
    st.innerHTML = "";
    for (const c of cells) st.append(c);
  }
  cell(name, pct, val, cls, opts) {
    opts = opts || {};
    const c = el("div", "mon-cell");
    c.append(el("div", "mc-name", name));
    if (pct !== null && pct !== undefined) {
      const bar = el("div", "mc-bar");
      const fill = el("div", "mc-fill" + (cls ? " " + cls : ""));
      fill.style.width = Math.min(100, Math.max(0, pct)) + "%";
      const level = this.level(opts.key || name, pct, opts);
      if (level) fill.classList.add(level);
      if (opts.tip) bar.title = opts.tip;
      bar.append(fill);
      c.append(bar);
    }
    c.append(el("div", "mc-val", val));
    return c;
  }
  /* warn/crit with hysteresis: a single 3 s spike may enter the level, but a
     small drop does not flip the colour back and forth */
  level(key, pct, opts) {
    const th = MON_TH[key] || MON_TH.cpu;
    const warn = "warn" in opts ? opts.warn : th.warn;
    const crit = "crit" in opts ? opts.crit : th.crit;
    if (warn === null) { this.levels[key] = ""; return ""; }
    const prev = this.levels[key] || "";
    let lv = "";
    if ((crit != null && pct >= crit) || (prev === "crit" && pct >= crit - 5)) lv = "crit";
    else if (pct >= warn || (prev === "warn" && pct >= warn - 5)) lv = "warn";
    this.levels[key] = lv;
    return lv;
  }
})();

/* ============================ AI assistant panel ============================ */
const aiPanel = new (class AIPanel {
  constructor() {
    this.el = $("#ai-panel");
    this.msgs = $("#ai-msgs");
    this.termLog = $("#ai-term-log");
    this.input = $("#ai-text");
    this.sendBtn = $("#ai-send");
    this.tabSelect = $("#ai-tab-select");
    this.busy = false;
    this.ws = null;
    this._thinking = null;
    this._cmdMap = {};
    this.targetId = null;   /* null = follow the active tab */
    this._ansiUp = window.AnsiUp ? new AnsiUp() : null;
    this._empty();

    this.tabSelect.addEventListener("change", () => {
      this.targetId = this.tabSelect.value ? Number(this.tabSelect.value) : null;
      this._markTarget();
      const t = this._targetTab();
      if (this.targetId != null && t) {
        this.addSys(`🎯 AI 命令将在「${t.title}」中执行`);
      } else {
        this.addSys("🎯 AI 命令将跟随当前激活的终端");
      }
    });

    $("#btn-ai").addEventListener("click", () => this.isVisible() ? this.hide() : this.show());
    $("#ai-close").addEventListener("click", () => this.hide());
    $("#ai-clear").addEventListener("click", () => { this._send({ action: "clear" }); this._empty(); });
    $("#ai-stop").addEventListener("click", () => this._send({ action: "stop" }));
    this.sendBtn.addEventListener("click", () => {
      /* while the AI is working the button doubles as the interrupt button */
      if (this.busy) this._send({ action: "stop" });
      else this.send();
    });
    this.input.addEventListener("keydown", (e) => {
      /* Enter sends, Shift+Enter inserts a newline */
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); this.send(); }
    });
    this._initTerm();
  }

  /* ---- AI terminal area (top): command executions with ANSI colors ---- */
  _initTerm() {
    const term = $("#ai-term");
    // persisted height / collapse state
    const h = parseInt(localStorage.getItem("wl_ai_term_h") || "", 10);
    if (h >= 60) term.style.height = h + "px";
    if (localStorage.getItem("wl_ai_term_collapsed") === "1") {
      this.el.classList.add("term-collapsed");
      $("#ai-term-toggle").textContent = "▸";
    }
    $("#ai-term-clear").addEventListener("click", () => { this.termLog.innerHTML = ""; });
    $("#ai-term-toggle").addEventListener("click", (e) => {
      const collapsed = this.el.classList.toggle("term-collapsed");
      e.target.textContent = collapsed ? "▸" : "▾";
      localStorage.setItem("wl_ai_term_collapsed", collapsed ? "1" : "0");
    });
    // drag the splitter to resize the terminal area
    const split = $("#ai-split");
    let drag = null;
    split.addEventListener("mousedown", (e) => {
      drag = { y: e.clientY, h: term.offsetHeight };
      split.classList.add("dragging");
      e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      /* divider follows the pointer: dragging down grows the terminal
         area (it sits above the splitter), dragging up grows the chat */
      const nh = Math.max(60, Math.min(drag.h + (e.clientY - drag.y), this.el.offsetHeight - 200));
      term.style.height = nh + "px";
    });
    window.addEventListener("mouseup", () => {
      if (!drag) return;
      drag = null;
      split.classList.remove("dragging");
      localStorage.setItem("wl_ai_term_h", String(term.offsetHeight));
    });
    /* VSCode-style junction: diagonal drag adjusts both axes at once.
       Right/down = panel narrower + AI terminal taller (each divider
       simply follows the pointer along its own axis). */
    const junction = $("#ai-junction");
    let jdrag = null;
    junction.addEventListener("mousedown", (e) => {
      jdrag = { x: e.clientX, y: e.clientY, w: this.el.offsetWidth, h: term.offsetHeight };
      junction.classList.add("dragging");
      document.body.style.userSelect = "none";
      e.preventDefault();
      e.stopPropagation();  /* don't also start the plain split drag */
    });
    window.addEventListener("mousemove", (e) => {
      if (!jdrag) return;
      const dx = e.clientX - jdrag.x, dy = e.clientY - jdrag.y;
      const nh = Math.max(60, Math.min(jdrag.h + dy, this.el.offsetHeight - 200));
      term.style.height = nh + "px";
      const nw = Math.max(320, Math.min(jdrag.w - dx, Math.round(window.innerWidth * 0.6)));
      this.el.style.width = nw + "px";
      this.el.style.minWidth = nw + "px";
    });
    window.addEventListener("mouseup", () => {
      if (!jdrag) return;
      jdrag = null;
      junction.classList.remove("dragging");
      document.body.style.userSelect = "";
      localStorage.setItem("wl_ai_term_h", String(term.offsetHeight));
      localStorage.setItem("wl_ai_panel_w", String(this.el.offsetWidth));
    });
  }

  _prompt() {
    const t = this._targetTab();
    return t && t.kind === "ssh" ? "$" : "PS>";
  }

  /* the tab the AI runs commands in: the explicitly selected one,
     otherwise whatever tab is currently active */
  _targetTab() {
    const t = this.targetId != null ? app.tabs.get(this.targetId) : null;
    return t || (typeof activeTab === "function" ? activeTab() : null);
  }

  /* rebuild the terminal picker from the open tabs */
  _refreshTabSelect() {
    const sel = this.tabSelect;
    if (!sel) return;
    if (this.targetId != null && !app.tabs.has(this.targetId)) this.targetId = null;
    sel.innerHTML = "";
    const follow = new Option("跟随当前标签", "");
    sel.append(follow);
    let i = 0;
    for (const t of app.tabs.values()) {
      i++;
      const o = new Option(`${i}. ${t.title}`, String(t.id));
      o.title = t.title;
      sel.append(o);
    }
    sel.value = this.targetId != null ? String(this.targetId) : "";
    this._markTarget();
  }

  /* put a small 🤖 marker on the chip of the AI target tab */
  _markTarget() {
    for (const t of app.tabs.values()) {
      if (t.chip) t.chip.classList.toggle("ai-target", t.id === this.targetId);
    }
  }

  addSys(text) {
    this._removeThinking();
    if (this.msgs.querySelector(".ai-empty")) this.msgs.innerHTML = "";
    const m = el("div", "ai-msg sys");
    m.textContent = text;
    this.msgs.append(m);
    this.scroll();
    return m;
  }

  _ansi(text) {
    const clean = (text || "").replace(/\r\n?/g, "\n");
    if (this._ansiUp) {
      try { return this._ansiUp.ansi_to_html(clean); } catch (_) { /* fall through */ }
    }
    const d = document.createElement("div");
    d.textContent = clean;
    return d.innerHTML;
  }

  termScroll() { this.termLog.scrollTop = this.termLog.scrollHeight; }
  isVisible() { return !this.el.classList.contains("hidden"); }
  show() {
    this.el.classList.remove("hidden");
    this._refreshTabSelect();
    this.connect();
    setTimeout(() => this.input.focus(), 60);
  }
  hide() {
    this.el.classList.add("hidden");
    if (this.ws) { try { this.ws.close(); } catch (_) { } this.ws = null; }
  }
  _empty() {
    this.msgs.innerHTML = "";
    const d = el("div", "ai-empty");
    d.innerHTML = "描述任务，AI 会在所选终端中执行命令并汇报结果<br>例如：查看磁盘占用，找出最大的 3 个目录<br><br>上方下拉框可选择目标终端（默认跟随当前标签），<br>也可在输入框发送 <code>/use</code> 查看终端列表并用 <code>/use 2</code> 切换<br><br>使用前请在 ⚙ 设置 → AI 助手 中完成配置<br>（支持 OpenAI 兼容 API）";
    this.msgs.append(d);
  }
  connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    this.ws = new WebSocket(`ws://${location.host}/ws/ai`);
    this.ws.onmessage = (ev) => {
      try { this.onMessage(JSON.parse(ev.data)); } catch (_) { }
    };
    this.ws.onclose = () => { this.ws = null; if (this.busy) this.setBusy(false); };
    this.ws.onerror = () => { try { this.ws && this.ws.close(); } catch (_) { } };
  }
  _send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  termContext() {
    const t = this._targetTab();
    if (!t || !t.term) return { tab_id: null, ctx: "" };
    const buf = t.term.buffer.active;
    const lines = [];
    for (let i = Math.max(0, buf.length - 120); i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    return { tab_id: t.id, ctx: lines.join("\n").trim().slice(-6000) };
  }

  /* handle local slash commands such as /use 2 to pick the target tab */
  _handleSlash(text) {
    const m = text.match(/^\/(?:use|target|tab)(?:\s+(.*))?$/i);
    if (!m) return false;
    const arg = (m[1] || "").trim();
    const tabs = Array.from(app.tabs.values());
    const usage = () => {
      const list = tabs.map((t, i) => `${i + 1}. ${t.title}`).join("\n");
      this.addSys(`可用终端：\n${list || "（暂无打开的终端）"}\n\n用法：/use <编号|名称>   /use 0（或 /use follow）恢复跟随当前标签`);
    };
    if (!arg) { usage(); return true; }
    if (/^(0|follow|auto|跟随)$/i.test(arg)) {
      this.targetId = null;
      this._refreshTabSelect();
      this.addSys("🎯 AI 命令将跟随当前激活的终端");
      return true;
    }
    let hit = null;
    if (/^\d+$/.test(arg)) hit = tabs[Number(arg) - 1] || null;
    if (!hit) hit = tabs.find((t) => String(t.id) === arg) || null;
    if (!hit) hit = tabs.find((t) => t.title.toLowerCase().includes(arg.toLowerCase())) || null;
    if (!hit) {
      this.addSys(`未找到终端「${arg}」`);
      usage();
      return true;
    }
    this.targetId = hit.id;
    this._refreshTabSelect();
    this.addSys(`🎯 AI 命令将在「${hit.title}」中执行`);
    return true;
  }

  send() {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    if (text.startsWith("/") && this._handleSlash(text)) { this.input.value = ""; return; }
    this.connect();
    const doSend = () => {
      const { tab_id, ctx } = this.termContext();
      this._send({ action: "chat", text, tab_id, term_context: ctx });
      this.input.value = "";
      this.setBusy(true);
      this.addMsg("user", text);
      this.showThinking();
    };
    if (this.ws && this.ws.readyState === 1) doSend();
    else this.ws.onopen = () => doSend();
  }

  /* the send button turns into a red interrupt button while the AI works */
  setBusy(busy) {
    this.busy = busy;
    this.sendBtn.disabled = false;
    if (busy) {
      this.sendBtn.textContent = "⏹";
      this.sendBtn.title = "打断 AI";
      this.sendBtn.classList.add("stop");
    } else {
      this.sendBtn.textContent = "➤";
      this.sendBtn.title = "发送";
      this.sendBtn.classList.remove("stop");
    }
  }

  showThinking() {
    this._removeThinking();
    if (this.msgs.querySelector(".ai-empty")) this.msgs.innerHTML = "";
    this._thinking = el("div", "ai-thinking", "AI 思考中");
    this.msgs.append(this._thinking);
    this.scroll();
  }
  _removeThinking() { if (this._thinking) { this._thinking.remove(); this._thinking = null; } }
  scroll() { this.msgs.scrollTop = this.msgs.scrollHeight; }

  mdLite(text) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let h = esc(text || "");
    h = h.replace(/```([\s\S]*?)```/g, (_, code) => `<pre>${code.replace(/^[a-zA-Z0-9_-]*\n/, "")}</pre>`);
    h = h.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    return h;
  }

  mdRender(text) {
    // full markdown (GFM tables, lists, headings, links) for assistant replies
    if (window.marked && window.DOMPurify) {
      try {
        const html = window.marked.parse(text || "", { gfm: true, breaks: true });
        return window.DOMPurify.sanitize(html);
      } catch (e) { /* fall back below */ }
    }
    return this.mdLite(text);
  }

  addMsg(role, text) {
    this._removeThinking();
    if (this.msgs.querySelector(".ai-empty")) this.msgs.innerHTML = "";
    const m = el("div", "ai-msg " + role);
    if (role === "assistant") {
      m.classList.add("ai-md");
      m.innerHTML = this.mdRender(text);
      m.querySelectorAll("a").forEach(a => { a.target = "_blank"; a.rel = "noopener"; });
    } else {
      m.innerHTML = this.mdLite(text);
    }
    this.msgs.append(m);
    this.scroll();
    return m;
  }

  /* command execution note in the chat area (the explain line lives here) */
  addCmdNote(id, command, explain) {
    if (this.msgs.querySelector(".ai-empty")) this.msgs.innerHTML = "";
    const note = el("div", "ai-cmd-note");
    note.append(el("div", "acn-cmd", "⚙ " + command));
    if (explain) note.append(el("div", "acn-desc", "💡 " + explain));
    this.msgs.append(note);
    this.scroll();
    return note;
  }

  addCmd(id, command, explain) {
    this._removeThinking();
    /* the AI terminal area stays pure like a real terminal: prompt,
       command, output, exit code - explanations go to the chat area */
    const block = el("div", "term-block");
    const cmdline = el("div", "term-cmdline");
    cmdline.append(el("span", "term-prompt", this._prompt()));
    cmdline.append(el("span", "term-cmd", command));
    const st = el("span", "term-status", "运行中…");
    cmdline.append(st);
    block.append(cmdline);
    this.termLog.append(block);
    this.termScroll();
    this.addCmdNote(id, command, explain);
    this._cmdMap[id] = { block, st };
    return this._cmdMap[id];
  }

  onMessage(m) {
    switch (m.type) {
      case "thinking": this.showThinking(); break;
      case "answer":
        this._removeThinking();
        this.addMsg("assistant", m.text);
        break;
      case "cmd":
        this.addCmd(m.id, m.command, m.explain);
        break;
      case "cmd_skip": {
        const c = this.addCmd(m.id, m.command, m.explain);
        c.st.textContent = "已跳过";
        c.block.classList.add("skip");
        break;
      }
      case "cmd_output": {
        const c = this._cmdMap[m.id];
        if (c) {
          c.st.textContent = m.code === 0 ? "✓ 退出码 0" : "✗ 退出码 " + m.code;
          c.block.classList.add(m.code === 0 ? "ok" : "err");
          if (m.output) {
            const out = el("div", "term-out");
            out.innerHTML = this._ansi(m.output);
            c.block.append(out);
          } else {
            c.block.append(el("div", "term-out dim", "（命令无输出）"));
          }
          this.termScroll();
        }
        break;
      }
      case "confirm": this.showConfirm(m.id, m.command, m.explain); break;
      case "error": this.addMsg("error", m.error); break;
      case "done":
        this._removeThinking();
        this.busy = false;
        this.setBusy(false);
        $$(".ai-confirm", this.msgs).forEach((b) => {
          if (b.dataset.pending === "1") b.remove();
        });
        break;
      case "cleared": break;
    }
  }

  showConfirm(id, command, explain) {
    this._removeThinking();
    if (this.msgs.querySelector(".ai-empty")) this.msgs.innerHTML = "";
    const box = el("div", "ai-confirm");
    box.dataset.pending = "1";
    box.append(el("div", "", "AI 请求执行以下命令："));
    box.append(el("div", "cf-cmd", command));
    if (explain) box.append(el("div", "ai-cmd-desc", "💡 " + explain));
    const btns = el("div", "cf-btns");
    const ok = el("button", "btn primary small", "执行");
    const no = el("button", "btn small", "跳过");
    const stop = el("button", "btn danger small", "终止");
    const done = (allow, isStop) => {
      box.dataset.pending = "";
      btns.remove();
      const tag = el("div", "", isStop ? "已终止" : allow ? "✓ 已执行" : "已跳过");
      tag.style.color = "var(--fg-dim)";
      tag.style.fontSize = "11px";
      tag.style.marginTop = "6px";
      box.append(tag);
      this._send({ action: isStop ? "stop" : "confirm", id, allow });
    };
    ok.addEventListener("click", () => done(true));
    no.addEventListener("click", () => done(false));
    stop.addEventListener("click", () => done(false, true));
    btns.append(ok, no, stop);
    box.append(btns);
    this.msgs.append(box);
    this.scroll();
  }
})();

/* ============================ tab creation ============================ */
/* the backend dedupes simultaneous dials: if it hands back a tab we already
   show, bring that one forward instead of mounting a second copy of it */
function adoptInfo(params, info, colorInit, historySession) {
  const live = info && info.id ? app.tabs.get(info.id) : null;
  if (live) {
    if (historySession) {
      if (live.status === "connected") saveHistorySession(historySession);
      else live._historyToSave = historySession;
    }
    live.activate();
    return live;
  }
  const t = new TermTab(params, info);
  if (colorInit !== undefined) t.colorInit = colorInit;
  /* persisted only after _onReady (real "connected"), see save-and-connect */
  if (historySession) t._historyToSave = historySession;
  app.tabs.set(t.id, t);
  t.mount();
  t.activate();
  return t;
}

async function openSsh(params, historySession) {
  const info = await api("POST", "/api/connect", params);
  const t = adoptInfo(params, info,
    settings.colorShell !== false ? SSH_COLOR_INIT : null, historySession);
  /* MobaXterm-like: after connecting, switch the sidebar to the
     remote-directory browser (auto-follows the terminal cwd) */
  if ($("#sidebar").classList.contains("collapsed")) setSidebarCollapsed(false);
  setSideTab("files");
  return t;
}
async function openLocal(shellId) {
  const params = { kind: "local", shell: shellId };
  const info = await api("POST", "/api/connect", params);
  return adoptInfo(params, info);
}
async function openSerial(params, historySession) {
  const info = await api("POST", "/api/connect", params);
  return adoptInfo(params, info, undefined, historySession);
}

/* ============================ SFTP panel ============================ */
class SftpPanel {
  constructor(tab) {
    this.tab = tab;
    this.cwd = "";
    this.sel = new Set();    /* multi-selection: entry names in this.cwd */
    this._anchor = null;     /* shift-range anchor */
    this._status = "未连接";
    this.follow = true;      /* auto-follow the terminal cwd */
    this.home = null;
    this._lastChecked = null;
    /* a fresh auto-connect gets 3 tries; after 3 failures in a row we stop
       polling until the user clicks the panel again (another 3 tries) */
    this.SFTP_MAX_TRIES = 3;
    this._tries = 0;          /* consecutive failed attempts */
    this._stopped = false;    /* gave up: no automatic attempts any more */
    this._loading = null;     /* in-flight load promise (dedupes attempts) */
    this.el = el("div", "sftp hidden");
    this.el.innerHTML = `
      <div class="sftp-head">
        <button class="icon-btn sf-follow" title="跟随终端目录">📍</button>
        <button class="icon-btn sf-hidden" title="显示隐藏文件（以 . 开头）">👁</button>
        <button class="icon-btn sf-up" title="上级目录">↑</button>
        <input class="sftp-path" spellcheck="false" title="输入路径后回车">
        <button class="icon-btn sf-refresh" title="刷新">⟳</button>
        <button class="icon-btn sf-mkdir" title="新建文件夹">＋</button>
        <button class="icon-btn sf-upload" title="上传文件">⬆</button>
        <button class="icon-btn sf-dlsel" title="下载所选" style="display:none">⤓</button>
        <button class="icon-btn sf-rmsel" title="删除所选" style="display:none">🗑</button>
      </div>
      <div class="sftp-list" tabindex="0">
        <table><thead><tr><th>名称</th><th>大小</th><th>权限</th><th>修改时间</th></tr></thead>
        <tbody></tbody></table>
      </div>
      <div class="sftp-status">未连接</div>
      <input type="file" class="sf-files" multiple style="display:none">`;
    this.tbody = $("tbody", this.el);
    this.listEl = $(".sftp-list", this.el);
    this._entries = new Map();

    /* names of the rows currently rendered, in display order (the render cap
       and hidden-file filter both apply here) */
    const rowNames = () =>
      $$("tr.row", this.tbody)
        .map((r) => r.dataset.name)
        .filter((n) => n && this._entries.has(n));

    /* event delegation: 3 listeners for the whole table instead of 3 per row.
       Selection follows the usual file-manager rules: plain click = single,
       Ctrl/Cmd = add or remove one, Shift = range from the last clicked row. */
    this.tbody.addEventListener("click", (e) => {
      const tr = e.target.closest("tr.row");
      if (!tr) return;
      const name = tr.dataset.name;
      if (!name || !this._entries.has(name)) return;   /* ".." / info rows */
      this.listEl.focus({ preventScroll: true });

      if (e.shiftKey && this._anchor && this._anchor !== name) {
        const names = rowNames();
        const a = names.indexOf(this._anchor);
        const b = names.indexOf(name);
        if (a >= 0 && b >= 0) {
          if (!(e.ctrlKey || e.metaKey)) this.sel.clear();
          const lo = Math.min(a, b), hi = Math.max(a, b);
          for (let i = lo; i <= hi; i++) this.sel.add(names[i]);
        } else {
          this.sel.clear();
          this.sel.add(name);
        }
      } else if (e.ctrlKey || e.metaKey) {
        if (this.sel.has(name)) this.sel.delete(name); else this.sel.add(name);
        this._anchor = name;
      } else {
        this.sel.clear();
        this.sel.add(name);
        this._anchor = name;
      }
      this._updateSelUI();
    });
    this.tbody.addEventListener("dblclick", (e) => {
      const tr = e.target.closest("tr.row");
      if (!tr) return;
      if (tr.dataset.name === "..") { this.goUp(); return; }
      const ent = this._entries.get(tr.dataset.name);
      if (!ent) return;
      if (ent.is_dir) this.load(this.cwd.replace(/\/$/, "") + "/" + ent.name);
      else this.openFile(ent);
    });
    this.tbody.addEventListener("contextmenu", (e) => {
      const tr = e.target.closest("tr.row");
      if (!tr) return;
      e.preventDefault();
      const name = tr.dataset.name;
      if (!name || !this._entries.has(name)) return;
      /* right-clicking outside the selection selects just that row */
      if (!this.sel.has(name)) {
        this.sel.clear();
        this.sel.add(name);
        this._anchor = name;
        this._updateSelUI();
      }
      const n = this.sel.size;
      if (n === 1) {
        const ent = this._entries.get(name);
        showCtx(e.clientX, e.clientY, [
          { label: "打开", action: () => (ent.is_dir ? this.load(this.fullPath(ent.name)) : this.openFile(ent)) },
          { label: "下载", action: () => this.download(ent.name) },
          { label: "重命名", action: () => this.rename(ent.name) },
          { label: "删除", danger: true, action: () => this.remove(ent.name, ent.is_dir) },
        ]);
      } else {
        showCtx(e.clientX, e.clientY, [
          { label: `下载 ${n} 项`, action: () => this.downloadSelected() },
          { label: `删除 ${n} 项`, danger: true, action: () => this.removeSelected() },
          { label: "取消选择", action: () => { this.sel.clear(); this._updateSelUI(); } },
        ]);
      }
    });
    /* no checkboxes: Ctrl+A selects every rendered row, Esc clears, Delete
       deletes, F2 renames (single selection), Enter opens, Backspace goes
       up, F5 refreshes, Ctrl+Shift+N creates a folder */
    this.listEl.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "a" && mod && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const names = rowNames();
        names.forEach((n) => this.sel.add(n));
        this._anchor = names[names.length - 1] || this._anchor;
        this._updateSelUI();
      } else if (e.key === "Escape") {
        if (!this.sel.size) return;
        e.preventDefault();
        this.sel.clear();
        this._updateSelUI();
      } else if (e.key === "Delete" && this.sel.size) {
        e.preventDefault();
        this.removeSelected();
      } else if (e.key === "F2") {
        e.preventDefault();
        if (this.sel.size === 1) this.rename([...this.sel][0]);
        else if (this.sel.size > 1) toast("重命名一次只能选一个文件", "info", 2000);
      } else if (e.key === "Enter" && this.sel.size === 1) {
        e.preventDefault();
        const ent = this._entries.get([...this.sel][0]);
        if (!ent) return;
        if (ent.is_dir) this.load(this.fullPath(ent.name));
        else this.openFile(ent);
      } else if (e.key === "Backspace" && !mod && !e.altKey) {
        e.preventDefault();
        this.goUp();
      } else if (e.key === "F5") {
        e.preventDefault();
        this.load(this.cwd || ".");
      } else if (mod && e.shiftKey && (e.key === "N" || e.key === "n")) {
        e.preventDefault();
        e.stopPropagation();   /* do not open the "new session" modal */
        this.mkdir();
      }
    });

    this.pathInput = $(".sftp-path", this.el);
    this.statusEl = $(".sftp-status", this.el);

    $(".sf-follow", this.el).addEventListener("click", () => {
      this.setFollow(!this.follow);
      if (this.follow) this.pollCwd();
    });
    $(".sf-hidden", this.el).addEventListener("click", () => {
      this.showHidden = !this.showHidden;
      localStorage.setItem("windlite.showHidden", this.showHidden ? "1" : "0");
      this.updateHiddenBtn();
      if (this._lastEntries) this.render(this._lastEntries);
    });
    $(".sf-up", this.el).addEventListener("click", () => this.goUp());
    $(".sf-refresh", this.el).addEventListener("click", () => this.load(this.cwd || "."));
    $(".sf-mkdir", this.el).addEventListener("click", () => this.mkdir());
    $(".sf-upload", this.el).addEventListener("click", () => this.pickUpload());
    this.selDlBtn = $(".sf-dlsel", this.el);
    this.selRmBtn = $(".sf-rmsel", this.el);
    this.selDlBtn.addEventListener("click", () => this.downloadSelected());
    this.selRmBtn.addEventListener("click", () => this.removeSelected());
    this.pathInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && this.pathInput.value.trim()) this.load(this.pathInput.value.trim());
    });
    this.setFollow(true, true);
    this.showHidden = localStorage.getItem("windlite.showHidden") === "1";
    this.updateHiddenBtn();

    /* real-time tracking by default: probe the shell's real cwd via the
       backend every 2s (invisible side channel, no prompt, no injection) */
    this._startPoll();

    /* clicking the panel after we gave up starts a new round of 3 tries */
    this.el.addEventListener("click", () => {
      if (this._stopped) this.retry();
    });

    /* drag & drop upload */
    this.el.addEventListener("dragover", (e) => { e.preventDefault(); this.el.classList.add("drag-over"); });
    this.el.addEventListener("dragleave", () => this.el.classList.remove("drag-over"));
    this.el.addEventListener("drop", (e) => {
      e.preventDefault();
      this.el.classList.remove("drag-over");
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length) this.uploadFiles(files);
    });

    $(".sf-files", this.el).addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length) this.uploadFiles(files);
      e.target.value = "";
    });
  }

  show() {
    this.el.classList.remove("hidden");
    if (this.tab.status !== "connected") return;   /* ssh still dialling */
    if (!this.cwd) this.load(".", false);
    this.pollCwd();
  }
  hide() { this.el.classList.add("hidden"); }
  isVisible() { return !this.el.classList.contains("hidden"); }

  setStatus(s) { this._status = s; this.refreshStatus(); }

  /* status bar shows the pending selection count on top of the current state */
  refreshStatus() {
    const n = this.sel.size;
    this.statusEl.textContent = n > 0
      ? `已选 ${n} 项 · ${this._status || ""}`
      : (this._status || "");
  }

  /* ---------- follow terminal cwd ---------- */

  setFollow(v, silent) {
    this.follow = v;
    const btn = $(".sf-follow", this.el);
    btn.classList.toggle("on", v);
    btn.title = v ? "跟随终端目录：已开启（在面板中手动浏览会暂时关闭，终端 cd 后自动恢复）"
                  : "跟随终端目录：已暂停，点击开启（终端 cd 后也会自动恢复）";
    if (!v) this._pauseCwd = null;   /* baseline captured on the next poll */
    if (!silent) toast(v ? "📍 已开启跟随终端目录" : "📍 已暂停跟随终端目录");
  }

  async fetchHome() {
    if (this.home) return this.home;
    if (this._homePromise) return this._homePromise;
    this._homePromise = api("GET", `/api/tabs/${this.tab.id}/sftp/stat?path=.`)
      .then((r) => { this.home = r.path; return r.path; })
      .catch(() => null);
    return this._homePromise;
  }

  /* parse the prompt line for a cwd (MobaXterm-style heuristic) */
  parsePromptCwd() {
    const b = this.tab.term.buffer.active;
    for (let i = b.length - 1; i >= Math.max(0, b.length - 4); i--) {
      const line = b.getLine(i);
      if (!line) continue;
      const t = line.translateToString(true).trim();
      if (!t) continue;
      /* classic: user@host:~/dir$  |  /var/log #  |  ~/dir ❯ */
      let m = t.match(/^(?:[\w.-]+@[\w.-]+:)?((?:~|\/)[^\s]*)\s*[#>$❯❮➜][!?\)]?\s*$/);
      if (m) return m[1];
      /* starship: user@host in ~/dir on git:(main) ❯ */
      m = t.match(/(?:^|\s)in\s+((?:~|\/)[^\s]+)/);
      if (m) return m[1];
      return null;
    }
    return null;
  }

  async checkFollow(oscPath) {
    if (!this.follow || this.tab.zmodemActive) return;
    if (this.tab.status !== "connected") return;
    let cand = oscPath || this.parsePromptCwd();
    if (!cand) return;
    if (cand.startsWith("~")) {
      const home = await this.fetchHome();
      if (!home) return;
      cand = home.replace(/\/+$/, "") + cand.slice(1);
    }
    if (!cand.startsWith("/") || cand === this._lastChecked) return;
    this._lastChecked = cand;
    let st;
    try {
      st = await api("GET", `/api/tabs/${this.tab.id}/sftp/stat?path=${encodeURIComponent(cand)}`);
    } catch (_) { return; }
    if (st.is_dir && st.path && st.path !== this.cwd) {
      this.load(st.path, false);
      this.setStatus("📍 " + st.path);
    }
  }

  /* active probe: exact cwd straight from the remote shell's /proc entry */
  async pollCwd() {
    if (this._stopped || this.tab.zmodemActive) return;
    if (this.tab.status !== "connected") return;   /* ssh still dialling */
    let r = null;
    try {
      r = await api("GET", `/api/tabs/${this.tab.id}/sftp/cwd`);
    } catch (_) { /* probe unsupported: fall back below */ }
    const probe = r && r.cwd;
    if (this.follow) {
      if (probe) {
        if (probe !== this.cwd) this.load(probe, false);
      } else {
        /* /proc probe unavailable: try the prompt-line heuristic instead */
        if (!this.cwd) { try { await this.load(".", false); } catch (_) { } }
        else this.checkFollow();
      }
      return;
    }
    /* follow paused by manual browsing: auto-resume once the shell moves
       to a different directory than when tracking was paused */
    if (probe) {
      if (this._pauseCwd == null) this._pauseCwd = probe;
      else if (probe !== this._pauseCwd) {
        this.setFollow(true, true);
        this.load(probe, false);
        this.setStatus("📍 " + probe);
      }
    }
  }

  _startPoll() {
    if (!this._pollTimer) this._pollTimer = setInterval(() => this.pollCwd(), 2000);
  }
  _stopPoll() {
    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
  }

  dispose() {
    this._stopPoll();
    if (this._refreshTimer) { clearTimeout(this._refreshTimer); this._refreshTimer = null; }
  }

  /* ---------- navigation ---------- */

  updateHiddenBtn() {
    const btn = $(".sf-hidden", this.el);
    btn.classList.toggle("on", this.showHidden);
    btn.title = this.showHidden
      ? "隐藏文件：显示中（点击隐藏以 . 开头的文件）"
      : "隐藏文件：已隐藏（点击显示以 . 开头的文件）";
  }

  goUp() {
    if (!this.cwd || this.cwd === "/") return;
    const parent = this.cwd.replace(/\/+$/, "").replace(/\/[^/]+$/, "") || "/";
    this.load(parent);
  }

  /* one failed attempt: show the reason, and after SFTP_MAX_TRIES channel
     failures in a row stop polling so the user is not spammed with toasts */
  _attemptFailed(err) {
    const msg = sftpErrorText(err);
    if (!channelError(err)) {
      /* ordinary problem (no such directory, permission, ...): report it but
         do not burn the retry budget used for "the server has no sftp" */
      this.setStatus("加载失败: " + msg);
      toast("SFTP: " + msg, "error");
      return;
    }
    this._tries++;
    if (this._tries >= this.SFTP_MAX_TRIES) {
      this._stopped = true;
      this._stopPoll();
      this.el.classList.add("sftp-dead");
      this.setStatus(`SFTP 不可用：已尝试 ${this.SFTP_MAX_TRIES} 次，点击面板重新尝试`);
      toast(msg + `（已停止自动重试，点击目录面板可再试 ${this.SFTP_MAX_TRIES} 次）`, "error", 6000);
    } else {
      this.setStatus(`加载失败（${this._tries}/${this.SFTP_MAX_TRIES}）：${msg}`);
    }
  }

  isStopped() { return this._stopped; }

  /* forget the failure budget (new session / reconnect / user retry) */
  reset() {
    this._tries = 0;
    this._stopped = false;
    this.el.classList.remove("sftp-dead");
    this._startPoll();
  }

  /* user asked for another round: another 3 automatic attempts */
  retry() {
    this.reset();
    this.load(this.cwd || ".", false);
    this.pollCwd();
  }

  async load(path, manual = true) {
    if (this._stopped) {
      /* while stopped only an explicit user action may start a new round */
      if (!manual) return;
      this.reset();
    }
    if (this._loading) return this._loading;
    if (manual) this.setFollow(false, true);
    this.setStatus("加载中…");
    this._loading = (async () => {
      try {
        const r = await api("GET", `/api/tabs/${this.tab.id}/sftp/list?path=${encodeURIComponent(path)}`);
        if (r.cwd !== this.cwd) { this.sel.clear(); this._anchor = null; }
        this.cwd = r.cwd;
        this.pathInput.value = r.cwd;
        this.render(r.entries);
        this.setStatus(r.cwd);
        this._tries = 0;
        updateStatusbar();
      } catch (e) {
        this._attemptFailed(e);
      } finally {
        this._loading = null;
      }
    })();
    return this._loading;
  }

  render(entries) {
    this._lastEntries = entries;
    /* hidden-file filter (dotfiles), applied before the render cap */
    if (!this.showHidden) {
      entries = entries.filter((e) => !e.name.startsWith("."));
    }
    this.tbody.innerHTML = "";
    this._entries = new Map(entries.map((x) => [x.name, x]));
    /* drop selections of entries that vanished (deleted by someone else,
       hidden-file toggle, navigation) */
    this.sel = new Set([...this.sel].filter((n) => this._entries.has(n)));
    if (this._anchor && !this._entries.has(this._anchor)) this._anchor = null;
    /* cap rendered rows: huge directories would otherwise create tens of
       thousands of DOM nodes and listeners (browser memory) */
    const MAX = 800;
    const shown = entries.length > MAX ? entries.slice(0, MAX) : entries;
    const frag = document.createDocumentFragment();
    /* ".." row: go to the parent directory (like a regular file manager) */
    if (this.cwd && this.cwd !== "/") {
      const tr = el("tr", "row row-up");
      tr.dataset.name = "..";
      tr.dataset.dir = "1";
      const td = el("td");
      td.colSpan = 4;
      const f = el("span", "f-name");
      f.append(el("span", "", "📁"));
      f.append(el("span", "f-nm", ".."));
      td.append(f);
      tr.append(td);
      frag.append(tr);
    }
    for (const ent of shown) {
      const tr = el("tr", "row");
      tr.dataset.name = ent.name;
      tr.dataset.dir = ent.is_dir ? "1" : "";
      const tdName = el("td");
      const f = el("span", "f-name");
      f.append(el("span", "", ent.is_dir ? "📁" : "📄"));
      f.append(el("span", "f-nm", ent.name));
      tdName.append(f);
      tr.append(tdName);
      tr.append(el("td", "col-size", ent.is_dir ? "-" : fmtSize(ent.size)));
      tr.append(el("td", "col-perm", ent.mode));
      tr.append(el("td", "col-mtime", fmtTime(ent.mtime)));
      frag.append(tr);
    }
    if (entries.length > MAX) {
      const tr = el("tr", "row");
      const td = el("td", "col-more");
      td.colSpan = 4;
      td.textContent = `已显示前 ${MAX} 项（共 ${entries.length} 项），其余未渲染以节省内存`;
      tr.append(td);
      frag.append(tr);
    }
    this.tbody.append(frag);
    this._updateSelUI();
  }

  /* sync row highlight and the status bar with this.sel */
  _updateSelUI() {
    for (const tr of $$("tr.row", this.tbody)) {
      const n = tr.dataset.name;
      if (!n || !this._entries.has(n)) { tr.classList.remove("sel"); continue; }
      tr.classList.toggle("sel", this.sel.has(n));
    }
    const n = this.sel.size;
    this.selDlBtn.style.display = n ? "" : "none";
    this.selRmBtn.style.display = n ? "" : "none";
    this.selDlBtn.title = `下载所选（${n} 项，目录会被跳过）`;
    this.selRmBtn.title = `删除所选（${n} 项）`;
    this.refreshStatus();
  }

  fullPath(name) { return this.cwd.replace(/\/$/, "") + "/" + name; }

  /* open a remote file in place: text files get an in-browser editor,
     anything that looks binary falls back to the normal save dialog */
  async openFile(ent) {
    const path = this.fullPath(ent.name);
    let r;
    try {
      r = await api("GET", `/api/tabs/${this.tab.id}/sftp/read?path=${encodeURIComponent(path)}`);
    } catch (e) {
      toast("打开失败: " + sftpErrorText(e), "error");
      return;
    }
    if (!r || r.binary) {
      toast("二进制文件，开始下载", "info", 2000);
      this.download(ent.name);
      return;
    }
    const encoding = r.encoding || "UTF-8";
    /* textarea values always use LF; remember the file's own endings so the
       save can put CRLF back */
    const eol = (r.text || "").indexOf("\r\n") >= 0 ? "crlf" : "lf";
    showFileEditor({
      name: r.name || ent.name,
      text: r.text || "",
      size: r.size || 0,
      truncated: !!r.truncated,
      encoding,
      onSave: r.truncated ? null : async (text) => {
        const out = await api("POST", `/api/tabs/${this.tab.id}/sftp/write`, {
          path, text, encoding, eol,
        });
        this.refreshSoon();
        return out;
      },
      onDownload: () => this.download(ent.name),
    });
  }

  async download(name) {
    const path = this.fullPath(name);
    let handle = null;
    if (window.showSaveFilePicker) {
      try {
        handle = await window.showSaveFilePicker({ suggestedName: name });
      } catch (e) {
        if (e && e.name === "AbortError") return; /* user closed the picker */
        handle = null;
      }
    }
    transfers.download(this.tab, name, path, handle);
  }

  /* batch download: pick one target folder, then queue every selected file
     into it. Directories are skipped (no recursive download yet). */
  async downloadSelected() {
    const names = [...this.sel].filter((n) => this._entries.has(n));
    const files = names.map((n) => this._entries.get(n)).filter((e) => !e.is_dir);
    const skipped = names.length - files.length;
    if (!files.length) {
      toast("所选项目中没有文件（暂不支持批量下载目录）", "error");
      return;
    }
    let dirHandle = null;
    if (window.showDirectoryPicker) {
      try {
        dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
      } catch (e) {
        if (e && e.name === "AbortError") return;   /* user closed the picker */
        dirHandle = null;
      }
    }
    if (!dirHandle && files.length > 1) {
      /* without the folder picker each file would pop its own save dialog */
      if (!(await confirmModal(`浏览器不支持选择文件夹，将逐个弹出 <b>${files.length}</b> 个保存对话框，继续？`))) return;
    }
    for (const ent of files) {
      let handle = null;
      if (dirHandle) {
        try { handle = await dirHandle.getFileHandle(ent.name, { create: true }); } catch (_) { handle = null; }
      }
      transfers.download(this.tab, ent.name, this.fullPath(ent.name), handle);
    }
    const msg = `已加入下载队列: ${files.length} 个文件` + (skipped ? `，跳过 ${skipped} 个目录` : "");
    this.setStatus(msg);
    toast(msg, "info");
  }

  /* batch delete: one API call per entry, then report how many failed */
  async removeSelected() {
    const names = [...this.sel].filter((n) => this._entries.has(n));
    if (!names.length) return;
    const dirs = names.filter((n) => this._entries.get(n).is_dir).length;
    const shown = names.slice(0, 20).map((n) => `<div>${escHtml(n)}</div>`).join("");
    const more = names.length > 20 ? `<div>… 共 ${names.length} 项</div>` : "";
    const msg = `删除所选 <b>${names.length}</b> 项？` +
      (dirs ? `（含 ${dirs} 个目录，递归删除）` : "") +
      `<div class="del-list">${shown}${more}</div>`;
    if (!(await confirmModal(msg))) return;

    let failed = 0, firstErr = "";
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      this.setStatus(`正在删除 ${i + 1}/${names.length}…`);
      try {
        await api("POST", `/api/tabs/${this.tab.id}/sftp/rm`, { path: this.fullPath(n) });
        this.sel.delete(n);
      } catch (e) {
        failed++;
        if (!firstErr) firstErr = e.message;
      }
    }
    this._updateSelUI();
    if (failed) toast(`删除失败 ${failed} 项${firstErr ? "：" + firstErr : ""}`, "error");
    else toast(`已删除 ${names.length} 项`, "info");
    await this.load(this.cwd, false);
  }

  pickUpload() { $(".sf-files", this.el).click(); }

  refreshSoon() {
    if (this._refreshTimer) return;
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      if (this.cwd) this.load(this.cwd, false);
    }, 600);
  }

  async uploadFiles(files) {
    if (!this.cwd) await this.load(".");
    const dir = this.cwd;
    for (const f of files) transfers.upload(this.tab, f, dir);
    this.setStatus("已加入传输队列: " + files.length + " 个文件");
  }

  async mkdir() {
    const name = await promptModal("新建文件夹", "名称", "");
    if (!name) return;
    try {
      await api("POST", `/api/tabs/${this.tab.id}/sftp/mkdir`, { path: this.fullPath(name) });
      this.load(this.cwd);
    } catch (e) { toast("SFTP: " + sftpErrorText(e), "error"); }
  }

  async rename(name) {
    const nn = await promptModal("重命名", "新名称", name);
    if (!nn || nn === name) return;
    try {
      await api("POST", `/api/tabs/${this.tab.id}/sftp/rename`, { from: this.fullPath(name), to: this.fullPath(nn) });
      this.load(this.cwd);
    } catch (e) { toast("SFTP: " + sftpErrorText(e), "error"); }
  }

  async remove(name, isDir) {
    if (!(await confirmModal(`删除 ${isDir ? "目录" : "文件"} <b>${name}</b> ？${isDir ? "（递归删除）" : ""}`))) return;
    try {
      await api("POST", `/api/tabs/${this.tab.id}/sftp/rm`, { path: this.fullPath(name) });
      this.load(this.cwd);
    } catch (e) { toast("SFTP: " + sftpErrorText(e), "error"); }
  }
}

/* ============================ macro commands sidebar ============================ */
/* Frequent commands saved on the backend (~/.windterm-lite/macros.json).
   Click a card to type it into the active terminal, ▶ to run it with Enter. */
const macroPanel = new (class MacroPanel {
  constructor() {
    this.items = [];
    this.listEl = $("#macro-list");
    this.searchEl = $("#macro-search");
    this.searchEl.addEventListener("input", () => this.render());
    $("#btn-macro-add").addEventListener("click", () => this.edit());
    this.load();
  }

  async load() {
    try {
      const items = await api("GET", "/api/macros");
      this.items = Array.isArray(items) ? items : [];
    } catch (e) {
      this.items = [];
      toast("加载宏命令失败: " + e.message, "error");
    }
    this.render();
  }

  async save(item) {
    try {
      const saved = await api("POST", "/api/macros", item);
      const i = this.items.findIndex((x) => x.id === saved.id);
      if (i >= 0) this.items[i] = saved; else this.items.push(saved);
      this.render();
      toast("宏命令已保存", "ok", 1400);
    } catch (e) { toast("保存失败: " + e.message, "error"); }
  }

  async remove(item) {
    if (!(await confirmModal(`删除宏命令「${escHtml(item.name)}」？`))) return;
    try {
      await api("DELETE", "/api/macros/" + encodeURIComponent(item.id));
      this.items = this.items.filter((x) => x.id !== item.id);
      this.render();
    } catch (e) { toast("删除失败: " + e.message, "error"); }
  }

  use(item, enter) {
    const t = activeTab();
    if (!t || typeof t.sendMacro !== "function") {
      toast("当前没有可用终端，请先打开一个会话", "error");
      return;
    }
    const withEnter = enter === undefined ? item.auto_enter !== false : enter;
    if (!t.sendMacro(item.command, withEnter)) {
      toast("当前标签未连接，无法发送", "error");
      return;
    }
    toast((withEnter ? "已执行：" : "已填入终端：") + item.name, "ok", 1400);
  }

  addFrom(text) {
    const cmd = String(text || "").trim();
    if (cmd) this.edit(null, cmd);
  }

  edit(item, preset) {
    const isNew = !item;
    const data = item || { name: "", command: preset || "", auto_enter: true };
    const { backdrop, modal } = openModal(`
      <div class="modal-head"><span>${isNew ? "新建宏命令" : "编辑宏命令"}</span><button class="m-close">×</button></div>
      <div class="modal-body">
        <div class="mm-field">
          <label>名称</label>
          <input class="mm-name" placeholder="例如：查看磁盘占用" spellcheck="false">
        </div>
        <div class="mm-field">
          <label>命令（一行一条，执行时逐行发送）</label>
          <textarea class="mm-cmd" rows="5" spellcheck="false" placeholder="df -h"></textarea>
        </div>
        <label class="mm-check"><input type="checkbox" class="mm-enter"> 点击命令时自动回车执行（关闭后点击只填入终端，可修改再执行）</label>
      </div>
      <div class="modal-foot">
        <button class="btn mm-cancel">取消</button>
        <button class="btn primary mm-ok">保存</button>
      </div>`);
    $(".mm-name", modal).value = data.name || "";
    const cmdEl = $(".mm-cmd", modal);
    cmdEl.value = data.command || "";
    $(".mm-enter", modal).checked = data.auto_enter !== false;
    setTimeout(() => cmdEl.focus(), 50);
    const done = () => {
      const command = cmdEl.value.trim();
      if (!command) { toast("命令不能为空", "error", 1600); cmdEl.focus(); return; }
      const payload = {
        id: item ? item.id : undefined,
        name: $(".mm-name", modal).value.trim(),
        command,
        auto_enter: $(".mm-enter", modal).checked,
      };
      backdrop.remove();
      this.save(payload);
    };
    $(".mm-ok", modal).addEventListener("click", done);
    $(".mm-cancel", modal).addEventListener("click", () => backdrop.remove());
    cmdEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(); }
    });
  }

  render() {
    const q = this.searchEl.value.trim().toLowerCase();
    const items = q
      ? this.items.filter((m) => ((m.name || "") + " " + (m.command || "")).toLowerCase().includes(q))
      : this.items;
    this.listEl.innerHTML = "";
    if (!items.length) {
      const empty = el("div", "tree-empty");
      empty.innerHTML = q ? "没有匹配的命令"
        : "还没有宏命令<br>点击上方 ＋ 添加常用命令<br><br>点击命令即可使用，▶ 始终执行";
      this.listEl.append(empty);
      return;
    }
    for (const item of items) {
      const card = el("div", "macro-card");
      card.title = (item.name || "") + "\n" + (item.command || "");
      const head = el("div", "macro-head");
      const name = el("span", "macro-name", item.name || "未命名命令");
      const acts = el("span", "macro-acts");
      const run = el("button", "macro-btn run", "▶");
      run.title = "执行（发送并回车）";
      run.addEventListener("click", (e) => { e.stopPropagation(); this.use(item, true); });
      const edit = el("button", "macro-btn tool", "✎");
      edit.title = "编辑";
      edit.addEventListener("click", (e) => { e.stopPropagation(); this.edit(item); });
      const del = el("button", "macro-btn tool", "×");
      del.title = "删除";
      del.addEventListener("click", (e) => { e.stopPropagation(); this.remove(item); });
      acts.append(run, edit, del);
      head.append(name, acts);
      const cmd = el("div", "macro-cmd", String(item.command || "").replace(/\n/g, " ⏎ "));
      card.append(head, cmd);
      card.addEventListener("click", () => this.use(item));
      this.listEl.append(card);
    }
  }
})();

/* ============================ sessions sidebar ============================ */
async function loadSessions() {
  try {
    app.sessions = await api("GET", "/api/sessions");
    renderTree();
  } catch (e) { toast("加载会话失败: " + e.message, "error"); }
}

function renderTree() {
  const tree = $("#session-tree");
  tree.innerHTML = "";
  if (!app.sessions.length) {
    tree.append(el("div", "tree-empty", "暂无会话，点击「新建会话」<br>或使用上方快速连接"));
    return;
  }
  const groups = new Map();
  for (const s of app.sessions) {
    const g = s.group || "默认";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  /* user-created groups that don't have any session yet stay visible */
  for (const g of JSON.parse(localStorage.getItem("windlite.extraGroups") || "[]"))
    if (!groups.has(g)) groups.set(g, []);
  const closed = new Set(JSON.parse(localStorage.getItem("windlite.closedGroups") || "[]"));
  /* move a session into a group (persisted immediately) */
  const moveToGroup = async (sid, target) => {
    const sess = app.sessions.find((x) => x.id === sid);
    if (!sess) return;
    if ((sess.group || "默认") === target) return;
    sess.group = target === "默认" ? "" : target;
    try {
      await api("POST", "/api/sessions", sess);
      loadSessions();
    } catch (e) { toast("移动会话失败: " + e.message, "error"); }
  };
  /* keep the extra (empty) group list in sync on rename / delete */
  const renameExtraGroup = (from, to) => {
    try {
      const extras = new Set(JSON.parse(localStorage.getItem("windlite.extraGroups") || "[]"));
      if (!extras.delete(from)) return;
      if (to) extras.add(to);
      localStorage.setItem("windlite.extraGroups", JSON.stringify([...extras]));
    } catch (_) { /* corrupt list - ignore */ }
  };
  for (const [g, items] of groups) {
    const gd = el("div", "tree-group" + (closed.has(g) ? " closed" : ""));
    const head = el("div", "tree-group-head");
    head.append(el("span", "caret", "▾"));
    head.append(el("span", "", g));
    head.addEventListener("click", () => {
      gd.classList.toggle("closed");
      if (gd.classList.contains("closed")) closed.add(g); else closed.delete(g);
      localStorage.setItem("windlite.closedGroups", JSON.stringify([...closed]));
    });
    /* group context menu: rename / add / delete */
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showCtx(e.clientX, e.clientY, [
        { label: "新建会话", action: () => sessionModal(null, null, g) },
        { label: "重命名分组", action: async () => {
          const nn = await promptModal("重命名分组", "新分组名", g);
          if (!nn || nn === g) return;
          renameExtraGroup(g, nn);
          for (const s of items) {
            s.group = nn === "默认" ? "" : nn;
            await api("POST", "/api/sessions", s).catch(() => { });
          }
          loadSessions();
        } },
        "-",
        { label: `删除分组（含 ${items.length} 个会话）`, danger: true, action: async () => {
          if (!(await confirmModal(`删除分组 <b>${g}</b> 及其中 ${items.length} 个会话？`))) return;
          renameExtraGroup(g, null);
          for (const s of items) await api("DELETE", "/api/sessions/" + s.id).catch(() => { });
          loadSessions();
        } },
      ]);
    });
    /* drop target: drag sessions into this group */
    gd.addEventListener("dragover", (e) => {
      e.preventDefault();
      gd.classList.add("drag-over");
    });
    gd.addEventListener("dragleave", (e) => {
      if (!gd.contains(e.relatedTarget)) gd.classList.remove("drag-over");
    });
    gd.addEventListener("drop", (e) => {
      e.preventDefault();
      gd.classList.remove("drag-over");
      const sid = e.dataTransfer.getData("text/wl-sid") || e.dataTransfer.getData("text/plain");
      if (sid) moveToGroup(sid, g);
    });
    gd.append(head);
    const list = el("div", "tree-items");
    if (!items.length) list.append(el("div", "tree-empty-hint", "（空分组，可拖入会话）"));
    for (const s of items) {
      const it = el("div", "tree-item");
      it.dataset.sid = s.id;
      it.title = s.kind === "serial" ? `${s.serial_port}@${s.baud}` : `${s.username || "root"}@${s.host}:${s.port || 22}`;
      it.append(el("span", "", s.kind === "serial" ? "🔌" : "🖥"));
      const box = el("span", "");
      box.style.minWidth = "0";
      box.style.overflow = "hidden";
      const nm = el("div", "t-name", s.name);
      box.append(nm);
      it.append(box);
      /* drag the session onto another group to move it */
      it.draggable = true;
      it.addEventListener("dragstart", (e) => {
        if (e.dataTransfer) e.dataTransfer.setData("text/wl-sid", s.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        it.classList.add("dragging");
      });
      it.addEventListener("dragend", () => it.classList.remove("dragging"));
      it.addEventListener("click", () => connectSession(s));
      it.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showCtx(e.clientX, e.clientY, [
          { label: "连接", action: () => connectSession(s) },
          { label: "编辑", action: () => sessionModal(s) },
          { label: "复制", action: () => sessionModal(null, s) },
          "-",
          { label: "删除", danger: true, action: async () => {
            if (await confirmModal(`删除会话 <b>${s.name}</b> ？`)) {
              await api("DELETE", "/api/sessions/" + s.id).catch(() => { });
              loadSessions();
            }
          } },
        ]);
      });
      list.append(it);
    }
    gd.append(list);
    tree.append(gd);
  }
}

async function connectSession(s) {
  const key = sshConnKey(s.kind === "serial"
    ? { kind: "serial", serial_port: s.serial_port, baud: s.baud }
    : { kind: "ssh", host: s.host, port: s.port || 22, username: s.username || "root" });
  /* same target still dialling: bring that tab forward, do not dial twice */
  const live = key && app.connPending.get(key);
  if (live) {
    if (app.tabs.has(live.id) && live.status === "connecting") { live.activate(); return live; }
    app.connPending.delete(key);
  }
  if (key && app.connClaim.has(key)) return;   /* /api/connect already in flight */
  /* a failed dial leaves a useless tab behind: retry that one instead of
     piling up dead tabs while the host is still booting */
  if (key) {
    for (const t of app.tabs.values()) {
      if (t.connKey === key && t.status === "closed" && !t._everConnected && t._dead) {
        t.activate();
        t._retryDead();
        return t;
      }
    }
  }
  if (key) app.connClaim.add(key);
  try {
    if (s.kind === "serial") {
      return await openSerial({ kind: "serial", serial_port: s.serial_port, baud: s.baud });
    }
    const params = {
      kind: "ssh", host: s.host, port: s.port || 22, username: s.username || "root",
      password: s.password || "", key_path: s.key_path || "", passphrase: s.passphrase || "",
    };
    const t = await openSsh(params);
    if (t && key) app.connPending.set(key, t);
    return t;
  } catch (e) {
    toast("连接失败: " + connErrorText(e.message), "error", 6000);
  } finally {
    if (key) app.connClaim.delete(key);
  }
}

/* persist a session into the sidebar history (used by "保存并连接" once the
   connection is really up: a failed dial must not leave a junk entry) */
async function saveHistorySession(sess) {
  try {
    await api("POST", "/api/sessions", sess);
    loadSessions();
  } catch (e) {
    toast("保存会话失败: " + e.message, "error");
  }
}

/* "保存并连接": connect first, save only after success (unless the user
   turned the setting off or is editing an existing entry, where the edits
   are explicitly meant to be persisted right away) */
async function connectAndSave(obj) {
  try {
    if (obj.kind === "serial") {
      return await openSerial(
        { kind: "serial", serial_port: obj.serial_port, baud: obj.baud }, obj);
    }
    const params = {
      kind: "ssh", host: obj.host, port: obj.port || 22, username: obj.username || "root",
      password: obj.password || "", key_path: obj.key_path || "", passphrase: obj.passphrase || "",
    };
    return await openSsh(params, obj);
  } catch (e) {
    toast("连接失败: " + connErrorText(e.message), "error", 6000);
  }
}

/* the eye button beside a masked input toggles its visibility */
function wirePwEyes(root) {
  $$(".pw-eye", root).forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "🙈" : "👁";
      btn.title = show ? "隐藏密码" : "显示密码";
      input.focus();
      try { const n = input.value.length; input.setSelectionRange(n, n); } catch (_) { }
    });
  });
}

function sshAuthPrompt(params, session) {
  return new Promise((resolve, reject) => {
    const { backdrop, modal } = openModal(`
      <div class="modal-head"><span>连接 ${params.host}</span><button class="m-close">×</button></div>
      <div class="modal-body">
        <div class="form-row"><label>密码</label><div class="pw-field"><input type="password" class="pw-input" placeholder="${params.username} 的登录密码"><button type="button" class="pw-eye" title="显示密码">👁</button></div></div>
        <div class="chk-row"><input type="checkbox" class="pw-save" id="pw-save-cb"><label for="pw-save-cb">保存密码到会话（明文存储于本地）</label></div>
        <div class="form-hint sa-err" style="color:var(--danger);margin-left:0"></div>
      </div>
      <div class="modal-foot">
        <button class="btn sa-cancel">取消</button>
        <button class="btn primary sa-ok">连接</button>
      </div>`);
    const pwInput = $(".pw-input", modal);
    wirePwEyes(modal);
    setTimeout(() => pwInput.focus(), 50);
    $(".sa-cancel", modal).addEventListener("click", () => { backdrop.remove(); resolve(null); });
    const doConnect = async () => {
      const pw = pwInput.value;
      const err = $(".sa-err", modal);
      err.textContent = "连接中…";
      try {
        const p = Object.assign({}, params, { password: pw });
        const t = await openSsh(p);
        if ($(".pw-save", modal).checked && session) {
          session.password = pw;
          await api("POST", "/api/sessions", session);
          loadSessions();
        }
        backdrop.remove();
        resolve(t);
      } catch (e) {
        err.textContent = e.message;
      }
    };
    $(".sa-ok", modal).addEventListener("click", doConnect);
    pwInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doConnect(); });
  });
}

/* ---------- session add/edit modal ---------- */
function sessionModal(editing, copyOf, presetGroup) {
  const s = editing || copyOf || {};
  const isEdit = !!editing;
  const { backdrop, modal } = openModal(`
    <div class="modal-head"><span>${isEdit ? "编辑会话" : copyOf ? "复制会话" : "新建会话"}</span><button class="m-close">×</button></div>
    <div class="modal-body">
      <div class="form-row"><label>名称</label><input class="f-name" placeholder="自动生成，可留空"></div>
      <div class="form-row"><label>分组</label><input class="f-group" placeholder="默认"></div>
      <div class="form-row"><label>类型</label>
        <select class="f-kind"><option value="ssh">SSH</option><option value="serial">串口</option></select></div>

      <div class="ssh-fields">
        <div class="form-row"><label>主机 *</label><input class="f-host" placeholder="IP 或主机名"></div>
        <div class="form-row"><label>端口</label><input class="f-port" value="22"></div>
        <div class="form-row"><label>用户名</label><input class="f-user" placeholder="root"></div>
        <div class="form-row"><label>认证方式</label>
          <select class="f-auth"><option value="password">密码</option><option value="key">密钥文件</option></select></div>
        <div class="form-row f-password-row"><label>密码</label><div class="pw-field"><input type="password" class="f-password"><button type="button" class="pw-eye" title="显示密码">👁</button></div></div>
        <div class="f-key-fields" style="display:none">
          <div class="form-row"><label>密钥路径</label><input class="f-keypath" placeholder="C:\\Users\\you\\.ssh\\id_rsa"></div>
          <div class="form-row"><label>密钥口令</label><div class="pw-field"><input type="password" class="f-passphrase"><button type="button" class="pw-eye" title="显示密码">👁</button></div></div>
        </div>
      </div>

      <div class="serial-fields" style="display:none">
        <div class="form-row"><label>串口</label><input class="f-comport" placeholder="COM3"></div>
        <div class="form-row"><label>波特率</label>
          <select class="f-baud">
            ${[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => `<option ${b === 115200 ? "selected" : ""}>${b}</option>`).join("")}
          </select></div>
      </div>
      <div class="form-hint">密码明文保存于 ~/.windterm-lite/sessions.json，请勿在不安全的机器上保存</div>
    </div>
    <div class="modal-foot">
      <button class="btn ss-cancel">取消</button>
      <button class="btn ss-save">保存</button>
      <button class="btn primary ss-saveconn">保存并连接</button>
    </div>`);

  wirePwEyes(modal);

  /* prefill */
  $(".f-name", modal).value = isEdit || copyOf ? (s.name || "") : "";
  $(".f-group", modal).value = s.group || presetGroup || "";
  $(".f-kind", modal).value = s.kind || "ssh";
  $(".f-host", modal).value = s.host || "";
  $(".f-port", modal).value = s.port || 22;
  $(".f-user", modal).value = s.username || "";
  const auth = s.key_path ? "key" : "password";
  $(".f-auth", modal).value = auth;
  $(".f-password", modal).value = s.password || "";
  $(".f-keypath", modal).value = s.key_path || "";
  $(".f-passphrase", modal).value = s.passphrase || "";
  $(".f-comport", modal).value = s.serial_port || "";
  $(".f-baud", modal).value = s.baud || 115200;

  const syncFields = () => {
    const kind = $(".f-kind", modal).value;
    const useKey = $(".f-auth", modal).value === "key";
    $(".ssh-fields", modal).style.display = kind === "ssh" ? "" : "none";
    $(".serial-fields", modal).style.display = kind === "serial" ? "" : "none";
    $(".f-password-row", modal).style.display = useKey ? "none" : "";
    $(".f-key-fields", modal).style.display = useKey ? "" : "none";
  };
  $(".f-kind", modal).addEventListener("change", syncFields);
  $(".f-auth", modal).addEventListener("change", syncFields);
  syncFields();

  /* jump straight into the field the user types first (host / serial port) */
  const focusMain = () => {
    const kind = $(".f-kind", modal).value;
    const input = kind === "serial" ? $(".f-comport", modal) : $(".f-host", modal);
    if (!input || !input.offsetParent) return;
    input.focus();
    input.select();
  };
  $(".f-kind", modal).addEventListener("change", focusMain);
  setTimeout(focusMain, 30);

  const collect = () => {
    const kind = $(".f-kind", modal).value;
    const obj = {
      id: isEdit ? s.id : "",
      name: $(".f-name", modal).value.trim(),
      group: $(".f-group", modal).value.trim(),
      kind,
    };
    if (kind === "ssh") {
      obj.host = $(".f-host", modal).value.trim();
      obj.port = parseInt($(".f-port", modal).value) || 22;
      obj.username = $(".f-user", modal).value.trim() || "root";
      if ($(".f-auth", modal).value === "key") {
        obj.key_path = $(".f-keypath", modal).value.trim();
        obj.passphrase = $(".f-passphrase", modal).value;
        obj.password = "";
      } else {
        obj.password = $(".f-password", modal).value;
        obj.key_path = ""; obj.passphrase = "";
      }
      if (!obj.host) { toast("主机不能为空", "error"); return null; }
    } else {
      obj.serial_port = $(".f-comport", modal).value.trim();
      obj.baud = parseInt($(".f-baud", modal).value) || 115200;
      if (!obj.serial_port) { toast("串口不能为空", "error"); return null; }
    }
    return obj;
  };

  $(".ss-cancel", modal).addEventListener("click", () => backdrop.remove());
  $(".ss-save", modal).addEventListener("click", async () => {
    const obj = collect();
    if (!obj) return;
    await api("POST", "/api/sessions", obj);
    backdrop.remove();
    loadSessions();
  });
  $(".ss-saveconn", modal).addEventListener("click", async () => {
    const obj = collect();
    if (!obj) return;
    backdrop.remove();
    /* new entry: save only after the connection succeeds (setting); an
       existing entry keeps the old save-first behaviour so edits are not
       lost when the dial fails */
    if (settings.saveSessionOnSuccess === false || obj.id) {
      const saved = await api("POST", "/api/sessions", obj);
      loadSessions();
      connectSession(saved);
    } else {
      connectAndSave(obj);
    }
  });
}

/* ============================ serial modal ============================ */
async function serialModal() {
  let ports = [];
  try { ports = await api("GET", "/api/serial/ports"); } catch (_) { }
  const { backdrop, modal } = openModal(`
    <div class="modal-head"><span>串口连接</span><button class="m-close">×</button></div>
    <div class="modal-body">
      ${ports.length ? `
      <div class="form-row"><label>端口</label>
        <select class="s-port">
          ${ports.map((p) => `<option value="${p.port}">${p.port} — ${p.desc}</option>`).join("")}
        </select></div>` : `<div class="form-hint">未检测到串口，手动输入：</div>
      <div class="form-row"><label>端口</label><input class="s-port" placeholder="COM3"></div>`}
      <div class="form-row"><label>波特率</label>
        <select class="s-baud">
          ${[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => `<option ${b === 115200 ? "selected" : ""}>${b}</option>`).join("")}
        </select></div>
    </div>
    <div class="modal-foot">
      <button class="btn sl-cancel">取消</button>
      <button class="btn primary sl-ok">连接</button>
    </div>`);
  $(".sl-cancel", modal).addEventListener("click", () => backdrop.remove());
  $(".sl-ok", modal).addEventListener("click", async () => {
    const port = $(".s-port", modal).value.trim();
    const baud = parseInt($(".s-baud", modal).value) || 115200;
    if (!port) { toast("请输入串口", "error"); return; }
    backdrop.remove();
    try {
      await openSerial({ kind: "serial", serial_port: port, baud });
    } catch (e) { toast("串口连接失败: " + e.message, "error", 6000); }
  });
}

/* ============================ new-tab menu ============================ */
function newTabMenu() {
  const btn = $("#btn-newtab");
  const r = btn.getBoundingClientRect();
  const items = [{ label: "SSH 会话…", action: () => sessionModal() }, "-"];
  for (const sh of app.shells) items.push({ label: sh.label, action: () => openLocal(sh.id).catch((e) => toast(e.message, "error")) });
  items.push("-");
  items.push({ label: "串口连接…", action: serialModal });
  showCtx(r.left, r.bottom + 4, items);
}

/* ============================ quick connect ============================ */
function parseQuick(s) {
  s = s.trim();
  if (!s) return null;
  const m = s.match(/^(?:(\S+)@)?([A-Za-z0-9._-]+)(?::(\d+))?$/);
  if (!m) return null;
  return { kind: "ssh", username: m[1] || "root", host: m[2], port: m[3] ? parseInt(m[3]) : 22, password: "" };
}
async function quickConnect() {
  const params = parseQuick($("#quick-input").value);
  if (!params) { toast("格式: user@host[:port]", "error"); return; }
  const key = sshConnKey(params);
  const live = key && app.connPending.get(key);
  if (live && app.tabs.has(live.id) && live.status === "connecting") {
    live.activate();
    $("#quick-input").value = "";
    return live;
  }
  try {
    const t = await openSsh(params);
    if (t && key) app.connPending.set(key, t);
    $("#quick-input").value = "";
    return t;
  } catch (e) {
    if (/auth/i.test(String(e.message))) return sshAuthPrompt(params, null);
    toast("连接失败: " + connErrorText(e.message), "error", 6000);
  }
}

/* ============================ save terminal log ============================ */
/* Turn raw terminal bytes into a normal text log: drop escape sequences and
   replay CR/backspace the way a screen would, so redrawn prompt lines and
   progress bars collapse into their final on-screen text. */
function terminalLogText(raw) {
  let s = String(raw || "");
  const lines = [];
  let cur = [], col = 0;
  const push = () => { lines.push(cur.join("")); cur = []; col = 0; };
  const ensure = (len) => { while (cur.length < len) cur.push(" "); };
  const isFinal = (c) => c >= "@" && c <= "~";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    if (ch === "\x1b") {
      const c1 = s[i + 1];
      if (c1 === "[") {
        /* CSI: collect parameter/intermediate bytes up to the final byte */
        let j = i + 2, params = "";
        while (j < n && !isFinal(s[j])) { params += s[j]; j++; }
        if (j >= n) break;
        const fin = s[j];
        const nums = params.replace(/[?>!<=]/g, "").split(";").map((x) => (x.trim() === "" ? 0 : parseInt(x, 10) || 0));
        const p1 = nums[0] || 1, p2 = nums.length > 1 ? (nums[1] || 1) : 1;
        if (fin === "K") {
          /* EL: 0 = cursor..end, 1 = start..cursor, 2 = whole line */
          if ((nums[0] || 0) === 0) cur.length = Math.min(cur.length, col);
          else if ((nums[0] || 0) === 1) { ensure(col); for (let k = 0; k < col; k++) cur[k] = " "; }
          else cur = [];
        } else if (fin === "C") { col += p1; }              /* CUF right */
        else if (fin === "D") { col = Math.max(0, col - p1); } /* CUB left */
        else if (fin === "G" || fin === "`") { col = Math.max(0, p1 - 1); } /* CHA/HPA column */
        else if (fin === "H" || fin === "f") {
          /* CUP: PSReadLine (and conpty in general) redraw the current input
             line by absolute cursor addressing, so replay it on this line:
             keep the row, take the column. */
          col = Math.max(0, p2 - 1);
        } else if (fin === "X") {                            /* ECH erase n chars */
          ensure(col + p1); for (let k = col; k < col + p1; k++) cur[k] = " ";
        } else if (fin === "P") {                            /* DCH delete n chars */
          if (cur.length > col) cur.splice(col, p1); else ensure(col);
        } else if (fin === "@") {                            /* ICH insert n blanks */
          ensure(col); for (let k = 0; k < p1; k++) cur.splice(col, 0, " ");
        } else if (fin === "J") {
          /* ED: 0 = cursor..screen end, 1 = start..cursor, 2/3 = clear screen */
          if ((nums[0] || 0) === 0) cur.length = Math.min(cur.length, col);
          else if ((nums[0] || 0) >= 2 && cur.join("").trim() !== "") push();
        }
        /* SGR colours, mode set/reset and the rest: invisible in a log */
        i = j + 1;
      } else if (c1 === "]") {
        /* OSC (window title, shell integration): skip to BEL or ST */
        let j = i + 2;
        while (j < n && s[j] !== "\x07" && !(s[j] === "\x1b" && s[j + 1] === "\\")) j++;
        i = s[j] === "\x07" ? j + 1 : Math.min(n, j + 2);
      } else if (c1 === "P" || c1 === "X" || c1 === "^" || c1 === "_") {
        /* DCS/SOS/PM/APC: skip to ST */
        let j = i + 2;
        while (j < n && !(s[j] === "\x1b" && s[j + 1] === "\\")) j++;
        i = Math.min(n, j + 2);
      } else if (c1 === "(" || c1 === ")" || c1 === "*" || c1 === "+" || c1 === "#" || c1 === "%") {
        i += 3;
      } else {
        i += 2; /* ESC 7/8, ESC M, ESC > ... : ignore */
      }
      continue;
    }
    if (ch === "\r") { col = 0; }
    else if (ch === "\n") { push(); }
    else if (ch === "\b") { col = Math.max(0, col - 1); }
    else if (ch === "\t") { col = (Math.floor(col / 8) + 1) * 8; ensure(col); }
    else if (ch < " " || ch === "\x7f") { /* other control chars: drop */ }
    else if (col < cur.length) { cur[col] = ch; col++; }
    else { ensure(col); cur.push(ch); col++; }
    i++;
  }
  push();
  return lines.map((l) => l.replace(/[ \t]+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n");
}

function logFileName(title) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const base = String(title || "terminal").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").trim().slice(0, 48) || "terminal";
  return `${base}-${stamp}.log`;
}

async function saveTerminalLog() {
  const t = activeTab();
  if (!t || !t.term) { toast("当前没有可保存的终端", "info"); return; }
  let body = "";
  try { body = t.getTranscriptText(); } catch (_) { body = ""; }
  /* fall back to what is still in xterm if the transcript is empty */
  if (!body.trim()) {
    try { body = terminalLogText(t.snapshotAnsi(settings.scrollback)); } catch (_) { body = ""; }
  }
  if (!body.trim()) { toast("当前终端还没有输出", "info"); return; }
  const head =
    "# WindLite 终端日志\r\n" +
    "# 标签: " + (t.title || "") + "\r\n" +
    "# 保存时间: " + new Date().toLocaleString() + "\r\n" +
    "# 说明: 已去除 ANSI 颜色/控制字符，包含本会话完整输出\r\n" +
    "# " + "-".repeat(64) + "\r\n\r\n";
  const text = "\ufeff" + head + body.replace(/\n/g, "\r\n");
  const name = logFileName(t.title);
  try {
    if (window.showSaveFilePicker) {
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: "日志文件", accept: { "text/plain": [".log", ".txt"] } }],
      });
      const w = await handle.createWritable();
      await w.write(text);
      await w.close();
      toast("已保存: " + handle.name, "ok", 4000);
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;    /* user cancelled */
    /* any other picker error: fall through to a normal download */
  }
  try {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("已保存: " + name, "ok", 4000);
  } catch (e) {
    toast("保存失败: " + (e.message || e), "error");
  }
}

/* ============================ search ============================ */
let searchCaseSensitive = localStorage.getItem("windlite.searchCase") === "1";

function searchOptions() {
  return {
    caseSensitive: searchCaseSensitive,
    decorations: {
      matchBackground: "#e5c07b55", activeMatchBackground: "#e5534b88",
      matchOverviewRuler: "#e5c07bcc", activeMatchColorOverviewRuler: "#e5534bcc",
    },
  };
}

function updateSearchCount(resultIndex, resultCount, query) {
  const el = $("#search-count");
  if (!el) return;
  const has = !!String(query || "").length;
  if (!has) { el.textContent = ""; el.classList.remove("none"); return; }
  if (!resultCount) { el.textContent = "0/0"; el.classList.add("none"); return; }
  el.classList.remove("none");
  el.textContent = (resultIndex >= 0 ? resultIndex + 1 : "?") + "/" + resultCount;
}

function clearSearchDecorations() {
  const t = activeTab();
  if (t && t.searchAddon) { try { t.searchAddon.clearDecorations(); } catch (_) { } }
  updateSearchCount(0, 0, "");
}

function toggleSearch(show) {
  const bar = $("#searchbar");
  if (show === undefined) show = bar.classList.contains("hidden");
  bar.classList.toggle("hidden", !show);
  if (show) {
    $("#search-case").classList.toggle("active", searchCaseSensitive);
    $("#search-input").focus();
    $("#search-input").select();
  } else {
    clearSearchDecorations();
  }
}
function doSearch(backwards) {
  const t = activeTab();
  if (!t || !t.searchAddon) return;
  const q = $("#search-input").value;
  if (!q) { clearSearchDecorations(); return; }
  const opts = searchOptions();
  try {
    if (backwards) t.searchAddon.findPrevious(q, opts);
    else t.searchAddon.findNext(q, opts);
  } catch (_) { }
}

/* ============================ settings ============================ */
function bumpFont(delta) {
  settings.fontSize = Math.max(8, Math.min(32, settings.fontSize + delta));
  applyFont();
}
function resetFont() { settings.fontSize = DEFAULT_SETTINGS.fontSize; applyFont(); }
function applyFont() {
  saveSettings();
  for (const t of app.tabs.values()) {
    try { t.term.options.fontSize = settings.fontSize; t.fit(); } catch (_) { }
  }
  updateStatusbar();
}
function settingsModal() {
  const build = (aiCfg) => {
    const { backdrop, modal } = openModal(`
    <div class="modal-head"><span>设置</span><button class="m-close">×</button></div>
    <div class="modal-body">
      <div class="st-sub">终端</div>
      <div class="form-row"><label>字号</label><input type="number" class="st-font" min="8" max="32" value="${settings.fontSize}"></div>
      <div class="form-row"><label>字体</label><input class="st-family" value="${settings.fontFamily.replace(/"/g, "&quot;")}"></div>
      <div class="form-row"><label>回滚行数</label><span class="hint-q" data-tip="终端最多保留多少行历史输出（默认 20000 行）。串口 / BIOS 长日志可以调大；用 💾 或 Ctrl+Shift+S 保存完整输出不受此限制。">?</span><input type="number" class="st-scroll" min="100" max="200000" step="100" value="${settings.scrollback}"></div>
      <div class="form-row"><label>主题</label>
        <select class="st-theme">
          <option value="dark" ${settings.theme === "dark" ? "selected" : ""}>深色</option>
          <option value="light" ${settings.theme === "light" ? "selected" : ""}>浅色</option>
        </select></div>
      <div class="chk-row"><input type="checkbox" class="st-color" id="st-color" ${settings.colorShell !== false ? "checked" : ""}><label for="st-color">彩色 shell</label><span class="hint-q" data-tip="新建 SSH（bash）会话时自动套用 Ubuntu 风格彩色提示符与 ls / grep 彩色别名。只在当前会话生效，不修改远端文件。">?</span></div>
      <div class="chk-row"><input type="checkbox" class="st-convert" id="st-convert" ${settings.convertEol !== false ? "checked" : ""}><label for="st-convert">LF 自动换行</label><span class="hint-q" data-tip="串口 / BIOS / SOL 日志只发裸 LF 时自动补回车，避免整屏阶梯错行。全屏程序（vim / htop / opencode 等）自动按标准语义处理。">?</span></div>
      <div class="chk-row"><input type="checkbox" class="st-osc52" id="st-osc52" ${settings.osc52 !== false ? "checked" : ""}><label for="st-osc52">剪贴板 (OSC 52)</label><span class="hint-q" data-tip="允许终端程序通过 OSC 52 写入本机剪贴板，例如 opencode / tmux / nvim 里的“复制”。关闭后这些请求会被忽略。">?</span></div>

      <div class="st-sub">会话历史</div>
      <div class="chk-row"><input type="checkbox" class="st-save-success" id="st-save-success" ${settings.saveSessionOnSuccess !== false ? "checked" : ""}><label for="st-save-success">连接成功后才保存会话</label><span class="hint-q" data-tip="开启后，「保存并连接」只有真正连上才写入历史，避免密码错误 / 主机离线留下垃圾记录；关闭则先写入再连接，失败也保留。">?</span></div>

      <div class="st-sub">启动</div>
      <div class="chk-row"><input type="checkbox" class="st-autostart" id="st-autostart"><label for="st-autostart">开机自启动</label><span class="hint-q" data-tip="登录 Windows 后在后台常驻（托盘图标），不弹出窗口，下次打开几乎瞬间完成。关闭后会删除注册表启动项，下次登录不再自动运行。">?</span></div>
      <div class="form-hint st-autostart-hint hidden"></div>

      <div class="st-sub">AI 助手</div>
      <div class="ai-api-fields">
        <div class="form-row ai-ep-row">
          <label>API 地址</label>
          <div class="ai-ep-box">
            <input class="ai-baseurl" spellcheck="false" value="${(aiCfg.base_url || "").replace(/"/g, "&quot;")}" placeholder="https://api.deepseek.com/v1">
            <button type="button" class="icon-btn ai-ep-history" title="历史 API 地址">▾</button>
          </div>
        </div>
        <div class="form-row"><label>API Key</label><div class="pw-field"><input type="password" class="ai-key" value="${(aiCfg.api_key || "").replace(/"/g, "&quot;")}" placeholder="sk-…" autocomplete="off"><button type="button" class="pw-eye" title="显示密码">👁</button></div></div>
        <div class="form-row ai-model-row">
          <label>模型</label>
          <div class="ai-model-box">
            <select class="ai-model"></select>
            <button type="button" class="icon-btn ai-fetch-models" title="从网关获取模型列表">⟳</button>
          </div>
        </div>
      </div>
      <div class="chk-row"><input type="checkbox" class="ai-confirm-cb" id="ai-confirm-cb" ${aiCfg.confirm !== false ? "checked" : ""}><label for="ai-confirm-cb">执行前需确认</label></div>
      <div class="form-hint ai-test-hint">兼容 OpenAI 接口（DeepSeek / GLM / Kimi / OpenAI…）</div>

      <div class="st-sub">关于与更新</div>
      <div class="upd-row">
        <span class="upd-current">当前版本 v1.0.1</span>
        <button type="button" class="btn upd-check">检查更新</button>
        <button type="button" class="btn primary upd-view hidden">查看更新</button>
      </div>
      <div class="st-links">
        <a href="https://gitee.com/deng-xingxin/wind-lite" target="_blank" rel="noopener">Gitee 仓库：gitee.com/deng-xingxin/wind-lite</a>
        <a href="https://github.com/Dott-s/WindLite" target="_blank" rel="noopener">GitHub 仓库：github.com/Dott-s/WindLite</a>
      </div>
      <div class="upd-status">启动时自动检查 GitHub / Gitee 的 Release 版本</div>
      <div class="chk-row"><input type="checkbox" class="st-autoupdate" id="st-autoupdate" ${settings.autoUpdateCheck !== false ? "checked" : ""}><label for="st-autoupdate">启动时自动检查更新</label><span class="hint-q" data-tip="打开 WindLite 后自动查询 GitHub / Gitee 最新 Release。发现新版本会在标题栏显示“新版本”按钮，可查看更新说明并前往发布页下载。">?</span></div>

      <details class="help-sec">
        <summary>❓ 帮助：终端配色说明 &amp; 全部快捷键</summary>
        <div class="help-note" style="margin-top:8px">
          <b>哪些内容会带颜色：</b><br>
          · 主题色板（深色/浅色）负责 ANSI 16 色 / 256 色 / 真彩色：目录蓝、符号链接青、可执行文件绿、警告黄、错误红；<br>
          · 新建 SSH（bash）会话会自动套用 Ubuntu 风格提示符（<b>user@host</b> 绿 + 路径蓝）和 <code>ls</code>/<code>grep</code> 彩色别名，不改远端文件，可在上方关闭；<br>
          · 本地 PowerShell 的命令语法高亮由 PSReadLine 自身配置决定，CMD / 串口 / 二进制输出保持原色。<br>
          · 断开后点「重新连接」不会丢内容：上次的输出（含颜色）会保留在屏幕上方，用「上次输出 · 已重新连接」分隔线和「新会话」标出断点。<br>
          · 会话结束/连接断开时不弹遮罩：历史输出照常可以滚动、选中复制；按 <b>R</b> 重连（其它按键一律忽略，误按 Ctrl+W 也不会关掉标签），也可点底部提示条上的「立即重连 / 关闭标签」。
        </div>
        <table class="help-table">
          <tr><td>Ctrl+Shift+T</td><td>新建本地终端标签</td></tr>
          <tr><td>Ctrl+Shift+N</td><td>新建 SSH 会话</td></tr>
          <tr><td>Ctrl+Shift+F</td><td>终端内搜索（支持区分大小写 / 匹配计数）</td></tr>
          <tr><td>Ctrl+Shift+S</td><td>保存当前终端完整输出到日志文件</td></tr>
          <tr><td>Ctrl+Shift+R</td><td>重置终端显示（修复乱码 / 错位 / 备用屏残留）</td></tr>
          <tr><td>Ctrl+W</td><td>关闭当前标签</td></tr>
          <tr><td>R（会话结束后）</td><td>重连 / 重新附加（其它按键无反应）</td></tr>
          <tr><td>Ctrl+Shift+C / V</td><td>复制 / 粘贴</td></tr>
          <tr><td>Insert / Shift+Insert</td><td>复制 / 粘贴（PuTTY 风格）</td></tr>
          <tr><td>Ctrl+= / Ctrl+- / Ctrl+0</td><td>放大 / 缩小 / 重置字号</td></tr>
          <tr><td>Alt+1…9</td><td>切换到第 N 个标签</td></tr>
        </table>
        <table class="help-table">
          <tr><td colspan="2" class="help-cap">SFTP 目录面板（选中文件后）</td></tr>
          <tr><td>单击 / Ctrl+单击 / Shift+单击</td><td>选择 / 追加或取消 / 连续选择</td></tr>
          <tr><td>Ctrl+A</td><td>全选</td></tr>
          <tr><td>F2</td><td>重命名（仅选中 1 项时）</td></tr>
          <tr><td>Enter</td><td>打开：目录进入，文本文件在线编辑</td></tr>
          <tr><td>Backspace</td><td>返回上级目录</td></tr>
          <tr><td>F5</td><td>刷新目录</td></tr>
          <tr><td>Delete</td><td>删除所选</td></tr>
          <tr><td>Ctrl+Shift+N</td><td>新建文件夹</td></tr>
          <tr><td>Esc</td><td>取消选择</td></tr>
          <tr><td>拖入文件</td><td>上传到当前目录</td></tr>
        </table>
      </details>
    </div>
    <div class="modal-foot">
      <button class="btn st-test">测试 AI 连接</button>
      <button class="btn st-cancel">取消</button>
      <button class="btn primary st-ok">保存</button>
    </div>`);
    return { backdrop, modal };
  };

  api("GET", "/api/ai/config").catch(() => ({ mode: "openai" })).then((aiCfg) => {
    const { backdrop, modal } = build(aiCfg || { mode: "openai" });
    wirePwEyes(modal);

    /* ---- about / check for updates ---- */
    const updCurrent = $(".upd-current", modal);
    const updStatus = $(".upd-status", modal);
    const updViewBtn = $(".upd-view", modal);
    const syncUpdVersion = () => { updCurrent.textContent = `当前版本 v${currentAppVersion}`; };
    syncUpdVersion();
    const showUpdStatus = (text, cls) => {
      updStatus.textContent = text;
      updStatus.className = "upd-status" + (cls ? " " + cls : "");
    };
    if (updateInfo && updateInfo.has_update) {
      showUpdStatus(`发现新版本 ${updateInfo.latest}（当前 v${updateInfo.current}）`, "ok");
      updViewBtn.classList.remove("hidden");
    }
    $(".upd-check", modal).addEventListener("click", async () => {
      showUpdStatus("正在检查更新…", "");
      updViewBtn.classList.add("hidden");
      const r = await checkForUpdate({ manual: true });
      syncUpdVersion();
      if (!r) {
        showUpdStatus("检查更新失败，请稍后重试", "err");
      } else if (r.has_update) {
        showUpdStatus(`发现新版本 ${r.latest}（当前 v${r.current}），来源：${r.source_label || r.source}`, "ok");
        updViewBtn.classList.remove("hidden");
      } else if (r.ok) {
        showUpdStatus(r.latest ? `当前已是最新版本 v${r.current}` : (r.message || "暂未找到 Release 发布版本"), "ok");
      } else {
        showUpdStatus("检查更新失败：" + ((r.errors || []).join("；") || "网络错误"), "err");
      }
    });
    updViewBtn.addEventListener("click", () => {
      if (updateInfo) updateModal(updateInfo);
    });

    /* ---- logon autostart toggle (Windows registry Run key) ---- */
    const autoCb = $(".st-autostart", modal);
    const autoHint = $(".st-autostart-hint", modal);
    api("GET", "/api/autostart").then((st) => {
      autoCb.checked = !!st.enabled;
      autoCb.dataset.initial = st.enabled ? "1" : "0";
      autoCb.dataset.loaded = "1";
      if (!st.supported) {
        autoCb.disabled = true;
        autoHint.textContent = "当前平台不支持开机自启动";
        autoHint.classList.remove("hidden");
      }
    }).catch(() => {
      autoCb.disabled = true;
      autoHint.textContent = "读取启动项状态失败";
      autoHint.classList.remove("hidden");
    });

    /* ---- model list auto-fetch ---- */
    const modelHint = $(".ai-test-hint", modal);
    const MANUAL = "__manual__";
    const makeModelSelect = (sel, currentValue) => {
      const s = $(sel, modal);
      s.innerHTML = "";
      if (currentValue) s.append(new Option(currentValue, currentValue, false, true));
      else s.append(new Option("（待获取 / 手动输入）", "", true, true));
      s.append(new Option("✎ 手动输入…", MANUAL));
      s.dataset.prev = s.value;
      s.addEventListener("change", async () => {
        if (s.value === MANUAL) {
          const v = await promptModal("模型名称", "模型 ID（如 deepseek-chat）", s.dataset.prev || "");
          if (v) {
            if (![...s.options].some((o) => o.value === v)) s.append(new Option(v, v));
            s.value = v;
          } else {
            s.value = s.dataset.prev || "";
          }
        }
        s.dataset.prev = s.value;
      });
      return s;
    };
    const fillModels = (sel, models, autoPick) => {
      const s = $(sel, modal);
      const cur = s.dataset.prev && s.dataset.prev !== MANUAL ? s.dataset.prev : "";
      s.innerHTML = "";
      const opts = models.slice();
      if (!opts.length) {
        s.append(new Option("（待获取 / 手动输入）", "", true, true));
      } else {
        /* keep the previous selection only if the new gateway actually
           offers it - never re-inject stale models from another API */
        let pick = opts.includes(cur) ? cur : (autoPick ? opts[0] : "");
        for (const m of opts) s.append(new Option(m, m, false, m === pick));
      }
      s.append(new Option("✎ 手动输入…", MANUAL));
      s.dataset.prev = s.value;
    };
    makeModelSelect(".ai-model", aiCfg.model);
    const fetchModels = async () => {
      const baseUrl = $(".ai-baseurl", modal).value.trim();
      const apiKey = $(".ai-key", modal).value.trim();
      if (!baseUrl || !apiKey) { modelHint.textContent = "填写 API 地址和 Key 后自动获取模型列表"; return; }
      modelHint.textContent = "正在从网关获取模型…";
      try {
        const r = await api("POST", "/api/ai/models", { base_url: baseUrl, api_key: apiKey });
        fillModels(".ai-model", r.models || [], true);
        modelHint.textContent = `✓ 已获取 ${r.models.length} 个模型，点击模型栏下拉选择`;
        modelHint.style.color = "var(--ok)";
      } catch (e) {
        modelHint.textContent = "✗ 获取模型失败: " + e.message;
        modelHint.style.color = "var(--danger)";
      }
    };
    $(".ai-fetch-models", modal).addEventListener("click", fetchModels);
    const debouncedFetch = debounce(fetchModels, 900);
    $(".ai-baseurl", modal).addEventListener("input", debouncedFetch);
    $(".ai-key", modal).addEventListener("input", debouncedFetch);
    fetchModels();

    const collectAi = () => ({
      mode: "openai",
      base_url: $(".ai-baseurl", modal).value.trim(),
      api_key: $(".ai-key", modal).value.trim(),
      model: $(".ai-model", modal).value.trim(),
      confirm: $(".ai-confirm-cb", modal).checked,
    });

    /* ---- saved API endpoints: switch via the ▾ dropdown ---- */
    const EP_KEY = "wl_ai_endpoints";
    const epBox = $(".ai-ep-box", modal);
    const epMenu = el("div", "ai-ep-menu hidden");
    epBox.append(epMenu);
    const loadEps = () => {
      try {
        const v = JSON.parse(localStorage.getItem(EP_KEY));
        return Array.isArray(v) ? v : [];
      } catch (_) { return []; }
    };
    const saveEps = (list) => localStorage.setItem(EP_KEY, JSON.stringify(list.slice(0, 10)));
    const rememberEndpoint = (cfgNow) => {
      if (!cfgNow.base_url || !cfgNow.api_key) return;
      saveEps([{ base_url: cfgNow.base_url, api_key: cfgNow.api_key, model: cfgNow.model },
               ...loadEps().filter((e) => e.base_url !== cfgNow.base_url)]);
    };
    const renderEps = () => {
      epMenu.innerHTML = "";
      const eps = loadEps();
      if (!eps.length) {
        epMenu.append(el("div", "ai-ep-empty", "暂无历史地址（保存配置后自动记录）"));
        return;
      }
      for (const ep of eps) {
        const item = el("div", "ai-ep-item");
        const url = el("span", "ai-ep-url", ep.base_url);
        url.title = ep.base_url;
        item.append(url, el("span", "ai-ep-model", ep.model || ""));
        const del = el("button", "ai-ep-del", "×");
        del.title = "删除此历史记录";
        del.addEventListener("click", (ev) => {
          ev.stopPropagation();
          saveEps(loadEps().filter((e) => e.base_url !== ep.base_url));
          renderEps();
        });
        item.append(del);
        item.addEventListener("click", () => {
          $(".ai-baseurl", modal).value = ep.base_url;
          $(".ai-key", modal).value = ep.api_key || "";
          if (ep.model) {
            const sel = $(".ai-model", modal);
            if (![...sel.options].some((o) => o.value === ep.model))
              sel.append(new Option(ep.model, ep.model));
            sel.value = ep.model;
            sel.dataset.prev = ep.model;
          }
          epMenu.classList.add("hidden");
          fetchModels();
        });
        epMenu.append(item);
      }
    };
    $(".ai-ep-history", modal).addEventListener("click", (ev) => {
      ev.stopPropagation();
      renderEps();
      epMenu.classList.toggle("hidden");
    });
    const closeEps = (ev) => {
      if (!epMenu.isConnected) { document.removeEventListener("click", closeEps); return; }
      if (!epBox.contains(ev.target)) epMenu.classList.add("hidden");
    };
    document.addEventListener("click", closeEps);

    $(".st-test", modal).addEventListener("click", async () => {
      const hint = $(".ai-test-hint", modal);
      hint.textContent = "测试中…";
      try {
        await api("POST", "/api/ai/config", collectAi());
        const r = await api("POST", "/api/ai/test");
        hint.textContent = r.ok ? "✓ 连接成功: " + (r.reply || "").slice(0, 40) : "✗ " + r.error;
        hint.style.color = r.ok ? "var(--ok)" : "var(--danger)";
      } catch (e) {
        hint.textContent = "✗ " + e.message;
        hint.style.color = "var(--danger)";
      }
    });

    $(".st-cancel", modal).addEventListener("click", () => backdrop.remove());
    $(".st-ok", modal).addEventListener("click", async () => {
      settings.fontSize = Math.max(8, Math.min(32, parseInt($(".st-font", modal).value) || 14));
      settings.fontFamily = $(".st-family", modal).value.trim() || DEFAULT_SETTINGS.fontFamily;
      settings.scrollback = Math.max(100, Math.min(200000, parseInt($(".st-scroll", modal).value) || 20000));
      settings.theme = $(".st-theme", modal).value;
      settings.colorShell = $(".st-color", modal).checked;
      settings.convertEol = $(".st-convert", modal).checked;
      settings.osc52 = $(".st-osc52", modal).checked;
      settings.saveSessionOnSuccess = $(".st-save-success", modal).checked;
      settings.autoUpdateCheck = $(".st-autoupdate", modal).checked;
      saveSettings();
      document.body.classList.toggle("light", settings.theme === "light");
      if (autoCb.dataset.loaded === "1" &&
          (autoCb.checked ? "1" : "0") !== autoCb.dataset.initial) {
        try {
          await api("POST", "/api/autostart", { enabled: autoCb.checked });
        } catch (e) {
          toast("开机自启动设置失败: " + e.message, "error");
        }
      }
      for (const t of app.tabs.values()) {
        try {
          t.term.options.fontSize = settings.fontSize;
          t.term.options.fontFamily = settings.fontFamily;
          t.term.options.scrollback = settings.scrollback;
          t.term.options.convertEol = tabConvertEol(t);
          t.term.options.theme = XTERM_THEMES[settings.theme];
          t.fit();
        } catch (_) { }
      }
      try { await api("POST", "/api/ai/config", collectAi()); } catch (e) { toast("AI 配置保存失败: " + e.message, "error"); }
      try { rememberEndpoint(collectAi()); } catch (_) { /* history is best-effort */ }
      backdrop.remove();
      toast("设置已保存", "ok");
    });
  });
}

/* ============================ updates ============================ */
let currentAppVersion = "1.0.1";
let updateInfo = null;

async function checkForUpdate(opts = {}) {
  const manual = !!opts.manual;
  try {
    const r = await api("GET", "/api/update/check" + (manual ? "?force=1" : ""));
    if (r && r.current) currentAppVersion = r.current;
    updateInfo = r || null;
    const btn = $("#btn-update");
    if (btn) {
      if (r && r.has_update) {
        btn.textContent = "⬆ 新版本 " + r.latest;
        btn.title = `发现新版本 ${r.latest}（当前 v${r.current}），点击查看`;
        btn.classList.remove("hidden");
        if (!manual && !opts.silent &&
            localStorage.getItem("windlite.updateDismissed") !== r.latest) {
          toast(`发现新版本 ${r.latest}（当前 v${r.current}）`, "info", 5000);
        }
      } else {
        btn.classList.add("hidden");
      }
    }
    updateStatusbar();
    return r;
  } catch (e) {
    if (manual) return { ok: false, errors: [e.message || String(e)] };
    return null;
  }
}

function updateModal(info) {
  if (!info) return;
  const assets = Array.isArray(info.assets) ? info.assets : [];
  const { backdrop, modal } = openModal(`
    <div class="modal-head"><span>发现新版本 ${escHtml(info.latest || "")}</span><button class="m-close">×</button></div>
    <div class="modal-body upd-modal">
      <div class="upd-meta">
        当前版本 <span class="upd-version">v${escHtml(info.current || "")}</span>
        → 最新版本 <span class="upd-version">${escHtml(info.latest || "")}</span>
        ${info.source_label ? ` · 来源：${escHtml(info.source_label)}` : ""}
        ${info.published_at ? ` · 发布时间：${escHtml(String(info.published_at).slice(0, 10))}` : ""}
      </div>
      <pre class="upd-notes"></pre>
      <div class="upd-progress hidden">
        <div class="upd-progress-text"></div>
        <div class="upd-progress-bar"><div class="upd-progress-fill"></div></div>
        <div class="upd-tests"></div>
      </div>
      <div class="upd-links">
        <a href="https://gitee.com/deng-xingxin/wind-lite/releases" target="_blank" rel="noopener">Gitee 发行版</a>
        <a href="https://github.com/Dott-s/WindLite/releases" target="_blank" rel="noopener">GitHub Releases</a>
      </div>
      <div class="upd-assets"></div>
    </div>
    <div class="modal-foot">
      <button class="btn upd-close">稍后</button>
      <button class="btn upd-open">前往下载</button>
      <button class="btn primary upd-install">一键更新</button>
    </div>`);
  $(".upd-notes", modal).textContent = (info.notes || "（该版本没有填写更新说明）").trim();
  const assetsEl = $(".upd-assets", modal);
  for (const a of assets) {
    const link = document.createElement("a");
    link.className = "upd-asset";
    link.href = a.url;
    link.target = "_blank";
    link.rel = "noopener";
    const name = document.createElement("span");
    name.textContent = a.name || "下载";
    const size = document.createElement("span");
    size.textContent = a.size ? fmtSize(a.size) : "下载";
    link.append(name, size);
    assetsEl.append(link);
  }
  const progressEl = $(".upd-progress", modal);
  const progressText = $(".upd-progress-text", modal);
  const progressFill = $(".upd-progress-fill", modal);
  const testsEl = $(".upd-tests", modal);
  const installBtn = $(".upd-install", modal);
  const openBtn = $(".upd-open", modal);
  const closeBtn = $(".upd-close", modal);
  const setBusy = (busy) => {
    installBtn.disabled = busy;
    openBtn.disabled = busy;
    closeBtn.disabled = busy;
    const mc = $(".m-close", modal);
    if (mc) mc.disabled = busy;
  };
  const renderState = (s) => {
    progressEl.classList.remove("hidden");
    progressEl.classList.toggle("err", s.phase === "error");
    let text = s.message || "";
    if (s.phase === "downloading") {
      const src = s.source_label || s.source || "";
      text = `正在从 ${src} 下载：${fmtSize(s.bytes || 0)}` +
        (s.total ? ` / ${fmtSize(s.total)}` : "") +
        (s.speed ? `（${fmtSize(s.speed)}/s）` : "");
    } else if (s.phase === "installing") {
      text = s.message || "正在安装更新并重启…";
    }
    progressText.textContent = text;
    let pct = 0;
    if (s.phase === "installing") pct = 100;
    else if (s.total > 0 && s.bytes > 0) pct = Math.min(100, s.bytes * 100 / s.total);
    progressFill.style.width = pct + "%";
    progressFill.classList.toggle("indeterminate",
      (s.phase === "checking" || s.phase === "testing" || s.phase === "downloading") && !pct);
    const tests = Array.isArray(s.tests) ? s.tests : [];
    testsEl.innerHTML = tests.map((t) => {
      const label = escHtml(t.source_label || t.source || "");
      if (t.ok) {
        return `<div class="upd-test ok"><span>${label}</span><span>${escHtml(fmtSize(t.speed || 0))}/s · ${escHtml(String(t.elapsed_ms || 0))} ms</span></div>`;
      }
      return `<div class="upd-test bad"><span>${label}</span><span>测速失败${t.error ? "：" + escHtml(String(t.error).slice(0, 80)) : ""}</span></div>`;
    }).join("");
  };
  $(".upd-open", modal).addEventListener("click", () => {
    if (info.url) window.open(info.url, "_blank", "noopener");
    backdrop.remove();
  });
  $(".upd-close", modal).addEventListener("click", () => {
    if (info.latest) localStorage.setItem("windlite.updateDismissed", info.latest);
    backdrop.remove();
  });
  installBtn.addEventListener("click", async () => {
    setBusy(true);
    renderState({ phase: "checking", message: "正在准备一键更新…", tests: [] });
    try {
      await api("POST", "/api/update/install", {});
    } catch (e) {
      renderState({ phase: "error", message: "更新失败：" + e.message, tests: [] });
      setBusy(false);
      return;
    }
    const oldVer = info.current || currentAppVersion;
    let installing = false;
    const pollRestart = async () => {
      if (!document.body.contains(modal)) return;
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (res.ok) {
          const v = await res.json();
          if (v && v.version && v.version !== oldVer) {
            location.reload();
            return;
          }
        }
      } catch (_) { /* server is restarting */ }
      setTimeout(pollRestart, 1000);
    };
    const poll = async () => {
      if (!document.body.contains(modal)) return;
      let s = null;
      try {
        s = await api("GET", "/api/update/install/status");
      } catch (_) {
        /* server went down for installation */
        if (installing) setTimeout(pollRestart, 800);
        else setTimeout(poll, 600);
        return;
      }
      renderState(s || {});
      if (s && s.phase === "error") { setBusy(false); return; }
      if (s && s.phase === "installing") {
        installing = true;
        setTimeout(pollRestart, 1000);
        return;
      }
      setTimeout(poll, 400);
    };
    poll();
  });
}

/* ============================ statusbar ============================ */
function updateStatusbar() {
  const t = activeTab();
  const left = $("#status-left");
  const right = $("#status-right");
  const cwdEl = $("#status-cwd");
  if (!t) { left.textContent = "就绪"; right.textContent = "WindLite v" + currentAppVersion; cwdEl.classList.add("hidden"); return; }
  const stMap = { connected: ["已连接", "ok"], connecting: ["连接中…", "bad"], closed: ["已断开", "bad"], detached: ["已分离", "bad"] };
  const [txt, cls] = stMap[t.status] || [t.status, "bad"];
  left.textContent = t.kindIcon() + " " + t.title + " ";
  const dot = el("span", "st-dot " + cls);
  left.append(dot, txt);
  right.textContent = `${t.cols}×${t.rows} · WindLite v${currentAppVersion}`;
  /* live cwd of the active ssh tab (follow mode) */
  if (t.kind === "ssh" && t.sftp && t.sftp.cwd) {
    cwdEl.textContent = "📁 " + t.sftp.cwd;
    cwdEl.classList.remove("hidden");
  } else {
    cwdEl.classList.add("hidden");
  }
}

/* ============================ global keys & wiring ============================ */
function isTyping(e) {
  const tag = (e.target.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable;
}
window.addEventListener("keydown", (e) => {
  /* these two also work while the terminal (or the search box) has focus */
  if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === "S" || e.key === "s")) {
    e.preventDefault(); saveTerminalLog(); return;
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === "R" || e.key === "r")) {
    e.preventDefault(); const t = activeTab(); if (t) t.resetDisplay(); return;
  }
  if (isTyping(e)) {
    if (e.key === "Escape") closeModal();
    return;
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === "T" || e.key === "t")) {
    e.preventDefault(); openLocal(app.shells[0].id).catch((err) => toast(err.message, "error"));
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === "N" || e.key === "n")) {
    e.preventDefault(); sessionModal();
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === "F" || e.key === "f")) {
    e.preventDefault(); toggleSearch(true);
  } else if (e.altKey && !e.ctrlKey && /^[1-9]$/.test(e.key)) {
    const tabs = Array.from(app.tabs.values());
    const t = tabs[parseInt(e.key) - 1];
    if (t) { e.preventDefault(); t.activate(); }
  } else if (e.key === "Escape") {
    if (!$("#searchbar").classList.contains("hidden")) toggleSearch(false);
  }
});

function setSidebarCollapsed(collapsed) {
  const sb = $("#sidebar");
  sb.classList.toggle("collapsed", collapsed);
  /* the sidebar width is drag-resizable, so hide the full custom width
     (the CSS -248px fallback only matches the default width) */
  sb.style.marginLeft = collapsed ? -sb.offsetWidth + "px" : "";
  $("#btn-expand").classList.toggle("shown", collapsed);
  localStorage.setItem("windlite.sidebarCollapsed", collapsed ? "1" : "");
  setTimeout(() => { const t = activeTab(); if (t) t.fit(); }, 200);
}

/* sidebar sub-tabs: sessions history / remote files (MobaXterm-style) */
function setSideTab(name) {
  $$(".side-tab").forEach((b) => b.classList.toggle("active", b.dataset.side === name));
  $("#side-sessions").classList.toggle("hidden", name !== "sessions");
  $("#side-files").classList.toggle("hidden", name !== "files");
  $("#side-macros").classList.toggle("hidden", name !== "macros");
  if (name === "files") {
    refreshSideFiles();
    /* clicking the 目录 tab again is an explicit "try the SFTP again" */
    const t = activeTab();
    if (t && t.sftp && t.sftp.isStopped()) t.sftp.retry();
  }
}

/* show the active tab's remote file browser inside the sidebar */
function refreshSideFiles() {
  const empty = $("#side-files-empty");
  for (const tab of app.tabs.values()) {
    if (tab.sftp) tab.sftp.hide();
  }
  const t = activeTab();
  if (t && t.kind === "ssh" && t.sftp) {
    t.sftp.show();
    empty.classList.add("hidden");
  } else {
    empty.classList.remove("hidden");
  }
}

function wireUi() {
  $("#btn-collapse").addEventListener("click", () => setSidebarCollapsed(true));
  $("#btn-expand").addEventListener("click", () => setSidebarCollapsed(false));
  $$(".side-tab").forEach((b) =>
    b.addEventListener("click", () => setSideTab(b.dataset.side)));
  $("#btn-new-session").addEventListener("click", () => sessionModal());
  /* right-click empty space in the session tree: create a group */
  $("#session-tree").addEventListener("contextmenu", (e) => {
    if (e.target.closest(".tree-item") || e.target.closest(".tree-group-head")) return;
    e.preventDefault();
    showCtx(e.clientX, e.clientY, [
      { label: "新建分组", action: async () => {
        const name = await promptModal("新建分组", "分组名", "");
        if (!name) return;
        try {
          const extras = new Set(JSON.parse(localStorage.getItem("windlite.extraGroups") || "[]"));
          extras.add(name);
          localStorage.setItem("windlite.extraGroups", JSON.stringify([...extras]));
        } catch (_) { }
        renderTree();
      } },
      "-",
      { label: "新建会话", action: () => sessionModal() },
    ]);
  });
  $("#btn-quick-go").addEventListener("click", quickConnect);
  $("#quick-input").addEventListener("keydown", (e) => { if (e.key === "Enter") quickConnect(); });

  $("#btn-newtab").addEventListener("click", newTabMenu);
  $("#btn-settings").addEventListener("click", settingsModal);
  $("#btn-update").addEventListener("click", () => {
    if (updateInfo && updateInfo.has_update) updateModal(updateInfo);
  });
  $("#btn-search").addEventListener("click", () => toggleSearch(true));
  $("#btn-savelog").addEventListener("click", saveTerminalLog);
  $("#search-case").addEventListener("click", () => {
    searchCaseSensitive = !searchCaseSensitive;
    localStorage.setItem("windlite.searchCase", searchCaseSensitive ? "1" : "0");
    $("#search-case").classList.toggle("active", searchCaseSensitive);
    doSearch(false);
  });
  $("#btn-transfers").addEventListener("click", () => {
    transfers.isVisible() ? transfers.hide() : transfers.show();
  });
  $("#btn-sftp").addEventListener("click", () => {
    const t = activeTab();
    if (!t || t.kind !== "ssh") { toast("当前标签不支持 SFTP（仅 SSH 会话）"); return; }
    if ($("#sidebar").classList.contains("collapsed")) setSidebarCollapsed(false);
    setSideTab("files");
  });

  $("#search-input").addEventListener("input", () => doSearch(false));
  $("#search-next").addEventListener("click", () => doSearch(false));
  $("#search-prev").addEventListener("click", () => doSearch(true));
  $("#search-close").addEventListener("click", () => toggleSearch(false));
  $("#search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.shiftKey ? doSearch(true) : doSearch(false); }
    if (e.key === "Escape") toggleSearch(false);
  });

  makeDragResizable({
    handle: $("#sidebar-resize"),
    get: () => $("#sidebar").offsetWidth,
    set: (w) => { const sb = $("#sidebar"); sb.style.width = w + "px"; sb.style.minWidth = w + "px"; },
    min: 180, max: () => Math.round(window.innerWidth * 0.45),
    persistKey: "wl_sidebar_w",
  });
  makeDragResizable({
    handle: $("#ai-panel-resize"),
    get: () => $("#ai-panel").offsetWidth,
    set: (w) => { const p = $("#ai-panel"); p.style.width = w + "px"; p.style.minWidth = w + "px"; },
    min: 320, max: () => Math.round(window.innerWidth * 0.6),
    persistKey: "wl_ai_panel_w",
    invert: true,   /* panel sits right of the terminal: drag right = narrower */
  });
}

/* horizontal drag-resize for panels (sidebar / AI panel) */
function makeDragResizable(opts) {
  const applySaved = parseInt(localStorage.getItem(opts.persistKey) || "", 10);
  if (applySaved >= opts.min) opts.set(applySaved);
  let drag = null;
  opts.handle.addEventListener("mousedown", (e) => {
    drag = { x: e.clientX, w: opts.get() };
    opts.handle.classList.add("dragging");
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    let delta = e.clientX - drag.x;
    if (opts.invert) delta = -delta;
    opts.set(Math.max(opts.min, Math.min(drag.w + delta, opts.max())));
  });
  window.addEventListener("mouseup", () => {
    if (!drag) return;
    drag = null;
    opts.handle.classList.remove("dragging");
    document.body.style.userSelect = "";
    localStorage.setItem(opts.persistKey, String(opts.get()));
  });
}

/* ============================ init ============================ */
let kaFails = 0;
function keepAlive() {
  /* tell the backend server the UI window is still open.
     After repeated failures (server exited / restarted) the page steps
     down to the tiny standby.html, releasing all terminal memory. */
  try {
    const ws = new WebSocket(`ws://${location.host}/ws/app`);
    ws.onopen = () => { kaFails = 0; };
    ws.onclose = () => {
      kaFails++;
      if (kaFails >= 3) location.replace("/standby.html?mode=wait");
      else setTimeout(keepAlive, 3000);
    };
    ws.onerror = () => { try { ws.close(); } catch (_) { } };
  } catch (_) { }
}

/* single-page dedup: when WindLite is opened again in a second tab,
   the newer tab steps down to standby.html instead of doubling memory */
function dedupTabs() {
  if (!("BroadcastChannel" in window)) return;
  const bc = new BroadcastChannel("windlite");
  const myStart = Date.now() + Math.random();
  let olderExists = false;
  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === "ping") bc.postMessage({ type: "pong", start: myStart });
    else if (m.type === "pong" && m.start < myStart) olderExists = true;
  };
  bc.postMessage({ type: "ping", start: myStart });
  setTimeout(() => {
    if (olderExists) location.replace("/standby.html?mode=dup");
    try { bc.close(); } catch (_) { }
  }, 600);
}

(async function init() {
  dedupTabs();
  /* the app is a single-page terminal - block browser back navigation
     (mouse side button / Alt+Left / touchpad swipe) from leaving it */
  try {
    history.pushState(null, null, location.href);
    window.addEventListener("popstate", () => {
      history.pushState(null, null, location.href);
      toast("终端应用不支持回退", "info", 1400);
    });
  } catch (_) { /* ignore */ }
  document.body.classList.toggle("light", settings.theme === "light");
  wireUi();
  if (localStorage.getItem("windlite.sidebarCollapsed")) {
    const sb = $("#sidebar");
    sb.classList.add("collapsed");
    sb.style.marginLeft = -sb.offsetWidth + "px";  /* full custom width */
    $("#btn-expand").classList.add("shown");
  }
  keepAlive();
  loadSessions();
  try {
    const [shells, ver] = await Promise.all([
      api("GET", "/api/local/shells").catch(() => null),
      api("GET", "/api/version").catch(() => null),
    ]);
    if (Array.isArray(shells) && shells.length) app.shells = shells;
    if (ver && ver.version) currentAppVersion = ver.version;
  } catch (_) { }
  updateStatusbar();
  setTimeout(() => {
    if (settings.autoUpdateCheck !== false) checkForUpdate().catch(() => { });
  }, 2500);
  setInterval(() => {
    if (settings.autoUpdateCheck !== false) checkForUpdate({ silent: true }).catch(() => { });
  }, 6 * 3600 * 1000);
  /* open an initial local terminal, like WindTerm does */
  const initial = app.shells.find((s) => s.id === "pwsh") || app.shells[0];
  if (initial) openLocal(initial.id).catch(() => { });
})();
