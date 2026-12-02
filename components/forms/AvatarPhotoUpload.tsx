"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { updatePersonPhoto } from "@/lib/actions/people";
import { putToSignedUrl } from "@/lib/media/upload-client";
import { photoLink } from "@/lib/storage/sign";
import { finishPhotoUpload, startPhotoUpload } from "@/lib/storage/upload-actions";

type Props = {
  personId: string;
  currentUrl: string | null;
  alt: string;
  initials: string;
  fallbackGender?: "m" | "f" | "unknown";
  sizeClass?: string;
  wrapperClassName?: string;
  fallbackClassName?: string;
  lang?: "ar" | "en";
};

export function AvatarPhotoUpload({
  personId,
  currentUrl,
  alt,
  initials,
  fallbackGender,
  sizeClass = "h-14 w-14",
  wrapperClassName = "ring-2 ring-border",
  fallbackClassName = "text-base font-semibold bg-muted",
  lang = "en",
}: Props) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [optimisticUrl, setOptimisticUrl] = useState<string | null>(currentUrl);
  const [, startTransition] = useTransition();

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setBusy(true);
    const blobUrl = URL.createObjectURL(file);
    setOptimisticUrl(blobUrl);

    // The server names the file (in this person's folder) and signs an upload
    // URL for exactly this type and size, after checking this member may edit
    // the person; the browser sends the file straight to storage, then the
    // server checks what arrived.
    let upErr: string | null;
    let path: string | null = null;
    try {
      const started = await startPhotoUpload({ personId, contentType: file.type, size: file.size });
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
      setOptimisticUrl(currentUrl);
      setBusy(false);
      URL.revokeObjectURL(blobUrl);
      return;
    }

    // The bucket is private: save the path, and show the site's own photo link meanwhile.
    const shownUrl = photoLink(path) ?? blobUrl;

    const result = await updatePersonPhoto(personId, path);
    URL.revokeObjectURL(blobUrl);

    if (!result.success) {
      setError(result.error ?? "Save failed");
      setOptimisticUrl(currentUrl);
      setBusy(false);
      return;
    }

    setOptimisticUrl(shownUrl);
    setBusy(false);
    startTransition(() => router.refresh());
  }

  // Back to the blank (initials) avatar. The uploaded file stays in storage.
  async function handleRemove() {
    const ask = lang === "ar" ? "إزالة الصورة وإبقاء البطاقة بدون صورة؟" : "Remove the photo and leave the card blank?";
    if (!window.confirm(ask)) return;
    setError(null);
    setBusy(true);
    const result = await updatePersonPhoto(personId, null);
    setBusy(false);
    if (!result.success) {
      setError(result.error ?? (lang === "ar" ? "تعذّرت إزالة الصورة" : "Couldn't remove the photo"));
      return;
    }
    setOptimisticUrl(null);
    startTransition(() => router.refresh());
  }

  const tip =
    lang === "ar"
      ? optimisticUrl
        ? "تغيير الصورة"
        : "إضافة صورة"
      : optimisticUrl
        ? "Change photo"
        : "Add photo";

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-label={tip}
        title={tip}
        className={cn(
          "group relative flex rounded-full transition-shadow",
          wrapperClassName,
          busy ? "cursor-wait" : "cursor-pointer hover:ring-[var(--primary)]/70",
        )}
      >
        <Avatar className={cn("shrink-0", sizeClass)}>
          {optimisticUrl && (
            <AvatarImage src={optimisticUrl} alt={alt} className="object-cover" />
          )}
          <AvatarFallback className={fallbackClassName}>
            {initials || (fallbackGender === "f" ? "♀" : "♂")}
          </AvatarFallback>
        </Avatar>

        <span
          className={cn(
            "pointer-events-none absolute inset-0 rounded-full flex items-center justify-center",
            "bg-black/45 text-white opacity-0 transition-opacity",
            busy ? "opacity-100" : "group-hover:opacity-100 group-focus-visible:opacity-100",
          )}
        >
          {busy ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <Camera className="h-5 w-5" />
          )}
        </span>
      </button>

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="sr-only"
        onChange={handleFile}
      />

      {optimisticUrl && !busy ? (
        <button
          type="button"
          onClick={handleRemove}
          className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-xs font-semibold text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--destructive)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
        >
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
          {lang === "ar" ? "إزالة الصورة" : "Remove photo"}
        </button>
      ) : null}

      {error && (
        <p className="text-[10px] leading-tight text-destructive max-w-[10rem]">{error}</p>
      )}
    </div>
  );
}
