#!/usr/bin/env python3
"""
台灣小小生活王 — 即時遊戲系統與中控台伺服器
2027 雲嘉會返服教案（新塭國小操場）

純 Python 3 標準庫，零外部相依套件：
- ThreadingHTTPServer + Server-Sent Events (SSE) 即時雙向同步
- 自動持久化到 data/state.json，重啟或手機切視窗不掉資料
- 支援本機區網測試、Cloudflare Tunnel、Render / Zeabur 免費部署
"""

import json
import mimetypes
import os
import queue
import random
import socket
import threading
import time
import urllib.parse
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
STATE_FILE = os.path.join(DATA_DIR, "state.json")

# Load static game banks
def load_json(filename):
    with open(os.path.join(DATA_DIR, filename), "r", encoding="utf-8") as f:
        return json.load(f)

BOARD = load_json("board.json")
QUESTIONS = load_json("questions.json")
EVENTS = load_json("events.json")
PK_BANK = load_json("pk.json")

BOARD_LEN = len(BOARD)  # 29 tiles
ISLAND_INDICES = [t["index"] for t in BOARD if t["region"] == "離島"]

DEFAULT_TEAMS = [
    {"id": 1, "name": "第一組", "color": "#EF4444", "emoji": "🔴"},
    {"id": 2, "name": "第二組", "color": "#2563EB", "emoji": "🔵"},
    {"id": 3, "name": "第三組", "color": "#10B981", "emoji": "🟢"},
    {"id": 4, "name": "第四組", "color": "#F59E0B", "emoji": "🟡"},
    {"id": 5, "name": "第五組", "color": "#8B5CF6", "emoji": "🟣"},
    {"id": 6, "name": "第六組", "color": "#EC4899", "emoji": "🩷"},
]

DEFAULT_CONFIG = {
    "lapBonus": 30,
    "correctPoints": 10,
    "pkWinPoints": 25,
    "pkLosePoints": 5,
    "durationSeconds": 5400,  # 90 minutes
}


def now_str():
    return datetime.now().strftime("%H:%M:%S")


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def make_initial_state(preserve_names=None):
    teams = []
    for t in DEFAULT_TEAMS:
        custom_name = preserve_names.get(t["id"], t["name"]) if preserve_names else t["name"]
        teams.append({
            "id": t["id"],
            "name": custom_name,
            "color": t["color"],
            "emoji": t["emoji"],
            "position": 0,
            "laps": 0,
            "score": 0,
            "doubleNext": False,
            "extraRoll": False,
            "stats": {
                "rolls": 0,
                "correct": 0,
                "wrong": 0,
                "events": 0,
                "pkWins": 0,
                "pkLosses": 0,
            },
            "usedQuestions": [],
            "usedEvents": [],
            "pending": None,
        })
    return {
        "config": dict(DEFAULT_CONFIG),
        "timer": {
            "running": False,
            "remainingSeconds": DEFAULT_CONFIG["durationSeconds"],
            "lastTickTs": None,
        },
        "teams": teams,
        "usedPkTrivia": [],
        "usedCharades": [],
        "usedChainTopics": [],
        "usedTaiwanese": [],
        "activePks": [],
        "pkSeq": 1,
        "logs": [
            {
                "id": 1,
                "ts": time.time(),
                "timeStr": now_str(),
                "type": "system",
                "message": "🏫 台灣小小生活王系統啟動！各組準備從新塭國小出發！",
            }
        ],
        "logSeq": 2,
        "announcement": None,
    }


