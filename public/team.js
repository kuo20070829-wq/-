/* Mobile Team Leader Controller Logic */

const params = new URLSearchParams(window.location.search);
const TEAM_ID = Math.min(6, Math.max(1, parseInt(params.get("team") || "1", 10) || 1));

let board = [];
let pkModes = [];
let gameState = null;
let isRollingAnim = false;
let revealedQuestionId = null;

// PK Modal local state
let pkSelectedOpponent = null;
let pkSelectedMode = null;
let pkCurrentPrompt = null;
let pkPromptRevealed = false;
let pkSwTimer = null;
let pkSwRemaining = 0;

async function init() {
  try {
    const boot = await TLK.apiGet("/api/bootstrap");
    board = boot.board;
    pkModes = boot.pkModes;
    applyState(boot.state);
    TLK.connectStream(applyState, (online) => {
      const dot = document.getElementById("conn-dot");
      dot.className = `conn-dot ${online ? "online" : "offline"}`;
      dot.title = online ? "已即時連線" : "重新連線中...";
    });
  } catch (err) {
    TLK.toast("連線伺服器失敗：" + err.message, "error", 5000);
  }

  document.getElementById("btn-open-pk").addEventListener("click", () => openPkModal());
  document.getElementById("btn-open-standings").addEventListener("click", openStandingsModal);

  setInterval(updateTimerTick, 1000);
}

function getMyTeam() {
  if (!gameState) return null;
  return gameState.teams.find((t) => t.id === TEAM_ID);
}

function updateTimerTick() {
  if (!gameState) return;
  const rem = TLK.computeRemaining(gameState.timer);
  const el = document.getElementById("mobile-timer");
  el.textContent = TLK.formatSeconds(rem);
  el.style.color = rem <= 300 ? "#f87171" : rem <= 900 ? "#fbbf24" : "#38bdf8";
}

function applyState(state) {
  gameState = state;
  renderMain();
  updateTimerTick();
  // Keep standings modal live if open
  if (document.getElementById("standings-modal").classList.contains("open")) {
    renderStandingsModal();
  }
  if (document.getElementById("pk-modal").classList.contains("open")) {
    renderPkOpponents();
  }
}

function renderMain() {
  const team = getMyTeam();
  if (!team) return;

  const ranked = TLK.rankTeams(gameState.teams);
  const myRank = ranked.findIndex((t) => t.id === TEAM_ID) + 1;
  const tile = board[team.position] || board[0];

  // Top bar
  const badge = document.getElementById("team-badge");
  badge.style.background = team.color;
  badge.textContent = team.emoji;
  document.getElementById("team-name").textContent = team.name;
  document.title = `${team.name} — 台灣小小生活王`;

  // Stats strip
  document.getElementById("stat-score").textContent = team.score;
  document.getElementById("stat-rank").textContent = `第 ${myRank} 名`;
  document.getElementById("stat-laps").textContent = `${team.laps} 圈`;

  // Announcement banner
  const annSlot = document.getElementById("announce-slot");
  if (gameState.announcement && gameState.announcement.text) {
    annSlot.innerHTML = `
      <div class="announce-banner pop-in">
        <span style="font-size:20px;">📢</span>
        <div>
          <div>${TLK.escapeHtml(gameState.announcement.text)}</div>
          <div style="font-size:11px;opacity:0.85;">中控台廣播 ・ ${gameState.announcement.timeStr}</div>
        </div>
      </div>`;
  } else {
    annSlot.innerHTML = "";
  }

  // Same-tile alert (other teams on exact same non-start tile)
  const sameOthers = team.position === 0
    ? []
    : gameState.teams.filter((t) => t.id !== TEAM_ID && t.position === team.position);
  const sameSlot = document.getElementById("same-tile-slot");
  if (sameOthers.length > 0) {
    const names = sameOthers.map((t) => `${t.emoji}${t.name}`).join("、");
    sameSlot.innerHTML = `
      <div class="same-tile-alert pop-in">
        <div>⚔️ 相遇提示！<b>${TLK.escapeHtml(names)}</b> 目前也在這一格！</div>
        <button class="btn btn-danger btn-sm" onclick="openPkModal(${sameOthers[0].id})">立刻 PK</button>
      </div>`;
  } else {
    sameSlot.innerHTML = "";
  }

  // Location card
  document.getElementById("loc-region").textContent = `${tile.region}地區`;
  document.getElementById("loc-name").textContent = `${tile.icon} ${tile.name}`;
  document.getElementById("loc-index").textContent = `第 ${String(tile.index).padStart(2, "0")} 格 / 共 29 格`;
  document.getElementById("loc-subtitle").textContent = tile.subtitle || "";

  const pct = Math.round((tile.index / (board.length - 1)) * 100);
  const fill = document.getElementById("track-fill");
  fill.style.width = `${Math.max(4, pct)}%`;
  fill.style.background = team.color;

  // Buff badges
  const buffs = [];
  if (team.doubleNext) {
    buffs.push(`<span class="pill" style="background:#fef3c7;color:#b45309;border:1px solid #f59e0b;">🔥 下一題答對雙倍 (+20分)</span>`);
  }
  if (team.extraRoll) {
    buffs.push(`<span class="pill" style="background:#dbeafe;color:#1d4ed8;border:1px solid #3b82f6;">🎲 獲得免費再骰一次！</span>`);
  }
  document.getElementById("buff-bar").innerHTML = buffs.join("");

  // Stage card rendering
  if (!isRollingAnim) {
    renderStage(team, tile);
  }
}

