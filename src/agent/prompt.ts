import { readFileSync } from "node:fs";

/** The wording lives in prompt.md. A coding agent may edit that file, so it must stay plain text that cannot run code. */
export const SYSTEM = readFileSync(new URL("./prompt.md", import.meta.url), "utf8").trimEnd();

export const userTurn = (text?: string) =>
  text === undefined ? "Process the attached invoice." : `Process this invoice.\n\n<document>\n${text}\n</document>`;
