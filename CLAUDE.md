@AGENTS.md

## Claude Code

- At the start of every session, follow `AGENTS.md` (imported above), and do its **Start of session** steps
  in "Branches and integration" before you change a file. End the session with its report. The
  `SessionStart` hook (`.claude/hooks/session-start.mjs`) reminds you of this.
- `.claude/settings.json` is shared by everyone: put personal settings in `.claude/settings.local.json`
  (gitignored), not there.
- When you stop with changed code, a Stop hook (`.claude/hooks/stop-check.mjs`) runs `npm run check` and
  sends you the failures once. Fix them, or say in your summary why they remain. Set `ORQESTRA_STOP_CHECK=0`
  to turn it off for a session.
