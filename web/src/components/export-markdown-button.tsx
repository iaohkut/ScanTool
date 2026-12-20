"use client";

import * as React from "react";

import { DownloadIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { chooseSaveTarget, markdownBlob, markdownFileType, saveToTarget } from "@/lib/save-file";
import { cn } from "@/lib/utils";

type ExportMarkdownButtonProps = {
  // File name suggested in the save dialog, or used for the download.
  fileName: string;
  // The Markdown to save: text, or a loader that runs after the user picked the folder.
  content: string | null | undefined | (() => Promise<Blob | string>);
  // Run the loader before the save dialog, for content that may turn out to be missing:
  // the dialog can create the file as soon as it closes. If loading outlasts the click's
  // user activation, the browser refuses the dialog and the file is downloaded instead.
  loadBeforeAsking?: boolean;
  label: React.ReactNode;
  title?: string;
  disabled?: boolean;
  size?: React.ComponentProps<typeof Button>["size"];
  variant?: React.ComponentProps<typeof Button>["variant"];
  className?: string;
};

// ExportMarkdownButton saves Markdown to the user's machine. Browsers with the
// File System Access API ask for the folder and file name; others download it
// (see lib/save-file). The browser remembers the last folder across exports.
export function ExportMarkdownButton({
  fileName,
  content,
  loadBeforeAsking = false,
  label,
  title,
  disabled,
  size = "sm",
  variant = "outline",
  className,
}: ExportMarkdownButtonProps) {
  "use no memo";
  const { t: swt } = useI18n();
  const [exporting, setExporting] = React.useState(false);
  const empty = !content;

  async function handleExport() {
    if (exporting || empty || !content) return;
    setExporting(true);
    try {
      const load = async () => (typeof content === "string" ? content : content());
      const early = loadBeforeAsking ? await load() : null;
      // Otherwise ask for the folder first, while the click still counts as a user action.
      const target = await chooseSaveTarget(fileName, {
        id: "scantool-markdown",
        type: markdownFileType(swt("interface.markdownFileType")),
      });
      if (!target) return;
      const data = early ?? (await load());
      await saveToTarget(target, typeof data === "string" ? markdownBlob(data) : data);
      if (target.kind === "picker") toast.success(swt("interface.markdownExportSaved", { p0: target.name }));
      else toast.info(swt("interface.markdownExportDownloaded"));
    } catch (e) {
      toast.error(swt("interface.markdownExportFailed") + (e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      className={cn(className)}
      disabled={(disabled ?? false) || empty || exporting}
      title={title}
      onClick={handleExport}
    >
      <DownloadIcon />
      {label}
    </Button>
  );
}
