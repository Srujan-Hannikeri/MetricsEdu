const nodemailer = require('nodemailer');
const { isTestingModeEnabled } = require('./testingModeService');

let transporter = null;
const escapeHtml = value => String(value || '').replace(/[&<>"']/g, character => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[character]));

// Initialize or get Nodemailer Transporter
const getTransporter = async () => {
  if (transporter) return transporter;

  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST?.trim() || !SMTP_USER?.trim() || !SMTP_PASS) {
    throw new Error('Email delivery is not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS.');
  }

  const port = Number(process.env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be a valid port number.');
  }

  transporter = nodemailer.createTransport({
    host: SMTP_HOST.trim(),
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: {
      user: SMTP_USER.trim(),
      pass: SMTP_PASS
    }
  });

  return transporter;
};

/**
 * Generate standard MetricsEdu Branded HTML Email Template
 */
const generateBrandedTemplate = ({ recipientName, title, contentHtml }) => {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #040d1a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #040d1a; padding: 40px 10px;">
      <tr>
        <td align="center">
          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 600px; background-color: #071b34; border: 1px solid #133966; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.5);">
            <!-- Header with Brand & Logo -->
            <tr>
              <td align="center" style="padding: 35px 20px 25px 20px; background: linear-gradient(135deg, #071b34 0%, #0d2847 100%); border-bottom: 2px solid #00a896;">
                <div style="display: inline-block; margin-bottom: 12px;">
                  <div style="font-size: 32px; font-weight: 800; letter-spacing: -0.5px; color: #ffffff;">
                    <span style="color: #38bdf8;">Metrics</span><span style="color: #00a896;">Edu</span>
                  </div>
                </div>
                <div style="font-size: 13px; font-weight: 500; letter-spacing: 0.5px; color: #94a3b8; text-transform: uppercase;">
                  One Connected Platform. One Smart Classroom.
                </div>
              </td>
            </tr>

            <!-- Body Content -->
            <tr>
              <td style="padding: 35px 30px 30px 30px;">
                <p style="margin: 0 0 16px 0; font-size: 16px; color: #cbd5e1;">
                  Hello ${escapeHtml(recipientName || 'Valued User')},
                </p>
                ${contentHtml}
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="padding: 24px 30px; background-color: #030a14; border-top: 1px solid #133966; text-align: center;">
                <p style="margin: 0 0 6px 0; font-size: 12px; color: #64748b;">
                  This is an automated security notification from MetricsEdu.
                </p>
                <p style="margin: 0; font-size: 12px; color: #475569;">
                  &copy; ${new Date().getFullYear()} MetricsEdu Inc. All rights reserved. &bull; Belagavi, Karnataka
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>
  `;
};

/**
 * Send Password Reset OTP Email
 */
exports.sendPasswordResetOTP = async ({ toEmail, recipientName, otp, isParent = false, studentName = '', purpose = 'password-reset' }) => {
  if (['registration', 'profile-photo'].includes(purpose) && await isTestingModeEnabled()) {
    return { success: true, skipped: true };
  }

  const client = await getTransporter();

  const isProfilePhotoChange = purpose === 'profile-photo';
  const isRegistration = purpose === 'registration';
  const isDeveloperAdminVerification = purpose === 'developer-admin';
  const isAdminIdentity = purpose === 'admin-identity';
  const title = isProfilePhotoChange
    ? 'MetricsEdu - Profile Photo Verification Code'
    : isRegistration
      ? 'MetricsEdu - Email Verification Code'
      : isDeveloperAdminVerification
        ? 'MetricsEdu - Admin Email Verification Code'
        : isAdminIdentity ? 'MetricsEdu - Account Change Verification Code' : 'MetricsEdu - Password Reset Verification Code';
  const validityMinutes = isProfilePhotoChange || isRegistration || isDeveloperAdminVerification || isAdminIdentity ? 10 : 15;
  const contentHtml = `
      <p style="margin: 0 0 20px 0; font-size: 15px; line-height: 1.6; color: #cbd5e1;">
        ${isProfilePhotoChange
          ? 'Use the verification code below to confirm your email before changing your MetricsEdu profile photo:'
          : isRegistration
            ? `Use the verification code below to verify your email address and continue your ${recipientName} registration:`
            : isDeveloperAdminVerification
              ? 'Use this verification code to confirm the administrator email address before the institution account is created:'
          : isAdminIdentity
            ? 'Use this code to verify an administrator-requested change to your MetricsEdu account name or email address.'
          : isParent
          ? `You are receiving this verification code on behalf of student <strong style="color: #38bdf8;">${escapeHtml(studentName)}</strong> to reset the MetricsEdu account password.`
          : `We received a request to reset your MetricsEdu account password. Use the verification code below to complete the process:`}
      </p>

      <div style="margin: 30px 0; text-align: center;">
        <div style="display: inline-block; padding: 18px 36px; background-color: #040d1a; border: 2px solid #00a896; border-radius: 12px; box-shadow: 0 0 20px rgba(0, 168, 150, 0.25);">
          <span style="font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #38bdf8;">
            ${otp}
          </span>
        </div>
      </div>

      <p style="margin: 0 0 10px 0; font-size: 14px; color: #94a3b8; text-align: center;">
        This code is valid for <strong>${validityMinutes} minutes</strong>.
      </p>

      <div style="margin-top: 25px; padding: 14px 18px; background-color: rgba(239, 68, 68, 0.1); border-left: 4px solid #ef4444; border-radius: 6px;">
        <p style="margin: 0; font-size: 13px; color: #fca5a5; line-height: 1.5;">
          <strong>Security Notice:</strong> Never share this OTP with anyone. MetricsEdu support staff will never ask for your password or verification codes. If you did not initiate this request, you can safely ignore this email.
        </p>
      </div>
  `;

  const html = generateBrandedTemplate({ recipientName, title, contentHtml });

  const mailOptions = {
    from: `"MetricsEdu Smart Classroom" <${process.env.SMTP_FROM?.trim() || 'metricsedu2@gmail.com'}>`,
    to: toEmail,
    subject: `[${otp}] Your MetricsEdu ${isAdminIdentity ? 'Account Change' : isProfilePhotoChange ? 'Profile Photo' : isRegistration || isDeveloperAdminVerification ? 'Email' : 'Password Reset'} Verification Code`,
    html
  };

  const info = await client.sendMail(mailOptions);
  const mailPurpose = isProfilePhotoChange ? 'Profile photo OTP' : isRegistration ? 'Registration OTP' : isDeveloperAdminVerification ? 'Developer admin email OTP' : 'Password reset email';
  console.log(`[EmailService] ${mailPurpose} accepted by SMTP. Message ID: ${info.messageId}`);
  return { success: true, messageId: info.messageId };
};

exports.sendAdminInvitationEmail = async ({ toEmail, recipientName, institutionName, adminId, adminPassword, invitationCode }) => {
  const client = await getTransporter();
  const title = 'Welcome to MetricsEdu - Administrator Account';
  const contentHtml = `
    <p style="margin: 0 0 18px; font-size: 15px; line-height: 1.6; color: #cbd5e1;">
      Your administrator account for <strong style="color: #38bdf8;">${escapeHtml(institutionName)}</strong> is ready.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background: #040d1a; border: 1px solid #133966; border-radius: 10px; color: #e2e8f0; font-size: 14px;">
      <tr><td style="padding: 12px 14px; color: #94a3b8;">Admin ID</td><td style="padding: 12px 14px; font-family: monospace; font-weight: 700; color: #38bdf8;">${escapeHtml(adminId)}</td></tr>
      <tr><td style="padding: 12px 14px; color: #94a3b8;">Initial password</td><td style="padding: 12px 14px; font-family: monospace; font-weight: 700;">${escapeHtml(adminPassword)}</td></tr>
      <tr><td style="padding: 12px 14px; color: #94a3b8;">Invitation code</td><td style="padding: 12px 14px; font-family: monospace; font-weight: 700;">${escapeHtml(invitationCode)}</td></tr>
    </table>
    <p style="margin: 18px 0 0; font-size: 13px; line-height: 1.6; color: #fbbf24;">For security, sign in with the initial password and change it as soon as possible. Keep the invitation code private; it is used when registering accounts for your institution.</p>`;
  const info = await client.sendMail({
    from: `"MetricsEdu Smart Classroom" <${process.env.SMTP_FROM?.trim() || 'metricsedu2@gmail.com'}>`,
    to: toEmail,
    subject: `Welcome to MetricsEdu - ${institutionName} administrator access`,
    html: generateBrandedTemplate({ recipientName, title, contentHtml })
  });
  console.log(`[EmailService] Admin invitation email accepted by SMTP. Message ID: ${info.messageId}`);
  return { success: true, messageId: info.messageId };
};

exports.sendWelcomeEmail = async ({ toEmail, recipientName, role }) => {
  if (await isTestingModeEnabled()) {
    return { success: true, skipped: true };
  }

  const roleLabels = {
    student: 'Student',
    teacher: 'Teacher',
    admin: 'Administrator'
  };
  const roleLabel = roleLabels[role];
  if (!roleLabel) throw new Error('Unsupported role for welcome email.');

  const title = `Welcome to MetricsEdu, ${roleLabel}`;
  const contentHtml = `
    <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #cbd5e1;">
      Your ${roleLabel.toLowerCase()} account is ready. Sign in to MetricsEdu to access your ${roleLabel.toLowerCase()} dashboard and tools.
    </p>
    <p style="margin: 0; font-size: 14px; color: #94a3b8;">
      If you did not create this account, please contact your institution administrator.
    </p>`;
  const client = await getTransporter();
  const info = await client.sendMail({
    from: `"MetricsEdu Smart Classroom" <${process.env.SMTP_FROM?.trim() || 'metricsedu2@gmail.com'}>`,
    to: toEmail,
    subject: `Welcome to MetricsEdu, ${roleLabel}`,
    html: generateBrandedTemplate({
      recipientName: escapeHtml(recipientName),
      title,
      contentHtml
    })
  });
  console.log(`[EmailService] ${roleLabel} welcome email accepted by SMTP. Message ID: ${info.messageId}`);
  return { success: true, messageId: info.messageId };
};

exports.sendProfilePhotoUpdatedEmail = async ({ toEmail, recipientName, role }) => {
  if (await isTestingModeEnabled()) {
    return { success: true, skipped: true };
  }

  const roleLabels = {
    student: 'student',
    teacher: 'teacher',
    admin: 'administrator'
  };
  const roleLabel = roleLabels[role];
  if (!roleLabel) throw new Error('Unsupported role for profile photo email.');

  const client = await getTransporter();
  const info = await client.sendMail({
    from: `"MetricsEdu Smart Classroom" <${process.env.SMTP_FROM?.trim() || 'metricsedu2@gmail.com'}>`,
    to: toEmail,
    subject: 'Your MetricsEdu profile photo was changed',
    html: generateBrandedTemplate({
      recipientName: escapeHtml(recipientName),
      title: 'MetricsEdu - Profile Photo Updated',
      contentHtml: `
        <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #cbd5e1;">
          The profile photo on your ${roleLabel} account was successfully updated.
        </p>
        <p style="margin: 0; font-size: 14px; color: #94a3b8;">
          If you did not make this change, contact your institution administrator immediately.
        </p>`
    })
  });
  console.log(`[EmailService] Profile photo update email accepted by SMTP. Message ID: ${info.messageId}`);
  return { success: true, messageId: info.messageId };
};
