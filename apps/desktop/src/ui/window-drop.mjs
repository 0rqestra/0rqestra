// Files dropped anywhere in the window, like Claude: while the message box is shown they go to it, wherever they land.
// Elsewhere the drop is refused, so a browser never opens the file in a new tab or in place of the app.
// A part of the window with its own drop (marked data-drop-zone, like a project's Files drawer) keeps it.

export function hasFiles(e) {
  const types = e?.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

// target: the window. accepts(): whether a drop goes to the message box now. onFiles(files): the dropped files.
// onActive(on): show or hide the drop hint. Returns a function that removes the listeners.
export function watchWindowDrop(target, { accepts, onFiles, onActive }) {
  let depth = 0;
  let active = false;
  const show = (on) => { if (on !== active) { active = on; onActive(on); } };
  const ownZone = (e) => Boolean(e.target?.closest?.('[data-drop-zone]'));
  // Counted in the capture phase, so the hint goes when the drag leaves the window, whatever stops the events inside.
  const enter = (e) => { if (hasFiles(e)) depth++; };
  const leave = (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; show(false); } };
  // Every move decides the hint, before a part with its own drop takes the event.
  const hint = (e) => { if (hasFiles(e)) show(!ownZone(e) && accepts()); };
  // Reached only when nothing in the window took the drag: the window takes it, or refuses it.
  const over = (e) => {
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = accepts() ? 'copy' : 'none';
  };
  const done = (e) => { if (hasFiles(e)) { depth = 0; show(false); } };
  const drop = (e) => {
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length && accepts()) onFiles(files);
  };
  const listeners = [['dragenter', enter, true], ['dragleave', leave, true], ['dragover', hint, true], ['dragover', over, false], ['drop', done, true], ['drop', drop, false]];
  for (const [type, listener, capture] of listeners) target.addEventListener(type, listener, capture);
  return () => { for (const [type, listener, capture] of listeners) target.removeEventListener(type, listener, capture); };
}
