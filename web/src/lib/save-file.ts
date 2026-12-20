// Saving a generated file to the user's machine, asking where to put it.
//
// Browsers with the File System Access API (Chrome, Edge, Opera) open a native
// "Save as" dialog, so the user picks the folder and the file name. Other
// browsers (Firefox, Safari) have no such API: the file goes through a normal
// download, and the browser's own download setting decides whether it asks for
// the folder.
//
// Ask for the target before fetching the content: the dialog needs the user's
// click (transient activation), which a slow request would let expire.

export type SaveFileType = { description: string; mime: string; extensions: string[] };

export type SaveTarget =
  | { kind: "picker"; name: string; write: (blob: Blob) => Promise<void> }
  | { kind: "download"; name: string };

type WritableLike = { write: (data: Blob) => Promise<void>; close: () => Promise<void>; abort?: () => Promise<void> };
type HandleLike = { name: string; createWritable: () => Promise<WritableLike> };
type PickerOptions = {
  id?: string;
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
};
type PickerHost = { showSaveFilePicker?: (options: PickerOptions) => Promise<HandleLike> };

/**
 * Asks where to save `suggestedName`. Returns null when the user cancelled the
 * dialog. `id` lets the browser remember the last folder for this kind of file.
 */
export async function chooseSaveTarget(
  suggestedName: string,
  options: { id?: string; type?: SaveFileType } = {},
  host: PickerHost = globalThis as PickerHost,
): Promise<SaveTarget | null> {
  if (typeof host.showSaveFilePicker !== "function") return { kind: "download", name: suggestedName };
  let handle: HandleLike;
  try {
    handle = await host.showSaveFilePicker({
      suggestedName,
      ...(options.id ? { id: options.id } : {}),
      ...(options.type
        ? {
            types: [
              { description: options.type.description, accept: { [options.type.mime]: options.type.extensions } },
            ],
          }
        : {}),
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") return null;
    // SecurityError (no user activation, insecure origin, cross-origin frame) and
    // similar refusals still deserve a file: fall back to a normal download.
    return { kind: "download", name: suggestedName };
  }
  return {
    kind: "picker",
    name: handle.name,
    write: async (blob) => {
      const writable = await handle.createWritable();
      try {
        await writable.write(blob);
        await writable.close();
      } catch (error) {
        await writable.abort?.().catch(() => {
          // The write error below is the one worth reporting.
        });
        throw error;
      }
    },
  };
}

/** Triggers a browser download of `blob` as `name`. */
export function downloadBlob(blob: Blob, name: string, doc: Document = document): void {
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = name;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been handled; an immediate revoke can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Writes `blob` to a target from chooseSaveTarget. */
export async function saveToTarget(target: SaveTarget, blob: Blob, doc?: Document): Promise<void> {
  if (target.kind === "picker") await target.write(blob);
  else downloadBlob(blob, target.name, doc);
}

/** The Markdown file type offered in the save dialog. */
export function markdownFileType(description: string): SaveFileType {
  return { description, mime: "text/markdown", extensions: [".md"] };
}

/**
 * A Markdown file holding exactly `text`, as UTF-8 without a byte order mark,
 * so the file matches what copying the same text puts on the clipboard.
 */
export function markdownBlob(text: string): Blob {
  return new Blob([text], { type: "text/markdown;charset=utf-8" });
}

/** Local timestamp for file names: YYYYMMDD-HHMMSS. */
export function fileStamp(date: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}
