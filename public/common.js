/* Shared utilities, API wrapper, SSE client, and timer formatting */

window.TLK = (() => {
  const LETTERS = ["A", "B", "C", "D"];

  async function apiGet(url) {
    const res = await fetch(url, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "請求失敗");
    return data;
  }

  async function apiPost(url, payload = {}) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "操作失敗");
    return data;
  }

  function toast(msg, type = "info", duration = 2800) {
    let root = document.getElementById("toast-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "toast-root";
      document.body.appendChild(root);
    }
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function formatSeconds(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function computeRemaining(timer) {
    if (!timer) return 0;
    if (!timer.running || !timer.lastTickTs) return timer.remainingSeconds || 0;
    const elapsed = Math.max(0, Math.floor(Date.now() / 1000 - timer.lastTickTs));
    return Math.max(0, (timer.remainingSeconds || 0) - elapsed);
  }

  function rankTeams(teams) {
    return [...teams].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.laps !== a.laps) return b.laps - a.laps;
      return (b.stats?.correct || 0) - (a.stats?.correct || 0);
    });
  }

  function connectStream(onState, onStatus) {
    let es = null;
    let closed = false;

    function open() {
      if (closed) return;
      onStatus?.(false);
      es = new EventSource("/api/stream");
      es.onopen = () => onStatus?.(true);
      es.onmessage = (ev) => {
        try {
          const state = JSON.parse(ev.data);
          onState(state);
          onStatus?.(true);
        } catch (err) {
          console.error("SSE parse error:", err);
        }
      };
      es.onerror = () => {
        onStatus?.(false);
        es.close();
        setTimeout(open, 2000);
      };
    }

    open();
    return () => {
      closed = true;
      es?.close();
    };
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function qrImageUrl(targetUrl, size = 220) {
    return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=8&data=${encodeURIComponent(targetUrl)}`;
  }

  // Exact grid placement for the 29-tile Monopoly ring (10 cols x 7 rows)
  // Tile 0 (Start) spans cols 1..2 on row 1!
  function getTileGridStyle(index) {
    if (index === 0) return "grid-column: 1 / 3; grid-row: 1;";
    if (index >= 1 && index <= 8) return `grid-column: ${index + 2}; grid-row: 1;`;
    if (index >= 9 && index <= 13) return `grid-column: 10; grid-row: ${index - 7};`;
    if (index >= 14 && index <= 23) return `grid-column: ${24 - index}; grid-row: 7;`;
    // 24..28 -> left column bottom to top (row 6..2)
    return `grid-column: 1; grid-row: ${30 - index};`;
  }

  return {
    LETTERS,
    apiGet,
    apiPost,
    toast,
    formatSeconds,
    computeRemaining,
    rankTeams,
    connectStream,
    escapeHtml,
    qrImageUrl,
    getTileGridStyle,
  };
})();
