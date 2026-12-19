import test from "node:test";
import assert from "node:assert/strict";
import { createArgon2PasswordHasher } from "../src/argon2-password-hasher.mjs";

function fakeArgon2(overrides = {}) {
  const calls = { hash: [], verify: [], needsRehash: [] };
  const argon2 = {
    argon2id: 2,
    async hash(password, options) {
      calls.hash.push({ password, options });
      return "$argon2id$v=19$m=65536,t=3,p=4$test$salt";
    },
    async verify(hash, password) {
      calls.verify.push({ hash, password });
      return hash.endsWith("$test$salt") && password === "correct horse battery staple";
    },
    needsRehash(hash, options) {
      calls.needsRehash.push({ hash, options });
      return false;
    },
    ...overrides
  };
  return { argon2, calls };
}

test("Argon2 hasher requires the maintained Argon2id provider API", () => {
  assert.throws(() => createArgon2PasswordHasher(), /argon2 package module/);
  assert.throws(() => createArgon2PasswordHasher({ argon2: {
    hash() {}, verify() {}, needsRehash() {}, argon2id: undefined
  } }), /Argon2id/);
});

test("hashing uses explicit Argon2id parameters and PHC encoded output", async () => {
  const f = fakeArgon2();
  const hasher = createArgon2PasswordHasher({ argon2: f.argon2 });
  const hash = await hasher.hash("correct horse battery staple");
  assert.match(hash, /^\$argon2id\$/);
  assert.equal(f.calls.hash[0].options.type, f.argon2.argon2id);
  assert.equal(f.calls.hash[0].options.memoryCost, 65_536);
  assert.equal(f.calls.hash[0].options.timeCost, 3);
  assert.equal(f.calls.hash[0].options.parallelism, 4);
  assert.equal(f.calls.hash[0].options.hashLength, 32);
});

test("verification rejects malformed hashes and returns provider result", async () => {
  const f = fakeArgon2();
  const hasher = createArgon2PasswordHasher({ argon2: f.argon2 });
  assert.equal(await hasher.verify("not-an-argon2-hash", "correct horse battery staple"), false);
  assert.equal(await hasher.verify(
    "$argon2id$v=19$m=65536,t=3,p=4$test$salt",
    "correct horse battery staple"
  ), true);
  assert.equal(await hasher.verify(
    "$argon2id$v=19$m=65536,t=3,p=4$test$salt", "incorrect"
  ), false);
});

test("provider verification errors fail closed and malformed stored hashes need rehash", async () => {
  const f = fakeArgon2({ async verify() { throw new Error("invalid PHC string"); } });
  const hasher = createArgon2PasswordHasher({ argon2: f.argon2 });
  assert.equal(await hasher.verify("$argon2id$bad", "password"), false);
  assert.equal(hasher.needsRehash("not-a-hash"), true);
});

test("Argon2 work is bounded to configured concurrency", async () => {
  let active = 0;
  let maximum = 0;
  const f = fakeArgon2({
    async hash(password, options) {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return "$argon2id$v=19$m=65536,t=3,p=4$test$salt";
    }
  });
  const hasher = createArgon2PasswordHasher({
    argon2: f.argon2, maxConcurrent: 2, maxQueue: 8
  });
  await Promise.all(Array.from({ length: 8 }, (_, index) => hasher.hash("password-" + index)));
  assert.equal(maximum, 2);
});

test("Argon2 queue rejects excess work and verification fails closed when full", async () => {
  let release;
  let entered;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = fakeArgon2({
    async hash() {
      entered();
      await gate;
      return "$argon2id$v=19$m=65536,t=3,p=4$test$salt";
    },
    async verify() {
      entered();
      await gate;
      return true;
    }
  });
  const hasher = createArgon2PasswordHasher({
    argon2: f.argon2, maxConcurrent: 1, maxQueue: 1
  });
  const first = hasher.hash("first password");
  await enteredPromise;
  const second = hasher.hash("second password");
  await assert.rejects(hasher.hash("third password"), /work queue is full/);
  assert.equal(await hasher.verify("$argon2id$valid", "fourth password"), false);
  release();
  await Promise.all([first, second]);
});

test("password size and Argon2 policy bounds are enforced", async () => {
  const f = fakeArgon2();
  assert.throws(() => createArgon2PasswordHasher({
    argon2: f.argon2, policy: { memoryCost: 1024 }
  }), /memoryCost/);
  assert.throws(() => createArgon2PasswordHasher({
    argon2: f.argon2, policy: { timeCost: 99 }
  }), /timeCost/);
  const hasher = createArgon2PasswordHasher({ argon2: f.argon2 });
  await assert.rejects(hasher.hash(""), /non-empty/);
  await assert.rejects(hasher.hash("x".repeat(1025)), /1024-byte/);
});
