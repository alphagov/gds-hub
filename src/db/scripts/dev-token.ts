import { resolve } from "node:path";
import {
  ensureLocalKeys,
  LOCAL_AUDIENCE,
  localEnvSettings,
  localToken,
} from "../../editing/local-tokens.js";

// npm run dev:token -- <email> ["Name"]
// Prints a token to paste into the browser as the HUB_SESSION cookie, for trying
// EDIT_MODE=jwt locally. The first run makes a key pair in .local-keys/. The
// settings to add to .env are printed every time. Output goes to stdout because it is the
// script's result, not a log.

const KEYS_DIR = resolve(".local-keys");

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (process.env.NODE_ENV === "production") {
  fail("dev:token only runs on a developer's machine, never with NODE_ENV=production.");
}

const [email, name] = process.argv.slice(2);
if (email === undefined || email.trim() === "") {
  fail('Usage: npm run dev:token -- <email> ["Name"]');
}

const audience = process.env.EDIT_JWT_AUDIENCE ?? LOCAL_AUDIENCE;
const keys = ensureLocalKeys(KEYS_DIR);
process.stderr.write(
  `${keys.created ? `Made a key pair in ${KEYS_DIR}. ` : ""}The app needs these lines in .env (restart it after changing them):\n\n${localEnvSettings(keys.privateKey, audience).join("\n")}\n\n`,
);
process.stderr.write("Set this as the HUB_SESSION cookie for the Hub's address:\n");
process.stdout.write(`${localToken(keys.privateKey, { email, name, audience })}\n`);
