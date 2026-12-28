/* Central Control Console & Rainy-Day Fullscreen Board Logic */

let board = [];
let bootMeta = null;
let gameState = null;
let editingTeamId = null;

async function init() {
  try {
    bootMeta = await TLK.apiGet("/api/bootstrap");
    board = bootMeta.board;
    document.getElementById("bank-summary").textContent =
      `新塭國小操場・29 格環島｜${bootMeta.totalQuestions} 縣市題｜${bootMeta.totalEvents} 突發事件｜${bootMeta.totalPkTrivia} 題 PK 庫`;

    buildBoardTiles();
    populatePositionSelect();
    applyState(bootMeta.state);

    TLK.connectStream(applyState, (online) => {
      const dot = document.getElementById("conn-dot");
      dot.className = `conn-dot ${online ? "online" : "offline"}`;
      dot.title = online ? "即時連線中" : "重新連線中...";
    });
  } catch (err) {
    TLK.toast("無法連線至伺服器：" + err.message, "error", 5000);
  }

  setInterval(updateTimerTick, 1000);
}

function buildBoardTiles() {
  const grid = document.getElementById("monopoly-grid");
  const centerEl = grid.querySelector(".board-center");
  board.forEach((tile) => {
    const el = document.createElement("div");
    el.id = `board-tile-${tile.index}`;
    el.className = `board-tile tile-${tile.type}`;
    el.style = TLK.getTileGridStyle(tile.index);
    el.title = `[${String(tile.index).padStart(2, "0")}] ${tile.name} — ${tile.subtitle || ""}`;
    el.innerHTML = `
      <div class="tile-region-bar region-${tile.region}"></div>
      <div class="tile-head">
        <span>${String(tile.index).padStart(2, "0")}</span>
        <span>${tile.icon}</span>
      </div>
      <div class="tile-name">${TLK.escapeHtml(tile.name)}</div>
      <div class="tile-tokens" id="tile-tokens-${tile.index}"></div>
    `;
    grid.insertBefore(el, centerEl);
  });
}

function populatePositionSelect() {
  const sel = document.getElementById("edit-team-pos");
  sel.innerHTML = board
    .map((t) => `<option value="${t.index}">[${String(t.index).padStart(2, "0")}] ${t.icon} ${t.name}</option>`)
    .join("");
}

function applyState(state) {
  gameState = state;
  renderBoardTokens();
  renderCenterPodium();
  renderSidebarLeaderboard();
  renderLogs();
  renderTimerButtons();
  updateTimerTick();
}

function updateTimerTick() {
  if (!gameState) return;
  const rem = TLK.computeRemaining(gameState.timer);
  const txt = TLK.formatSeconds(rem);
  const headerDigits = document.getElementById("console-timer");
  const centerDigits = document.getElementById("center-timer");

  headerDigits.textContent = txt;
  centerDigits.textContent = txt;

  headerDigits.className = "timer-digits" + (rem <= 300 ? " danger" : rem <= 900 ? " warning" : "");
  centerDigits.style.color = rem <= 300 ? "#dc2626" : rem <= 900 ? "#d97706" : "#0f172a";
}

function renderTimerButtons() {
  const btn = document.getElementById("btn-timer-toggle");
  if (gameState.timer.running) {
    btn.className = "btn btn-warning btn-sm";
    btn.textContent = "⏸️ 暫停";
  } else {
    btn.className = "btn btn-success btn-sm";
    btn.textContent = "▶️ 開始";
  }
}

function renderBoardTokens() {
  // Group teams by tile index
  const byTile = {};
  gameState.teams.forEach((t) => {
    if (!byTile[t.position]) byTile[t.position] = [];
    byTile[t.position].push(t);
  });

  board.forEach((tile) => {
    const tileEl = document.getElementById(`board-tile-${tile.index}`);
    const slot = document.getElementById(`tile-tokens-${tile.index}`);
    const list = byTile[tile.index] || [];
    tileEl.classList.toggle("has-teams", list.length > 0);
    slot.innerHTML = list
      .map((t) => `<span class="token-chip" style="background:${t.color};" title="${TLK.escapeHtml(t.name)} (${t.score}分)">${t.id}</span>`)
      .join("");
  });
}

