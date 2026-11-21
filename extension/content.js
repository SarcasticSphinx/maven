// MAVEN Reader Bridge — content script: reads the article around your selection
// and draws MAVEN's highlights, boxes and arrows inside the page.
(() => {
  if (window.__mavenBridge) return;
  window.__mavenBridge = true;

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    Promise.resolve(handle(msg)).then(reply, (e) => reply({ error: String(e) }));
    return true;
  });

  function handle(msg) {
    if (msg.cmd === "context") return context(msg.selection || "");
    if (msg.cmd === "annotate") return annotate(msg.actions || []);
    if (msg.cmd === "clear") {
      clearMarks();
      return { ok: true };
    }
    return null;
  }

  const words = (s) => s.split(/\s+/).filter(Boolean);

  function context(hint) {
    const sel = window.getSelection();
    const selected = sel && sel.toString().trim();
    let article = null;
    try {
      article = new Readability(document.cloneNode(true), { charThreshold: 300 }).parse();
    } catch {}
    const raw = (article && article.textContent) || document.body.innerText || "";
    const text = raw.replace(/[ \t ]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim().slice(0, 90000);

    let before = "";
    let after = "";
    let heading = "";
    if (selected && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      try {
        const pre = document.createRange();
        pre.selectNodeContents(document.body);
        pre.setEnd(range.startContainer, range.startOffset);
        before = words(pre.toString()).slice(-1500).join(" ");
        const post = document.createRange();
        post.selectNodeContents(document.body);
        post.setStart(range.endContainer, range.endOffset);
        after = words(post.toString()).slice(0, 200).join(" ");
      } catch {}
      const anchor = range.startContainer;
      for (const h of document.querySelectorAll("h1, h2, h3")) {
        if (h.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) heading = h.innerText.trim();
      }
    }
    return {
      title: (article && article.title) || document.title,
      url: location.href,
      heading: heading.slice(0, 160),
      text,
      selection: selected || hint,
      before,
      after,
    };
  }

  // ------------------------------------------------ in-page annotations

  let layer = null;
  let clearTimer = null;
  const COLORS = { yellow: "#ffd23f", green: "#59e08e", blue: "#4fc3f7", pink: "#ff7eb6", orange: "#ffa94d", red: "#ff6b6b" };

  function ensureLayer() {
    if (layer) return layer;
    layer = document.createElement("div");
    layer.id = "maven-layer";
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.style.cssText = "position:absolute;inset:0;overflow:visible";
    layer.appendChild(svg);
    const style = document.createElement("style");
    style.textContent = `#maven-layer .m{position:absolute;border-radius:4px;animation:mvf .28s ease-out both}
      #maven-layer .lbl{position:absolute;font:600 13px -apple-system,system-ui,sans-serif;background:#ffd23f;color:#111;padding:3px 9px;border-radius:12px;white-space:nowrap;animation:mvf .28s ease-out both}
      @keyframes mvf{from{opacity:0;transform:scale(.98)}to{opacity:1;transform:none}}`;
    layer.appendChild(style);
    document.documentElement.appendChild(layer);
    window.addEventListener("scroll", clearMarks, { once: true, passive: true });
    return layer;
  }

  function clearMarks() {
    clearTimeout(clearTimer);
    if (layer) layer.remove();
    layer = null;
  }

  function textNodes() {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(p.tagName) || p.closest("#maven-layer")) return NodeFilter.FILTER_REJECT;
        return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }

  // Find a quote in the page (whitespace/case-insensitive), preferring visible matches.
  function findRange(quote) {
    const q = quote.replace(/\s+/g, " ").trim().toLowerCase();
    if (!q) return null;
    const nodes = textNodes();
    let flat = "";
    const map = []; // flat index -> [node, offset]
    let lastSpace = true;
    for (const n of nodes) {
      const v = n.nodeValue;
      for (let i = 0; i < v.length; i++) {
        const c = v[i];
        if (/\s/.test(c)) {
          if (lastSpace) continue;
          flat += " ";
          lastSpace = true;
        } else {
          flat += c.toLowerCase();
          lastSpace = false;
        }
        map.push([n, i]);
      }
      if (!lastSpace) {
        flat += " ";
        map.push([n, v.length]);
        lastSpace = true;
      }
    }
    let best = null;
    let from = 0;
    while (true) {
      const at = flat.indexOf(q, from);
      if (at < 0) break;
      const [sn, so] = map[at];
      const [en, eo] = map[Math.min(at + q.length - 1, map.length - 1)];
      const r = document.createRange();
      try {
        r.setStart(sn, so);
        r.setEnd(en, Math.min(eo + 1, en.nodeValue.length));
      } catch {
        from = at + 1;
        continue;
      }
      const rect = r.getBoundingClientRect();
      const visible = rect.bottom > 0 && rect.top < innerHeight && rect.width > 0;
      if (visible) return r;
      if (!best) best = r;
      from = at + 1;
    }
    if (!best && q.split(" ").length > 5) return findRange(q.split(" ").slice(0, 5).join(" "));
    return best;
  }

  function union(rects) {
    const x = Math.min(...rects.map((r) => r.left));
    const y = Math.min(...rects.map((r) => r.top));
    const x2 = Math.max(...rects.map((r) => r.right));
    const y2 = Math.max(...rects.map((r) => r.bottom));
    return { left: x, top: y, width: x2 - x, height: y2 - y, right: x2, bottom: y2 };
  }

  function div(css) {
    const d = document.createElement("div");
    d.className = "m";
    d.style.cssText = css;
    ensureLayer().appendChild(d);
    return d;
  }

  function annotate(actions) {
    let drawn = 0;
    for (const a of actions.slice(0, 5)) {
      if (a.type === "clear") {
        clearMarks();
        continue;
      }
      const range = a.text && findRange(a.text);
      if (!range) continue; // not on the page: skip silently
      const rects = [...range.getClientRects()].filter((r) => r.width > 1);
      if (!rects.length) continue;
      const u = union(rects);
      const color = COLORS[a.color] || a.color || COLORS.yellow;
      if (a.type === "highlight") {
        rects.forEach((r) => div(`left:${r.left - 2}px;top:${r.top - 1}px;width:${r.width + 4}px;height:${r.height + 2}px;background:${color};opacity:.45`));
      } else if (a.type === "underline") {
        rects.forEach((r) => div(`left:${r.left}px;top:${r.bottom}px;width:${r.width}px;height:3px;background:#ff9f1c`));
      } else if (a.type === "box") {
        div(`left:${u.left - 6}px;top:${u.top - 4}px;width:${u.width + 12}px;height:${u.height + 8}px;border:2.5px solid #2fb3e0;border-radius:8px`);
      } else if (a.type === "note") {
        const l = document.createElement("div");
        l.className = "lbl";
        l.textContent = a.label || "";
        l.style.left = `${Math.min(u.right + 10, innerWidth - 200)}px`;
        l.style.top = `${u.top + u.height / 2 - 12}px`;
        ensureLayer().appendChild(l);
      } else if (a.type === "arrow") {
        const target = a.to_text && findRange(a.to_text);
        div(`left:${u.left - 3}px;top:${u.top - 2}px;width:${u.width + 6}px;height:${u.height + 4}px;background:#ffd23f;opacity:.4`);
        if (target) {
          const v = union([...target.getClientRects()].filter((r) => r.width > 1));
          div(`left:${v.left - 6}px;top:${v.top - 4}px;width:${v.width + 12}px;height:${v.height + 8}px;border:2.5px solid #2fb3e0;border-radius:8px`);
          const svg = ensureLayer().querySelector("svg");
          const x1 = u.left + u.width / 2, y1 = v.top > u.top ? u.bottom + 4 : u.top - 4;
          const x2 = v.left + v.width / 2, y2 = v.top > u.top ? v.top - 6 : v.bottom + 6;
          const mx = (x1 + x2) / 2 + (y2 - y1) * 0.2, my = (y1 + y2) / 2 - (x2 - x1) * 0.2;
          const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
          p.setAttribute("d", `M${x1},${y1} Q${mx},${my} ${x2},${y2}`);
          p.setAttribute("fill", "none");
          p.setAttribute("stroke", "#2fb3e0");
          p.setAttribute("stroke-width", "3");
          p.setAttribute("stroke-linecap", "round");
          p.setAttribute("pathLength", "1");
          p.style.cssText = "stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .6s ease-out";
          const ang = Math.atan2(y2 - my, x2 - mx);
          const head = document.createElementNS("http://www.w3.org/2000/svg", "path");
          head.setAttribute("d", `M${x2 - 13 * Math.cos(ang - 0.45)},${y2 - 13 * Math.sin(ang - 0.45)} L${x2},${y2} L${x2 - 13 * Math.cos(ang + 0.45)},${y2 - 13 * Math.sin(ang + 0.45)}`);
          head.setAttribute("fill", "none");
          head.setAttribute("stroke", "#2fb3e0");
          head.setAttribute("stroke-width", "3");
          head.setAttribute("stroke-linecap", "round");
          svg.append(p, head);
          requestAnimationFrame(() => (p.style.strokeDashoffset = "0"));
          if (a.label) {
            const l = document.createElement("div");
            l.className = "lbl";
            l.style.background = "#bfe9f7";
            l.textContent = a.label;
            l.style.left = `${mx + 8}px`;
            l.style.top = `${my - 12}px`;
            ensureLayer().appendChild(l);
          }
        }
      }
      drawn++;
    }
    clearTimeout(clearTimer);
    clearTimer = setTimeout(clearMarks, 20000);
    return { drawn };
  }
})();
