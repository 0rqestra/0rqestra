import { workGoingOn, workText } from "../../desktop/src/main/quit-guard";

// Closing or reloading the tab stops a team or a reply that runs in this tab where it is (a cloud run goes on), so the
// browser asks first, as the desktop app does before it quits (quit-guard.ts). The browser words the question itself.
// The app's own reloads, after another account signs in or another tab takes over, set `__orqestraLeaving` first and
// are not asked about: saving is already off then, and staying would leave a page that no longer saves.
interface LeavingEvent { preventDefault(): void; returnValue: unknown }
export interface LeavingPage {
  __orqestraLeaving?: boolean;
  addEventListener(type: "beforeunload", listener: (event: LeavingEvent) => void): void;
}

export function guardLeaving(page: LeavingPage, work: () => string | null = () => workText(workGoingOn())): void {
  page.addEventListener("beforeunload", (event) => {
    if (page.__orqestraLeaving || !work()) return;
    event.preventDefault();
    // Some browsers ask only when returnValue is set.
    event.returnValue = "";
  });
}
