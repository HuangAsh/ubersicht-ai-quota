import { run } from "uebersicht";

const VPN_STATUS_REFRESH_MS = 1000;

export const refreshFrequency = VPN_STATUS_REFRESH_MS;

// 额度由 ai-quota-quota.mjs 每分钟从 Codex 实时接口写入本地缓存。
export const command = `
python3 -c "
import json, subprocess, os
helper = os.path.expanduser('~/Library/Application Support/Übersicht/vpn-control')
vpn = 'disabled'
if os.access(helper, os.X_OK):
    try:
        state = subprocess.check_output([helper, 'status'], timeout=0.8, stderr=subprocess.DEVNULL).strip()
        vpn = state.decode() if state in (b'on', b'off') else 'unknown'
    except (OSError, subprocess.SubprocessError):
        vpn = 'unknown'
try:
    with open(os.path.expanduser('~/.codex-quota.json')) as f:
        q = json.load(f)
    data = {
        'vpn': vpn,
        'hourly': q['hourly']['remaining_percent'],
        'hourly_reset': q['hourly']['reset_time'],
        'weekly': q['weekly']['remaining_percent'],
        'weekly_reset': q['weekly']['reset_date']
    }
except Exception:
    data = {'vpn': vpn, 'hourly': -1, 'hourly_reset': '--:--', 'weekly': -1, 'weekly_reset': '--'}
try:
    with open(os.path.expanduser('~/Library/Application Support/Übersicht/gemini-quota.json')) as f:
        data['gemini'] = json.load(f)
except (OSError, ValueError):
    pass
print(json.dumps(data))
"
`;

export const className = `
  top: 0;
  left: 0;
  font-family: -apple-system, "SF Pro Display", "PingFang SC", sans-serif;

  @keyframes wg-pulse {
    0%   { transform: scale(1);   opacity: 0.55; }
    100% { transform: scale(1.7); opacity: 0; }
  }
  @keyframes wg-breath {
    0%, 100% { opacity: 0.35; }
    50%      { opacity: 0.7; }
  }

  .wg-shell {
    width: 296px;
    overflow: hidden;
  }

  .wg-card {
    opacity: 0.12;
    transform: translateY(calc(-100% + 16px));
    transition: transform 0.34s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.25s ease;
    will-change: transform, opacity;
  }

  .wg-shell:hover .wg-card {
    opacity: 1;
    transform: translateX(0);
  }
`;

const KEY = "aiQuotaPos";
const CARD_W = 296;
let vpnSwitchInFlight = false;
let vpnSwitchTargetOn = false;
let vpnSwitchErrorUntil = 0;

function loadPos() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) return p;
  } catch (e) {}
  return { left: Math.round(window.innerWidth / 2 - CARD_W / 2), top: 24 };
}

function setupCard(el) {
  if (!el) return;
  if (el.__wgDrag) return; // 拖拽监听只挂一次
  el.__wgDrag = true;

  let startX, startY, baseL, baseT, dragging = false;

  const onDown = (e) => {
    const target = e.target;
    if (
      target &&
      (target.getAttribute("data-wg-vpn-toggle") !== null ||
        (target.parentNode && target.parentNode.getAttribute("data-wg-vpn-toggle") !== null))
    ) return;
    dragging = true;
    el.__moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const r = el.getBoundingClientRect();
    baseL = r.left;
    baseT = r.top;
    el.style.cursor = "grabbing";
  };

  const onMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 5) el.__moved = true;
    el.style.left = Math.max(0, baseL + dx) + "px";
    el.style.top = Math.max(0, baseT + dy) + "px";
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    el.style.cursor = "grab";
    if (el.__moved) {
      // 拖拽结束 → 保存位置
      const r = el.getBoundingClientRect();
      localStorage.setItem(
        KEY,
        JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) })
      );
    }
    // 点击切换改由 render 里的 onClick 处理（Übersicht 里更可靠）
  };

  el.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

