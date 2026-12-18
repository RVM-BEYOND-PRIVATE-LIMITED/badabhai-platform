"use client";

import { useRef, useState, useTransition } from "react";
import type { CompanyLogo } from "../../../lib/contracts";
import { Avatar, Button, InlineNotice } from "../../../components/ds";
import { NETWORK_ERROR_MESSAGE } from "../../../lib/api-error-messages";
import { rethrowNavigation } from "../../../lib/navigation-signal";
import {
  removeCompanyLogoAction,
  uploadCompanyLogoAction,
  type CompanyLogoResult,
} from "./company-logo-actions";

/**
 * #3116 — the company logo: a preview, "Upload / Replace" and "Remove". The image is stored in the
 * API's private bucket; the URL shown here is a short-lived signed link. The logo is optional.
 */
/** Client-side limit (the API enforces the same 1 MiB cap) so an oversized logo never hits the server. */
export const MAX_LOGO_BYTES = 1024 * 1024;
export function logoFileProblem(file: { size: number }): string | null {
  return file.size > MAX_LOGO_BYTES ? "Choose an image up to 1 MB." : null;
}

export function CompanyLogoPanel({
  initialLogo,
  name,
}: {
  initialLogo: CompanyLogo;
  name: string;
}) {
  const [logo, setLogo] = useState(initialLogo);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const previewUrl = useRef<string | null>(null);

  function choose(next: File | null) {
    setError(null);
    setSaved(false);
    const problem = next ? logoFileProblem(next) : null;
    if (problem) {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
      setPreview(null);
      setFile(null);
      setError(problem);
      if (input.current) input.current.value = "";
      return;
    }
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = next ? URL.createObjectURL(next) : null;
    setPreview(previewUrl.current);
    setFile(next);
  }

  function upload() {
    if (!file) return;
    setError(null);
    setSaved(false);
    const data = new FormData();
    data.set("logo", file);
    startTransition(async () => {
      let result: CompanyLogoResult;
      try {
        result = await uploadCompanyLogoAction(data);
      } catch (err) {
        rethrowNavigation(err);
        // A rejected Server Action promise (offline / deploy mid-session) is a failed upload: say
        // so and keep the chosen file, instead of throwing the page to the error boundary.
        result = { ok: false, error: NETWORK_ERROR_MESSAGE };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLogo(result.logo);
      setSaved(true);
      choose(null);
      if (input.current) input.current.value = "";
    });
  }

  function remove() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      let result: CompanyLogoResult;
      try {
        result = await removeCompanyLogoAction();
      } catch (err) {
        rethrowNavigation(err);
        // Same for a dropped remove: the logo stays as shown and the panel says why.
        result = { ok: false, error: NETWORK_ERROR_MESSAGE };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLogo(result.logo);
      choose(null);
    });
  }

  return (
    <div>
      <div className="company-logo">
        <Avatar
          src={preview ?? logo.logo_url ?? undefined}
          name={name}
          size={72}
          brand={!preview && !logo.logo_url}
        />
        <div className="company-logo__controls">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Company logo"
            onChange={(e) => choose(e.target.files?.[0] ?? null)}
          />
          <p className="field__help">
            PNG, JPEG or WebP, up to 1 MB. A square image looks best. The logo appears on your job
            posts.
          </p>
          <div className="form-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={upload}
              disabled={!file || pending}
            >
              {pending ? "Saving…" : logo.logo_url ? "Replace logo" : "Upload logo"}
            </Button>
            {logo.logo_url ? (
              <Button type="button" variant="ghost" onClick={remove} disabled={pending}>
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {error ? <InlineNotice tone="danger" title="Logo not saved">{error}</InlineNotice> : null}
      {saved ? <InlineNotice tone="success" title="Logo saved">Your logo is now live.</InlineNotice> : null}
    </div>
  );
}
