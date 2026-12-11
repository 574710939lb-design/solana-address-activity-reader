import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Minimal dependency-free .env loader (Node >= 20).
// Values already set in the process environment always win, including
// values set to an empty string. A missing .env file is not an error.
export function parseEnv(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(" #");
      if (hash !== -1) value = value.slice(0, hash).trim();
    }
    out[m[1]] = value;
  }
  return out;
}

export function loadEnvFile(file = path.resolve(process.cwd(), ".env"), env = process.env) {
  if (!existsSync(file)) return { loaded: false, keys: [] };
  const parsed = parseEnv(readFileSync(file, "utf8"));
  const keys = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (!(key in env)) {
      env[key] = value;
      keys.push(key);
    }
  }
  return { loaded: true, keys };
}
