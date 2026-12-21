"use client";
export function GrantAccessButton({ studentId, courseId }: { studentId: string; courseId: string }) {
  async function grant() {
    const res = await fetch("/api/admin/access-grant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studentId, courseId }),
    });
    if (res.ok) window.location.reload();
    else alert("Grant failed");
  }
  return (
    <button type="button" onClick={grant} className="rounded-md border px-3 py-1 text-sm font-semibold">
      Grant access
    </button>
  );
}