class GameEngine:
    def __init__(self):
        self.lock = threading.RLock()
        self.subscribers = set()
        self.sub_lock = threading.Lock()
        self.state = self._load_state()

    def _load_state(self):
        if os.path.exists(STATE_FILE):
            try:
                with open(STATE_FILE, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if "teams" in loaded and len(loaded["teams"]) == 6:
                    loaded.setdefault("activePks", [])
                    loaded.setdefault("pkSeq", 1)
                    return loaded
            except Exception as e:
                print(f"[WARN] Failed to load state.json, starting fresh: {e}")
        state = make_initial_state()
        self._save_state_unlocked(state)
        return state

    def _save_state_unlocked(self, state=None):
        data = state if state is not None else self.state
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, STATE_FILE)

    def _sync_timer_unlocked(self):
        timer = self.state["timer"]
        if timer["running"] and timer["lastTickTs"] is not None:
            now = time.time()
            elapsed = now - timer["lastTickTs"]
            if elapsed >= 0.5:
                timer["remainingSeconds"] = max(0, timer["remainingSeconds"] - int(elapsed))
                timer["lastTickTs"] = now
                if timer["remainingSeconds"] <= 0:
                    timer["running"] = False
                    timer["lastTickTs"] = None
                    self._add_log_unlocked("system", "⏰ 遊戲時間到！請各組回到集合點準備頒獎！")

    def _add_log_unlocked(self, log_type, message, team_id=None, delta=None):
        seq = self.state.get("logSeq", 1)
        self.state["logSeq"] = seq + 1
        entry = {
            "id": seq,
            "ts": time.time(),
            "timeStr": now_str(),
            "type": log_type,
            "teamId": team_id,
            "delta": delta,
            "message": message,
        }
        self.state["logs"].insert(0, entry)
        if len(self.state["logs"]) > 150:
            self.state["logs"] = self.state["logs"][:150]

    def _get_team_unlocked(self, team_id):
        for t in self.state["teams"]:
            if t["id"] == team_id:
                return t
        return None

    def _same_tile_others_unlocked(self, team_id, pos):
        if pos == 0:
            return []
        return [
            {"id": t["id"], "name": t["name"], "emoji": t["emoji"], "color": t["color"]}
            for t in self.state["teams"]
            if t["id"] != team_id and t["position"] == pos
        ]

    def get_public_state(self):
        with self.lock:
            self._sync_timer_unlocked()
            # Shallow copy with computed timer remaining
            return json.loads(json.dumps(self.state))

    def subscribe(self):
        q = queue.Queue(maxsize=32)
        with self.sub_lock:
            self.subscribers.add(q)
        return q

    def unsubscribe(self, q):
        with self.sub_lock:
            self.subscribers.discard(q)

    def broadcast(self):
        payload = json.dumps(self.get_public_state(), ensure_ascii=False)
        dead = []
        with self.sub_lock:
            for q in list(self.subscribers):
                try:
                    q.put_nowait(payload)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self.subscribers.discard(q)

    # ---------- Team Actions ----------

    def roll_dice(self, team_id, manual_dice=None):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404
            if team["pending"] is not None:
                return {"error": "目前還有未完成的格子任務，請先完成或略過！"}, 400

            is_manual = manual_dice is not None
            if is_manual:
                try:
                    dice = int(manual_dice)
                except (TypeError, ValueError):
                    return {"error": "實體骰子點數必須是 1 到 6 的整數"}, 400
                if not (1 <= dice <= 6):
                    return {"error": "實體骰子點數必須介於 1 到 6 之間"}, 400
            else:
                dice = random.randint(1, 6)
            old_pos = team["position"]
            raw_pos = old_pos + dice
            lap_awarded = False
            if raw_pos >= BOARD_LEN:
                new_pos = raw_pos % BOARD_LEN
                team["laps"] += 1
                lap_pts = self.state["config"]["lapBonus"]
                team["score"] += lap_pts
                lap_awarded = True
                self._add_log_unlocked(
                    "lap",
                    f"🎉 {team['emoji']} {team['name']} 繞完第 {team['laps']} 圈回到新塭國小！+{lap_pts} 分",
                    team_id=team_id,
                    delta=lap_pts,
                )
            else:
                new_pos = raw_pos

            team["position"] = new_pos
            team["extraRoll"] = False
            team["stats"]["rolls"] += 1
            tile = BOARD[new_pos]
            same_others = self._same_tile_others_unlocked(team_id, new_pos)

            roll_prefix = "🎯" if is_manual else "🎲"
            roll_verb = "（實體骰子）輸入" if is_manual else "擲出"
            self._add_log_unlocked(
                "roll",
                f"{roll_prefix} {team['emoji']} {team['name']} {roll_verb} {dice} 點，走到 [{new_pos:02d}] {tile['icon']} {tile['name']}",
                team_id=team_id,
            )

            if tile["type"] == "start":
                team["pending"] = {
                    "type": "start_landed",
                    "dice": dice,
                    "fromPos": old_pos,
                    "toPos": new_pos,
                    "tile": tile,
                    "lapAwarded": lap_awarded,
                    "sameTileTeams": [],
                }
            elif tile["type"] == "county":
                team["pending"] = {
                    "type": "county_ready",
                    "dice": dice,
                    "fromPos": old_pos,
                    "toPos": new_pos,
                    "tile": tile,
                    "lapAwarded": lap_awarded,
                    "sameTileTeams": same_others,
                }
            else:
                team["pending"] = {
                    "type": "event_ready",
                    "dice": dice,
                    "fromPos": old_pos,
                    "toPos": new_pos,
                    "tile": tile,
                    "lapAwarded": lap_awarded,
                    "sameTileTeams": same_others,
                }

            # Auto-trigger synchronized dual-phone PK if landed on same tile as another team!
            auto_pk = self._maybe_trigger_same_tile_pk_unlocked(team_id, new_pos)

            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "dice": dice, "autoPk": auto_pk, "state": self.get_public_state()}, 200

    def ack_start(self, team_id):
        with self.lock:
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404
            team["pending"] = None
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def draw_question(self, team_id):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404
            tile = BOARD[team["position"]]
            if tile["type"] != "county":
                return {"error": "目前不在縣市格子上"}, 400

            county_id = tile["id"]
            bank = QUESTIONS.get(county_id, [])
            if not bank:
                return {"error": f"找不到 {tile['name']} 的題庫"}, 500

            used_set = set(team["usedQuestions"])
            unused = [q for q in bank if q["id"] not in used_set]
            if not unused:
                # Reset only this county's used questions for this team
                county_q_ids = {q["id"] for q in bank}
                team["usedQuestions"] = [qid for qid in team["usedQuestions"] if qid not in county_q_ids]
                unused = list(bank)

            chosen = random.choice(unused)
            team["usedQuestions"].append(chosen["id"])

            # Shuffle options while tracking correct index
            indexed = list(enumerate(chosen["options"]))
            random.shuffle(indexed)
            shuffled_options = [opt for _, opt in indexed]
            new_answer = next(i for i, (orig_i, _) in enumerate(indexed) if orig_i == chosen["answer"])

            team["pending"] = {
                "type": "question",
                "tile": tile,
                "doubleActive": team["doubleNext"],
                "question": {
                    "id": chosen["id"],
                    "q": chosen["q"],
                    "options": shuffled_options,
                    "answer": new_answer,
                    "funFact": chosen.get("funFact", ""),
                },
                "sameTileTeams": self._same_tile_others_unlocked(team_id, team["position"]),
            }
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def submit_answer(self, team_id, correct):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404
            pending = team["pending"]
            if not pending or pending.get("type") != "question":
                return {"error": "目前沒有進行中的縣市題目"}, 400

            tile = pending["tile"]
            base_pts = self.state["config"]["correctPoints"]
            double_active = bool(team["doubleNext"])
            if correct:
                pts = base_pts * 2 if double_active else base_pts
                team["score"] += pts
                team["stats"]["correct"] += 1
                team["doubleNext"] = False
                tag = "（🔥雙倍卡發動！）" if double_active else ""
                self._add_log_unlocked(
                    "answer_ok",
                    f"✅ {team['emoji']} {team['name']} 在 {tile['name']} 答對！+{pts} 分 {tag}",
                    team_id=team_id,
                    delta=pts,
                )
            else:
                team["stats"]["wrong"] += 1
                team["doubleNext"] = False
                self._add_log_unlocked(
                    "answer_no",
                    f"❌ {team['emoji']} {team['name']} 在 {tile['name']} 答錯（+0 分）",
                    team_id=team_id,
                    delta=0,
                )

            team["pending"] = None
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def draw_event(self, team_id):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404

            used_set = set(team["usedEvents"])
            unused = [e for e in EVENTS if e["id"] not in used_set]
            if not unused:
                team["usedEvents"] = []
                unused = list(EVENTS)

            ev = random.choice(unused)
            team["usedEvents"].append(ev["id"])
            team["stats"]["events"] += 1

            team["pending"] = {
                "type": "event_drawn",
                "tile": BOARD[team["position"]],
                "event": ev,
            }
            self._add_log_unlocked(
                "event",
                f"⚡ {team['emoji']} {team['name']} 抽到突發事件：{ev['icon']}「{ev['title']}」",
                team_id=team_id,
            )
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def resolve_event(self, team_id, outcome="confirm"):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404
            pending = team["pending"]
            if not pending or pending.get("type") != "event_drawn":
                return {"error": "目前沒有待執行的突發事件"}, 400

            ev = pending["event"]
            eff = ev["effect"]
            etype = eff["type"]
            next_pending = None
            open_pk = False
            result_msg = ""

            if etype == "goto_start":
                team["position"] = 0
                result_msg = f"🏠 {team['name']} 被送回起點「新塭國小」（不算繞圈）"
                self._add_log_unlocked("event", result_msg, team_id=team_id)

            elif etype == "move_steps":
                steps = int(eff["steps"])
                old_pos = team["position"]
                raw = old_pos + steps
                if steps > 0 and raw >= BOARD_LEN:
                    new_pos = raw % BOARD_LEN
                    team["laps"] += 1
                    lap_pts = self.state["config"]["lapBonus"]
                    team["score"] += lap_pts
                    self._add_log_unlocked(
                        "lap",
                        f"🎉 {team['emoji']} {team['name']} 搭順風車繞完第 {team['laps']} 圈！+{lap_pts} 分",
                        team_id=team_id,
                        delta=lap_pts,
                    )
                else:
                    new_pos = raw % BOARD_LEN
                team["position"] = new_pos
                new_tile = BOARD[new_pos]
                dir_txt = f"前進 {steps} 格" if steps > 0 else f"後退 {abs(steps)} 格"
                result_msg = f"📍 {team['name']} {dir_txt}，移動到 [{new_pos:02d}] {new_tile['icon']} {new_tile['name']}"
                self._add_log_unlocked("event", result_msg, team_id=team_id)
                self._maybe_trigger_same_tile_pk_unlocked(team_id, new_pos)

            elif etype == "teleport_island":
                target_idx = random.choice(ISLAND_INDICES)
                team["position"] = target_idx
                team["doubleNext"] = True
                target_tile = BOARD[target_idx]
                result_msg = f"✈️ {team['name']} 飛往 {target_tile['icon']} {target_tile['name']}，獲得🔥雙倍積分卡！"
                self._add_log_unlocked("event", result_msg, team_id=team_id)
                next_pending = {
                    "type": "county_ready",
                    "dice": 0,
                    "fromPos": pending["tile"]["index"],
                    "toPos": target_idx,
                    "tile": target_tile,
                    "lapAwarded": False,
                    "sameTileTeams": self._same_tile_others_unlocked(team_id, target_idx),
                }
                self._maybe_trigger_same_tile_pk_unlocked(team_id, target_idx)

            elif etype == "score":
                delta = int(eff["delta"])
                team["score"] = max(0, team["score"] + delta)
                sign = f"+{delta}" if delta >= 0 else str(delta)
                result_msg = f"{ev['icon']} {team['name']} 事件結算：{sign} 分"
                self._add_log_unlocked("event", result_msg, team_id=team_id, delta=delta)

            elif etype == "double_next":
                team["doubleNext"] = True
                result_msg = f"🔥 {team['name']} 獲得雙倍積分護身符（下題答對 +20 分）！"
                self._add_log_unlocked("event", result_msg, team_id=team_id)

            elif etype == "extra_roll":
                team["extraRoll"] = True
                result_msg = f"🎲 {team['name']} 獲得免費再骰一次！"
                self._add_log_unlocked("event", result_msg, team_id=team_id)

            elif etype == "share_lowest":
                others = [t for t in self.state["teams"] if t["id"] != team_id]
                lowest = min(others, key=lambda x: (x["score"], x["laps"]))
                self_d = int(eff.get("selfDelta", 15))
                other_d = int(eff.get("otherDelta", 10))
                team["score"] += self_d
                lowest["score"] += other_d
                result_msg = f"🎁 {team['name']} 暖心分享！{lowest['emoji']}{lowest['name']} +{other_d} 分，自己 +{self_d} 分！"
                self._add_log_unlocked("event", result_msg, team_id=team_id, delta=self_d)

            elif etype == "challenge_score":
                if outcome == "success":
                    delta = int(eff["successDelta"])
                    team["score"] = max(0, team["score"] + delta)
                    result_msg = f"✅ {team['name']} 完成「{ev['title']}」！+{delta} 分"
                else:
                    delta = int(eff["failDelta"])
                    team["score"] = max(0, team["score"] + delta)
                    sign = f"+{delta}" if delta >= 0 else str(delta)
                    result_msg = f"❌ {team['name']} 未完成「{ev['title']}」（{sign} 分）"
                self._add_log_unlocked("event", result_msg, team_id=team_id, delta=delta)

            elif etype == "steal_ahead":
                amount = int(eff.get("amount", 10))
                if outcome == "success":
                    ranked = sorted(self.state["teams"], key=lambda x: (-x["score"], -x["laps"], x["id"]))
                    my_rank = next(i for i, t in enumerate(ranked) if t["id"] == team_id)
                    if my_rank == 0:
                        # Already 1st place -> bonus +10
                        team["score"] += amount
                        result_msg = f"🎭 {team['name']} 已是第一名！猜拳獲勝直接獎勵 +{amount} 分！"
                    else:
                        target = ranked[my_rank - 1]
                        stolen = min(target["score"], amount)
                        target["score"] -= stolen
                        team["score"] += amount
                        result_msg = f"🎭 {team['name']} 猜拳獲勝！從 {target['emoji']}{target['name']} 偷走 {stolen} 分（自己 +{amount} 分）！"
                    self._add_log_unlocked("event", result_msg, team_id=team_id, delta=amount)
                else:
                    result_msg = f"🎭 {team['name']} 怪盜猜拳失敗，空手而歸！"
                    self._add_log_unlocked("event", result_msg, team_id=team_id, delta=0)

            elif etype == "force_pk":
                open_pk = True
                result_msg = f"⚔️ {team['name']} 觸發強制 PK！請去找附近小組開戰！"
                self._add_log_unlocked("event", result_msg, team_id=team_id)

            team["pending"] = next_pending
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "openPk": open_pk, "message": result_msg, "state": self.get_public_state()}, 200

    # ---------- Synced Dual-Phone PK Engine ----------

    def _is_team_in_pk_unlocked(self, team_id):
        for pk in self.state.get("activePks", []):
            if pk["teamA"] == team_id or pk["teamB"] == team_id:
                return pk
        return None

    def _draw_prompt_unlocked(self, kind):
        if kind == "trivia":
            bank = PK_BANK["trivia"]
            used = set(self.state.get("usedPkTrivia", []))
            unused = [q for q in bank if q["id"] not in used]
            if not unused:
                self.state["usedPkTrivia"] = []
                unused = list(bank)
            chosen = random.choice(unused)
            self.state["usedPkTrivia"].append(chosen["id"])
            indexed = list(enumerate(chosen["options"]))
            random.shuffle(indexed)
            opts = [o for _, o in indexed]
            ans = next(i for i, (oi, _) in enumerate(indexed) if oi == chosen["answer"])
            return {"kind": "trivia", "item": {"id": chosen["id"], "q": chosen["q"], "options": opts, "answer": ans}}

        if kind == "charades":
            bank = PK_BANK["charades"]
            used = set(self.state.get("usedCharades", []))
            unused = [w for w in bank if w not in used]
            if not unused:
                self.state["usedCharades"] = []
                unused = list(bank)
            picked = random.sample(unused, min(3, len(unused)))
            self.state["usedCharades"].extend(picked)
            return {"kind": "charades", "words": picked}

        if kind == "chain":
            bank = PK_BANK["chainTopics"]
            used = set(self.state.get("usedChainTopics", []))
            unused = [t for t in bank if t not in used]
            if not unused:
                self.state["usedChainTopics"] = []
                unused = list(bank)
            topic = random.choice(unused)
            self.state["usedChainTopics"].append(topic)
            return {"kind": "chain", "topic": topic}

        if kind == "taiwanese":
            bank = PK_BANK["taiwanese"]
            used = set(self.state.get("usedTaiwanese", []))
            unused = [t for t in bank if t["word"] not in used]
            if not unused:
                self.state["usedTaiwanese"] = []
                unused = list(bank)
            item = random.choice(unused)
            self.state["usedTaiwanese"].append(item["word"])
            return {"kind": "taiwanese", "item": item}

        return None

    def _draw_prompt_for_mode_unlocked(self, mode):
        if mode.get("needsTrivia"):
            return self._draw_prompt_unlocked("trivia")
        if mode.get("needsCharades"):
            return self._draw_prompt_unlocked("charades")
        if mode.get("needsChain"):
            return self._draw_prompt_unlocked("chain")
        if mode.get("needsTaiwanese"):
            return self._draw_prompt_unlocked("taiwanese")
        return None

    def _create_synced_pk_unlocked(self, team_a_id, team_b_id, tile_index, trigger="same_tile"):
        ta = self._get_team_unlocked(team_a_id)
        tb = self._get_team_unlocked(team_b_id)
        if not ta or not tb or team_a_id == team_b_id:
            return None

        seq = self.state.get("pkSeq", 1)
        self.state["pkSeq"] = seq + 1
        pk_id = f"pk_{seq}_{team_a_id}_{team_b_id}"
        mode = random.choice(PK_BANK["modes"])
        prompt = self._draw_prompt_for_mode_unlocked(mode)
        tile = BOARD[tile_index]

        pk_obj = {
            "id": pk_id,
            "teamA": team_a_id,
            "teamB": team_b_id,
            "tileIndex": tile_index,
            "tileName": f"{tile['icon']} {tile['name']}",
            "trigger": trigger,
            "mode": mode,
            "prompt": prompt,
            "promptRevealed": False,
            "createdAt": time.time(),
        }
        self.state.setdefault("activePks", []).append(pk_obj)
        prefix = "⚔️ 同格相遇自動開戰！" if trigger == "same_tile" else "⚔️ 突發事件強制 PK！"
        self._add_log_unlocked(
            "pk",
            f"{prefix}{ta['emoji']}{ta['name']} VS {tb['emoji']}{tb['name']}（{tile['name']}）→ 抽出【{mode['icon']} {mode['name']}】",
            team_id=team_a_id,
        )
        return pk_obj

    def _maybe_trigger_same_tile_pk_unlocked(self, team_id, pos):
        if pos == 0:
            return None
        if self._is_team_in_pk_unlocked(team_id):
            return None
        for other in self.state["teams"]:
            if other["id"] != team_id and other["position"] == pos:
                if not self._is_team_in_pk_unlocked(other["id"]):
                    return self._create_synced_pk_unlocked(team_id, other["id"], pos, trigger="same_tile")
        return None

    def start_synced_pk(self, team_id, opponent_id, trigger="event"):
        with self.lock:
            self._sync_timer_unlocked()
            t1 = self._get_team_unlocked(team_id)
            t2 = self._get_team_unlocked(opponent_id)
            if not t1 or not t2 or team_id == opponent_id:
                return {"error": "請選擇正確的對手組別"}, 400
            if self._is_team_in_pk_unlocked(team_id):
                return {"error": "你們目前已經在一場 PK 進行中了！"}, 400
            if self._is_team_in_pk_unlocked(opponent_id):
                return {"error": f"{t2['name']} 目前正在別場 PK 中，請先選其他組或稍等！"}, 400

            pk_obj = self._create_synced_pk_unlocked(team_id, opponent_id, t1["position"], trigger=trigger)
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "pk": pk_obj, "state": self.get_public_state()}, 200

    def reroll_synced_pk_mode(self, pk_id):
        with self.lock:
            pk = next((p for p in self.state.get("activePks", []) if p["id"] == pk_id), None)
            if not pk:
                return {"error": "這場 PK 已經結束或不存在"}, 404
            prev_id = pk["mode"]["id"]
            pool = [m for m in PK_BANK["modes"] if m["id"] != prev_id] or PK_BANK["modes"]
            new_mode = random.choice(pool)
            pk["mode"] = new_mode
            pk["prompt"] = self._draw_prompt_for_mode_unlocked(new_mode)
            pk["promptRevealed"] = False
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "pk": pk, "state": self.get_public_state()}, 200

    def next_synced_pk_prompt(self, pk_id):
        with self.lock:
            pk = next((p for p in self.state.get("activePks", []) if p["id"] == pk_id), None)
            if not pk:
                return {"error": "這場 PK 已經結束或不存在"}, 404
            pk["prompt"] = self._draw_prompt_for_mode_unlocked(pk["mode"])
            pk["promptRevealed"] = False
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "pk": pk, "state": self.get_public_state()}, 200

    def reveal_synced_pk_prompt(self, pk_id):
        with self.lock:
            pk = next((p for p in self.state.get("activePks", []) if p["id"] == pk_id), None)
            if not pk:
                return {"error": "這場 PK 已經結束或不存在"}, 404
            pk["promptRevealed"] = True
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "pk": pk, "state": self.get_public_state()}, 200

    def resolve_synced_pk(self, pk_id, winner_id):
        with self.lock:
            self._sync_timer_unlocked()
            pks = self.state.get("activePks", [])
            idx = next((i for i, p in enumerate(pks) if p["id"] == pk_id), None)
            if idx is None:
                return {"error": "這場 PK 剛剛已經由對方結算完成了！"}, 409

            pk = pks.pop(idx)
            if winner_id not in (pk["teamA"], pk["teamB"]):
                pks.insert(idx, pk)
                return {"error": "獲勝隊伍不正確"}, 400

            loser_id = pk["teamB"] if winner_id == pk["teamA"] else pk["teamA"]
            winner = self._get_team_unlocked(winner_id)
            loser = self._get_team_unlocked(loser_id)

            win_pts = self.state["config"]["pkWinPoints"]
            lose_pts = self.state["config"]["pkLosePoints"]
            winner["score"] += win_pts
            winner["stats"]["pkWins"] += 1
            loser["score"] += lose_pts
            loser["stats"]["pkLosses"] += 1

            mode_name = pk["mode"]["name"]
            self._add_log_unlocked(
                "pk",
                f"🏆 【{mode_name}】{winner['emoji']}{winner['name']} 擊敗 {loser['emoji']}{loser['name']}！（+{win_pts} / +{lose_pts}）",
                team_id=winner_id,
                delta=win_pts,
            )
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def cancel_synced_pk(self, pk_id):
        with self.lock:
            pks = self.state.get("activePks", [])
            idx = next((i for i, p in enumerate(pks) if p["id"] == pk_id), None)
            if idx is None:
                return {"ok": True, "state": self.get_public_state()}, 200
            pk = pks.pop(idx)
            ta = self._get_team_unlocked(pk["teamA"])
            tb = self._get_team_unlocked(pk["teamB"])
            self._add_log_unlocked("pk", f"✖️ 已取消 {ta['name']} VS {tb['name']} 的 PK")
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def draw_pk_mode(self, preferred_type=None):
        modes = PK_BANK["modes"]
        if preferred_type in ("knowledge", "action"):
            pool = [m for m in modes if m["type"] == preferred_type]
        else:
            pool = modes
        return {"ok": True, "mode": random.choice(pool)}, 200

    def draw_pk_prompt(self, kind):
        with self.lock:
            res = self._draw_prompt_unlocked(kind)
            if not res:
                return {"error": "不支援的 PK 題型"}, 400
            self._save_state_unlocked()
            return {"ok": True, **res}, 200

    def resolve_pk(self, team_id, opponent_id, winner_id, mode_name):
        with self.lock:
            self._sync_timer_unlocked()
            t1 = self._get_team_unlocked(team_id)
            t2 = self._get_team_unlocked(opponent_id)
            if not t1 or not t2 or team_id == opponent_id:
                return {"error": "請選擇正確的對手隊伍"}, 400

            win_pts = self.state["config"]["pkWinPoints"]
            lose_pts = self.state["config"]["pkLosePoints"]

            if winner_id == team_id:
                winner, loser = t1, t2
            elif winner_id == opponent_id:
                winner, loser = t2, t1
            else:
                return {"error": "獲勝隊伍不正確"}, 400

            winner["score"] += win_pts
            winner["stats"]["pkWins"] += 1
            loser["score"] += lose_pts
            loser["stats"]["pkLosses"] += 1

            self._add_log_unlocked(
                "pk",
                f"⚔️ 【{mode_name}】{winner['emoji']}{winner['name']} 擊敗 {loser['emoji']}{loser['name']}！（+{win_pts} / +{lose_pts}）",
                team_id=winner["id"],
                delta=win_pts,
            )
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    # ---------- Admin / Console Actions ----------

    def timer_control(self, action, seconds=None):
        with self.lock:
            self._sync_timer_unlocked()
            timer = self.state["timer"]
            if action == "start":
                if timer["remainingSeconds"] > 0:
                    timer["running"] = True
                    timer["lastTickTs"] = time.time()
                    self._add_log_unlocked("system", "▶️ 中控台開始倒數計時！")
            elif action == "pause":
                timer["running"] = False
                timer["lastTickTs"] = None
                self._add_log_unlocked("system", "⏸️ 中控台暫停計時")
            elif action == "adjust" and seconds is not None:
                timer["remainingSeconds"] = max(0, timer["remainingSeconds"] + int(seconds))
                if timer["running"]:
                    timer["lastTickTs"] = time.time()
            elif action == "reset":
                dur = int(seconds) if seconds else self.state["config"]["durationSeconds"]
                self.state["config"]["durationSeconds"] = dur
                timer["running"] = False
                timer["remainingSeconds"] = dur
                timer["lastTickTs"] = None
                self._add_log_unlocked("system", f"🔄 計時器重設為 {dur // 60} 分鐘")
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def admin_adjust_team(self, team_id, score_delta=0, position=None, name=None, clear_pending=False, reason=""):
        with self.lock:
            self._sync_timer_unlocked()
            team = self._get_team_unlocked(team_id)
            if not team:
                return {"error": "找不到隊伍"}, 404

            changes = []
            if score_delta:
                d = int(score_delta)
                team["score"] = max(0, team["score"] + d)
                sign = f"+{d}" if d > 0 else str(d)
                changes.append(f"分數 {sign}")
            if position is not None:
                pos = int(position) % BOARD_LEN
                team["position"] = pos
                changes.append(f"位置改至 [{pos:02d}] {BOARD[pos]['name']}")
            if name and str(name).strip():
                old_name = team["name"]
                team["name"] = str(name).strip()[:16]
                if team["name"] != old_name:
                    changes.append(f"隊名改為 {team['name']}")
            if clear_pending:
                team["pending"] = None
                changes.append("清除待處理任務")

            if changes:
                note = f"（{reason}）" if reason else ""
                self._add_log_unlocked(
                    "admin",
                    f"🛠️ 中控調整 {team['emoji']}{team['name']}：{'、'.join(changes)}{note}",
                    team_id=team_id,
                    delta=int(score_delta) if score_delta else None,
                )
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def set_announcement(self, text):
        with self.lock:
            cleaned = (text or "").strip()
            if cleaned:
                self.state["announcement"] = {"text": cleaned, "ts": time.time(), "timeStr": now_str()}
                self._add_log_unlocked("system", f"📢 全場廣播：{cleaned}")
            else:
                self.state["announcement"] = None
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200

    def reset_game(self, keep_names=True):
        with self.lock:
            preserve = {t["id"]: t["name"] for t in self.state["teams"]} if keep_names else None
            self.state = make_initial_state(preserve_names=preserve)
            self._save_state_unlocked()
        self.broadcast()
        return {"ok": True, "state": self.get_public_state()}, 200