/* ── Shield SVG (connected) ──────────────────────────── */
function ShieldOn() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
      <path
        d="M12 2L4 5v6c0 5.5 3.8 10.2 8 11.5 4.2-1.3 8-6 8-11.5V5l-8-3z"
        fill="url(#wg-grad)"
      />
      <path
        d="M8.5 12l2.2 2.2 4.8-4.8"
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <defs>
        <linearGradient id="wg-grad" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse">
          <stop stopColor="#34d399" />
          <stop offset="1" stopColor="#059669" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/* ── Shield SVG (disconnected) ───────────────────────── */
function ShieldOff() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
      <path
        d="M12 2L4 5v6c0 5.5 3.8 10.2 8 11.5 4.2-1.3 8-6 8-11.5V5l-8-3z"
        stroke="rgba(255,255,255,0.28)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ── Progress bar component ──────────────────────────── */
function ProgressBar({ label, percent, reset, resetDetail, color }) {
  const hasQuota = Number.isFinite(percent) && percent >= 0;
  const pct = hasQuota ? Math.min(100, percent) : 0;
  const barColor = color || (pct > 30 ? "#34d399" : pct > 10 ? "#f59e0b" : "#ef4444");
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "9px", marginTop: "7px" }}>
      <span style={{ fontSize: "11px", fontWeight: 600, color: "rgba(255,255,255,0.68)", width: "34px", flexShrink: 0, textAlign: "right" }}>
        {label}
      </span>
      <div style={{ flex: 1, position: "relative", height: "6px", borderRadius: "6px", background: "rgba(255,255,255,0.075)", overflow: "hidden", boxShadow: "inset 0 1px 1px rgba(0,0,0,0.18)" }}>
        <div
          style={{
            width: pct + "%",
            height: "100%",
            borderRadius: "6px",
            background: barColor,
            transition: "width 0.6s ease",
            boxShadow: `0 0 6px ${barColor}40`,
          }}
        />
      </div>
      <span style={{ fontSize: "12px", fontWeight: 700, color: "rgba(255,255,255,0.84)", width: "32px", textAlign: "right", flexShrink: 0, fontFamily: "'SF Mono', 'Menlo', monospace" }}>
        {hasQuota ? pct + "%" : "—"}
      </span>
      <span title={resetDetail} style={{ fontSize: "9.5px", color: "rgba(139,236,201,0.86)", width: "60px", boxSizing: "border-box", padding: "3px 5px", borderRadius: "7px", border: "1px solid rgba(52,211,153,0.16)", background: "rgba(52,211,153,0.07)", whiteSpace: "nowrap", textAlign: "center", flexShrink: 0 }}>
        {reset}
      </span>
    </div>
  );
}

const quotaHeading = {
  fontSize: "10px",
  fontWeight: 700,
  color: "rgba(255,255,255,0.55)",
  letterSpacing: "0.1em",
  marginBottom: "5px",
};

