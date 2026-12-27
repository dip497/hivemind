// Hivemind next to Herdr, row by row: [what, Hivemind, Herdr]. The comparison page shows every
// row and the home page a few of them, so a fact is corrected in one place. Herdr's side comes
// from its own pages; the comparison page lists them, with the versions and the date.
export const CHECKED = '2026-12-27';

export type Row = [what: string, hivemind: string, herdr: string];

export const rows: Row[] = [
  ['What it is', 'A desktop app with every agent on one canvas (Electron)', 'A native desktop app with spaces, tabs and panes. An older terminal app, Herdr TUI, runs separately'],
  ['Price and license', 'Free, MIT', 'Free, Apache-2.0'],
  ['Runs on', 'Linux x86_64, macOS (Apple Silicon), Windows x64 (not yet tested on real hardware)', 'Linux x86_64 and arm64, macOS (Apple Silicon), Windows x64'],
  ['Which agents', 'Any coding agent with a command line', 'Anything that runs in a terminal'],
  ['How it knows an agent needs you', 'The agent’s hooks, and its screen', 'The agent reports it (OSC 7501); one that doesn’t shows no status'],
  ['Working with other people', 'Invite people into a live workspace, each with one of four roles. People on other networks need a network server you run', 'Not described in the docs of its current release, 0.1.21'],
  ['Beside the terminals', 'Browser, code editor, search, git changes and history', 'File and git change panels, and mods'],
  ['What your agents can add', 'Views and widgets in a sandbox; tools with your access, off until you allow them', 'Layouts, themes and mods; mods run with your access'],
  ['After a reboot', 'Agents that can resume continue their conversation', 'In the desktop app, a program that supports terminal resume (OSC 7577) starts again; others get a fresh shell. The older terminal app resumes many agents’ conversations'],
  ['On your phone', 'A page in your phone’s browser; needs your own network server', 'iPhone, iPad and Android apps, over ssh'],
  ['Agents that run agents', 'hive ctl: start, read and message agents, run workflows, and let a lead approve a Claude or Kiro worker’s requests', 'hc: start, message and wait for agents; children report to their parent'],
  ['Other computers', 'Over ssh', 'Over ssh'],
  ['Account', 'None', 'None'],
  ['Usage data', 'No usage reports. It checks for updates and counts plugin installs, without an id', 'Usage reports on by default; you can turn them off'],
];

const onHome = ['Working with other people', 'Beside the terminals', 'What your agents can add', 'After a reboot', 'On your phone'];
export const homeRows = rows.filter(([what]) => onHome.includes(what));