function renderStage(team, tile) {
  const stage = document.getElementById("stage-card");
  const p = team.pending;

  // 1. IDLE -> Roll Dice!
  if (!p) {
    const canDrawCounty = tile.type === "county";
    const canDrawEvent = tile.type === "event";
    stage.innerHTML = `
      <div style="text-align:center;">
        <div class="dice-display">🎲</div>
        <h3 style="margin:0 0 6px;font-size:21px;">準備前進下一站！</h3>
        <p style="margin:0 0 16px;font-size:14px;color:#475569;">點擊下方擲骰子，系統會自動計算要帶小朋友走到哪一格</p>
        <button class="btn btn-primary btn-lg" onclick="handleRoll()">🎲 擲骰子前進！</button>
        <div style="display:flex;gap:8px;margin-top:12px;">
          ${canDrawCounty ? `<button class="btn btn-outline btn-sm" style="flex:1;" onclick="handleDrawQuestion()">📖 補抽「${TLK.escapeHtml(tile.name)}」題目</button>` : ""}
          ${canDrawEvent ? `<button class="btn btn-outline btn-sm" style="flex:1;" onclick="handleDrawEvent()">⚡ 補抽突發事件</button>` : ""}
        </div>
      </div>`;
    return;
  }

  // 2. LANDED ON START
  if (p.type === "start_landed") {
    stage.innerHTML = `
      <div style="text-align:center;" class="pop-in">
        <div class="dice-display" style="background:linear-gradient(135deg,#16a34a,#059669);">${p.dice}</div>
        <h3 style="margin:0 0 8px;font-size:23px;color:#15803d;">🏫 回到起點：新塭國小！</h3>
        ${p.lapAwarded ? `<div class="pill" style="background:#dcfce7;color:#15803d;font-size:15px;padding:6px 14px;margin-bottom:12px;">🎉 繞完第 ${team.laps} 圈！自動 +${gameState.config.lapBonus} 分！</div>` : ""}
        <p style="font-size:15px;color:#475569;margin:0 0 16px;">集合整隊一下，準備出發繼續環島！</p>
        <button class="btn btn-success btn-lg" onclick="handleAckStart()">出發繼續擲骰 →</button>
      </div>`;
    return;
  }

  // 3. COUNTY READY -> Walk to tile & Tap Draw Question
  if (p.type === "county_ready") {
    const dest = p.tile;
    stage.innerHTML = `
      <div style="text-align:center;" class="pop-in">
        ${p.dice ? `<div class="dice-display">${p.dice}</div>` : `<div class="dice-display" style="background:#7c3aed;">✈️</div>`}
        ${p.lapAwarded ? `<div class="pill" style="background:#dcfce7;color:#15803d;font-size:15px;padding:6px 14px;margin-bottom:10px;">🎉 經過起點繞完第 ${team.laps} 圈！+${gameState.config.lapBonus} 分！</div>` : ""}
        <div style="font-size:14px;font-weight:800;color:#2563eb;margin-bottom:4px;">請帶隊走到操場上的這一格：</div>
        <div style="font-size:28px;font-weight:900;color:#0f172a;margin-bottom:4px;">[${String(dest.index).padStart(2, "0")}] ${dest.icon} ${TLK.escapeHtml(dest.name)}</div>
        <div style="font-size:14px;color:#64748b;margin-bottom:16px;">${TLK.escapeHtml(dest.subtitle || "")}</div>
        <button class="btn btn-primary btn-lg" onclick="handleDrawQuestion()">❓ 抽「${TLK.escapeHtml(dest.name)}」題目</button>
      </div>`;
    return;
  }

  // 4. QUESTION DRAWN -> Tap to Reveal Answer!
  if (p.type === "question") {
    const q = p.question;
    const revealed = revealedQuestionId === q.id;
    const pts = p.doubleActive ? gameState.config.correctPoints * 2 : gameState.config.correctPoints;

    stage.innerHTML = `
      <div class="pop-in">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;flex-wrap:wrap;">
          <span class="pill" style="background:#dbeafe;color:#1e40af;font-size:14px;">${p.tile.icon} ${TLK.escapeHtml(p.tile.name)} 知識題</span>
          ${p.doubleActive ? `<span class="pill" style="background:#fef3c7;color:#b45309;">🔥 雙倍積分 (+${pts}分)</span>` : `<span class="pill" style="background:#f1f5f9;color:#475569;">答對 +${pts} 分</span>`}
        </div>

        <div class="question-box">
          <p class="question-text">${TLK.escapeHtml(q.q)}</p>
          <div class="option-list">
            ${q.options.map((opt, idx) => {
              const isCorrect = revealed && idx === q.answer;
              return `
                <div class="option-item ${isCorrect ? "revealed-correct" : ""}">
                  <span class="opt-letter">${TLK.LETTERS[idx]}</span>
                  <span>${TLK.escapeHtml(opt)} ${isCorrect ? "✅" : ""}</span>
                </div>`;
            }).join("")}
          </div>
          ${revealed && q.funFact ? `<div class="fun-fact-box">💡 ${TLK.escapeHtml(q.funFact)}</div>` : ""}
        </div>

        ${!revealed ? `
          <button class="btn btn-warning btn-lg" style="margin-bottom:12px;" onclick="revealQuestionAnswer('${q.id}')">
            👀 按一下顯示正確答案
          </button>
        ` : ""}

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button class="btn btn-success" style="padding:16px 10px;font-size:18px;" onclick="handleSubmitAnswer(true)">
            ✅ 答對 (+${pts})
          </button>
          <button class="btn btn-outline" style="padding:16px 10px;font-size:18px;border-color:#cbd5e1;" onclick="handleSubmitAnswer(false)">
            ❌ 答錯 (+0)
          </button>
        </div>
      </div>`;
    return;
  }

  // 5. EVENT READY
  if (p.type === "event_ready") {
    const dest = p.tile;
    stage.innerHTML = `
      <div style="text-align:center;" class="pop-in">
        <div class="dice-display" style="background:linear-gradient(135deg,#f59e0b,#ea580c);">${p.dice}</div>
        ${p.lapAwarded ? `<div class="pill" style="background:#dcfce7;color:#15803d;font-size:15px;padding:6px 14px;margin-bottom:10px;">🎉 經過起點繞完第 ${team.laps} 圈！+${gameState.config.lapBonus} 分！</div>` : ""}
        <div style="font-size:14px;font-weight:800;color:#d97706;margin-bottom:4px;">踩到突發事件格！請帶隊走到：</div>
        <div style="font-size:28px;font-weight:900;color:#92400e;margin-bottom:6px;">[${String(dest.index).padStart(2, "0")}] ⚡ ${TLK.escapeHtml(dest.name)}</div>
        <div style="font-size:14px;color:#64748b;margin-bottom:16px;">${TLK.escapeHtml(dest.subtitle || "")}</div>
        <button class="btn btn-warning btn-lg" onclick="handleDrawEvent()">🎡 抽一張突發事件卡！</button>
      </div>`;
    return;
  }

  // 6. EVENT DRAWN
  if (p.type === "event_drawn") {
    const ev = p.event;
    const eff = ev.effect;
    let actionButtons = "";

    if (eff.type === "challenge_score") {
      const failText = eff.failDelta < 0 ? `${eff.failDelta} 分` : "+0 分";
      actionButtons = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button class="btn btn-success" style="padding:16px 10px;font-size:17px;" onclick="handleResolveEvent('success')">
            ✅ 挑戰成功 (+${eff.successDelta})
          </button>
          <button class="btn btn-danger" style="padding:16px 10px;font-size:17px;" onclick="handleResolveEvent('fail')">
            ❌ 挑戰失敗 (${failText})
          </button>
        </div>`;
    } else if (eff.type === "steal_ahead") {
      actionButtons = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button class="btn btn-success" style="padding:16px 10px;font-size:16px;" onclick="handleResolveEvent('success')">
            ✅ 猜拳贏了（偷 +${eff.amount}）
          </button>
          <button class="btn btn-outline" style="padding:16px 10px;font-size:16px;" onclick="handleResolveEvent('fail')">
            ❌ 猜拳輸了（沒偷到）
          </button>
        </div>`;
    } else if (eff.type === "force_pk") {
      actionButtons = `
        <button class="btn btn-danger btn-lg" onclick="handleResolveEvent('confirm')">
          ⚔️ 確認並立刻開啟 PK 裁判台！
        </button>`;
    } else {
      actionButtons = `
        <button class="btn btn-warning btn-lg" onclick="handleResolveEvent('confirm')">
          ⚡ 確認執行這個事件！
        </button>`;
    }

    stage.innerHTML = `
      <div class="pop-in">
        <div class="event-card-hero">
          <span class="pill" style="background:#f59e0b;color:#fff;margin-bottom:6px;">突發事件・${TLK.escapeHtml(ev.category)}</span>
          <div class="ev-icon">${ev.icon}</div>
          <h3>${TLK.escapeHtml(ev.title)}</h3>
          <p>${TLK.escapeHtml(ev.description)}</p>
        </div>
        ${actionButtons}
      </div>`;
  }
}

