const DEFAULT_POLICY = Object.freeze({
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 4,
  hashLength: 32
});

function validPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("password must be a non-empty string");
  }
  if (Buffer.byteLength(password, "utf8") > 1024) {
    throw new RangeError("password exceeds the 1024-byte limit");
  }
  return password;
}

function validPolicy(policy) {
  const value = { ...DEFAULT_POLICY, ...policy };
  if (!Number.isInteger(value.memoryCost) || value.memoryCost < 19_456 || value.memoryCost > 1_048_576) {
    throw new RangeError("memoryCost must be between 19456 and 1048576 KiB");
  }
  if (!Number.isInteger(value.timeCost) || value.timeCost < 2 || value.timeCost > 10) {
    throw new RangeError("timeCost must be between 2 and 10");
  }
  if (!Number.isInteger(value.parallelism) || value.parallelism < 1 || value.parallelism > 16) {
    throw new RangeError("parallelism must be between 1 and 16");
  }
  if (!Number.isInteger(value.hashLength) || value.hashLength < 16 || value.hashLength > 64) {
    throw new RangeError("hashLength must be between 16 and 64 bytes");
  }
  return Object.freeze(value);
}

/**
 * Adapter for the maintained node-argon2 package.
 * Pass the imported package module; no fallback to scrypt, bcrypt or plaintext
 * is permitted. Parameters are explicit and must be benchmarked on deployment.
 */
export function createArgon2PasswordHasher({ argon2, policy, maxConcurrent = 2, maxQueue = 32 } = {}) {
  if (!argon2 || typeof argon2.hash !== "function" ||
      typeof argon2.verify !== "function" ||
      typeof argon2.needsRehash !== "function" ||
      typeof argon2.argon2id !== "number") {
    throw new TypeError("A compatible argon2 package module with Argon2id is required");
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 32) {
    throw new RangeError("maxConcurrent must be between 1 and 32");
  }
  if (!Number.isInteger(maxQueue) || maxQueue < 0 || maxQueue > 1024) {
    throw new RangeError("maxQueue must be between 0 and 1024");
  }
  const parameters = validPolicy(policy);
  const options = Object.freeze({
    type: argon2.argon2id,
    memoryCost: parameters.memoryCost,
    timeCost: parameters.timeCost,
    parallelism: parameters.parallelism,
    hashLength: parameters.hashLength
  });

  let active = 0;
  const waiting = [];
  async function runLimited(operation) {
    if (active >= maxConcurrent) {
      if (waiting.length >= maxQueue) throw new Error("Argon2 work queue is full");
      await new Promise(resolve => waiting.push(resolve));
    } else {
      active += 1;
    }
    try {
      return await operation();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  }

  return Object.freeze({
    async hash(password) {
      const value = validPassword(password);
      const encoded = await runLimited(() => argon2.hash(value, options));
      if (typeof encoded !== "string" || !encoded.startsWith("$argon2id$") || encoded.length > 512) {
        throw new Error("Argon2 provider returned an invalid encoded hash");
      }
      return encoded;
    },

    async verify(encodedHash, password) {
      validPassword(password);
      if (typeof encodedHash !== "string" ||
          !encodedHash.startsWith("$argon2id$") || encodedHash.length > 512) return false;
      try {
        return await runLimited(() => argon2.verify(encodedHash, password)) === true;
      } catch {
        return false;
      }
    },

    needsRehash(encodedHash) {
      if (typeof encodedHash !== "string" ||
          !encodedHash.startsWith("$argon2id$") || encodedHash.length > 512) return true;
      try {
        return argon2.needsRehash(encodedHash, options) === true;
      } catch {
        return true;
      }
    },

    policy: parameters
  });
}
