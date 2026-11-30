"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CourseSheetLink } from "@/lib/sheets-link";

export function CourseSheetLinkCard({
  courseId,
  initialLink,
}: {
  courseId: string;
  initialLink: CourseSheetLink | null;
}) {
  const [link, setLink] = useState<CourseSheetLink | null>(initialLink);
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState(initialLink == null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/courses/${courseId}/sheet`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        link?: CourseSheetLink;
        error?: string;
      };
      if (!res.ok || !data.link) {
        throw new Error(data.error ?? `link failed (${res.status})`);
      }
      setLink(data.link);
      setUrl("");
      setEditing(false);
      toast.success(`Linked "${data.link.title ?? "spreadsheet"}".`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not link sheet";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    try {
      const res = await fetch(`/api/courses/${courseId}/sheet`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`unlink failed (${res.status})`);
      setLink(null);
      setEditing(true);
      toast.success("Sheet unlinked.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not unlink");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="paper-card rounded-lg p-5 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="tracking-eyebrow text-foreground/55">grading sheet</div>
        {link && !editing ? (
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setEditing(true)}
              className="font-mono-num text-[0.65rem] uppercase tracking-[0.18em]"
            >
              change
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={unlink}
              className="font-mono-num text-[0.65rem] uppercase tracking-[0.18em] text-destructive"
            >
              unlink
            </Button>
          </div>
        ) : null}
      </div>

      {link ? (
        <div className="space-y-0.5">
          <a
            href={link.url}
            target="_blank"
            rel="noopener"
            className="font-display text-lg leading-tight underline-offset-4 hover:underline"
          >
            {link.title ?? "Untitled spreadsheet"}
          </a>
          <p className="text-xs text-foreground/60">
            Comments from each run can be pushed into this file&rsquo;s task tabs.
          </p>
        </div>
      ) : (
        <p className="text-sm text-foreground/65">
          Paste the Google Sheets link for this group. Each task has its own
          tab with a <span className="font-mono-num">Student</span> and a{" "}
          <span className="font-mono-num">Comment</span> column.
        </p>
      )}

      {editing ? (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            type="url"
            placeholder="https://docs.google.com/spreadsheets/d/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy}
            className="h-10 flex-1"
          />
          <div className="flex gap-2">
            <Button
              type="submit"
              disabled={busy || !url.trim()}
              className="h-10 font-display italic"
            >
              {busy ? "Checking…" : link ? "Replace" : "Link sheet"}
            </Button>
            {link ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setUrl("");
                }}
                className="h-10"
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      {error ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
