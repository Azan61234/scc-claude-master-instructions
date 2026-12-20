function requiredText(value, name, max = 320) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    throw new TypeError(name + " is required");
  }
  return value.trim();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function safeHttpsUrl(value, name) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new TypeError(name + " must be an absolute URL"); }
  if (parsed.protocol !== "https:" &&
      !(parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
    throw new TypeError(name + " must use HTTPS");
  }
  return parsed.toString();
}

function expiryText(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("expiresAt must be a valid date");
  return date.toUTCString();
}

/**
 * Provider-neutral SCC transactional email templates. Inject a configured
 * SMTP/Nodemailer transport (or SCC mail gateway) through sendMail. No provider
 * credentials or sender address are embedded in this repository.
 */
export function createSccTransactionalMailer({
  transport,
  from,
  replyTo,
  productName = "Sapphire Consulting Corporation"
} = {}) {
  if (!transport || typeof transport.sendMail !== "function") {
    throw new TypeError("transport.sendMail is required");
  }
  const sender = requiredText(from, "from");
  const reply = replyTo === undefined ? undefined : requiredText(replyTo, "replyTo");
  const brand = requiredText(productName, "productName", 120);

  async function send({ to, subject, heading, intro, actionLabel, actionUrl, expiresAt, secondaryAction }) {
    const recipient = requiredText(to, "to");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new TypeError("to must be a valid email");
    const url = safeHttpsUrl(actionUrl, "actionUrl");
    const expiry = expiryText(expiresAt);
    const safeBrand = escapeHtml(brand);
    const safeHeading = escapeHtml(heading);
    const safeIntro = escapeHtml(intro);
    const safeLabel = escapeHtml(actionLabel);
    const safeUrl = escapeHtml(url);
    let secondaryHtml = "";
    let secondaryText = "";
    if (secondaryAction) {
      const secondaryUrl = safeHttpsUrl(secondaryAction.url, "secondaryAction.url");
      const secondaryLabel = requiredText(secondaryAction.label, "secondaryAction.label", 120);
      secondaryHtml = '<p><a href="' + escapeHtml(secondaryUrl) + '">' +
        escapeHtml(secondaryLabel) + "</a></p>";
      secondaryText = "\n" + secondaryLabel + ": " + secondaryUrl;
    }
    const text = [
      brand, heading, "", intro, "", actionLabel + ": " + url,
      secondaryText, "", "This secure link expires " + expiry + ".",
      "If you did not expect this message, you can ignore it."
    ].join("\n");
    const html = '<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033">' +
      '<main style="max-width:560px;margin:32px auto;padding:24px">' +
      '<p style="font-size:13px;color:#5b6472">' + safeBrand + "</p>" +
      "<h1>" + safeHeading + "</h1><p>" + safeIntro + "</p>" +
      '<p><a style="display:inline-block;padding:12px 18px;background:#172033;color:#fff;text-decoration:none;border-radius:6px" href="' +
      safeUrl + '">' + safeLabel + "</a></p>" + secondaryHtml +
      '<p style="font-size:13px;color:#5b6472">This secure link expires ' + escapeHtml(expiry) + ".</p>" +
      '<p style="font-size:12px;color:#5b6472">If you did not expect this message, you can ignore it.</p>' +
      "</main></body></html>";
    const message = {
      from: sender,
      to: recipient,
      subject,
      text,
      html,
      headers: { "X-Auto-Response-Suppress": "All" }
    };
    if (reply) message.replyTo = reply;
    return transport.sendMail(message);
  }

  return Object.freeze({
    async sendInvitation({ to, setupUrl, verificationUrl, expiresAt } = {}) {
      return send({
        to,
        subject: "Your SCC workspace invitation",
        heading: "You are invited to SCC",
        intro: verificationUrl
          ? "Your SCC account has been created. Set your password and verify your email to activate access."
          : "Your SCC account is ready. Set your password to finish activating access.",
        actionLabel: "Set your password",
        actionUrl: setupUrl,
        secondaryAction: verificationUrl ? { label: "Verify your email", url: verificationUrl } : undefined,
        expiresAt
      });
    },

    async sendEmailVerification({ to, verificationUrl, expiresAt } = {}) {
      return send({
        to,
        subject: "Verify your SCC email address",
        heading: "Verify your email",
        intro: "Confirm that this email address belongs to you.",
        actionLabel: "Verify email",
        actionUrl: verificationUrl,
        expiresAt
      });
    },

    async sendPasswordReset({ to, resetUrl, expiresAt } = {}) {
      return send({
        to,
        subject: "Reset your SCC password",
        heading: "Reset your password",
        intro: "A password reset was requested for your SCC account. If you did not request this, ignore this message.",
        actionLabel: "Reset password",
        actionUrl: resetUrl,
        expiresAt
      });
    }
  });
}