function renderCenterPodium() {
  const ranked = TLK.rankTeams(gameState.teams);
  const medals = ["🥇", "🥈", "🥉", "4", "5", "6"];
  document.getElementById("center-podium").innerHTML = ranked.map((t, i) => {
    const tile = board[t.position] || board[0];
    return `
      <div class="podium-card ${i === 0 ? "rank-1" : ""}" style="border-left:5px solid ${t.color};">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:5px;font-weight:900;font-size:15px;">
            <span>${medals[i]}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${TLK.escapeHtml(t.name)}</span>
          </div>
          <div style="font-size:12px;color:#475569;font-weight:700;margin-top:2px;">
            ${tile.icon} ${TLK.escapeHtml(tile.name)}・${t.laps} 圈
          </div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div style="font-size:22px;font-weight:900;color:#2563eb;line-height:1.1;">${t.score}</div>
          <div style="font-size:11px;color:#64748b;font-weight:700;">分</div>
        </div>
      </div>`;
  }).join("");

  // Announcement inside center board
  const annEl = document.getElementById("center-announce");
  if (gameState.announcement && gameState.announcement.text) {
    annEl.innerHTML = `<div class="announce-banner" style="padding:8px 12px;font-size:14px;">📢 ${TLK.escapeHtml(gameState.announcement.text)}</div>`;
  } else {
    annEl.innerHTML = "";
  }

  // Active synced PK battles banner inside center board
  const pkEl = document.getElementById("center-active-pks");
  const activePks = gameState.activePks || [];
  if (activePks.length > 0) {
    pkEl.innerHTML = activePks.map((pk) => {
      const ta = gameState.teams.find((x) => x.id === pk.teamA);
      const tb = gameState.teams.find((x) => x.id === pk.teamB);
      return `
        <div style="background:#fef2f2;border:2px solid #ef4444;color:#991b1b;border-radius:12px;padding:7px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:800;font-size:14px;margin-bottom:4px;">
          <span>⚔️ PK 進行中：${ta.emoji}${TLK.escapeHtml(ta.name)} VS ${tb.emoji}${TLK.escapeHtml(tb.name)}（${TLK.escapeHtml(pk.tileName)}・${pk.mode.icon} ${TLK.escapeHtml(pk.mode.name)}）</span>
          <button class="btn btn-outline btn-sm" style="padding:3px 8px;font-size:11px;" onclick="adminCancelPk('${pk.id}')">取消</button>
        </div>`;
    }).join("");
  } else {
    pkEl.innerHTML = "";
  }

  // Latest log ticker
  const latest = gameState.logs && gameState.logs[0];
  document.getElementById("center-latest-log").textContent = latest
    ? `[${latest.timeStr}] ${latest.message}`
    : "等待各組出發...";
}

