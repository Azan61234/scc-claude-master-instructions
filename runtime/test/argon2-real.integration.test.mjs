import test from "node:test";
import assert from "node:assert/strict";
import { createArgon2PasswordHasher } from "../src/argon2-password-hasher.mjs";

let argon2 = null;
try {
  const imported = await import("argon2");
  argon2 = imported.default ?? imported;
} catch {
  // Local unit-only runs may omit the optional native peer. CI installs it.
}

test("real node-argon2 provider hashes and verifies passwords with Argon2id", {
  skip: !argon2 && "Install optional argon2@0.45.3 peer to run the native Argon2 integration check"
}, async () => {
  const hasher = createArgon2PasswordHasher({ argon2 });
  const password = "SCC integration password 2026!";
  const encoded = await hasher.hash(password);
  assert.match(encoded, /^\$argon2id\$v=19\$/);
  assert.equal(await hasher.verify(encoded, password), true);
  assert.equal(await hasher.verify(encoded, "incorrect password"), false);
  assert.equal(hasher.needsRehash(encoded), false);
});
