import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { logger } from './logger.js';

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

type SendEmailParams = {
  fromName: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  devLog: string;
};

export const sendEmailOrLogDev = async ({
  fromName,
  replyTo,
  subject,
  text,
  html,
  devLog,
}: SendEmailParams): Promise<'sent' | 'logged'> => {
  if (!config.smtp.host || !config.smtp.user || !config.smtp.pass) {
    logger.warn('SMTP credentials are not configured. Logging email instead:');
    logger.info(devLog);
    return 'logged';
  }

  const transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass,
    },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 5000,
  });

  await transporter.sendMail({
    from: `"${fromName.replace(/["\r\n]/g, '')}" <${config.smtp.from}>`,
    to: 'sales@british-chocolate.com',
    replyTo,
    subject,
    text,
    html,
  });

  return 'sent';
};
