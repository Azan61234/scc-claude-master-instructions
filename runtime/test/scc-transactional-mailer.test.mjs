import test from "node:test";
import assert from "node:assert/strict";
import { createSccTransactionalMailer } from "../src/scc-transactional-mailer.mjs";

function fixture(overrides = {}) {
  const messages = [];
  const transport = {
    async sendMail(message) {
      messages.push(message);
      return { messageId: "scc-message-1", accepted: [message.to] };
    }
  };
  const mailer = createSccTransactionalMailer({
    transport, from: "SCC Security <no-reply@sapphire-cc.com>",
    replyTo: "support@sapphire-cc.com",
    productName: "SCC & Security",
    ...overrides
  });
  return { mailer, messages, transport };
}

const expiry = new Date("2027-01-01T00:00:00.000Z");

test("invitation email includes separate setup and verification links", async () => {
  const f = fixture();
  const result = await f.mailer.sendInvitation({
    to: "user@example.test",
    setupUrl: "https://sapphire-cc.com/auth/setup-password?token=opaque-setup",
    verificationUrl: "https://sapphire-cc.com/auth/verify-email?token=opaque-verify",
    expiresAt: expiry
  });
  assert.equal(result.messageId, "scc-message-1");
  assert.equal(f.messages.length, 1);
  const message = f.messages[0];
  assert.equal(message.subject, "Your SCC workspace invitation");
  assert.match(message.text, /Set your password/);
  assert.match(message.text, /Verify your email/);
  assert.match(message.html, /opaque-setup/);
  assert.match(message.html, /opaque-verify/);
  assert.match(message.html, /SCC &amp; Security/);
  assert.equal(message.replyTo, "support@sapphire-cc.com");
  assert.equal(message.headers["X-Auto-Response-Suppress"], "All");
});


test("invitation email omits the verification action for an already verified address", async () => {
  const f = fixture();
  await f.mailer.sendInvitation({
    to: "user@example.test",
    setupUrl: "https://sapphire-cc.com/auth/setup-password?token=opaque-setup",
    expiresAt: expiry
  });
  assert.match(f.messages[0].text, /Set your password to finish activating access/);
  assert.doesNotMatch(f.messages[0].text, /Verify your email/);
  assert.doesNotMatch(f.messages[0].html, /Verify your email/);
});

test("verification and password reset emails use HTTPS action links and expiry", async () => {
  const f = fixture();
  await f.mailer.sendEmailVerification({
    to: "user@example.test",
    verificationUrl: "https://sapphire-cc.com/auth/verify-email?token=verify",
    expiresAt: expiry
  });
  await f.mailer.sendPasswordReset({
    to: "user@example.test",
    resetUrl: "https://sapphire-cc.com/auth/reset-password?token=reset",
    expiresAt: expiry
  });
  assert.equal(f.messages.length, 2);
  assert.equal(f.messages[0].subject, "Verify your SCC email address");
  assert.equal(f.messages[1].subject, "Reset your SCC password");
  assert.match(f.messages[1].text, /expires Fri, 01 Jan 2027/);
});

test("mailer escapes HTML and rejects unsafe URLs or invalid recipients", async () => {
  const f = fixture({ productName: "<img src=x onerror=alert(1)>" });
  await f.mailer.sendEmailVerification({
    to: "user@example.test",
    verificationUrl: "https://sapphire-cc.com/verify?token=abc&next=home",
    expiresAt: expiry
  });
  assert.match(f.messages[0].html, /&lt;img src=x onerror=alert[(]1[)]&gt;/);
  assert.match(f.messages[0].html, /token=abc&amp;next=home/);
  await assert.rejects(f.mailer.sendPasswordReset({
    to: "not-an-email", resetUrl: "https://sapphire-cc.com/reset", expiresAt: expiry
  }), /valid email/);
  await assert.rejects(f.mailer.sendPasswordReset({
    to: "user@example.test", resetUrl: "http://evil.example/reset", expiresAt: expiry
  }), /HTTPS/);
  await assert.rejects(f.mailer.sendPasswordReset({
    to: "user@example.test", resetUrl: "https://sapphire-cc.com/reset", expiresAt: "invalid"
  }), /valid date/);
});

test("mailer requires a configured transport and sender; transport errors propagate", async () => {
  assert.throws(() => createSccTransactionalMailer(), /transport.sendMail/);
  assert.throws(() => createSccTransactionalMailer({
    transport: { sendMail() {} }
  }), /from/);
  const transport = { async sendMail() { throw new Error("SMTP unavailable"); } };
  const mailer = createSccTransactionalMailer({ transport, from: "no-reply@sapphire-cc.com" });
  await assert.rejects(mailer.sendPasswordReset({
    to: "user@example.test", resetUrl: "https://sapphire-cc.com/reset", expiresAt: expiry
  }), /SMTP unavailable/);
});
