// What the update dialog (UpdateDialog.jsx) shows for a notice from the main process (main/update/index.ts).
// manual: this version cannot install the newest one by itself, for example because the release downloads moved
// to an address it was not built to trust. "Try again" cannot help then, so the dialog offers the download page.
export function noticeView(notice, version) {
  if (!notice) return null;
  if (notice.kind !== 'error') return { title: 'Updates', icon: 'arrow', retry: false, download: false };
  if (notice.manual) return { title: 'Download the new version', icon: 'download', retry: false, download: true };
  // A check that failed before any new version was found is not an update that failed to install.
  return { title: version ? 'Update not installed' : 'Update check failed', icon: 'warning', retry: true, download: false };
}
