const OTP_OPTIONS = Object.freeze({
  algorithm: "sha1",
  digits: 6,
  period: 30
});

/**
 * Adapter for otplib 13.x with the Node crypto plugin.
 * TOTP/HOTP algorithms are delegated to the maintained library; this module
 * only fixes interoperable authenticator settings and normalizes its result.
 */
export function createTotpProvider({ totp, crypto } = {}) {
  if (!totp || typeof totp.generateSecret !== "function" ||
      typeof totp.generate !== "function" ||
      typeof totp.verify !== "function" ||
      typeof totp.generateURI !== "function") {
    throw new TypeError("A compatible otplib module is required");
  }
  if (!crypto || typeof crypto.hmac !== "function") {
    throw new TypeError("The otplib Node crypto plugin is required");
  }

  return Object.freeze({
    generateSecret() {
      const secret = totp.generateSecret({ crypto });
      if (typeof secret !== "string" || secret.length < 26 || secret.length > 128 ||
          !/^[A-Z2-7]+=*$/i.test(secret)) {
        throw new Error("otplib returned an invalid Base32 TOTP secret");
      }
      return secret.toUpperCase().replace(/=+$/, "");
    },

    async generateCode({ secret, epoch } = {}) {
      const options = {
        secret, crypto, ...OTP_OPTIONS,
        ...(epoch === undefined ? {} : { epoch })
      };
      const token = await totp.generate(options);
      if (typeof token !== "string" || !/^\d{6}$/.test(token)) {
        throw new Error("otplib returned an invalid TOTP code");
      }
      return token;
    },

    async verifyCode({ secret, token, afterTimeStep, epoch } = {}) {
      if (typeof token !== "string" || !/^\d{6}$/.test(token)) return { valid: false };
      if (afterTimeStep !== undefined &&
          (!Number.isSafeInteger(afterTimeStep) || afterTimeStep < 0)) {
        throw new TypeError("afterTimeStep must be a non-negative safe integer");
      }
      const result = await totp.verify({
        secret, token, crypto, ...OTP_OPTIONS,
        epochTolerance: [30, 0],
        ...(afterTimeStep === undefined ? {} : { afterTimeStep }),
        ...(epoch === undefined ? {} : { epoch })
      });
      if (!result || result.valid !== true) return { valid: false };
      if (!Number.isSafeInteger(result.timeStep) || result.timeStep < 0) {
        throw new Error("otplib returned a successful result without a valid timeStep");
      }
      return Object.freeze({
        valid: true,
        timeStep: result.timeStep,
        epoch: result.epoch,
        delta: result.delta
      });
    },

    generateUri({ issuer, label, secret } = {}) {
      if (typeof issuer !== "string" || !issuer.trim() || issuer.length > 128) {
        throw new TypeError("issuer is required");
      }
      if (typeof label !== "string" || !label.trim() || label.length > 320) {
        throw new TypeError("label is required");
      }
      if (typeof secret !== "string" || !/^[A-Z2-7]+=*$/i.test(secret)) {
        throw new TypeError("secret must be Base32");
      }
      const uri = totp.generateURI({
        issuer: issuer.trim(),
        label: label.trim(),
        secret,
        ...OTP_OPTIONS
      });
      if (typeof uri !== "string" || !uri.startsWith("otpauth://totp/")) {
        throw new Error("otplib returned an invalid TOTP URI");
      }
      return uri;
    }
  });
}