ENGINE = GameEngine()


# Background timer ticker thread so console/mobile see 0:00 end automatically
def timer_watchdog():
    while True:
        time.sleep(2)
        changed = False
        with ENGINE.lock:
            t = ENGINE.state["timer"]
            if t["running"]:
                prev = t["remainingSeconds"]
                ENGINE._sync_timer_unlocked()
                if t["remainingSeconds"] == 0 and prev > 0:
                    ENGINE._save_state_unlocked()
                    changed = True
        if changed:
            ENGINE.broadcast()


threading.Thread(target=timer_watchdog, daemon=True).start()


class GameRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Cleaner console output
        pass

    def _send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length", 0))
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, rel_path):
        full_path = os.path.normpath(os.path.join(PUBLIC_DIR, rel_path))
        if not full_path.startswith(os.path.normpath(PUBLIC_DIR)) or not os.path.isfile(full_path):
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        ctype, _ = mimetypes.guess_type(full_path)
        if full_path.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif full_path.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif full_path.endswith(".html"):
            ctype = "text/html; charset=utf-8"
        elif not ctype:
            ctype = "application/octet-stream"

        with open(full_path, "rb") as f:
            content = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def _handle_sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        q = ENGINE.subscribe()
        try:
            # Send initial state immediately
            initial = json.dumps(ENGINE.get_public_state(), ensure_ascii=False)
            self.wfile.write(f"data: {initial}\n\n".encode("utf-8"))
            self.wfile.flush()

            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            ENGINE.unsubscribe(q)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/bootstrap":
            meta = {
                "board": BOARD,
                "pkModes": PK_BANK["modes"],
                "questionCounts": {k: len(v) for k, v in QUESTIONS.items()},
                "totalQuestions": sum(len(v) for v in QUESTIONS.values()),
                "totalEvents": len(EVENTS),
                "totalPkTrivia": len(PK_BANK["trivia"]),
                "lanIp": get_lan_ip(),
                "port": self.server.server_port,
                "state": ENGINE.get_public_state(),
            }
            return self._send_json(meta)

        if path == "/api/state":
            return self._send_json(ENGINE.get_public_state())

        if path == "/api/stream":
            return self._handle_sse()

        if path == "/api/export":
            return self._send_json({
                "exportedAt": datetime.now().isoformat(),
                "board": BOARD,
                "state": ENGINE.get_public_state(),
            })

        # Clean page routes
        if path in ("/", "/index.html"):
            return self._serve_file("index.html")
        if path in ("/console", "/console.html"):
            return self._serve_file("console.html")
        if path in ("/team", "/team.html"):
            return self._serve_file("team.html")

        # Static assets in public/
        rel = path.lstrip("/")
        return self._serve_file(rel)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json_body()
        except Exception:
            return self._send_json({"error": "無效的 JSON 資料"}, 400)

        parts = [p for p in path.split("/") if p]

        # /api/team/<id>/<action>
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "team":
            try:
                team_id = int(parts[2])
            except ValueError:
                return self._send_json({"error": "隊伍編號錯誤"}, 400)
            action = parts[3]

            if action == "roll":
                res, code = ENGINE.roll_dice(team_id, manual_dice=body.get("dice"))
                return self._send_json(res, code)
            if action == "ack-start":
                res, code = ENGINE.ack_start(team_id)
                return self._send_json(res, code)
            if action == "draw-question":
                res, code = ENGINE.draw_question(team_id)
                return self._send_json(res, code)
            if action == "answer":
                res, code = ENGINE.submit_answer(team_id, bool(body.get("correct")))
                return self._send_json(res, code)
            if action == "draw-event":
                res, code = ENGINE.draw_event(team_id)
                return self._send_json(res, code)
            if action == "resolve-event":
                res, code = ENGINE.resolve_event(team_id, body.get("outcome", "confirm"))
                return self._send_json(res, code)

        # /api/pk/...
        if path == "/api/pk/start":
            res, code = ENGINE.start_synced_pk(
                int(body.get("teamId", 0)),
                int(body.get("opponentId", 0)),
                str(body.get("trigger", "event")),
            )
            return self._send_json(res, code)
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "pk":
            pk_id = parts[2]
            pk_action = parts[3]
            if pk_action == "reroll-mode":
                res, code = ENGINE.reroll_synced_pk_mode(pk_id)
                return self._send_json(res, code)
            if pk_action == "next-prompt":
                res, code = ENGINE.next_synced_pk_prompt(pk_id)
                return self._send_json(res, code)
            if pk_action == "reveal":
                res, code = ENGINE.reveal_synced_pk_prompt(pk_id)
                return self._send_json(res, code)
            if pk_action == "resolve":
                res, code = ENGINE.resolve_synced_pk(pk_id, int(body.get("winnerId", 0)))
                return self._send_json(res, code)
            if pk_action == "cancel":
                res, code = ENGINE.cancel_synced_pk(pk_id)
                return self._send_json(res, code)
        if path == "/api/pk/draw-mode":
            res, code = ENGINE.draw_pk_mode(body.get("type"))
            return self._send_json(res, code)
        if path == "/api/pk/draw-prompt":
            res, code = ENGINE.draw_pk_prompt(body.get("kind"))
            return self._send_json(res, code)
        if path == "/api/pk/resolve":
            res, code = ENGINE.resolve_pk(
                int(body.get("teamId", 0)),
                int(body.get("opponentId", 0)),
                int(body.get("winnerId", 0)),
                str(body.get("modeName", "PK 對決")),
            )
            return self._send_json(res, code)

        # /api/admin/...
        if path == "/api/admin/timer":
            res, code = ENGINE.timer_control(body.get("action"), body.get("seconds"))
            return self._send_json(res, code)
        if path == "/api/admin/team":
            res, code = ENGINE.admin_adjust_team(
                int(body.get("teamId", 0)),
                score_delta=body.get("scoreDelta", 0),
                position=body.get("position"),
                name=body.get("name"),
                clear_pending=bool(body.get("clearPending", False)),
                reason=str(body.get("reason", "")),
            )
            return self._send_json(res, code)
        if path == "/api/admin/announcement":
            res, code = ENGINE.set_announcement(body.get("text", ""))
            return self._send_json(res, code)
        if path == "/api/admin/reset":
            res, code = ENGINE.reset_game(keep_names=bool(body.get("keepNames", True)))
            return self._send_json(res, code)

        return self._send_json({"error": "找不到 API 路徑"}, 404)


def main():
    port = int(os.environ.get("PORT", "8080"))
    host = "0.0.0.0"
    server = ThreadingHTTPServer((host, port), GameRequestHandler)
    lan_ip = get_lan_ip()
    print("=" * 56)
    print("🏫 台灣小小生活王 — 即時遊戲中控台系統已啟動！")
    print(f"   題庫載入完成：22 縣市共 {sum(len(v) for v in QUESTIONS.values())} 題 | 突發事件 {len(EVENTS)} 種 | PK 搶答 {len(PK_BANK['trivia'])} 題")
    print("-" * 56)
    print(f"💻 本機入口 / 中控台： http://localhost:{port}/console")
    print(f"📱 區網手機連線位址：  http://{lan_ip}:{port}/")
    print("=" * 56)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n伺服器已停止。")
        server.server_close()


if __name__ == "__main__":
    main()
