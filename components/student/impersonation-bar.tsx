"use client";
export function ImpersonationBar({ name }: { name: string }) {
  async function exit() {
    await fetch("/api/admin/impersonate", { method: "DELETE" });
    window.location.href = "/admin/dashboard";
  }
  return (
    <div style={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: 9999, background: "#C00000", color: "#fff", padding: "10px 16px", display: "flex", justifyContent: "space-between", fontFamily: "Arial", fontSize: 15 }}>
      <span>You are logged in as {name}.</span>
      <button type="button" onClick={exit} style={{ background: "#fff", color: "#C00000", border: 0, borderRadius: 6, padding: "4px 14px", fontWeight: "bold", cursor: "pointer" }}>Exit</button>
    </div>
  );
}