function renderSidebarLeaderboard() {
  const ranked = TLK.rankTeams(gameState.teams);
  document.getElementById("sidebar-leaderboard").innerHTML = ranked.map((t, idx) => {
    const tile = board[t.position] || board[0];
    const s = t.stats || {};
    return `
      <div class="team-row-card" style="border-left:5px solid ${t.color};">
        <div class="team-row-top">
          <div style="display:flex;align-items:center;gap:7px;">
            <span style="font-weight:900;color:#64748b;width:22px;">#${idx + 1}</span>
            <span style="font-size:18px;">${t.emoji}</span>
            <span style="font-weight:900;font-size:15px;">${TLK.escapeHtml(t.name)}</span>
            ${t.doubleNext ? `<span class="pill" style="background:#fef3c7;color:#b45309;padding:2px 6px;font-size:10px;">🔥雙倍</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span style="font-size:19px;font-weight:900;color:#2563eb;">${t.score} 分</span>
            <button class="btn btn-outline btn-sm" style="padding:4px 8px;font-size:12px;" onclick="openEditTeam(${t.id})">⚙️</button>
          </div>
        </div>
        <div class="team-row-meta">
          <span>📍 [${String(t.position).padStart(2, "0")}] ${tile.icon}${TLK.escapeHtml(tile.name)}・<b>${t.laps} 圈</b></span>
          <span>對${s.correct || 0}/錯${s.wrong || 0}・PK ${s.pkWins || 0}勝</span>
        </div>
      </div>`;
  }).join("");
}

function renderLogs() {
  const logs = gameState.logs || [];
  document.getElementById("log-count").textContent = `${logs.length} 筆`;
  document.getElementById("console-logs").innerHTML = logs.map((l) => `
    <div class="log-item type-${l.type}">
      <span class="log-time">${l.timeStr}</span>${TLK.escapeHtml(l.message)}
    </div>`).join("");
}

/* ---------- Timer Controls ---------- */

async function toggleTimer() {
  const action = gameState.timer.running ? "pause" : "start";
  try {
    const res = await TLK.apiPost("/api/admin/timer", { action });
    applyState(res.state);
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function adjustTimer(deltaSec) {
  try {
    const res = await TLK.apiPost("/api/admin/timer", { action: "adjust", seconds: deltaSec });
    applyState(res.state);
    TLK.toast(deltaSec > 0 ? "⏱️ 已增加 5 分鐘" : "⏱️ 已減少 5 分鐘");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function resetTimer() {
  const mins = prompt("請輸入要重設的遊戲總時間（分鐘）：", "90");
  if (mins === null) return;
  const n = parseInt(mins, 10);
  if (!n || n <= 0) {
    TLK.toast("請輸入有效的正整數分鐘", "warning");
    return;
  }
  try {
    const res = await TLK.apiPost("/api/admin/timer", { action: "reset", seconds: n * 60 });
    applyState(res.state);
    TLK.toast(`🔄 計時器已重設為 ${n} 分鐘`, "success");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

/* ---------- Edit Team Modal ---------- */

function openEditTeam(teamId) {
  editingTeamId = teamId;
  const team = gameState.teams.find((t) => t.id === teamId);
  if (!team) return;
  document.getElementById("edit-team-title").textContent = `🛠️ 調整 ${team.emoji} ${team.name}`;
  document.getElementById("edit-team-name").value = team.name;
  document.getElementById("edit-team-delta").value = "0";
  document.getElementById("edit-team-pos").value = String(team.position);
  document.getElementById("edit-team-reason").value = "";
  document.getElementById("edit-team-clear").checked = false;
  document.getElementById("edit-team-modal").classList.add("open");
}

function quickDelta(val) {
  const inp = document.getElementById("edit-team-delta");
  inp.value = String((parseInt(inp.value, 10) || 0) + val);
}

async function saveTeamEdit() {
  const team = gameState.teams.find((t) => t.id === editingTeamId);
  if (!team) return;
  const name = document.getElementById("edit-team-name").value.trim();
  const scoreDelta = parseInt(document.getElementById("edit-team-delta").value, 10) || 0;
  const newPos = parseInt(document.getElementById("edit-team-pos").value, 10);
  const reason = document.getElementById("edit-team-reason").value.trim();
  const clearPending = document.getElementById("edit-team-clear").checked;

  try {
    const res = await TLK.apiPost("/api/admin/team", {
      teamId: editingTeamId,
      name: name !== team.name ? name : null,
      scoreDelta,
      position: newPos !== team.position ? newPos : null,
      clearPending,
      reason,
    });
    applyState(res.state);
    closeModal("edit-team-modal");
    TLK.toast("✅ 隊伍資料已更新並同步！", "success");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

/* ---------- Announcement ---------- */

function openAnnounceModal() {
  document.getElementById("announce-input").value = gameState?.announcement?.text || "";
  document.getElementById("announce-modal").classList.add("open");
}

function fillAnnounce(text) {
  document.getElementById("announce-input").value = text;
}

async function sendAnnouncement(overrideText = null) {
  const text = overrideText !== null ? overrideText : document.getElementById("announce-input").value.trim();
  try {
    const res = await TLK.apiPost("/api/admin/announcement", { text });
    applyState(res.state);
    closeModal("announce-modal");
    TLK.toast(text ? "📢 已推播至所有隊輔手機！" : "已清除廣播橫幅", "success");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

/* ---------- QR Code Modal ---------- */

function openQrModal() {
  let targetUrl = window.location.origin + "/";
  if (
    bootMeta &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") &&
    bootMeta.lanIp &&
    bootMeta.lanIp !== "127.0.0.1"
  ) {
    targetUrl = `http://${bootMeta.lanIp}:${bootMeta.port}/`;
  }
  document.getElementById("qr-url-input").value = targetUrl;
  document.getElementById("qr-img").src = TLK.qrImageUrl(targetUrl, 220);
  document.getElementById("qr-modal").classList.add("open");
}

async function copyQrUrl() {
  const val = document.getElementById("qr-url-input").value;
  try {
    await navigator.clipboard.writeText(val);
    TLK.toast("📋 連線網址已複製！", "success");
  } catch {
    TLK.toast("請手動選取網址列複製", "warning");
  }
}

/* ---------- Rainy-Day Projector Mode ---------- */

function toggleProjectorMode() {
  const active = document.body.classList.toggle("projector-mode");
  if (active && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else if (!active && document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}

/* ---------- Export & Reset ---------- */

function exportReport() {
  window.open("/api/export", "_blank");
}

async function confirmResetGame() {
  if (!confirm("⚠️ 確定要重置整場遊戲嗎？\n所有分數、圈數、位置與紀錄都會歸零（會保留自訂隊名）！")) {
    return;
  }
  try {
    const res = await TLK.apiPost("/api/admin/reset", { keepNames: true });
    applyState(res.state);
    TLK.toast("🔄 遊戲已重置，準備開新局！", "success");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function adminCancelPk(pkId) {
  if (!confirm("確定要從中控台取消這場 PK 嗎？")) return;
  try {
    const res = await TLK.apiPost(`/api/pk/${pkId}/cancel`);
    applyState(res.state);
    TLK.toast("已取消該場 PK", "info");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}

init();
