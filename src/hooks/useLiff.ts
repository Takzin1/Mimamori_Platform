 import { useState, useEffect } from "react";
import liff from "@line/liff";

export type LiffProfile = {
  userId: string;
  displayName: string;
  pictureUrl?: string;
};

export function useLiff() {
  const [profile, setProfile] = useState<LiffProfile | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  useEffect(() => {
    const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
    if (!liffId) {
      setError("LIFF IDが設定されていません");
      return;
    }

    liff
      .init({ liffId })
      .then(async () => {
        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        try {
          const p = await liff.getProfile();
          setProfile({
            userId: p.userId,
            displayName: p.displayName,
            pictureUrl: p.pictureUrl,
          });
        } catch {
          // getProfileが失敗した場合、IDトークンから取得
          const idToken = liff.getDecodedIDToken();
          if (idToken) {
            setProfile({
              userId: idToken.sub || "",
              displayName: idToken.name || "ユーザー",
              pictureUrl: idToken.picture,
            });
          } else {
            setError("プロフィール取得に失敗しました");
            return;
          }
        }
        setAccessToken(liff.getAccessToken());
        setIsReady(true);
      })
    .catch((err) => {
        console.error("LIFF init error:", err);
        setError("接続エラー: " + (err.message || JSON.stringify(err)));
      });
  }, []);

  return { profile, accessToken, isReady, error, liff };
}
