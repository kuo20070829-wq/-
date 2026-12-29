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

  // Shared Rules Introduction Modal across Console, Mobile, and Portal
  function openRulesModal() {
    let modal = document.getElementById("tlk-rules-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "tlk-rules-modal";
      modal.className = "modal-backdrop";
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeRulesModal();
      });
      modal.innerHTML = `
        <div class="modal-box" style="width:min(100%, 640px);">
          <div class="modal-header">
            <h2 class="modal-title">📖 台灣小小生活王 — 遊戲規則介紹</h2>
            <button class="modal-close" onclick="TLK.closeRulesModal()">✕</button>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;font-size:15px;color:#1e293b;">
            <div style="background:#eff6ff;border:2px solid #93c5fd;border-radius:14px;padding:12px 14px;">
              <div style="font-weight:900;font-size:16px;color:#1d4ed8;margin-bottom:6px;">🗺️ 一、怎麼玩？（29 格環島即時賽）</div>
              <ul style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;">
                <li><b>6 組同時出發</b>：從 <b>[00] 🏫 新塭國小</b> 逆時針環台（共 22 縣市 ＋ 6 格突發事件 ＝ 29 格），不需等別組，想跑幾圈就跑幾圈！</li>
                <li><b>雙模式擲骰</b>：可用手機按 <b>「🎲 手機擲骰子」</b>，或讓小朋友擲<b>實體大骰子</b>後，由隊輔按 <b>「🎯 回報實體骰子點數（1～6）」</b> 立即前進。</li>
                <li><b>走到格子解任務</b>：踩到<b>縣市格</b>抽該縣市生活知識題；踩到<b>⚡突發事件格</b>抽大富翁事件卡立刻執行！</li>
              </ul>
            </div>

            <div style="background:#f0fdf4;border:2px solid #86efac;border-radius:14px;padding:12px 14px;">
              <div style="font-weight:900;font-size:16px;color:#15803d;margin-bottom:6px;">🏆 二、計分與勝負機制</div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;">
                <div style="background:#fff;border-radius:10px;padding:8px 10px;border:1px solid #bbf7d0;">
                  <b>❓ 縣市題答對</b>：<span style="color:#16a34a;font-weight:900;">+10 分</span><br/>
                  <span style="font-size:12px;color:#475569;">答錯不扣分；有「🔥雙倍卡」答對 <b>+20 分</b></span>
                </div>
                <div style="background:#fff;border-radius:10px;padding:8px 10px;border:1px solid #bbf7d0;">
                  <b>🎉 繞完一圈</b>：<span style="color:#16a34a;font-weight:900;">+30 分</span><br/>
                  <span style="font-size:12px;color:#475569;">經過或抵達新塭國小起點自動加分</span>
                </div>
                <div style="background:#fff;border-radius:10px;padding:8px 10px;border:1px solid #bbf7d0;">
                  <b>⚔️ 相遇 PK 勝／敗</b>：<span style="color:#dc2626;font-weight:900;">+25 / +5 分</span><br/>
                  <span style="font-size:12px;color:#475569;">敗方也有鼓勵分，鼓勵積極挑戰</span>
                </div>
                <div style="background:#fff;border-radius:10px;padding:8px 10px;border:1px solid #bbf7d0;">
                  <b>⚡ 突發事件</b>：<span style="color:#d97706;font-weight:900;">-10 ～ +20 分</span><br/>
                  <span style="font-size:12px;color:#475569;">含前進後退、雙倍卡、補水站、強制 PK</span>
                </div>
              </div>
              <div style="margin-top:8px;font-size:13px;font-weight:700;color:#166534;">
                ⏱️ 倒數結束時<b>總分最高者獲勝</b>！（若同分依序比「繞圈數 → 答對題數」）
              </div>
            </div>

            <div style="background:#fef2f2;border:2px solid #fca5a5;border-radius:14px;padding:12px 14px;">
              <div style="font-weight:900;font-size:16px;color:#b91c1c;margin-bottom:6px;">⚔️ 三、相遇 PK 規則（雙手機即時同步）</div>
              <ul style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;">
                <li><b>同格自動開戰</b>：兩組走到同一格（起點除外）或抽到強制 PK 卡時，<b>兩支手機會同時彈出同一個 PK 畫面</b>！</li>
                <li><b>自動抽項目與題目</b>：系統隨機抽出 9 種玩法（台灣知識王搶答、比手畫腳、甩水瓶、拳王車輪戰、金雞獨立、台語翻譯戰等）並自動出第一題。</li>
                <li><b>單方結算不重複</b>：任一邊按「顯示答案」、「抽下一題」或「哪一組獲勝」，<b>雙方手機會同步更新並自動關閉</b>，原本的縣市任務不會消失！</li>
              </ul>
            </div>

            <div style="background:#fffbeb;border:2px solid #fcd34d;border-radius:14px;padding:12px 14px;">
              <div style="font-weight:900;font-size:16px;color:#b45309;margin-bottom:6px;">🏃 四、操場安全與隊輔小提醒</div>
              <ul style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;">
                <li>移動時<b>注意看路、不推擠</b>，中場休息記得提醒小朋友多喝水！</li>
                <li>題目答案預設隱藏，隊輔唸完題目後按 <b>「👀 顯示正確答案」</b> 再揭曉判分。</li>
                <li>萬一不小心按錯分數或格子，隨時請<b>中控台</b>幫忙微調即可！</li>
              </ul>
            </div>
          </div>

          <button class="btn btn-primary" style="width:100%;margin-top:16px;padding:13px;" onclick="TLK.closeRulesModal()">
            👍 我了解規則了，開始環島！
          </button>
        </div>`;
      document.body.appendChild(modal);
    }
    modal.classList.add("open");
  }

  function closeRulesModal() {
    const modal = document.getElementById("tlk-rules-modal");
    if (modal) modal.classList.remove("open");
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
    openRulesModal,
    closeRulesModal,
  };
})();
