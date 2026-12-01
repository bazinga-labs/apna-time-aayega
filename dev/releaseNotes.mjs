/**
 * Draft release_notes.txt from a bundle of pull requests.
 *
 * The bundle directory is written by create_release.sh:
 *   since    previous git tag, or empty
 *   order    comma-separated pull request numbers
 *   <n>.json gh pr view --json number,title,body,url,files,commits
 *   <n>.diff gh pr diff
 *
 * Prints the notes on stdout. Calls Grok through the Cursor API (@cursor/sdk,
 * local agent, no tools). CURSOR_API_KEY is required (https://cursor.com/dashboard/api).
 * CURSOR_MODEL defaults to grok-4.7.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIFF_CAP = 80_000;

const loopback = ["localhost", "127.0.0.1"];
for (const name of ["NO_PROXY", "no_proxy"]) {
  const have = (process.env[name] || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const host of loopback) {
    if (!have.includes(host)) have.push(host);
  }
  process.env[name] = have.join(",");
}

const bundle = process.argv[2];
if (!bundle) {
  console.error("usage: releaseNotes.mjs <bundle-dir>");
  process.exit(1);
}

function read(name) {
  return readFileSync(join(bundle, name), "utf8");
}

function clip(text) {
  if (text.length <= DIFF_CAP) return text;
  return `${text.slice(0, DIFF_CAP)}\n\n[diff truncated]\n`;
}

function notesPrompt() {
  const since = read("since").trim();
  const order = read("order")
    .trim()
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const heading = since ? `Changes since ${since}` : "Changes";

  const sections = order.map((n) => {
    const meta = JSON.parse(read(`${n}.json`));
    const files = (meta.files || []).map((file) => file.path).join("\n");
    const commits = (meta.commits || [])
      .map((commit) => commit.messageHeadline || commit.message || "")
      .filter(Boolean)
      .join("\n");
    return [
      `Pull request #${meta.number}: ${meta.title}`,
      meta.url || "",
      "",
      "Description:",
      (meta.body || "").trim() || "(no description)",
      "",
      "Commits:",
      commits || "(none)",
      "",
      "Files:",
      files || "(none)",
      "",
      "Diff:",
      clip(read(`${n}.diff`)).trim() || "(empty)",
    ].join("\n");
  });

  return `You write the release notes for Apna Time Aayega, a Chrome extension.

Reply with the notes only. No preamble, no closing line, and no markdown code fence.

The first line is exactly:
${heading}

Then these sections, in this order. Leave out a section that would have no bullets:
New
Improved
Removed
Privacy
Developer tooling (not part of the extension)

Each section title is on its own line. Each item is one bullet that starts with "- ".
Plain text. No # headings, no bold, and no links.

Write for someone who uses the extension. Short sentences. Say what they can do now, what changed, and what was removed. Do not mention pull request numbers, commits, file names, or code.

The Developer tooling section is for tests, scripts, and local setup only. The extension hides that section, so when you include it the title must be exactly "Developer tooling (not part of the extension)".

Privacy: include it only when this release changes what is sent and to whom. Name the button or check, what leaves the browser, and where it goes.

Skip a pull request that only bumps the version, publishes the store listing, or updates these notes. Do not invent features that are not in the pull requests below.

${sections.join("\n\n-----\n\n")}
`;
}

function unwrap(text) {
  let notes = text.replace(/^\uFEFF/, "").trim();
  const fenced = notes.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fenced) notes = fenced[1].trim();
  return notes;
}

const apiKey = (process.env.CURSOR_API_KEY || "").trim();
if (!apiKey) {
  console.error("CURSOR_API_KEY is not set");
  process.exit(1);
}
const modelId = (process.env.CURSOR_MODEL || "grok-4.7").trim();

const { Agent, CursorAgentError } = await import("@cursor/sdk");
const cwd = mkdtempSync(join(tmpdir(), "apna-release-notes-"));

try {
  const result = await Agent.prompt(notesPrompt(), {
    apiKey,
    model: { id: modelId },
    tools: [],
    local: { cwd },
  });
  const notes = unwrap(result.result || "");
  if (result.status !== "finished" || !notes) {
    const detail = result.error?.message || result.status;
    console.error(`Grok did not return release notes (${detail})`);
    process.exit(2);
  }
  process.stdout.write(`${notes}\n`);
} catch (err) {
  if (err instanceof CursorAgentError) {
    console.error(`Cursor API failed: ${err.message}`);
  } else {
    console.error(err instanceof Error ? err.message : String(err));
  }
  process.exit(1);
}
