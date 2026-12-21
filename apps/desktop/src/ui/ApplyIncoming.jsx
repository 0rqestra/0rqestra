import React, { useEffect, useRef, useState } from 'react';
import { CHOICE_HELP, CHOICE_TEXT, STATE_TEXT, choicesToSend, diffLabel, initialPicks, summaryLines, visibleLines, writeCount } from './apply-ui.mjs';

const clean = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

// "Bring into my folder": what teammates shared in one area, file by file, with the difference. Nothing is written until the person clicks the button at the
// bottom, and only the files they picked. A file they changed too is a conflict: Keep mine is chosen for it, and nothing happens unless they choose otherwise.
// A person presses every button here; there is no other way to apply.
export function ApplyIncoming({ project, area, onClose, notify }) {
  const [preview, setPreview] = useState(null);
  const [picks, setPicks] = useState({});
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    let live = true;
    window.orqestra.teams.applyPreview(project.id, area.key, area.shareId)
      .then((p) => { if (live) { setPreview(p); setPicks(initialPicks(p.files)); setBusy(false); } })
      .catch((error) => { if (live) { notify?.(clean(error)); onClose(); } });
    return () => { live = false; };
  }, [project.id, area.key]);
  useEffect(() => { box.current?.focus(); }, [preview, result]);
  const files = preview?.files || [];
  const act = files.filter((f) => f.state !== 'same');
  const apply = async () => {
    setBusy(true);
    try {
      setResult(await window.orqestra.teams.applyRun(preview.id, choicesToSend(files, picks)));
    } catch (error) {
      notify?.(clean(error));
    } finally {
      setBusy(false);
    }
  };
  const pick = (path, choice) => setPicks((p) => ({ ...p, [path]: choice }));
  return (
    <div className="apply-backdrop">
      <div className="apply-dialog" role="dialog" aria-modal="true" aria-label={`Bring ${area.name} into my folder`} tabIndex={-1} ref={box} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <h3>Bring “{area.name}” into my folder</h3>
        {result ? (
          <>
            {summaryLines(result).map((line) => <p key={line}>{line}</p>)}
            <button className="secondary-button" onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            <p className="team-muted">This is what is in the live copy for this area. Nothing is written until you click the button below, and only the files you pick.</p>
            {busy && !preview && <p role="status">Looking at the live copy…</p>}
            {preview && !act.length && <p role="status">Your folder already has everything in this area.</p>}
            <ul className="apply-files">
              {act.map((f) => (
                <li key={f.path} className={`apply-file is-${f.state}`}>
                  <div className="area-head">
                    {(f.state === 'new' || f.state === 'changed') && <label><input type="checkbox" checked={picks[f.path] === 'theirs'} onChange={(e) => pick(f.path, e.target.checked ? 'theirs' : null)}/> {f.path}</label>}
                    {f.state !== 'new' && f.state !== 'changed' && <span className="area-name">{f.path}</span>}
                    <span className="area-status">{STATE_TEXT[f.state]}{diffLabel(f) ? ` · ${diffLabel(f)}` : ''}</span>
                    {f.diff && <button className="secondary-button" aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? null : f.path)}>Difference</button>}
                  </div>
                  {f.why && <div className="area-purpose">{f.why}</div>}
                  {f.state === 'conflict' && (
                    <fieldset className="apply-choices">
                      <legend>What should happen to your file?</legend>
                      {['mine', 'theirs', 'both'].map((c) => <label key={c}><input type="radio" name={`c-${f.path}`} checked={picks[f.path] === c} onChange={() => pick(f.path, c)}/> <strong>{CHOICE_TEXT[c]}</strong> <small>{CHOICE_HELP[c]}</small></label>)}
                    </fieldset>
                  )}
                  {open === f.path && f.diff && (
                    <pre className="apply-diff" aria-label={`Difference for ${f.path}`}>
                      {f.diff.binary ? 'A binary file: the difference is not shown.' : visibleLines(f.diff).map((l, i) => <div key={i} className={`line-${l.kind}`}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : '  '}{l.text}</div>)}
                      {f.diff.cut && <div>… more lines not shown</div>}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
            <div className="area-actions">
              <button className="secondary-button" disabled={busy || !preview || !Object.keys(choicesToSend(files, picks)).length} onClick={apply}>{writeCount(files, picks) ? `Bring ${writeCount(files, picks)} ${writeCount(files, picks) === 1 ? 'file' : 'files'} into my folder` : 'Keep everything as it is'}</button>
              <button className="secondary-button" onClick={onClose}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
