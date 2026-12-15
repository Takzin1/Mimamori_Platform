import { CSSProperties } from "react";

export default function LoadingScreen({ message }: { message?: string }) {
  return (
    <div style={styles.container}>
      <div style={{ fontSize: 48, marginBottom: 16, animation: "pulse 2s infinite" }}>
        🏠
      </div>
      <div style={styles.title}>見守りくん</div>
      <div style={styles.message}>{message || "読み込み中..."}</div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #1a5c2e 0%, #2d8a4e 50%, #3da863 100%)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    color: "#fff",
    fontSize: 28,
    fontWeight: 800,
    letterSpacing: 2,
    marginBottom: 8,
  },
  message: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 16,
  },
};
