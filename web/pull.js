"use strict";
// pull.js: getting information out of the app. One helper each, for every page:
//   CS.copy(text, btn, words)          copy to the clipboard, also on plain http (the venue LAN); btn says "Copied" (or words)
//   CS.share({title, text, hash}, btn) the phone's share sheet, else copy (btn says what); the link to the page goes with it
//   CS.shareUrl(hash) -> Promise<url>  the address other people can open (never the Client's own 127.0.0.1)
//   CS.inviteUrl(key) -> Promise<url>  a sign-in link for one connection key (as a QR code: qr.js)
//   CS.csv(filename, rows)             download a spreadsheet file; CS.tsv(rows) = the same to paste into Sheets / Excel
//   CS.print(el, title)                el alone on paper, on one page, black on white
//   CS.installLines(origin, key, opts) the lines that install the Client and connect it
// Everything is made in the browser from data the page already has, so it works offline and in the Client.
window.CS = window.CS || { routes: {}, globalRoutes: {}, navItems: [] };     // may load before app.js

// clipboard: the async API needs https (or localhost); on the venue LAN (plain http) fall back to a selected text box.
// Inside an open sheet the box must be in that sheet: the rest of the page can't take the selection then.
async function plCopy(txt) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(txt); return true; } } catch (e) { }
  const back = document.activeElement, dlg = [...document.querySelectorAll("dialog[open]")].pop();
  const ta = document.createElement("textarea"); ta.value = txt; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
  (dlg || document.body).appendChild(ta); ta.select(); ta.setSelectionRange(0, txt.length);
  let ok = false; try { ok = document.execCommand("copy"); } catch (e) { }
  ta.remove(); if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  return ok;
}

