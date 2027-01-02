import "server-only";
import { getAdminStorageClient } from "@/lib/admin-storage";

const MAX_BYTES = 2 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

function extFromFile(file: File) {
  const byType: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/x-icon": "ico",
    "image/vnd.microsoft.icon": "ico",
  };
  return byType[file.type] ?? "bin";
}

/** Upload a branding asset to the public-assets bucket; returns public URL. */
export async function uploadPublicAsset(file: File, folder: string) {
  if (file.size <= 0) return null;
  if (file.size > MAX_BYTES) {
    throw new Error("File must be 2 MB or smaller.");
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error("Upload a PNG, JPG, WebP, or ICO image.");
  }

  const supabase = await getAdminStorageClient();
  const path = `${folder}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${extFromFile(file)}`;
  const body = Buffer.from(await file.arrayBuffer());

  const { error } = await supabase.storage.from("public-assets").upload(path, body, {
    upsert: true,
    contentType: file.type,
  });
  if (error) {
    if (error.message.toLowerCase().includes("row-level security")) {
      throw new Error(
        "Upload blocked by storage permissions. Ensure the public-assets bucket exists in Supabase.",
      );
    }
    if (error.message.toLowerCase().includes("bucket not found")) {
      throw new Error(
        "Storage bucket public-assets is missing. Save again — the app will create it automatically, or run supabase/migrations/0004_storage.sql in Supabase.",
      );
    }
    throw new Error(error.message);
  }

  const { data } = supabase.storage.from("public-assets").getPublicUrl(path);
  // Save the relative /api/storage/... address: the Next image optimizer
  // refuses the absolute same-site URL, and every display surface accepts
  // the relative form.
  try {
    const url = new URL(data.publicUrl);
    if (url.pathname.startsWith("/api/storage/")) return url.pathname;
  } catch {
    // fall through to the absolute URL
  }
  return data.publicUrl;
}
