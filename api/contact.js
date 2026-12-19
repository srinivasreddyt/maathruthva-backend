const crypto = require('crypto');
const { handle, getBody, cleanText, isEmail, normalizeIndianPhone, getVerifiedUser, sendError, HttpError } = require('../lib/security');
const { isConfigured, createDocument } = require('../lib/firestore-admin');

// Contact form. Browsers no longer write to the database directly: bots found the public database address and posted
// random text into it. Messages now pass through here (validation, spam checks, per-IP limit) and are stored with the
// service account, while the database rules refuse direct writes.

// Like cleanText, but keeps line breaks so a multi-line message stays readable in the admin panel.
function cleanMessage(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

// Random-letter names ("Cwxq Pwtiyuqmr") have words of four or more letters without a single vowel.
function randomName(name) {
  return name.split(/\s+/).some(w => /^[A-Za-z]{4,}$/.test(w) && !/[aeiouy]/i.test(w));
}

// Random messages ("ubYmRzjzbhPyzGIWrfU") are one long run of letters, or are full of lower-to-UPPER flips inside words.
function randomMessage(text) {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && /^[A-Za-z]{12,}$/.test(tokens[0])) return true;
  const flipped = tokens.filter(t => t.length >= 8 && (t.match(/[a-z][A-Z]/g) || []).length >= 3).length;
  return tokens.length > 0 && flipped * 2 > tokens.length;
}

module.exports = async (req, res) => {
  if (!handle(req, res, { name: 'contact', max: 5 })) return;
  try {
    // Browsers always send an Origin header on this kind of request; many plain scripts do not.
    if (!req.headers.origin) throw new HttpError(403, 'Origin not allowed');

    const body = getBody(req);

    // Hidden trap field: people never see it, bots fill in every field. Pretend it worked and store nothing.
    if (typeof body.company === 'string' && body.company.trim()) return res.status(200).json({ ok: true });

    const name = cleanText(body.name, 80);
    const message = cleanMessage(body.message, 2000);
    if (!name) throw new HttpError(400, 'Please enter your name.');
    if (message.length < 5) throw new HttpError(400, 'Please write a short message so we can help.');

    // A valid login proves who is writing; a stale or missing one just means we treat the visitor as a guest.
    let user = null;
    try { user = await getVerifiedUser(req); } catch { user = null; }

    const mobileText = cleanText(body.mobile, 20);
    const emailText = cleanText(body.email, 120);
    let mobile = null;
    if (mobileText) {
      const p = normalizeIndianPhone(mobileText);
      if (p) mobile = p.slice(2);
      else if (!user) throw new HttpError(400, 'Please enter a valid 10-digit Indian mobile number.');
    }
    let email = null;
    if (emailText) {
      if (isEmail(emailText)) email = emailText.toLowerCase();
      else if (!user) throw new HttpError(400, 'Please enter a valid email address.');
    }
    if (!email && user && isEmail(user.email)) email = user.email.toLowerCase();
    if (!mobile && !email) throw new HttpError(400, 'Please provide a mobile number or email so we can reply.');

    if (!user && randomName(name)) throw new HttpError(400, 'Please enter your real name.');
    if (randomMessage(message)) throw new HttpError(400, 'Please write your message in a few clear words.');

    if (!isConfigured()) throw new HttpError(503, 'Messages are temporarily unavailable. Please try again later.');

    // The same person sending the same text twice (a double click, a retry) is stored once.
    const id = crypto.createHash('sha256').update([name.toLowerCase(), mobile || '', email || '', message].join('|')).digest('hex').slice(0, 24);
    const created = await createDocument('customer_queries', id, {
      name, mobile, email, uid: user ? user.uid : null, message, createdAt: new Date(), status: 'new',
    });
    res.status(200).json({ ok: true, duplicate: !created });
  } catch (e) {
    sendError(res, e);
  }
};
