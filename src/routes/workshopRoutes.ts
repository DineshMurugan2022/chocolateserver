import express from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { logger } from '../utils/logger.js';
import { escapeHtml, sendEmailOrLogDev } from '../utils/mailer.js';

const router = express.Router();

const workshopSchema = z.object({
  body: z.object({
    fullName: z.string().min(2, 'Name must be at least 2 characters'),
    phone: z.string().min(6, 'Phone number must be at least 6 characters'),
    email: z.string().email('Invalid email address'),
    attendees: z.string().min(1, 'Number of attendees is required'),
    preferredDate: z.string().optional(),
  }),
});

router.post('/', validate(workshopSchema), async (req, res, next) => {
  const { fullName, phone, email, attendees, preferredDate } = req.body;

  try {
    const safeName = escapeHtml(fullName);
    const safePhone = escapeHtml(phone);
    const safeEmail = escapeHtml(email);
    const safeAttendees = escapeHtml(attendees);
    const safeDate = escapeHtml(preferredDate || 'N/A');

    const result = await sendEmailOrLogDev({
      fromName: fullName,
      replyTo: email,
      subject: `New Workshop Application - ${fullName}`,
      text: `You have received a new Workshop Application:\n\nName: ${fullName}\nPhone: ${phone}\nEmail: ${email}\nNumber of Attendees: ${attendees}\nPreferred Date: ${preferredDate || 'N/A'}\n`,
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px; border-radius: 8px;">
          <h2 style="color: #4A3E3D; border-bottom: 2px solid #D4A373; padding-bottom: 10px;">New Workshop Application</h2>
          <p><strong>Name:</strong> ${safeName}</p>
          <p><strong>Phone:</strong> ${safePhone}</p>
          <p><strong>Email:</strong> <a href="mailto:${safeEmail}">${safeEmail}</a></p>
          <p><strong>Number of Attendees:</strong> ${safeAttendees}</p>
          <p><strong>Preferred Date:</strong> ${safeDate}</p>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 0.8em; color: #888;">This email was sent from the Workshop Application form on British Chocolate.</p>
        </div>
      `,
      devLog: `--- WORKSHOP APPLICATION SUBMISSION ---\nTo: sales@british-chocolate.com\nFrom: ${email}\nName: ${fullName}\nPhone: ${phone}\nAttendees: ${attendees}\nPreferred Date: ${preferredDate || 'N/A'}\n---------------------------------`,
    });

    logger.info(`Workshop application processed (${result}) for ${fullName}`);
    res.status(200).json({
      status: 'success',
      message: result === 'logged'
        ? 'Application received successfully (logged in development mode)'
        : 'Your workshop application has been successfully submitted.',
    });
  } catch (error) {
    logger.error('Error sending workshop application email:', error);
    next(error);
  }
});

export default router;