(function () {
  const inApp = () => /CyberScoutAndroid\//.test(navigator.userAgent);      // the Android app: no file downloads, no printing
  const inClient = () => !!(CS.sync && CS.sync.mode === "client");
  /** the button says what happened for 2 seconds, then gets its own words back */
  function say(btn, words) {
    if (!btn || !btn.isConnected) return;
    const lab = btn.querySelector("span:not(.vh)") || btn;
    if (lab !== btn && lab.offsetWidth < 2) { if (CS.toast) CS.toast(words + ".", { kind: "good" }); return; }     // (a phone shows only the icon)
    if (btn.__say) clearTimeout(btn.__say.t); else { btn.__say = { was: lab.innerHTML, lab, h: btn.style.height }; btn.style.height = btn.offsetHeight + "px"; }      // (two lines on a phone: the page below stays where it is)
    btn.__say.lab.textContent = words;
    btn.__say.t = setTimeout(() => { const s = btn.__say; btn.__say = null; if (s) btn.style.height = s.h; if (s && s.lab.isConnected) s.lab.innerHTML = s.was; }, 2000);
  }
  CS.copy = async (text, btn, words) => {
    // text may be a promise (a brief that still loads): Safari only copies during the tap, so hand it the promise
    let done = false;
    if (text && typeof text.then === "function") {
      const p = text;
      if (window.isSecureContext && window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        try { await navigator.clipboard.write([new ClipboardItem({ "text/plain": p.then(t => new Blob([String(t)], { type: "text/plain" })) })]); done = true; } catch (e) { }
      }
      text = await p;
    }
    text = String(text ?? "");
    if (!done) done = await plCopy(text);
    if (done) { say(btn, words || "Copied"); return true; }
    if (CS.sheet) {
      const s = CS.sheet({ title: "Copy this text", html: `<p class="small muted">This browser doesn't let the page copy by itself here. The text is selected: copy it yourself.</p>
        <textarea class="csin" readonly rows="10" style="width:100%;font:inherit" aria-label="Text to copy"></textarea>` });
      const ta = s.body.querySelector("textarea"); ta.value = text; ta.focus(); ta.select();
    }
    return false;
  };

  // ---- the address for a link. GET addresses {share} = the one the admin set (or the best the server knows). Without it:
  // the server's address in the Client (its own is 127.0.0.1, which opens nothing on anyone else's device), else this page's.
  let addr = null;
  const here = () => { try { return new URL(".", location.href).href; } catch (e) { return location.origin + "/"; } };
  function addresses() {
    if (addr && Date.now() - addr.at < 600000) return addr.p;
    const p = CS.platform && CS.user && CS.app ? CS.app("GET", "addresses", undefined, { timeout: 6000 }).catch(() => null) : Promise.resolve(null);
    const me = addr = { p, at: Date.now() };
    p.then(r => { if (!r && addr === me) addr = null; });                   // not reachable (or an older server): ask again next time
    return p;
  }
  CS.addresses = addresses;
  async function shareBase() {
    const a = await Promise.race([addresses(), new Promise(r => setTimeout(r, 1500, null))]);
    const own = inClient() && CS.sync.status && CS.sync.status.server;
    const ok = u => typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/.test(u) ? u : null;
    return (ok(a && a.share) || ok(own) || here()).replace(/\/+$/, "");
  }
  CS.shareUrl = async hash => {
    const h = String(hash == null ? location.hash : hash).replace(/^#?\/?/, "");
    return `${await shareBase()}/#/${h}`;
  };
  CS.share = async ({ title, text, hash } = {}, btn) => {
    const url = await CS.shareUrl(hash), body = [text, url].filter(Boolean).join("\n");
    // the share sheet where it lists the apps people chat in (phones, tablets); a laptop's has no Slack or Discord: copy there
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ title: title || "Cyber-Scout", text: body }); return true; }
      catch (e) { if (e && e.name === "AbortError") return false; }         // closed the sheet: not an error, and nothing to copy
    }
    return CS.copy(body, btn, text ? "Text and link copied" : "Link copied");
  };
  /** a connection key ("KEY" or "cyberscout:<server>#KEY") as a link that signs in whoever opens it, on any device */
  CS.inviteUrl = async key => `${await shareBase()}/#/connect?k=${encodeURIComponent(String(key || "").trim().split("#").pop())}`;

  // ---- spreadsheets: rows = arrays of cells (numbers, text, null). A name or note that starts like a formula gets an
  // apostrophe in front, so a spreadsheet shows it instead of running it.
  const cell = v => {
    if (v == null) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    const s = String(v);
    return /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s) ? "'" + s : s;
  };
  const csvText = rows => rows.map(r => r.map(v => { const s = cell(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";
  CS.tsv = rows => rows.map(r => r.map(v => cell(v).replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
  CS.csv = (filename, rows) => {
    if (inApp()) {      // its downloads go to the phone's browser, which can't see this file
      if (CS.toast) CS.toast("The app can't save files, so the table is copied: paste it into Sheets.", { kind: "warn" });
      return CS.copy(CS.tsv(rows));
    }
    const name = String(filename || "cyber-scout").replace(/\.csv$/i, "").replace(/[^\w.-]+/g, "-") + ".csv";
    const url = URL.createObjectURL(new Blob(["\ufeff" + csvText(rows)], { type: "text/csv;charset=utf-8" }));       // BOM: Excel reads it as UTF-8
    const a = document.createElement("a"); a.href = url; a.download = name; a.hidden = true;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  };

  // ---- print one element on one page: a copy of it becomes the only thing on the paper, in the plain light look whatever theme
  // is on, shrunk to fit (Letter and A4). body.printing is on meanwhile, for a page's own print rules.
  const PW = 716, PH = 950;                      // what fits inside 10 mm margins on both papers, in CSS px
  function printCss() {
    if (document.getElementById("cs-print-css")) return;
    const st = document.createElement("style"); st.id = "cs-print-css";
    st.textContent = `#cs-print { position: absolute; left: -9999px; top: 0; width: ${PW}px; visibility: hidden; background: #fff; }
@media print {
  @page { margin: 10mm; }
  html:has(body.printing), body.printing { background: #fff !important; min-height: 0 !important; height: auto !important; }
  body.printing > :not(#cs-print) { display: none !important; }
  body.printing #cs-print { position: static; visibility: visible; }
  body.printing #cs-print * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-shadow: none !important; animation: none !important; }
  body.printing #cs-print :is(button, .hlp, .no-print) { display: none !important; }
  body.printing #cs-print :is(tr, li, .card, figure) { break-inside: avoid; }
}`;
    document.head.appendChild(st);
  }
  CS.print = (el, title) => {
    if (!el) return false;
    if (inApp()) { if (CS.toast) CS.toast("The app can't print. Open this page in the phone's browser, or share it."); return false; }
    printCss();
    const old = document.getElementById("cs-print"); if (old) old.remove();
    const box = document.createElement("div"); box.id = "cs-print";
    const copy = el.cloneNode(true); copy.hidden = false;
    // a cloned canvas is empty and a cloned field forgets what was typed
    const a = el.querySelectorAll("canvas"), b = copy.querySelectorAll("canvas");
    a.forEach((c, i) => { try { const im = new Image(); im.src = c.toDataURL(); im.className = c.className; im.style.cssText = `${c.style.cssText};max-width:100%`; b[i].replaceWith(im); } catch (e) { } });
    const fa = el.querySelectorAll("input, textarea, select"); copy.querySelectorAll("input, textarea, select").forEach((f, i) => { if (fa[i]) f.value = fa[i].value; });
    box.appendChild(copy);
    const h = document.documentElement, was = { style: h.getAttribute("data-style"), mode: h.getAttribute("data-mode"), title: document.title };
    h.setAttribute("data-style", "jet"); h.setAttribute("data-mode", "light");
    if (title) document.title = title;                                      // = the name of a saved PDF
    document.body.appendChild(box);
    // smaller until it fits; wider at the same time, so lines get longer instead of only smaller. Under 55% nobody can read
    // it: then it takes the pages it needs
    let z = 1;
    for (let i = 0; i < 6 && box.scrollHeight * z > PH && z > .55; i++) { z = Math.max(.55, z * Math.min(.96, Math.sqrt(PH / (box.scrollHeight * z)))); box.style.width = Math.round(PW / z) + "px"; }
    if (box.scrollHeight * z > PH * 1.02) { z = .8; box.style.width = Math.round(PW / z) + "px"; }
    box.style.zoom = z;
    document.body.classList.add("printing");
    let over = false;
    const end = () => { if (over) return; over = true; removeEventListener("afterprint", end); document.body.classList.remove("printing"); box.remove();
      if (was.style) h.setAttribute("data-style", was.style); if (was.mode) h.setAttribute("data-mode", was.mode); document.title = was.title; };
    addEventListener("afterprint", end);
    const imgs = [...box.querySelectorAll("img")].filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; }));
    Promise.race([Promise.all(imgs), new Promise(r => setTimeout(r, 1500))]).then(() => {
      try { window.print(); } catch (e) { end(); }
      // iPhones return at once and may never say "afterprint": tidy up at the next touch
      setTimeout(() => { if (!over) addEventListener("pointerdown", end, { once: true }); }, 1000);
    });
    return true;
  };

  // ---- the lines that install the Client on a computer and connect it. origin = where /downloads/ is; key = "KEY" or
  // "cyberscout:<server>#KEY"; opts.server = the Cyber-Scout server when the downloads are somewhere else; opts.process =
  // also start helping with matches.
  CS.installLines = (origin, key, opts = {}) => {
    const clean = s => String(s || "").trim().replace(/[\s'"`$\\;<>|&]/g, "");                     // it goes inside single quotes in a shell
    const o = clean(origin).replace(/\/+$/, "").replace(/\/downloads$/, ""), k = clean(key);
    const full = !k ? "" : k.includes("#") ? k : `cyberscout:${clean(opts.server || o).replace(/\/+$/, "")}#${k}`;
    const args = [full ? `--key '${full}'` : "", opts.process ? "--process" : ""].filter(Boolean).join(" ");
    const sh = `curl -fsSL ${o}/downloads/get-client.sh | bash${args ? ` -s -- ${args}` : ""}`;
    const ps = `${full ? `$env:CS_KEY='${full}'; ` : ""}${opts.process ? "$env:CS_CLIENT_PROCESS='1'; " : ""}irm ${o}/downloads/get-client.ps1 | iex`;
    return { mac: sh, linux: sh, windows: ps };
  };
})();