/* ---------- Team API Actions ---------- */

async function handleRoll() {
  if (isRollingAnim) return;
  isRollingAnim = true;
  const stage = document.getElementById("stage-card");
  stage.innerHTML = `
    <div style="text-align:center;padding:18px 0;">
      <div class="dice-display dice-shake" id="anim-dice">🎲</div>
      <div style="font-size:20px;font-weight:900;color:#2563eb;">骰子滾動中...</div>
    </div>`;

  const faces = ["1", "2", "3", "4", "5", "6"];
  const iv = setInterval(() => {
    const el = document.getElementById("anim-dice");
    if (el) el.textContent = faces[Math.floor(Math.random() * 6)];
  }, 70);

  try {
    const [res] = await Promise.all([
      TLK.apiPost(`/api/team/${TEAM_ID}/roll`),
      new Promise((r) => setTimeout(r, 480)),
    ]);
    clearInterval(iv);
    isRollingAnim = false;
    applyState(res.state);
    TLK.toast(`🎲 擲出 ${res.dice} 點！`, "info", 1800);
  } catch (err) {
    clearInterval(iv);
    isRollingAnim = false;
    renderMain();
    TLK.toast(err.message, "error");
  }
}

async function handleAckStart() {
  try {
    const res = await TLK.apiPost(`/api/team/${TEAM_ID}/ack-start`);
    applyState(res.state);
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function handleDrawQuestion() {
  try {
    revealedQuestionId = null;
    const res = await TLK.apiPost(`/api/team/${TEAM_ID}/draw-question`);
    applyState(res.state);
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

function revealQuestionAnswer(qid) {
  revealedQuestionId = qid;
  renderMain();
}

async function handleSubmitAnswer(correct) {
  try {
    const res = await TLK.apiPost(`/api/team/${TEAM_ID}/answer`, { correct });
    revealedQuestionId = null;
    applyState(res.state);
    TLK.toast(correct ? "✅ 答對加分成功！" : "已紀錄，繼續加油下一站！", correct ? "success" : "info");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function handleDrawEvent() {
  try {
    const res = await TLK.apiPost(`/api/team/${TEAM_ID}/draw-event`);
    applyState(res.state);
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function handleResolveEvent(outcome) {
  try {
    const res = await TLK.apiPost(`/api/team/${TEAM_ID}/resolve-event`, { outcome });
    applyState(res.state);
    if (res.message) TLK.toast(res.message, "success", 3200);
    if (res.openPk) {
      setTimeout(() => openPkModal(), 250);
    }
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

/* ---------- PK Modal Logic (Auto-Draw!) ---------- */

function openPkModal(preselectOpponentId = null) {
  const me = getMyTeam();
  let autoOpp = preselectOpponentId;
  if (!autoOpp && me && me.position !== 0 && gameState) {
    const sameTile = gameState.teams.filter((t) => t.id !== TEAM_ID && t.position === me.position);
    if (sameTile.length === 1) autoOpp = sameTile[0].id;
  }

  pkSelectedOpponent = autoOpp;
  pkSelectedMode = null;
  pkCurrentPrompt = null;
  pkPromptRevealed = false;
  stopPkStopwatch();

  document.getElementById("pk-mode-title").textContent = "🎰 系統自動抽取 PK 中...";
  document.getElementById("pk-mode-badge").textContent = "抽籤中";
  document.getElementById("pk-mode-rule").textContent = "";
  document.getElementById("pk-prompt-area").innerHTML = "";

  renderPkOpponents();
  document.getElementById("pk-modal").classList.add("open");

  // Automatically draw a PK mode (+ its first question/card!) immediately
  drawPkMode();
}

function closePkModal() {
  stopPkStopwatch();
  document.getElementById("pk-modal").classList.remove("open");
}

function renderPkOpponents() {
  if (!gameState) return;
  const me = getMyTeam();
  const others = gameState.teams.filter((t) => t.id !== TEAM_ID);
  const wrap = document.getElementById("pk-opponents");
  wrap.innerHTML = others.map((t) => {
    const selected = pkSelectedOpponent === t.id;
    const sameTile = me && t.position === me.position && me.position !== 0;
    return `
      <button class="btn btn-sm"
        style="padding:10px 8px;border:2px solid ${selected ? t.color : "#cbd5e1"};background:${selected ? t.color : "#fff"};color:${selected ? "#fff" : "#0f172a"};justify-content:flex-start;"
        onclick="selectPkOpponent(${t.id})">
        <span>${t.emoji} ${TLK.escapeHtml(t.name)}</span>
        ${sameTile ? `<span class="pill" style="background:${selected ? "rgba(255,255,255,0.28)" : "#fee2e2"};color:${selected ? "#fff" : "#b91c1c"};font-size:10px;padding:2px 6px;">同格!</span>` : ""}
      </button>`;
  }).join("");

  const oppTeam = others.find((t) => t.id === pkSelectedOpponent);
  document.getElementById("pk-win-self").textContent = `🏆 ${me ? me.name : "我方"} 獲勝`;
  document.getElementById("pk-win-opp").textContent = `🏅 ${oppTeam ? oppTeam.name : "對手"} 獲勝`;
}

function selectPkOpponent(id) {
  pkSelectedOpponent = id;
  renderPkOpponents();
}

async function drawPkMode(preferredType = null) {
  const prevId = pkSelectedMode ? pkSelectedMode.id : null;
  try {
    let res = await TLK.apiPost("/api/pk/draw-mode", { type: preferredType });
    // Avoid drawing the exact same PK mode twice in a row when re-rolling
    if (prevId && res.mode && res.mode.id === prevId && pkModes.length > 1) {
      res = await TLK.apiPost("/api/pk/draw-mode", { type: preferredType });
    }
    await setActivePkMode(res.mode);
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

async function setActivePkMode(mode) {
  pkSelectedMode = mode;
  pkCurrentPrompt = null;
  pkPromptRevealed = false;
  document.getElementById("pk-mode-panel").style.display = "block";
  document.getElementById("pk-mode-title").textContent = `${mode.icon} ${mode.name}`;
  document.getElementById("pk-mode-badge").textContent = mode.type === "knowledge" ? "知識王 PK" : "動作 PK";
  document.getElementById("pk-mode-rule").textContent = mode.rule;
  renderPkPromptArea();

  // Auto-draw the first prompt/question/card immediately if this PK mode uses one
  if (mode.needsTrivia) await drawPkPrompt("trivia");
  else if (mode.needsCharades) await drawPkPrompt("charades");
  else if (mode.needsChain) await drawPkPrompt("chain");
  else if (mode.needsTaiwanese) await drawPkPrompt("taiwanese");
}

function renderPkPromptArea() {
  const area = document.getElementById("pk-prompt-area");
  const m = pkSelectedMode;
  if (!m) { area.innerHTML = ""; return; }

  if (m.needsTrivia) {
    let cardHtml = "";
    if (pkCurrentPrompt) {
      const q = pkCurrentPrompt;
      cardHtml = `
        <div class="question-box" style="margin-top:10px;margin-bottom:8px;background:#fff;">
          <div style="font-size:17px;font-weight:800;margin-bottom:8px;">${TLK.escapeHtml(q.q)}</div>
          <div class="option-list">
            ${q.options.map((o, i) => `
              <div class="option-item ${pkPromptRevealed && i === q.answer ? "revealed-correct" : ""}" style="padding:8px 10px;font-size:15px;">
                <span class="opt-letter">${TLK.LETTERS[i]}</span>
                <span>${TLK.escapeHtml(o)} ${pkPromptRevealed && i === q.answer ? "✅" : ""}</span>
              </div>`).join("")}
          </div>
        </div>
        ${!pkPromptRevealed ? `<button class="btn btn-warning btn-sm" style="width:100%;padding:10px;" onclick="revealPkPrompt()">👀 顯示正確答案</button>` : ""}`;
    }
    area.innerHTML = `
      <button class="btn btn-primary btn-sm" style="width:100%;padding:11px;font-size:15px;" onclick="drawPkPrompt('trivia')">
        🃏 ${pkCurrentPrompt ? "抽下一題搶答題" : "抽第一題搶答題"}
      </button>
      ${cardHtml}`;
    return;
  }

  if (m.needsCharades) {
    area.innerHTML = `
      <button class="btn btn-purple btn-sm" style="width:100%;padding:11px;font-size:15px;" onclick="drawPkPrompt('charades')">
        🃏 抽 3 張比手畫腳詞卡
      </button>
      ${pkCurrentPrompt ? `
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;">
          ${pkCurrentPrompt.map((w) => `<span class="pill" style="background:#fff;border:2px solid #7c3aed;color:#5b21b6;font-size:17px;padding:7px 14px;">${TLK.escapeHtml(w)}</span>`).join("")}
        </div>` : ""}`;
    return;
  }

  if (m.needsChain) {
    area.innerHTML = `
      <button class="btn btn-primary btn-sm" style="width:100%;padding:11px;font-size:15px;" onclick="drawPkPrompt('chain')">
        🃏 抽一個接龍主題
      </button>
      ${pkCurrentPrompt ? `<div style="margin-top:10px;background:#fff;border:2px solid #2563eb;border-radius:12px;padding:12px;font-size:17px;font-weight:900;color:#1e3a8a;">主題：${TLK.escapeHtml(pkCurrentPrompt)}</div>` : ""}`;
    return;
  }

  if (m.needsTaiwanese) {
    area.innerHTML = `
      <button class="btn btn-primary btn-sm" style="width:100%;padding:11px;font-size:15px;" onclick="drawPkPrompt('taiwanese')">
        🃏 ${pkCurrentPrompt ? "抽下一個台語詞" : "抽台語題目"}
      </button>
      ${pkCurrentPrompt ? `
        <div style="margin-top:10px;background:#fff;border:2px solid #2563eb;border-radius:12px;padding:12px;">
          <div style="font-size:20px;font-weight:900;color:#0f172a;">台語：${TLK.escapeHtml(pkCurrentPrompt.word)}</div>
          ${pkPromptRevealed
            ? `<div style="margin-top:8px;font-size:18px;font-weight:900;color:#15803d;">✅ 國語意思：${TLK.escapeHtml(pkCurrentPrompt.meaning)}</div>`
            : `<button class="btn btn-warning btn-sm" style="width:100%;margin-top:8px;padding:9px;" onclick="revealPkPrompt()">👀 顯示國語意思</button>`}
        </div>` : ""}`;
    return;
  }

  area.innerHTML = "";
}

async function drawPkPrompt(kind) {
  try {
    pkPromptRevealed = false;
    const res = await TLK.apiPost("/api/pk/draw-prompt", { kind });
    if (kind === "trivia" || kind === "taiwanese") pkCurrentPrompt = res.item;
    else if (kind === "charades") pkCurrentPrompt = res.words;
    else if (kind === "chain") pkCurrentPrompt = res.topic;
    renderPkPromptArea();
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

function revealPkPrompt() {
  pkPromptRevealed = true;
  renderPkPromptArea();
}

function startPkStopwatch(sec) {
  stopPkStopwatch();
  pkSwRemaining = sec;
  document.getElementById("pk-sw-digits").textContent = TLK.formatSeconds(pkSwRemaining);
  pkSwTimer = setInterval(() => {
    pkSwRemaining -= 1;
    document.getElementById("pk-sw-digits").textContent = TLK.formatSeconds(pkSwRemaining);
    if (pkSwRemaining <= 0) {
      stopPkStopwatch();
      TLK.toast("⏰ PK 倒數時間到！", "warning", 3000);
    }
  }, 1000);
}

function stopPkStopwatch() {
  if (pkSwTimer) {
    clearInterval(pkSwTimer);
    pkSwTimer = null;
  }
  const el = document.getElementById("pk-sw-digits");
  if (el && pkSwRemaining <= 0) el.textContent = "00:00";
}

async function submitPkWinner(side) {
  if (!pkSelectedOpponent) {
    TLK.toast("請先選擇對手組別！", "warning");
    return;
  }
  const winnerId = side === "self" ? TEAM_ID : pkSelectedOpponent;
  const modeName = pkSelectedMode ? pkSelectedMode.name : "操場 PK";
  try {
    const res = await TLK.apiPost("/api/pk/resolve", {
      teamId: TEAM_ID,
      opponentId: pkSelectedOpponent,
      winnerId,
      modeName,
    });
    applyState(res.state);
    closePkModal();
    TLK.toast("⚔️ PK 結果已同步至中控台！", "success");
  } catch (err) {
    TLK.toast(err.message, "error");
  }
}

/* ---------- Standings Modal ---------- */

function openStandingsModal() {
  renderStandingsModal();
  document.getElementById("standings-modal").classList.add("open");
}

function closeStandingsModal() {
  document.getElementById("standings-modal").classList.remove("open");
}

function renderStandingsModal() {
  if (!gameState) return;
  const ranked = TLK.rankTeams(gameState.teams);
  document.getElementById("standings-list").innerHTML = ranked.map((t, i) => {
    const tile = board[t.position] || board[0];
    const isMe = t.id === TEAM_ID;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:12px;border:2px solid ${isMe ? t.color : "#e2e8f0"};background:${isMe ? "#f8fafc" : "#fff"};">
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="font-size:16px;font-weight:900;width:24px;">#${i + 1}</span>
          <span style="font-size:20px;">${t.emoji}</span>
          <div>
            <div style="font-weight:900;font-size:15px;">${TLK.escapeHtml(t.name)} ${isMe ? "(我)" : ""}</div>
            <div style="font-size:12px;color:#475569;">[${String(t.position).padStart(2, "0")}] ${tile.icon}${tile.name}・${t.laps} 圈</div>
          </div>
        </div>
        <div style="font-size:20px;font-weight:900;color:#2563eb;">${t.score} 分</div>
      </div>`;
  }).join("");

  document.getElementById("mobile-logs").innerHTML = (gameState.logs || []).slice(0, 18).map((l) => `
    <div class="log-item type-${l.type}">
      <span class="log-time">${l.timeStr}</span>${TLK.escapeHtml(l.message)}
    </div>`).join("");
}

init();