export const render = ({ output }) => {
  let data;
  try {
    data = JSON.parse((output || "{}").trim());
  } catch (e) {
    data = { vpn: "unknown", hourly: -1, hourly_reset: "--:--", weekly: -1, weekly_reset: "--" };
  }
  const on = data.vpn === "on";
  const pos = loadPos();
  const gemini = data.gemini;
  const geminiUpdated = Date.parse(gemini?.updated_at);
  const geminiStale = Number.isFinite(geminiUpdated) && Date.now() - geminiUpdated > 20 * 60 * 1000;

  const toggle = () => {
    if (vpnSwitchInFlight || !["on", "off"].includes(data.vpn)) return;

    const targetOn = !on;
    vpnSwitchInFlight = true;
    vpnSwitchTargetOn = targetOn;
    vpnSwitchErrorUntil = 0;

    const releaseSwitch = () => {
      window.setTimeout(() => {
        vpnSwitchInFlight = false;
      }, VPN_STATUS_REFRESH_MS + 200);
    };

    run('"$HOME/Library/Application Support/Übersicht/vpn-control" ' + (targetOn ? 'up' : 'down'))
      .then(() => {
        releaseSwitch();
      })
      .catch(() => {
        vpnSwitchInFlight = false;
        vpnSwitchErrorUntil = Date.now() + 3500;
      });
  };

  const T = 0.6;

  return (
    <div
      className="wg-shell"
      ref={setupCard}
      style={{
        position: "fixed",
        left: pos.left + "px",
        top: pos.top + "px",
        width: CARD_W + "px",
        cursor: "grab",
        userSelect: "none",
        boxSizing: "border-box",
      }}
    >
      <div className="wg-card">
      {/* ── Ambient glow (connected only) ────────────── */}
      <div
        style={{
          position: "absolute",
          inset: "-8px",
          borderRadius: "28px",
          background: on
            ? "radial-gradient(ellipse at center, rgba(52,211,153,0.10), transparent 72%)"
            : "transparent",
          filter: "blur(14px)",
          pointerEvents: "none",
          opacity: on ? 1 : 0,
          transition: `opacity ${T}s ease`,
        }}
      />

      {/* ── Card body ────────────────────────────────── */}
      <div
        style={{
          position: "relative",
          borderRadius: "16px",
          background: on
            ? "linear-gradient(145deg, rgba(14,22,18,0.80), rgba(8,14,12,0.86))"
            : "linear-gradient(145deg, rgba(26,26,28,0.78), rgba(18,18,20,0.84))",
          backdropFilter: "blur(24px) saturate(180%)",
          WebkitBackdropFilter: "blur(24px) saturate(180%)",
          border: on
            ? "1px solid rgba(52,211,153,0.22)"
            : "1px solid rgba(255,255,255,0.07)",
          boxShadow: on
            ? "0 10px 36px rgba(0,0,0,0.45), inset 0 1px 0 rgba(52,211,153,0.08), inset 0 -1px 0 rgba(0,0,0,0.2)"
            : "0 10px 36px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.04), inset 0 -1px 0 rgba(0,0,0,0.2)",
          transition: `background ${T}s ease, border-color ${T}s ease, box-shadow ${T}s ease`,
          overflow: "hidden",
        }}
      >
        {/* ── Top highlight line ────────────────────── */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: "18px",
            right: "18px",
            height: "1px",
            background: on
              ? "linear-gradient(90deg, transparent, rgba(52,211,153,0.40), transparent)"
              : "linear-gradient(90deg, transparent, rgba(255,255,255,0.10), transparent)",
            borderRadius: "1px",
            pointerEvents: "none",
          }}
        />

        {/* ── VPN Row ───────────────────────────────── */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "13px 15px",
          }}
        >
          {/* Icon container */}
          <div
            style={{
              position: "relative",
              width: "38px",
              height: "38px",
              borderRadius: "11px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: on
                ? "linear-gradient(135deg, rgba(52,211,153,0.22), rgba(16,185,129,0.06))"
                : "linear-gradient(135deg, rgba(255,255,255,0.06), rgba(255,255,255,0.02))",
              border: on
                ? "1px solid rgba(52,211,153,0.18)"
                : "1px solid rgba(255,255,255,0.05)",
              flexShrink: 0,
              transition: `all ${T}s ease`,
            }}
          >
            {on && (
              <div
                style={{
                  position: "absolute",
                  inset: "-2px",
                  borderRadius: "13px",
                  border: "1.5px solid rgba(52,211,153,0.5)",
                  animation: "wg-pulse 2.8s ease-out infinite",
                  pointerEvents: "none",
                }}
              />
            )}
            {on ? <ShieldOn /> : <ShieldOff />}
          </div>

          {/* Text block */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: "13px",
                fontWeight: 600,
                color: on ? "#e6f7ef" : "rgba(255,255,255,0.82)",
                letterSpacing: "0.01em",
                transition: `color ${T}s ease`,
              }}
            >
              {data.vpn === "disabled" ? "AI Quota" : "VPN"}
            </div>
            <div
              style={{
                fontSize: "10.5px",
                color: on ? "rgba(52,211,153,0.8)" : "rgba(255,255,255,0.38)",
                marginTop: "2px",
                transition: `color ${T}s ease`,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {data.vpn === "disabled" ? "Codex · Gemini" : data.vpn === "unknown" ? "状态未知" : vpnSwitchInFlight ? (
                vpnSwitchTargetOn ? "正在连接…" : "正在断开…"
              ) : Date.now() < vpnSwitchErrorUntil ? (
                "切换失败，请重试"
              ) : on ? (
                "已连接"
              ) : (
                "未连接"
              )}
            </div>
          </div>

          {/* Toggle switch: only this control changes VPN state. */}
          {["on", "off"].includes(data.vpn) && <button
            type="button"
            data-wg-vpn-toggle
            role="switch"
            aria-checked={on}
            aria-busy={vpnSwitchInFlight}
            aria-label={on ? "断开 VPN" : "连接 VPN"}
            disabled={vpnSwitchInFlight}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              toggle();
            }}
            style={{
              position: "relative",
              width: "38px",
              height: "22px",
              borderRadius: "11px",
              background: on
                ? "linear-gradient(135deg, #34d399, #10b981)"
                : "rgba(255,255,255,0.10)",
              border: on ? "none" : "1px solid rgba(255,255,255,0.06)",
              flexShrink: 0,
              transition: `background ${T}s ease, box-shadow ${T}s ease`,
              boxShadow: on ? "0 0 10px rgba(52,211,153,0.25)" : "none",
              cursor: vpnSwitchInFlight ? "wait" : "pointer",
              opacity: vpnSwitchInFlight ? 0.58 : 1,
              appearance: "none",
              padding: 0,
            }}
          >
            <div
              style={{
                position: "absolute",
                top: "2px",
                left: on ? "18px" : "2px",
                width: "18px",
                height: "18px",
                borderRadius: "50%",
                background: "#fff",
                boxShadow: "0 1px 3px rgba(0,0,0,0.3), 0 0 0 0.5px rgba(0,0,0,0.04)",
                transition: "left 0.35s cubic-bezier(0.34, 1.56, 0.64, 1)",
              }}
            />
          </button>}
        </div>

        {/* ── Divider ───────────────────────────────── */}
        <div
          style={{
            height: "1px",
            margin: "0 15px",
            background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.08), transparent)",
          }}
        />

        {/* ── Codex Quota Section ────────────────────── */}
        <div style={{ padding: "11px 16px 14px" }}>
          <div style={quotaHeading}>CODEX · 剩余额度</div>
          <ProgressBar
            label="5小时"
            percent={data.hourly}
            reset={data.hourly_reset}
          />
          <ProgressBar
            label="本周"
            percent={data.weekly}
            reset={data.weekly_reset}
          />
        </div>
        <div style={{ padding: "11px 16px 14px", borderTop: "1px solid rgba(255,255,255,0.08)" }}>
          <div style={quotaHeading}>
            GEMINI · 剩余额度
            {geminiStale && <span style={{ float: "right", letterSpacing: 0 }}>上次同步</span>}
            {!gemini && <span style={{ float: "right", letterSpacing: 0 }}>等待同步</span>}
          </div>
          <ProgressBar
            label="5小时"
            percent={gemini?.hourly?.remaining_percent ?? -1}
            reset={gemini?.hourly?.reset || "—"}
            resetDetail={gemini?.hourly?.reset_detail}
            color="#84aaff"
          />
          <ProgressBar
            label="本周"
            percent={gemini?.weekly?.remaining_percent ?? -1}
            reset={gemini?.weekly?.reset || "—"}
            resetDetail={gemini?.weekly?.reset_detail}
            color="#84aaff"
          />
        </div>
      </div>

      </div>
    </div>
  );
};
