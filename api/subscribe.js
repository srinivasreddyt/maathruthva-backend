const crypto = require('crypto');
const { handle, getBody, isEmail, sendError, HttpError } = require('../lib/security');
const { isConfigured, createDocument } = require('../lib/firestore-admin');
const { fetchPromo } = require('../lib/pricing');
const { sendEmail, welcomeHtml } = require('../lib/notify');

const WELCOME_CODE = 'MTR10';

// Newsletter signup: stores the address once (one document per address) and sends a single welcome email with the
// welcome discount code. Repeat sign-ups send nothing, so the form cannot be used to flood someone's inbox.
module.exports = async (req, res) => {
  if (!handle(req, res, { name: 'subscribe', max: 5 })) return;
  try {
    const { email } = getBody(req);
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    if (!isConfigured()) throw new HttpError(503, 'Sign-ups are temporarily unavailable. Please try again later.');

    const address = email.trim().toLowerCase();
    const id = crypto.createHash('sha256').update(address).digest('hex').slice(0, 32);
    const created = await createDocument('newsletter_subscribers', id, { email: address, subscribedAt: new Date(), source: 'website' });

    // Only mention a discount that is really active right now.
    let promo = null;
    try { promo = await fetchPromo(WELCOME_CODE); } catch { /* code missing or switched off: send the welcome without it */ }

    if (created) {
      try {
        await sendEmail({
          to: address,
          subject: 'Welcome to Maathruthva',
          html: welcomeHtml({ code: promo && promo.code, percent: promo && promo.percent }),
        });
      } catch (e) {
        console.error('Welcome email failed:', e && e.message);
      }
    }
    res.status(200).json({ ok: true, alreadySubscribed: !created, code: promo ? promo.code : null, percent: promo ? promo.percent : null });
  } catch (e) {
    sendError(res, e);
  }
};
