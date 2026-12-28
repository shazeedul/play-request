/** Saves `text` as a file through the browser's download (the web app has no folder to write to). */
export function download(filename: string, data: string | Uint8Array, type = typeof data !== "string" ? "application/octet-stream" : filename.endsWith(".html") ? "text/html" : "application/json") {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
