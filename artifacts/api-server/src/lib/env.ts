import fs from "node:fs";
import path from "node:path";

/**
 * Load key=value pairs from .env files into process.env without overriding
 * variables that are already defined in the environment.
 */
function parseAndApplyEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim().replace(/^export\s+/, "");
    if (!key || process.env[key] !== undefined) continue;

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

const candidates = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(import.meta.dirname, "../../../.env"),
  path.resolve(import.meta.dirname, "../../.env"),
  path.resolve(import.meta.dirname, "../../../../.env"),
];

for (const candidate of new Set(candidates)) {
  parseAndApplyEnvFile(candidate);
}
