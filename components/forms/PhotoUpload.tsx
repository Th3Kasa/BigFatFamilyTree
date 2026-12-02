"use client";

import { useState, useRef, useEffect } from "react";
import { putToSignedUrl } from "@/lib/media/upload-client";
import { finishPhotoUpload, startPhotoUpload } from "@/lib/storage/upload-actions";

type Props = {
  currentUrl: string | null;
  /** The new photo's storage path, or null when the photo was removed (blank card). */
  onUpload: (url: string | null) => void;
  lang?: "ar" | "en";
};

export function PhotoUpload({ currentUrl, onUpload, lang = "en" }: Props) {
  const [preview, setPreview] = useState<string | null>(currentUrl);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    };
  }, []);

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setUploading(true);

    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    const blobUrl = URL.createObjectURL(file);
    blobUrlRef.current = blobUrl;
    setPreview(blobUrl);

    // The server names the file and signs an upload URL for exactly this type
    // and size; the browser sends the file straight to storage, then the
    // server checks what arrived.
    let upErr: string | null;
    let path: string | null = null;
    try {
      const started = await startPhotoUpload({ contentType: file.type, size: file.size });
      if (started.ok) {
        path = started.path;
        upErr = await putToSignedUrl(started.uploadUrl, file, file.type);
        if (!upErr) {
          const done = await finishPhotoUpload(started.path);
          upErr = done.ok ? null : done.error;
        }
      } else {
        upErr = started.error;
      }
    } catch {
      upErr = "Upload failed. Please try again.";
    }

    if (upErr || !path) {
      setError(upErr ?? "Upload failed. Please try again.");
      setUploading(false);
      return;
    }

    // The bucket is private: the form stores the path; pages link to /api/photo when they render.
    onUpload(path);
    setUploading(false);
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        aria-label="Upload photo"
        onClick={() => inputRef.current?.click()}
        className="relative w-24 h-24 rounded-full overflow-hidden border-2 border-dashed border-gray-300 hover:border-amber-400 transition-colors flex items-center justify-center bg-gray-50"
      >
        {preview ? (
          <img src={preview} alt="Photo" className="w-full h-full object-cover" />
        ) : (
          <span className="text-3xl" aria-hidden>📷</span>
        )}
        {uploading && (
          <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
            <span className="text-white text-xs">Uploading…</span>
          </div>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="sr-only"
        onChange={handleChange}
      />
      {preview && !uploading ? (
        <button
          type="button"
          onClick={() => {
            setPreview(null);
            setError(null);
            if (inputRef.current) inputRef.current.value = "";
            onUpload(null);
          }}
          className="inline-flex min-h-11 items-center rounded-full px-2 text-xs font-semibold text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--destructive)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
        >
          {lang === "ar" ? "إزالة الصورة" : "Remove photo"}
        </button>
      ) : null}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}
