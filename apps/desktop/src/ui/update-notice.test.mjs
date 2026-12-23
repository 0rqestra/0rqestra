import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { noticeView } from './update-notice.mjs';

describe('update dialog notices', () => {
  it('offers the download page, not "Try again", when this version cannot install the newest one', () => {
    expect(noticeView({ kind: 'error', message: 'm', detail: 'd', manual: true }, undefined)).toEqual({
      title: 'Download the new version', icon: 'download', retry: false, download: true,
    });
  });

  it('keeps "Try again" for other errors, with a warning icon instead of a second close icon', () => {
    expect(noticeView({ kind: 'error', message: 'm', detail: '' }, undefined)).toEqual({
      title: 'Update check failed', icon: 'warning', retry: true, download: false,
    });
    // A version was found, so it is the update that failed, not the check.
    expect(noticeView({ kind: 'error', message: 'm', detail: '' }, '0.3.0').title).toBe('Update not installed');
  });

  it('shows information as before, and nothing without a notice', () => {
    expect(noticeView({ kind: 'info', message: 'You have the latest version.', detail: '' })).toMatchObject({ title: 'Updates', retry: false, download: false });
    expect(noticeView(null)).toBeNull();
  });

  it('is what the dialog uses, and the dialog asks the main process to open the page', () => {
    const dialog = fs.readFileSync(new URL('./UpdateDialog.jsx', import.meta.url), 'utf8');
    expect(dialog).toContain("import { noticeView } from './update-notice.mjs';");
    expect(dialog).toContain('<Icon name={view?.icon ?? \'arrow\'} size={21} />');
    expect(dialog).toContain('onClick={updates.openDownloadPage}>Open download page</button>');
    expect(dialog).toContain('api()?.openDownloadPage?.()');
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toMatch(/^ {2}warning: </m);
  });
});
