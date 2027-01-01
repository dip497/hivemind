/** Settings → Links and files: where what you click in a terminal opens. */
import type { OpenChoice } from "@hivemind/core/settings-schema";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { patchSettings, useSettings } from "./settings-store";

const ROWS: { key: "links" | "files"; label: string; about: string; choices: [OpenChoice, string][] }[] = [
  { key: "links", label: "Links", about: "Web addresses you click in a terminal.", choices: [["hivemind", "Browser tile"], ["default-app", "Default browser"]] },
  { key: "files", label: "Files", about: "Files you click in a terminal. Documents such as Excel and PDF always open in their own app. Scripts always open in the Code tile.", choices: [["hivemind", "In Hivemind"], ["default-app", "Default app"]] },
];

export function OpeningPrefs() {
  const { open } = useSettings();
  return (
    <div className="settings-stack">
      {ROWS.map(({ key, label, about, choices }) => (
        <div key={key} className="settings-row">
          <div>
            <label htmlFor={`open-${key}`}>{label}</label>
            <p>{about}</p>
          </div>
          <Select value={open[key]} onValueChange={(v) => patchSettings(`open.${key}`, v as OpenChoice)}>
            <SelectTrigger id={`open-${key}`} className="min-w-40"><SelectValue /></SelectTrigger>
            <SelectContent>{choices.map(([v, words]) => <SelectItem key={v} value={v}>{words}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      ))}
    </div>
  );
}
