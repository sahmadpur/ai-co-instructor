"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { CourseSheetLink, SyncStatus } from "@/lib/sheets-link";
import type { SheetTab } from "@/lib/google/sheets";

interface SheetsInfo {
  link: CourseSheetLink | null;
  courseId: string;
  tabs: SheetTab[];
  selectedSheetId: number | null;
  lastSync: SyncStatus | null;
}

export function SheetsSync({
  runId,
  courseId,
  initialSync,
}: {
  runId: string;
  courseId: string;
  initialSync: SyncStatus | null;
}) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<SheetsInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sheetId, setSheetId] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<SyncStatus | null>(initialSync);
  const [justSynced, setJustSynced] = useState(false);

  async function load() {
    setLoading(true);
    setLoadError(null);
    setJustSynced(false);
    try {
      const res = await fetch(`/api/runs/${runId}/sheets`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as Partial<SheetsInfo> & {
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `request failed (${res.status})`);
      const next = data as SheetsInfo;
      setInfo(next);
      setSheetId(next.selectedSheetId);
      if (next.lastSync) setLastSync(next.lastSync);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load sheet");
    } finally {
      setLoading(false);
    }
  }

  async function sync() {
    if (sheetId == null) return;
    setSyncing(true);
    try {
      const res = await fetch(`/api/runs/${runId}/sheets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sheetId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        sync?: SyncStatus;
        error?: string;
      };
      if (!res.ok || !data.sync) {
        throw new Error(data.error ?? `sync failed (${res.status})`);
      }
      setLastSync(data.sync);
      setJustSynced(true);
      const problems = data.sync.unmatched.length + data.sync.skipped.length;
      if (problems === 0) {
        toast.success(`${data.sync.written} comments written to "${data.sync.sheetTitle}".`);
      } else {
        toast.warning(
          `${data.sync.written} written, ${problems} not written. See details.`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not sync");
    } finally {
      setSyncing(false);
    }
  }

  const selectedTab = info?.tabs.find((t) => t.sheetId === sheetId) ?? null;

  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) void load();
        }}
      >
        <DialogTrigger
          render={
            <Button
              variant="outline"
              className="font-mono-num text-[0.7rem] uppercase tracking-[0.2em]"
            />
          }
        >
          {lastSync ? "re-sync to sheets" : "sync to sheets"}
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="tracking-eyebrow text-foreground/55">google sheets</div>
            <DialogTitle className="font-display text-2xl tracking-tight">
              Push comments to the grading sheet
            </DialogTitle>
            <DialogDescription className="font-display italic text-foreground/65">
              Each student&rsquo;s comment is written into the chosen tab&rsquo;s
              Comment column, matched by name. Existing text is replaced.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <p className="text-sm text-foreground/60">Loading tabs…</p>
          ) : loadError ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {loadError}
            </p>
          ) : info && !info.link ? (
            <p className="rounded-md border border-rule-strong/60 bg-card/50 p-3 text-sm text-foreground/75">
              No grading sheet is linked to this group yet.{" "}
              <Link
                href={`/courses/${courseId}`}
                className="underline underline-offset-4"
              >
                Link one on the group page
              </Link>
              , then come back.
            </p>
          ) : info ? (
            <div className="space-y-3">
              <div className="text-xs text-foreground/60">
                File:{" "}
                <a
                  href={info.link!.url}
                  target="_blank"
                  rel="noopener"
                  className="underline underline-offset-4"
                >
                  {info.link!.title ?? "spreadsheet"}
                </a>
              </div>
              <fieldset className="space-y-1">
                <legend className="font-mono-num text-[0.7rem] uppercase tracking-[0.2em] text-foreground/65 mb-1">
                  task tab
                </legend>
                <div className="max-h-56 overflow-y-auto rounded-md border border-rule-strong/60 divide-y divide-rule">
                  {info.tabs.map((t) => (
                    <label
                      key={t.sheetId}
                      className={[
                        "flex cursor-pointer items-center gap-3 px-3 py-2 text-sm",
                        t.sheetId === sheetId ? "bg-foreground/5" : "hover:bg-paper-deep/50",
                      ].join(" ")}
                    >
                      <input
                        type="radio"
                        name="sheet-tab"
                        value={t.sheetId}
                        checked={t.sheetId === sheetId}
                        onChange={() => {
                          setSheetId(t.sheetId);
                          setJustSynced(false);
                        }}
                        className="accent-foreground"
                      />
                      <span className="font-display">{t.title}</span>
                    </label>
                  ))}
                </div>
                {info.selectedSheetId == null ? (
                  <p className="text-xs text-foreground/55">
                    No tab remembered for this task yet. Pick the right one; it
                    will be pre-selected next time.
                  </p>
                ) : null}
              </fieldset>

              {lastSync ? (
                <SyncDetails sync={lastSync} justNow={justSynced} />
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>Close</DialogClose>
            <Button
              onClick={sync}
              disabled={syncing || loading || !info?.link || sheetId == null}
              className="font-display italic"
            >
              {syncing
                ? "Writing…"
                : selectedTab
                ? `Write to "${selectedTab.title}"`
                : "Write comments"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {lastSync ? <SyncStatusLine sync={lastSync} /> : null}
    </div>
  );
}

function SyncStatusLine({ sync }: { sync: SyncStatus }) {
  const problems = sync.unmatched.length + sync.skipped.length;
  return (
    <div className="font-mono-num text-[0.65rem] uppercase tracking-[0.16em] text-foreground/55 text-left sm:text-right">
      synced{" "}
      {new Date(sync.syncedAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}{" "}
      ·{" "}
      <a href={sync.url} target="_blank" rel="noopener" className="underline underline-offset-4">
        {sync.sheetTitle}
      </a>{" "}
      · {sync.written} written
      {problems > 0 ? (
        <span className="text-destructive"> · {problems} not written</span>
      ) : null}
    </div>
  );
}

function SyncDetails({
  sync,
  justNow,
}: {
  sync: SyncStatus;
  justNow: boolean;
}) {
  return (
    <div className="rounded-md border border-rule-strong/60 bg-card/50 p-3 text-sm space-y-2">
      <div className="font-mono-num text-[0.65rem] uppercase tracking-[0.18em] text-foreground/55">
        {justNow
          ? "just now"
          : `last sync · ${new Date(sync.syncedAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}`}
      </div>
      <div>
        <span className="font-display text-lg tabular-nums">{sync.written}</span>{" "}
        <span className="text-foreground/65">
          comment{sync.written === 1 ? "" : "s"} written to{" "}
          <a href={sync.url} target="_blank" rel="noopener" className="underline underline-offset-4">
            {sync.sheetTitle}
          </a>
        </span>
      </div>
      {sync.unmatched.length > 0 ? (
        <div>
          <div className="font-mono-num text-[0.65rem] uppercase tracking-[0.18em] text-destructive">
            not found in the tab&rsquo;s Student column
          </div>
          <ul className="mt-1 list-disc pl-5 text-foreground/80">
            {sync.unmatched.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {sync.skipped.length > 0 ? (
        <div>
          <div className="font-mono-num text-[0.65rem] uppercase tracking-[0.18em] text-foreground/60">
            skipped
          </div>
          <ul className="mt-1 list-disc pl-5 text-foreground/80">
            {sync.skipped.map((s, i) => (
              <li key={`${s.studentName}-${i}`}>
                {s.studentName}{" "}
                <span className="text-foreground/55">— {s.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
