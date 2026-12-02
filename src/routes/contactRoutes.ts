import express from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { logger } from '../utils/logger.js';
import { escapeHtml, sendEmailOrLogDev } from '../utils/mailer.js';

const router = express.Router();

const contactSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Name must be at least 2 characters'),
    phone: z.string().min(6, 'Phone number must be at least 6 characters'),
    email: z.string().email('Invalid email address'),
    reason: z.string().min(5, 'Reason must be at least 5 characters'),
  }),
});

router.post('/', validate(contactSchema), async (req, res, next) => {
  const { name, phone, email, reason } = req.body;

  try {
    const safeName = escapeHtml(name);
    const safePhone = escapeHtml(phone);
    const safeEmail = escapeHtml(email);
    const safeReason = escapeHtml(reason).replace(/\n/g, '<br />');

    const result = await sendEmailOrLogDev({
      fromName: name,
      replyTo: email,
      subject: `New Artisan Registry Application - ${name}`,
      text: `You have received a new Artisan Registry entry:\n\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\nReason for entry/induction:\n${reason}\n`,
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px; border-radius: 8px;">
          <h2 style="color: #4A3E3D; border-bottom: 2px solid #D4A373; padding-bottom: 10px;">New Artisan Registry entry</h2>
          <p><strong>Name:</strong> ${safeName}</p>
          <p><strong>Phone:</strong> ${safePhone}</p>
          <p><strong>Email:</strong> <a href="mailto:${safeEmail}">${safeEmail}</a></p>
          <p><strong>Reason for induction:</strong></p>
          <blockquote style="background: #f9f9f9; border-left: 5px solid #D4A373; margin: 1.5em 10px; padding: 10px 20px; font-style: italic;">
            ${safeReason}
          </blockquote>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 0.8em; color: #888;">This email was sent from the Artisan Registry form on British Chocolate.</p>
        </div>
      `,
      devLog: `--- INQUIRY FORM SUBMISSION ---\nTo: sales@british-chocolate.com\nFrom: ${email}\nName: ${name}\nPhone: ${phone}\nReason: ${reason}\n---------------------------------`,
    });

    logger.info(`Contact submission processed (${result}) for ${name}`);
    res.status(200).json({
      status: 'success',
      message: result === 'logged'
        ? 'Inquiry received successfully (logged in development mode)'
        : 'Your request has been successfully submitted.',
    });
  } catch (error) {
    logger.error('Error handling contact submission:', error);
    next(error);
  }
});

export default router;
