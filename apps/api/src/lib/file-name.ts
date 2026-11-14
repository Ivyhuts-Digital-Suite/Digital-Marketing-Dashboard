/** File name from a client: control characters dropped, path and shell-significant characters replaced. */
export function safeFileName(name: string, fallback: string, max = 160): string {
  const printable = [...name].filter((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127).join('');
  return printable.replace(/[<>:"/\\|?*]/g, '_').trim().slice(0, max) || fallback;
}
