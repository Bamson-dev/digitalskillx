export type SendEmailParams = {
  to: string | string[];
  subject: string;
  html: string;
  /** Optional full From override (e.g. "Bamidele <courses@digitalskillx.com>").
   * Only payment recovery sets this; all other senders keep the global
   * Resend sender from env / platform settings. */
  from?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  /** Auth/system mail to an internal address (e.g. admin password reset).
   * Customer email never sets this: internal recipients are skipped. */
  allowInternal?: boolean;
  tags?: Array<{ name: string; value: string }>;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
};

export type SendEmailResult =
  | { messageId: string }
  | { skipped: true; error: Error }
  | { error: unknown };
