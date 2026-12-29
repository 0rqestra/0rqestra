import React from 'react';
import { missingLine, otherRuns, selectable } from './missing-files.mjs';

// Shown instead of writing: the chosen files need others that the folder would still lack. Nothing has been applied yet.
// onSelect(paths) selects the ones in this review; onRun(runId) opens the run that holds one; onApply goes on without them.
export function MissingFiles({ missing, runId = null, busy, onSelect, onRun, onApply }) {
  const here = selectable(missing);
  const [other] = onRun ? otherRuns(missing, runId) : [];
  return (
    <div className="review-access" role="alert">
      <div>
        <strong>Nothing was applied yet. Some files are missing in your folder, so the project may not work.</strong>
        <ul className="cap-list">{missing.map((m) => <li key={m.path}><span>{missingLine(m, runId)}</span></li>)}</ul>
        <div className="setup-actions">
          {here.length > 0 && <button type="button" className="button primary-button" disabled={busy} onClick={() => onSelect(here)}>Select {here.length === 1 ? here[0] : `these ${here.length} files`} too</button>}
          {other && <button type="button" className="button" disabled={busy} onClick={() => onRun(other)}>Review the earlier run</button>}
          <button type="button" className="button" disabled={busy} onClick={() => onApply(missing.map((m) => m.path))}>Apply anyway</button>
        </div>
      </div>
    </div>
  );
}
