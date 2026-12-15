import { HeatBanner } from '../../heat-alert/ui';
import { useState, useEffect, useCallback, useRef } from "react";
import { useLiff } from "@/hooks/useLiff";
import SeniorView from "@/components/SeniorView";
import FamilyView from "@/components/FamilyView";
import PairingView from "@/components/PairingView";
import SnowReportView from "@/components/SnowReportView";
import LoadingScreen from "@/components/LoadingScreen";
// ── v1.9 追加（既存4コンポーネントは無変更。HeatBanner と同じ追加バナー方式）──
import { ConnectionBanner, FamilyWelfareCard, SeniorWelfareCard } from "@/components/v19/V19Cards";
import { QrInvitePanel, InviteAcceptCard, readInviteTokenFromUrl } from "@/components/v19/QrInvitePanel";

type UserRole = "senior" | "family";
type AppScreen = "senior" | "family" | "pairing" | "snow";
type CheckinRecord = {
  time: string;
};

export default function Home() {
  const { profile, isReady, error, accessToken } = useLiff();
  const [screen, setScreen] = useState<AppScreen>("senior");
  const [role, setRole] = useState<UserRole>("senior");
  const [lastPressed, setLastPressed] = useState<string | null>(null);
  const [history, setHistory] = useState<CheckinRecord[]>([]);
  const [alertIntervalHours, setAlertIntervalHours] = useState(12);
  const [hasFamilyLink, setHasFamilyLink] = useState(false);
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  // ── v1.9: 機能1(取得失敗の明示) / 機能3(QR招待トークン) ──
  const [connError, setConnError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);

  // --- 初期データ読み込み（/api/me に一本化） ---
  const loadMe = useCallback(async () => {
    if (!profile || !accessToken) return;
    // v1.9 機能1: 通信遅延時に無限に待たせない（8秒でタイムアウト）
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch("/api/me", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          userId: profile.userId,
          displayName: profile.displayName,
          pictureUrl: profile.pictureUrl || null,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        console.error("Me API failed:", res.status);
        setConnError(true); // v1.9 機能1: 「記録なし」と混同させない
        return;
      }
      const data = await res.json();
      setConnError(false);
      // v1.9 機能1: 次回起動時に前回状態を即表示するためのキャッシュ
      try {
        localStorage.setItem("mimamori:me:" + profile.userId, JSON.stringify(data));
      } catch {}
      const userRole: UserRole = data.role === "family" ? "family" : "senior";
      setRole(userRole);
      setScreen((current) =>
        current === "senior" || current === "family" ? userRole : current
      );
      setAlertIntervalHours(data.alertIntervalHours || 12);
      setHasFamilyLink(Boolean(data.hasFamilyLink));

      const checkins: string[] = data.checkins || [];
      if (checkins.length > 0) {
        setHistory(checkins.map((t) => ({ time: t })).reverse());
        setLastPressed(checkins[0]);
      }
    } catch (err) {
      console.error("Me API error:", err);
      setConnError(true); // v1.9 機能1: 取得失敗は「通知なし」ではなく「現在確認できません」
    } finally {
      clearTimeout(timer);
    }
  }, [profile, accessToken]);

  // --- 初回ロード ---
  useEffect(() => {
    if (!isReady || !profile) return;
    const init = async () => {
      try {
        // v1.9 機能1: キャッシュがあれば前回状態を即表示し、裏で最新化（体感速度改善）
        try {
          const cached = localStorage.getItem("mimamori:me:" + profile.userId);
          if (cached) {
            const d = JSON.parse(cached);
            const cachedRole: UserRole = d.role === "family" ? "family" : "senior";
            setRole(cachedRole);
            setScreen(cachedRole);
            setAlertIntervalHours(d.alertIntervalHours || 12);
            setHasFamilyLink(Boolean(d.hasFamilyLink));
            const cs: string[] = d.checkins || [];
            if (cs.length > 0) {
              setHistory(cs.map((t: string) => ({ time: t })).reverse());
              setLastPressed(cs[0]);
            }
            setLoading(false);
          }
        } catch {}
        // v1.9 機能3: QRから開かれた場合の招待トークン（?mkinvite= / liff.state）
        setInviteToken(readInviteTokenFromUrl());
        await loadMe();
        setUserId(profile.userId);
      } finally {
        setLoading(false);
      }
    };
    init();
  }, [isReady, profile, loadMe]);

  // --- 画面フォーカス時にデータを再取得 ---
  useEffect(() => {
    if (!userId) return;
    const handleFocus = () => {
      loadMe();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        loadMe();
      }
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [userId, loadMe]);

  // --- 30秒ごとにデータを自動更新 ---
  useEffect(() => {
    if (!userId) return;
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = setInterval(() => {
      loadMe();
    }, 30000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [userId, loadMe]);

  // --- 「元気です」ボタン押下（本人認証付き /api/checkin） ---
  const handlePress = useCallback(async (): Promise<boolean> => {
    if (!profile || !accessToken) return false;
    const now = new Date().toISOString();
    try {
      const res = await fetch("/api/checkin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          userId: profile.userId,
          displayName: profile.displayName,
        }),
      });
      if (!res.ok) {
        console.error("Checkin API failed:", res.status);
        return false;
      }
      setLastPressed(now);
      setHistory((prev) => [...prev, { time: now }].slice(-50));
      return true;
    } catch (err) {
      console.error("Checkin error:", err);
      return false;
    }
  }, [profile, accessToken]);

  // --- 通知間隔の変更（/api/settings 経由） ---
  const handleSetAlertInterval = useCallback(
    async (hours: number) => {
      if (!profile || !accessToken) return;
      const previous = alertIntervalHours;
      setAlertIntervalHours(hours);
      try {
        const res = await fetch("/api/settings", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            userId: profile.userId,
            alertIntervalHours: hours,
          }),
        });
        if (!res.ok) {
          console.error("Settings API failed:", res.status);
          setAlertIntervalHours(previous);
        }
      } catch (err) {
        console.error("Update interval error:", err);
        setAlertIntervalHours(previous);
      }
    },
    [profile, accessToken, alertIntervalHours]
  );

  // --- ペアリング完了時 ---
  const handlePairingComplete = useCallback(() => {
    setHasFamilyLink(true);
    setScreen(role);
  }, [role]);

  // --- v1.9 機能1: 再試行 ---
  const handleRetry = useCallback(async () => {
    setRetrying(true);
    try {
      await loadMe();
    } finally {
      setRetrying(false);
    }
  }, [loadMe]);

  // --- ローディング & エラー ---
  if (error) {
    return <LoadingScreen message={error} />;
  }
  if (!isReady || loading) {
    return <LoadingScreen message="LINEと接続中..." />;
  }

  // --- ペアリング画面 ---
  if (screen === "pairing") {
    return (
      <>
        <PairingView
          userId={profile?.userId || ""}
          accessToken={accessToken ?? ""}
          role={role}
          onComplete={handlePairingComplete}
          onBack={() => setScreen(role)}
        />
        {/* v1.9 機能3: QRワンタイム招待（既存の6桁コード方式はそのまま併存） */}
        <QrInvitePanel userId={profile?.userId || ""} accessToken={accessToken ?? ""} />
      </>
    );
  }

  if (screen === "snow") {
    return (
      <SnowReportView
        seniorUserId={profile?.userId || ""}
        accessToken={accessToken ?? ""}
        onBack={() => setScreen("senior")}
      />
    );
  }

  // --- メイン描画 ---
  return screen === "senior" ? (
    <>
      <HeatBanner />
      {/* v1.9 追加バナー（HeatBannerと同方式。SeniorView本体は無変更） */}
      {inviteToken && profile && (
        <InviteAcceptCard
          token={inviteToken}
          userId={profile.userId}
          accessToken={accessToken ?? ""}
          onDone={() => {
            setInviteToken(null);
            loadMe();
          }}
        />
      )}
      <ConnectionBanner visible={connError} onRetry={handleRetry} retrying={retrying} />
      <SeniorWelfareCard seniorUserId={profile?.userId || ""} accessToken={accessToken ?? ""} />
      <SeniorView
        lastPressed={lastPressed}
        history={history}
        displayName={profile?.displayName || ""}
        seniorUserId={profile?.userId || ""}
        accessToken={accessToken ?? ""}
        onPress={handlePress}
        onSwitchView={() => setScreen("family")}
        onOpenPairing={() => setScreen("pairing")}
        onOpenSnow={() => setScreen("snow")}
        hasFamilyLink={hasFamilyLink}
      />
    </>
  ) : (
    <>
      {/* v1.9 追加バナー（FamilyView本体は無変更） */}
      {inviteToken && profile && (
        <InviteAcceptCard
          token={inviteToken}
          userId={profile.userId}
          accessToken={accessToken ?? ""}
          onDone={() => {
            setInviteToken(null);
            loadMe();
          }}
        />
      )}
      <ConnectionBanner visible={connError} onRetry={handleRetry} retrying={retrying} />
      {hasFamilyLink && (
        <FamilyWelfareCard
          familyUserId={profile?.userId || ""}
          accessToken={accessToken ?? ""}
        />
      )}
      <FamilyView
        lastPressed={lastPressed}
        history={history}
        alertIntervalHours={alertIntervalHours}
        seniorName={profile?.displayName || ""}
        onSetAlertInterval={handleSetAlertInterval}
        onSwitchView={() => setScreen("senior")}
        onOpenPairing={() => setScreen("pairing")}
        hasFamilyLink={hasFamilyLink}
      />
    </>
  );
}
